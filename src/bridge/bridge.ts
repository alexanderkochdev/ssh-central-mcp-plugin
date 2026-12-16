import { Agent, request } from 'node:http';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PROTOCOL_VERSION_HEADER = 'MCP-Protocol-Version';

export interface BridgeConfiguration {
  endpoint: URL;
  token: string;
}

export interface BridgePorts {
  send: (message: string) => void;
}

/** Wirft mit einer Meldung ohne Token- oder URL-Werte. */
export function readConfiguration(environment: NodeJS.ProcessEnv): BridgeConfiguration {
  const token = environment['SSH_CENTRAL_MCP_TOKEN'];
  const address = environment['SSH_CENTRAL_MCP_URL'];
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('SSH_CENTRAL_MCP_TOKEN is missing or malformed.');
  if (!address || !URL.canParse(address)) throw new Error('SSH_CENTRAL_MCP_URL is missing or malformed.');
  const endpoint = new URL(address);
  // Das Token darf den Rechner nicht verlassen, auch nicht durch einen Tippfehler in der Konfiguration.
  if (endpoint.protocol !== 'http:' || !LOOPBACK_HOSTS.has(endpoint.hostname)) {
    throw new Error('SSH_CENTRAL_MCP_URL must be a loopback http address.');
  }
  return { endpoint, token };
}

/** Leitet JSON-RPC-Nachrichten unveraendert weiter; keine eigene Tool-Logik, keine Protokollierung. */
export class StdioBridge {
  // Eigener Agent: Proxy-Einstellungen der Umgebung duerfen Loopback-Verkehr nicht umleiten.
  private readonly agent = new Agent({ keepAlive: true });
  private readonly pending = new Set<Promise<void>>();
  private protocolVersion: string | undefined;

  constructor(
    private readonly configuration: BridgeConfiguration,
    private readonly ports: BridgePorts,
  ) {}

  forward(line: string): void {
    if (line.trim() === '') return;
    const task = this.deliver(line).finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  /** Wartet offene Antworten ab und gibt Verbindungen frei. */
  async close(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
    this.agent.destroy();
  }

  private async deliver(line: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.sendError(null, -32700, 'The message is not valid JSON.');
      return;
    }
    const requestIds = (Array.isArray(message) ? message : [message]).filter(isRequest).map((entry) => entry.id);
    try {
      const { statusCode, body } = await this.post(line);
      if (statusCode === 202 || requestIds.length === 0) return;
      const response: unknown = JSON.parse(body);
      if (statusCode === 200) {
        this.rememberProtocolVersion(response);
        this.ports.send(JSON.stringify(response));
        return;
      }
      const description = readErrorMessage(response) ?? `SSH Central answered with HTTP status ${statusCode}.`;
      for (const id of requestIds) this.sendError(id, -32000, description);
    } catch {
      const description = 'SSH Central is not reachable. Start it and enable the MCP server in the MCP tab.';
      for (const id of requestIds) this.sendError(id, -32000, description);
    }
  }

  private post(body: string): Promise<{ statusCode: number; body: string }> {
    const { endpoint, token } = this.configuration;
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (this.protocolVersion !== undefined) headers[PROTOCOL_VERSION_HEADER] = this.protocolVersion;
      const outgoing = request(endpoint, { method: 'POST', agent: this.agent, headers }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({ statusCode: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      });
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  }

  private rememberProtocolVersion(response: unknown): void {
    if (typeof response !== 'object' || response === null || !('result' in response)) return;
    const { result } = response;
    if (typeof result === 'object' && result !== null && 'protocolVersion' in result) {
      this.protocolVersion = String(result.protocolVersion);
    }
  }

  private sendError(id: string | number | null, code: number, message: string): void {
    this.ports.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
  }
}

function isRequest(message: unknown): message is { id: string | number } {
  return (
    typeof message === 'object' &&
    message !== null &&
    'method' in message &&
    'id' in message &&
    (typeof message.id === 'string' || typeof message.id === 'number')
  );
}

function readErrorMessage(response: unknown): string | undefined {
  if (typeof response !== 'object' || response === null || !('error' in response)) return undefined;
  const { error } = response;
  const hasMessage = typeof error === 'object' && error !== null && 'message' in error;
  return hasMessage && typeof error.message === 'string' ? error.message : undefined;
}
