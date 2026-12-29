import type { PluginApi } from '@ssh-central/plugin-sdk';
import type { Settings } from '../config/settings';
import { errorText, PluginError } from '../errors';
import type { HostCapabilities, RemoteEncoding, RemoteEntry, RemoteFileApi } from '../hostApi';
import { KeyedSemaphore } from '../security/limiters';
import type { Redactor } from '../security/redactor';
import type { VaultMonitor } from '../vault/vaultMonitor';
import { withDeadline } from './deadline';
import { HostSessions, isMissingSessionError, type HostSession } from './hostSessions';
import { createSessionCommand, parseSessionOutput } from './sessionShell';
import { commandWithWorkingDirectory, truncateToBytes } from './shell';
import type { TransferTracker } from './transferTracker';

/** SSH Central beendet das Kommando selbst nach `timeoutMs`; danach bleibt Zeit, die Shell zu pruefen. */
const RECOVERY_MARGIN_MS = 15_000;

/** SSH-Central-Meldungen werden nur klassifiziert; ihr Wortlaut erreicht den MCP-Client nie. */
const FAILURE_PATTERNS: ReadonlyArray<[RegExp, () => PluginError]> = [
  [/tresor ist gesperrt|vault is locked/i, () => new PluginError('VAULT_LOCKED', 'The SSH Central vault is locked.')],
  [/host nicht gefunden/i, () => new PluginError('HOST_NOT_FOUND', 'The host no longer exists in SSH Central.')],
  [
    /berechtigung .* verweigert/i,
    () => new PluginError('PERMISSION_DENIED', 'SSH Central has not granted this plugin the required permission.'),
  ],
  [
    /host-key/i,
    () => new PluginError('CONNECTION_FAILED', 'The host key changed. Check the host in SSH Central before retrying.'),
  ],
  [/no such file|not found|enoent/i, () => new PluginError('PATH_NOT_FOUND', 'The remote path does not exist.')],
  [/permission denied|eacces/i, () => new PluginError('PERMISSION_DENIED', 'The host denied access to this path.')],
  [
    /op_?unsupported|not supported/i,
    () => new PluginError('NOT_SUPPORTED', 'The host does not support this operation.'),
  ],
  [/^timeout|timed out/i, () => new PluginError('TIMEOUT', 'The operation timed out on the host.')],
  [
    /authentication|econn|etimedout|enotfound|ehostunreach|enetunreach|handshake|not connected|connection|getaddrinfo/i,
    () => new PluginError('CONNECTION_FAILED', 'The connection to the host failed.'),
  ],
];

export interface CommandExecution {
  success: boolean;
  exitCode: number | undefined;
  /** Kombinierte stdout/stderr-Ausgabe des Kommandos. */
  output: string;
  isTruncated: boolean;
  session: SessionReport;
}

export interface SessionReport {
  /**
   * `new`: gerade geoeffnet, frueherer Zustand ist weg. `continued`: dieselbe Shell wie zuvor. `ended`: das Kommando
   * hat die Shell beendet. `none`: das Kommando lief einzeln, ohne Shell-Zustand zu veraendern.
   */
  state: 'new' | 'continued' | 'ended' | 'none';
  /** Verzeichnis, in dem das naechste Kommando laeuft. */
  directory: string | undefined;
}

interface CommandOptions {
  command: string;
  workingDirectory: string | undefined;
  timeoutMs: number;
  maximumBytes: number;
  stdin?: string;
}

export interface GatewayPorts {
  api: PluginApi;
  capabilities: HostCapabilities;
  vault: VaultMonitor;
  redactor: Redactor;
  transfers: TransferTracker;
  settings: () => Readonly<Settings>;
  logWarning: (message: string) => void;
}

type Arguments<Method extends (...values: never[]) => unknown> =
  Parameters<Method> extends [string, ...infer Rest] ? Rest : never;

/** Zugang eines Clients: ergaenzt nur dessen Kennung. */
export class ClientGateway {
  constructor(
    private readonly gateway: HostGateway,
    private readonly clientId: string,
  ) {}

