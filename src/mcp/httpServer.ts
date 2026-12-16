import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Settings } from '../config/settings';
import { PluginError } from '../errors';
import type { ClientIdentity } from '../security/clientRegistry';
import { RateLimiter } from '../security/limiters';
import type { ToolRouter } from '../tools/toolRouter';
import { CallRegistry } from './callRegistry';
import { createMcpSession } from './mcpSession';
import {
  assertEndpoint,
  assertJsonContent,
  assertLocalRequest,
  HttpRejection,
  readBearerToken,
  readJsonBody,
} from './requestGuards';

const MINUTE_MS = 60_000;
const FAILED_AUTHENTICATIONS_PER_MINUTE = 10;
const MINIMUM_BODY_BYTES = 1024 * 1024;
const BODY_OVERHEAD_BYTES = 64 * 1024;
const MAXIMUM_CONNECTIONS = 64;
const PORT_RETRY_COUNT = 5;
const PORT_RETRY_DELAY_MS = 200;

export interface HttpServerPorts {
  router: ToolRouter;
  settings: () => Readonly<Settings>;
  authenticate: (token: string) => ClientIdentity | undefined;
  recordSecurityEvent: (action: string, code: string) => void;
  logError: (message: string) => void;
  version: string;
}

export interface ListeningAddress {
  address: string;
  port: number;
  /** Gewuenschter Port war belegt; Clients mit alter Konfiguration erreichen einen fremden Prozess. */
  isFallbackPort: boolean;
}

/** Loopback-MCP-Server (Streamable HTTP, zustandslos, JSON-Antworten). */
export class McpHttpServer {
  private server: Server | undefined;
  private listening: ListeningAddress | undefined;
  private readonly calls = new CallRegistry();
  private readonly failedAuthentications = new RateLimiter(MINUTE_MS);
  private readonly requests = new RateLimiter(MINUTE_MS);
  private readonly lastSeen = new Map<string, number>();

  constructor(private readonly ports: HttpServerPorts) {}

  get address(): ListeningAddress | undefined {
    return this.listening;
  }

  /** Zeitpunkt der letzten authentifizierten Anfrage je Client. */
  get clientActivity(): ReadonlyMap<string, number> {
    return this.lastSeen;
  }

  async start(address: Settings['bindAddress'], port: number): Promise<void> {
    this.stop();
    const server = createServer((request, response) => void this.handle(request, response));
    server.headersTimeout = 10_000;
    server.requestTimeout = 30_000;
    server.maxConnections = MAXIMUM_CONNECTIONS;
    this.server = server;

    const isFallbackPort = await this.listenWithRetry(server, address, port);
    if (this.server !== server) {
      server.close();
      return;
    }
    server.on('error', () => this.ports.logError('The MCP server reported a socket error.'));
    this.listening = { address, port: (server.address() as AddressInfo).port, isFallbackPort };
  }

  /** Synchron, weil SSH Central `dispose` nicht abwartet. Offene Verbindungen enden sofort. */
  stop(): void {
    const { server } = this;
    this.server = undefined;
    this.listening = undefined;
    this.lastSeen.clear();
    server?.close();
    server?.closeAllConnections();
  }

