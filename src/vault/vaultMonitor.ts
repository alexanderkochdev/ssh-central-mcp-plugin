import { PluginError } from '../errors';

/** `unknown` gilt bis zum ersten Nachweis: SSH Central bietet keine Abfrage des Vault-Zustands (ADR 0001). */
export type VaultState = 'unknown' | 'locked' | 'unlocked';
export type LockReason = 'locked' | 'autoLocked';

export class VaultMonitor {
  private currentState: VaultState = 'unknown';
  private lockController = new AbortController();

  constructor(private readonly onLocked: (reason: LockReason) => void) {}

  get state(): VaultState {
    return this.currentState;
  }

  /** Wird beim naechsten Sperren ausgeloest und bricht laufende Operationen ab. */
  get lockSignal(): AbortSignal {
    return this.lockController.signal;
  }

  handleEvent(payload: unknown): void {
    const type = typeof payload === 'object' && payload !== null && 'type' in payload ? payload.type : undefined;
    if (type === 'unlocked') this.confirmUnlocked();
    if (type === 'locked' || type === 'autoLocked') this.lock(type);
  }

  /** Nur aufrufen, wenn SSH Central den entsperrten Zustand nachweislich geprueft hat. */
  confirmUnlocked(): void {
    this.currentState = 'unlocked';
  }

  lock(reason: LockReason): void {
    this.currentState = 'locked';
    this.lockController.abort(createLockedError());
    this.lockController = new AbortController();
    this.onLocked(reason);
  }

  assertUnlocked(): void {
    if (this.currentState === 'locked') throw createLockedError();
    if (this.currentState === 'unknown') {
      throw new PluginError(
        'VAULT_LOCKED',
        'The vault state is not confirmed yet. Unlock the vault in SSH Central and open the MCP tab once.',
      );
    }
  }
}

function createLockedError(): PluginError {
  return new PluginError(
    'VAULT_LOCKED',
    'The SSH Central vault is locked. Unlock it and open the MCP tab, then try again.',
  );
}