  executeCommand(...values: Arguments<HostGateway['executeCommand']>): Promise<CommandExecution> {
    return this.gateway.executeCommand(this.clientId, ...values);
  }

  endSession(hostId: string): boolean {
    return this.gateway.sessions?.end(this.clientId, hostId) ?? false;
  }

  list(...values: Arguments<HostGateway['list']>): Promise<RemoteEntry[]> {
    return this.gateway.list(this.clientId, ...values);
  }

  stat(...values: Arguments<HostGateway['stat']>): Promise<RemoteEntry> {
    return this.gateway.stat(this.clientId, ...values);
  }

  readFile(...values: Arguments<HostGateway['readFile']>): Promise<string> {
    return this.gateway.readFile(this.clientId, ...values);
  }

  writeFile(...values: Arguments<HostGateway['writeFile']>): Promise<void> {
    return this.gateway.writeFile(this.clientId, ...values);
  }

  makeDirectory(...values: Arguments<HostGateway['makeDirectory']>): Promise<void> {
    return this.gateway.makeDirectory(this.clientId, ...values);
  }

  rename(...values: Arguments<HostGateway['rename']>): Promise<void> {
    return this.gateway.rename(this.clientId, ...values);
  }

  remove(...values: Arguments<HostGateway['remove']>): Promise<void> {
    return this.gateway.remove(this.clientId, ...values);
  }

  transfer(
    direction: 'upload' | 'download',
    hostId: string,
    paths: { local: string; remote: string },
    signal: AbortSignal,
  ): Promise<void> {
    return this.gateway.transfer(direction, this.clientId, hostId, paths, signal);
  }
}

/** Einziger Zugang zu Hosts. Verbindungen, Credentials und Host-Key-Pruefung bleiben in SSH Central. */
export class HostGateway {
  private readonly semaphore = new KeyedSemaphore();
  /** Kommandos einer Session laufen nacheinander; erst danach beginnt ihre Frist. */
  private readonly sessionQueue = new KeyedSemaphore();
  readonly sessions: HostSessions | undefined;

  constructor(private readonly ports: GatewayPorts) {
    const { sessions } = ports.capabilities;
    this.sessions =
      sessions &&
      new HostSessions({
        api: sessions,
        settings: () => ports.settings().session,
        classify: (error) => this.classifyFailure(error),
        logWarning: ports.logWarning,
      });
  }

  /** Jeder Client bekommt eigene Sessions, damit sich zwei Clients nicht gegenseitig das Verzeichnis wechseln. */
  forClient(clientId: string): ClientGateway {
    return new ClientGateway(this, clientId);
  }

