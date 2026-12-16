import type { IncomingMessage } from 'node:http';
import { PluginError } from '../errors';

export const MCP_PATH = '/mcp';

/** HTTP-Ablehnung mit stabilem Fehlercode; die Meldung enthaelt nie Request-Daten. */
export class HttpRejection extends PluginError {
  constructor(
    readonly statusCode: number,
    code: PluginError['code'],
    message: string,
  ) {
    super(code, message);
  }
}

/** Schutz vor DNS-Rebinding und Browserzugriffen: nur exakte Loopback-Namen mit dem eigenen Port. */
export function assertLocalRequest(request: IncomingMessage, port: number): void {
  const allowedHosts = ['127.0.0.1', 'localhost', '[::1]'].map((name) => `${name}:${port}`);
  const host = request.headers.host?.toLowerCase();
  if (host === undefined || !allowedHosts.includes(host)) {
    throw new HttpRejection(403, 'AUTH_INVALID', 'The Host header is not allowed.');
  }
  const { origin } = request.headers;
  if (origin !== undefined && !allowedHosts.map((name) => `http://${name}`).includes(origin.toLowerCase())) {
    throw new HttpRejection(403, 'AUTH_INVALID', 'The Origin header is not allowed.');
  }
}

/** Query-Parameter sind generell verboten, damit nie ein Token in einer URL landet. */
export function assertEndpoint(request: IncomingMessage): void {
  if (request.url !== MCP_PATH) throw new HttpRejection(404, 'NOT_SUPPORTED', 'Unknown endpoint.');
  if (request.method !== 'POST') throw new HttpRejection(405, 'NOT_SUPPORTED', 'Only POST is supported.');
}

export function assertJsonContent(request: IncomingMessage): void {
  const mediaType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw new HttpRejection(415, 'INVALID_INPUT', 'The content type must be application/json.');
  }
}

export function readBearerToken(request: IncomingMessage): string | undefined {
  return /^Bearer ([A-Za-z0-9_-]{1,200})$/i.exec(request.headers.authorization ?? '')?.[1];
}

export async function readJsonBody(request: IncomingMessage, maximumBytes: number): Promise<unknown> {
  const tooLarge = new HttpRejection(413, 'SIZE_LIMIT_EXCEEDED', 'The request body is too large.');
  if (Number(request.headers['content-length'] ?? 0) > maximumBytes) throw tooLarge;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maximumBytes) throw tooLarge;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpRejection(400, 'INVALID_INPUT', 'The request body is not valid JSON.');
  }
}
