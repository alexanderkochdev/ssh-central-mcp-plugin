import type { Settings } from '../config/settings';
import { errorText, PluginError, type ErrorCode } from '../errors';
import type { SessionApi } from '../hostApi';
import { withDeadline } from './deadline';
import { CLEAN_SHELL_COMMAND, createPrepareCommand, createSessionCommand, parseSessionOutput } from './sessionShell';

/** Verbindungsaufbau, Einrichtung und ggf. die Berechtigungsfrage in SSH Central. */
const OPEN_TIMEOUT_MS = 90_000;
const PREPARE_TIMEOUT_MS = 5000;

/** Hier liegt es nicht an der Shell: ein einzelnes Kommando wuerde genauso scheitern. */
const FATAL_OPEN_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'VAULT_LOCKED',
  'HOST_NOT_FOUND',
  'CONNECTION_FAILED',
  'TIMEOUT',
  'CANCELLED',
]);

export interface HostSession {
  readonly clientId: string;
  readonly hostId: string;
  /** Fehlt, wenn der Host oder der Nutzer keine Shell zulaesst; Kommandos laufen dann einzeln. */
  sessionId: string | undefined;
  /** false bei Shells, die das Protokoll nicht beherrschen. Die Session haelt dann nur die Verbindung. */
  isShellUsable: boolean;
  directory: string | undefined;
  isWindowAttached: boolean;
  /** Nach einem Fehlschlag nicht bei jedem Kommando erneut nachfragen. */
  hasWindowFailed: boolean;
  /** Bis zum ersten Kommando true: vorheriger Shell-Zustand ist nicht vorhanden. */
  isNew: boolean;
  isClosed: boolean;
}

export interface SessionPorts {
  api: SessionApi;
  settings: () => Settings['session'];
  classify: (error: unknown) => PluginError;
  logWarning: (message: string) => void;
}

interface SessionRecord {
  session: HostSession;
  opening: Promise<HostSession>;
  activeUses: number;
  idleTimer: NodeJS.Timeout | undefined;
}

/**
 * Haelt je Client und Host eine Shell offen. Sie traegt den Zustand der Kommandos und haelt zugleich die Verbindung:
 * SSH Central trennt sie sonst nach jeder Operation und meldet sich beim naechsten Aufruf neu an.
 */
export class HostSessions {
  private readonly records = new Map<string, SessionRecord>();
  private readonly clientControllers = new Map<string, AbortController>();

  constructor(private readonly ports: SessionPorts) {}

  /** Stellt die Session bereit und haelt sie waehrend der Operation offen. */
  async use<Result>(
    clientId: string,
    hostId: string,
    signal: AbortSignal,
    operation: (session: HostSession) => Promise<Result>,
  ): Promise<Result> {
    const record = this.acquire(clientId, hostId);
    record.activeUses += 1;
    clearTimeout(record.idleTimer);
    try {
      return await operation(await withDeadline(record.opening, OPEN_TIMEOUT_MS, signal));
    } finally {
      record.activeUses -= 1;
      this.scheduleIdleClose(record);
    }
  }

  /** Oeffnet bei Bedarf das Fenster. Scheitert das, laeuft das Kommando trotzdem. */
  async showWindow(session: HostSession, signal: AbortSignal): Promise<void> {
    const { api, logWarning, settings } = this.ports;
    const { mode, shouldFocusWindow } = settings();
    if (mode !== 'window' || session.isWindowAttached || session.hasWindowFailed) return;
    if (session.sessionId === undefined || !api.attachWindow) return;
    try {
      const opened = api.attachWindow(session.sessionId, { focus: shouldFocusWindow });
      await withDeadline(opened, OPEN_TIMEOUT_MS, signal);
      session.isWindowAttached = true;
    } catch (error) {
      signal.throwIfAborted();
      session.hasWindowFailed = true;
      logWarning(`The session window could not be opened: ${this.ports.classify(error).message}`);
    }
  }

  /** Beendet die Session samt laufendem Kommando. */
  end(clientId: string, hostId: string): boolean {
    const record = this.records.get(createKey(clientId, hostId));
    if (record) this.close(record.session);
    return record !== undefined;
  }

  close(session: HostSession): void {
    this.forget(session);
    if (session.sessionId === undefined) return;
    // Ein Fehler heisst hier nur, dass SSH Central die Session schon selbst beendet hat (Lock, Entladen).
    this.ports.api.close(session.sessionId).catch(() => undefined);
  }

  closeAll(): void {
    for (const { session } of [...this.records.values()]) this.close(session);
  }

  /** Bricht beim Widerruf des Tokens auch wartende Aufrufe ab; sie wuerden sonst eine neue Session oeffnen. */
  clientSignal(clientId: string): AbortSignal {
    const controller = this.clientControllers.get(clientId) ?? new AbortController();
    this.clientControllers.set(clientId, controller);
    return controller.signal;
  }

