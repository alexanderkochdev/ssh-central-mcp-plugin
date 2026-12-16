/** Stabile Fehlercodes der MCP-Schnittstelle. */
export type ErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_INVALID'
  | 'RATE_LIMITED'
  | 'VAULT_LOCKED'
  | 'HOST_NOT_FOUND'
  | 'TOOL_DISABLED'
  | 'INVALID_INPUT'
  | 'PATH_NOT_ALLOWED'
  | 'PATH_NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'SIZE_LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'CONNECTION_FAILED'
  | 'OPERATION_FAILED'
  | 'REDACTION_BLOCKED'
  | 'NOT_SUPPORTED'
  | 'CANCELLED';

/** Codes, die eine bewusste Ablehnung (Auth, Vault, Guard) statt eines technischen Fehlers bedeuten. */
const DENIAL_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'AUTH_REQUIRED',
  'AUTH_INVALID',
  'RATE_LIMITED',
  'VAULT_LOCKED',
  'HOST_NOT_FOUND',
  'TOOL_DISABLED',
  'PATH_NOT_ALLOWED',
  'REDACTION_BLOCKED',
]);

/** Fehler mit stabilem Code. Die Meldung ist fuer MCP-Clients bestimmt und darf keine Rohdaten enthalten. */
export class PluginError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PluginError';
  }
}

export function isDenial(code: ErrorCode): boolean {
  return DENIAL_CODES.has(code);
}

/** Liefert nur den Text eines unbekannten Fehlers; fuer interne Klassifizierung, nie ungefiltert ausgeben. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Unbekannte Fehler werden zu einer festen Meldung, damit keine internen Details nach aussen gelangen. */
export function toPluginError(error: unknown): PluginError {
  return error instanceof PluginError ? error : new PluginError('OPERATION_FAILED', 'The operation failed.');
}