  /** Liefert `true`, wenn auf einen freien Port ausgewichen wurde. */
  private async listenWithRetry(server: Server, address: string, port: number): Promise<boolean> {
    for (let attempt = 0; attempt < PORT_RETRY_COUNT && this.server === server; attempt += 1) {
      try {
        await listen(server, address, port);
        return false;
      } catch (error) {
        if (!isPortUnavailable(error)) throw error;
        // Nach Deaktivieren/Aktivieren gibt das Betriebssystem den alten Port erst kurz darauf frei.
        await new Promise((resolve) => setTimeout(resolve, PORT_RETRY_DELAY_MS));
      }
    }
    if (this.server === server) await listen(server, address, 0);
    return true;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const finished = new AbortController();
    const disconnected = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) {
        disconnected.abort(new PluginError('CANCELLED', 'The client closed the connection.'));
      }
      finished.abort();
    });
    try {
      const client = this.authorize(request);
      assertJsonContent(request);
      const body = await readJsonBody(request, this.maximumBodyBytes());
      const messages = Array.isArray(body) ? body : [body];
      const { requestsPerMinute } = this.ports.settings().limits;
      if (!this.requests.tryConsume(client.id, requestsPerMinute, Math.max(messages.length, 1))) {
        this.ports.recordSecurityEvent('rate_limited', 'RATE_LIMITED');
        throw new HttpRejection(429, 'RATE_LIMITED', 'Too many requests; please slow down.');
      }
      for (const message of messages) this.calls.handleMessage(client.id, message);
      await this.forward(request, response, body, client, { finished: finished.signal, disconnected });
    } catch (error) {
      this.reject(request, response, error);
    }
  }

  private async forward(
    request: IncomingMessage,
    response: ServerResponse,
    body: unknown,
    client: ClientIdentity,
    lifecycle: { finished: AbortSignal; disconnected: AbortController },
  ): Promise<void> {
    const { router, version } = this.ports;
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const session = createMcpSession(router, client, version, (requestId, signal) =>
      this.calls.track(
        client.id,
        requestId,
        AbortSignal.any([signal, lifecycle.disconnected.signal]),
        lifecycle.finished,
      ),
    );
    lifecycle.finished.addEventListener('abort', () => void session.close().catch(() => undefined), { once: true });
    await session.connect(transport);
    await transport.handleRequest(request, response, body);
  }

  /** Reihenfolge laut ADR 0002: lokale Herkunft, Endpunkt, Token. */
  private authorize(request: IncomingMessage): ClientIdentity {
    assertLocalRequest(request, this.listening?.port ?? 0);
    assertEndpoint(request);
    const token = readBearerToken(request);
    const client = token === undefined ? undefined : this.ports.authenticate(token);
    if (client) {
      this.lastSeen.set(client.id, Date.now());
      return client;
    }
    // Nur Fehlversuche werden gedrosselt: ein fremder Prozess darf gueltige Clients nicht aussperren.
    if (!this.failedAuthentications.tryConsume('loopback', FAILED_AUTHENTICATIONS_PER_MINUTE)) {
      throw new HttpRejection(429, 'RATE_LIMITED', 'Too many failed authentication attempts.');
    }
    throw token === undefined
      ? new HttpRejection(401, 'AUTH_REQUIRED', 'A bearer token is required.')
      : new HttpRejection(401, 'AUTH_INVALID', 'The bearer token is invalid.');
  }

  private reject(request: IncomingMessage, response: ServerResponse, error: unknown): void {
    const rejection =
      error instanceof HttpRejection ? error : new HttpRejection(500, 'OPERATION_FAILED', 'The request failed.');
    if (rejection.statusCode === 500) this.ports.logError('An MCP request failed unexpectedly.');
    if (rejection.statusCode === 401 || rejection.statusCode === 403) {
      this.ports.recordSecurityEvent('auth_failed', rejection.code);
    }
    if (response.headersSent || response.destroyed) {
      response.destroy();
      return;
    }
    if (rejection.statusCode === 401) response.setHeader('WWW-Authenticate', 'Bearer');
    if (rejection.statusCode === 405) response.setHeader('Allow', 'POST');
    // Ein nicht gelesener Body darf nicht als naechster Request derselben Verbindung gelten.
    response.setHeader('Connection', 'close');
    response.writeHead(rejection.statusCode, { 'Content-Type': 'application/json' });
    const payload = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: rejection.message, data: { code: rejection.code } },
    };
    response.end(JSON.stringify(payload), () => request.destroy());
  }

  private maximumBodyBytes(): number {
    const encodedFile = Math.ceil((this.ports.settings().limits.maxFileBytes * 4) / 3);
    return Math.max(MINIMUM_BODY_BYTES, encodedFile + BODY_OVERHEAD_BYTES);
  }
}

function listen(server: Server, address: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: address, port, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function isPortUnavailable(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'EADDRINUSE' || error.code === 'EACCES');
}