  async executeCommand(
    clientId: string,
    hostId: string,
    options: CommandOptions,
    callSignal: AbortSignal,
  ): Promise<CommandExecution> {
    const { sessions } = this;
    if (!sessions) return this.executeSingle(hostId, options, undefined, callSignal);
    const signal = AbortSignal.any([callSignal, sessions.clientSignal(clientId)]);
    this.ports.vault.assertUnlocked();
    const run = (): Promise<CommandExecution> =>
      sessions.use(clientId, hostId, signal, async (session) => {
        // Eigener Eingabestrom: laeuft neben der Shell, aber im selben Verzeichnis und auf derselben Verbindung.
        if (!session.isShellUsable || options.stdin !== undefined) {
          return this.executeSingle(hostId, options, session.directory, signal);
        }
        return this.executeInSession(sessions, session, options, signal);
      });
    return this.sessionQueue.run(JSON.stringify([clientId, hostId]), 1, signal, async () => {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof LostSessionError)) throw error;
        return run();
      }
    });
  }

  private async executeInSession(
    sessions: HostSessions,
    session: HostSession,
    options: CommandOptions,
    signal: AbortSignal,
  ): Promise<CommandExecution> {
    const { sessions: api } = this.ports.capabilities;
    const { sessionId } = session;
    if (!api || sessionId === undefined) throw createUnsupportedError('SSH sessions');
    const { command, workingDirectory, timeoutMs, maximumBytes } = options;
    await sessions.showWindow(session, signal);
    const script = createSessionCommand(command, { workingDirectory, isInteractive: session.isWindowAttached });
    const label = workingDirectory === undefined ? command : `[${workingDirectory}] ${command}`;
    let isRunning = false;
    try {
      return await this.runOnHost(session.hostId, timeoutMs + RECOVERY_MARGIN_MS, signal, async () => {
        isRunning = true;
        const result = await api.run(sessionId, script, { timeoutMs, label }).catch((error: unknown) => {
          throw isMissingSessionError(error) ? new LostSessionError() : error;
        });
        if (result.error !== undefined && /^timeout/i.test(result.error)) {
          // Ctrl+C trifft nur den aktuellen Prozess; den Rest des Kommandos stoppt erst das Ende der Session.
          throw new PluginError(
            'TIMEOUT',
            `The command was stopped after ${timeoutMs} ms, possibly while waiting for input. ` +
              'Its session was ended; the next command starts a new one.',
          );
        }
        isRunning = false;
        const { output, directory } = parseSessionOutput(result.output);
        const state = session.isNew ? 'new' : 'continued';
        session.isNew = false;
        if (directory !== undefined) session.directory = directory;
        // Ohne Verzeichnis wurde die Ausgabe abgeschnitten: nachfragen statt einen alten Stand zu melden.
        const hasEnded = result.error !== undefined || (directory === undefined && !(await sessions.recover(session)));
        if (hasEnded) sessions.close(session);
        const limited = truncateToBytes(output, maximumBytes);
        return {
          success: result.success,
          exitCode: result.exitCode,
          output: limited.text,
          isTruncated: result.truncated === true || limited.isTruncated,
          session: hasEnded
            ? { state: 'ended' as const, directory: undefined }
            : { state, directory: session.directory },
        };
      });
    } catch (error) {
      // Abgebrochen, aber noch in der Shell aktiv: nur das Ende der Session stoppt das Kommando sicher.
      if (isRunning) sessions.close(session);
      throw error;
    }
  }

  private async executeSingle(
    hostId: string,
    options: CommandOptions,
    sessionDirectory: string | undefined,
    signal: AbortSignal,
  ): Promise<CommandExecution> {
    const { executeCommand } = this.ports.capabilities;
    if (!executeCommand) throw createUnsupportedError('SSH command execution');
    const { command, timeoutMs, maximumBytes, stdin } = options;
    const workingDirectory = options.workingDirectory ?? sessionDirectory;
    return this.runOnHost(hostId, timeoutMs + 5000, signal, async () => {
      const result = await executeCommand(hostId, commandWithWorkingDirectory(command, workingDirectory), {
        timeoutMs,
        ...(stdin === undefined ? {} : { stdin }),
      });
      if (result.error !== undefined) throw new Error(result.error);
      const limited = truncateToBytes(result.output, maximumBytes);
      return {
        success: result.success,
        exitCode: result.exitCode ?? (result.success ? 0 : undefined),
        output: limited.text,
        isTruncated: result.truncated === true || limited.isTruncated,
        session: { state: 'none' as const, directory: sessionDirectory },
      };
    });
  }

  list(clientId: string, hostId: string, path: string, signal: AbortSignal): Promise<RemoteEntry[]> {
    return this.runFileOperation(clientId, hostId, signal, (files) => files.list(hostId, path));
  }

  stat(clientId: string, hostId: string, path: string, signal: AbortSignal): Promise<RemoteEntry> {
    return this.runFileOperation(clientId, hostId, signal, (files) => files.stat(hostId, path));
  }

  readFile(
    clientId: string,
    hostId: string,
    path: string,
    encoding: RemoteEncoding,
    signal: AbortSignal,
  ): Promise<string> {
    return this.runFileOperation(clientId, hostId, signal, (files) => files.readFile(hostId, path, { encoding }));
  }

  writeFile(
    clientId: string,
    hostId: string,
    path: string,
    content: { data: string; encoding: RemoteEncoding },
    signal: AbortSignal,
  ): Promise<void> {
    return this.runFileOperation(clientId, hostId, signal, (files) =>
      files.writeFile(hostId, path, content.data, { encoding: content.encoding }),
    );
  }

  makeDirectory(clientId: string, hostId: string, path: string, signal: AbortSignal): Promise<void> {
    return this.runFileOperation(clientId, hostId, signal, (files) => files.mkdir(hostId, path));
  }

  rename(clientId: string, hostId: string, oldPath: string, newPath: string, signal: AbortSignal): Promise<void> {
    return this.runFileOperation(clientId, hostId, signal, (files) => files.rename(hostId, oldPath, newPath));
  }

  remove(clientId: string, hostId: string, path: string, signal: AbortSignal): Promise<void> {
    return this.runFileOperation(clientId, hostId, signal, (files) => files.remove(hostId, path, { recursive: false }));
  }

  transfer(
    direction: 'upload' | 'download',
    clientId: string,
    hostId: string,
    paths: { local: string; remote: string },
    signal: AbortSignal,
  ): Promise<void> {
    const { api, transfers } = this.ports;
    return this.runFileOperation(clientId, hostId, signal, (_files, operationSignal) =>
      transfers.run(() => api.sftp[direction](hostId, paths.local, paths.remote), operationSignal),
    );
  }

  private async runFileOperation<Result>(
    clientId: string,
    hostId: string,
    callSignal: AbortSignal,
    operation: (files: RemoteFileApi, signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const { files } = this.ports.capabilities;
    const signal = this.sessions ? AbortSignal.any([callSignal, this.sessions.clientSignal(clientId)]) : callSignal;
    if (!files) throw createUnsupportedError('Remote file access');
    const run = (): Promise<Result> =>
      this.runOnHost(hostId, this.ports.settings().limits.fileTimeoutMs, signal, (operationSignal) =>
        operation(files, operationSignal),
      );
    if (!this.sessions) return run();
    this.ports.vault.assertUnlocked();
    // Die offene Session haelt die Verbindung, sonst meldet sich jede Dateioperation neu am Host an.
    return this.sessions.use(clientId, hostId, signal, run);
  }

  private async runOnHost<Result>(
    hostId: string,
    timeoutMs: number,
    signal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const { vault, redactor, settings } = this.ports;
    return this.semaphore.run(hostId, settings().limits.maxParallelPerHost, signal, async () => {
      vault.assertUnlocked();
      const controller = new AbortController();
      try {
        const operationSignal = AbortSignal.any([signal, controller.signal]);
        const result = await withDeadline(operation(operationSignal), timeoutMs, signal);
        // Nach dem Sperren sind die Abgleichswerte verworfen; ein spaetes Ergebnis wird nicht ausgeliefert.
        vault.assertUnlocked();
        redactor.assertHostObserved(hostId);
        return result;
      } catch (error) {
        throw error instanceof LostSessionError ? error : this.classifyFailure(error);
      } finally {
        controller.abort();
      }
    });
  }

  private classifyFailure(error: unknown): PluginError {
    const failure = error instanceof PluginError ? error : classifyMessage(errorText(error));
    // SSH Central ist massgeblich: meldet es einen gesperrten Vault, wird der eigene Zustand korrigiert.
    if (failure.code === 'VAULT_LOCKED' && this.ports.vault.state === 'unlocked') this.ports.vault.lock('locked');
    return failure;
  }
}

/** SSH Central kannte die Session nicht mehr; das Kommando wurde nicht gestartet und darf wiederholt werden. */
class LostSessionError extends Error {}

function classifyMessage(message: string): PluginError {
  const match = FAILURE_PATTERNS.find(([expression]) => expression.test(message));
  return match ? match[1]() : new PluginError('OPERATION_FAILED', 'The operation failed on the host.');
}

function createUnsupportedError(feature: string): PluginError {
  return new PluginError(
    'NOT_SUPPORTED',
    `${feature} requires a newer SSH Central version with the extended plugin API.`,
  );
}