  revokeClient(clientId: string): void {
    this.clientControllers
      .get(clientId)
      ?.abort(new PluginError('AUTH_INVALID', 'The client token was revoked during the call.'));
    for (const { session } of [...this.records.values()]) if (session.clientId === clientId) this.close(session);
  }

  /** Verbindungsabbruch, geschlossenes Fenster oder Vault-Lock: SSH Central meldet das Ende der Session. */
  handleEvent(payload: unknown): void {
    if (typeof payload !== 'object' || payload === null || !('type' in payload) || !('sessionId' in payload)) return;
    if (payload.type !== 'sessionClosed') return;
    for (const { session } of this.records.values()) {
      if (session.sessionId === payload.sessionId) this.forget(session);
    }
  }

  /** Wendet eine geaenderte Leerlaufzeit auf ruhende Sessions an. */
  refreshIdleTimers(): void {
    for (const record of this.records.values()) this.scheduleIdleClose(record);
  }

  /** Prueft, ob die Shell noch antwortet, und liest das Verzeichnis neu; sonst wird die Session verworfen. */
  async recover(session: HostSession): Promise<boolean> {
    const isResponsive = !session.isClosed && (await this.probe(session));
    if (!isResponsive) this.close(session);
    return isResponsive;
  }

  /** Fragt nur das Verzeichnis ab, z. B. weil die Kommando-Ausgabe abgeschnitten wurde. */
  async probe(session: HostSession): Promise<boolean> {
    const { sessionId } = session;
    if (sessionId === undefined) return false;
    try {
      const command = createSessionCommand(':', { isInteractive: false });
      const result = await this.ports.api.run(sessionId, command, { timeoutMs: PREPARE_TIMEOUT_MS });
      session.directory = parseSessionOutput(result.output).directory;
      return result.success && session.directory !== undefined;
    } catch {
      return false;
    }
  }

  private acquire(clientId: string, hostId: string): SessionRecord {
    const key = createKey(clientId, hostId);
    const existing = this.records.get(key);
    if (existing) return existing;
    const session: HostSession = {
      clientId,
      hostId,
      sessionId: undefined,
      isShellUsable: false,
      directory: undefined,
      isWindowAttached: false,
      hasWindowFailed: false,
      isNew: true,
      isClosed: false,
    };
    const record: SessionRecord = { session, opening: this.open(session), activeUses: 0, idleTimer: undefined };
    record.opening.catch(() => undefined);
    this.records.set(key, record);
    return record;
  }

  private async open(session: HostSession): Promise<HostSession> {
    const { api, classify, logWarning, settings } = this.ports;
    try {
      const { sessionId } = await api.open(session.hostId);
      session.sessionId = sessionId;
      // Waehrend des Aufbaus gesperrt oder beendet: die neue Session darf nicht offen bleiben.
      if (session.isClosed) {
        this.close(session);
        throw createEndedError();
      }
      const isHidden = settings().mode === 'hidden' || !api.attachWindow;
      const isShellUsable = await this.prepare(session, sessionId, isHidden);
      if (session.isClosed) throw createEndedError();
      session.isShellUsable = isShellUsable;
      if (!session.isShellUsable) logWarning('The shell of a host does not support sessions; commands run one by one.');
      return session;
    } catch (error) {
      const failure = classify(error);
      if (FATAL_OPEN_CODES.has(failure.code)) {
        this.forget(session);
        throw failure;
      }
      logWarning(`No session is available for a host (${failure.code}); commands run one by one.`);
      return session;
    }
  }

  private async prepare(session: HostSession, sessionId: string, isHidden: boolean): Promise<boolean> {
    const { api } = this.ports;
    if (!api.attachWindow) await api.run(sessionId, CLEAN_SHELL_COMMAND, { timeoutMs: PREPARE_TIMEOUT_MS });
    await api.run(sessionId, createPrepareCommand(isHidden), { timeoutMs: PREPARE_TIMEOUT_MS });
    return this.probe(session);
  }

  private forget(session: HostSession): void {
    session.isClosed = true;
    const key = createKey(session.clientId, session.hostId);
    const record = this.records.get(key);
    if (record?.session !== session) return;
    clearTimeout(record.idleTimer);
    this.records.delete(key);
  }

  private scheduleIdleClose(record: SessionRecord): void {
    clearTimeout(record.idleTimer);
    const { idleMinutes } = this.ports.settings();
    if (record.activeUses > 0 || record.session.isClosed || idleMinutes === 0) return;
    record.idleTimer = setTimeout(() => this.close(record.session), idleMinutes * 60_000);
    record.idleTimer.unref();
  }
}

/** Das Kommando wurde sicher nicht ausgefuehrt: SSH Central kannte die Session nicht mehr. */
export function isMissingSessionError(error: unknown): boolean {
  return /shell-session nicht gefunden/i.test(errorText(error));
}

function createEndedError(): PluginError {
  return new PluginError('CANCELLED', 'The session was ended while it was being opened.');
}

function createKey(clientId: string, hostId: string): string {
  return JSON.stringify([clientId, hostId]);
}
