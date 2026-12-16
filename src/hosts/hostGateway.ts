import type { PluginApi } from '@ssh-central/plugin-sdk';
import type { Limits } from '../config/settings';
import { errorText, PluginError } from '../errors';
import type { HostCapabilities, RemoteEncoding, RemoteEntry, RemoteFileApi } from '../hostApi';
import { KeyedSemaphore } from '../security/limiters';
import type { Redactor } from '../security/redactor';
import type { VaultMonitor } from '../vault/vaultMonitor';
import { withDeadline } from './deadline';
import { commandWithWorkingDirectory, truncateToBytes } from './shell';
import type { TransferTracker } from './transferTracker';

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
}

export interface GatewayPorts {
  api: PluginApi;
  capabilities: HostCapabilities;
  vault: VaultMonitor;
  redactor: Redactor;
  transfers: TransferTracker;
  limits: () => Limits;
}

/** Einziger Zugang zu Hosts. Verbindungen, Credentials und Host-Key-Pruefung bleiben in SSH Central. */
export class HostGateway {
  private readonly semaphore = new KeyedSemaphore();

  constructor(private readonly ports: GatewayPorts) {}

  async executeCommand(
    hostId: string,
    options: {
      command: string;
      workingDirectory: string | undefined;
      timeoutMs: number;
      maximumBytes: number;
      stdin?: string;
    },
    signal: AbortSignal,
  ): Promise<CommandExecution> {
    const { executeCommand } = this.ports.capabilities;
    if (!executeCommand) throw createUnsupportedError('SSH command execution');
    const { command, workingDirectory, timeoutMs, maximumBytes, stdin } = options;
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
      };
    });
  }

  list(hostId: string, path: string, signal: AbortSignal): Promise<RemoteEntry[]> {
    return this.runFileOperation(hostId, signal, (files) => files.list(hostId, path));
  }

  stat(hostId: string, path: string, signal: AbortSignal): Promise<RemoteEntry> {
    return this.runFileOperation(hostId, signal, (files) => files.stat(hostId, path));
  }

  readFile(hostId: string, path: string, encoding: RemoteEncoding, signal: AbortSignal): Promise<string> {
    return this.runFileOperation(hostId, signal, (files) => files.readFile(hostId, path, { encoding }));
  }

  writeFile(
    hostId: string,
    path: string,
    content: { data: string; encoding: RemoteEncoding },
    signal: AbortSignal,
  ): Promise<void> {
    return this.runFileOperation(hostId, signal, (files) =>
      files.writeFile(hostId, path, content.data, { encoding: content.encoding }),
    );
  }

  makeDirectory(hostId: string, path: string, signal: AbortSignal): Promise<void> {
    return this.runFileOperation(hostId, signal, (files) => files.mkdir(hostId, path));
  }

  rename(hostId: string, oldPath: string, newPath: string, signal: AbortSignal): Promise<void> {
    return this.runFileOperation(hostId, signal, (files) => files.rename(hostId, oldPath, newPath));
  }

  remove(hostId: string, path: string, signal: AbortSignal): Promise<void> {
    return this.runFileOperation(hostId, signal, (files) => files.remove(hostId, path, { recursive: false }));
  }

  transfer(
    direction: 'upload' | 'download',
    hostId: string,
    paths: { local: string; remote: string },
    signal: AbortSignal,
  ): Promise<void> {
    const { api, transfers } = this.ports;
    return this.runFileOperation(hostId, signal, (_files, operationSignal) =>
      transfers.run(() => api.sftp[direction](hostId, paths.local, paths.remote), operationSignal),
    );
  }

  private async runFileOperation<Result>(
    hostId: string,
    signal: AbortSignal,
    operation: (files: RemoteFileApi, signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const { files } = this.ports.capabilities;
    if (!files) throw createUnsupportedError('Remote file access');
    return this.runOnHost(hostId, this.ports.limits().fileTimeoutMs, signal, (operationSignal) =>
      operation(files, operationSignal),
    );
  }

  private async runOnHost<Result>(
    hostId: string,
    timeoutMs: number,
    signal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const { vault, redactor, limits } = this.ports;
    return this.semaphore.run(hostId, limits().maxParallelPerHost, signal, async () => {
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
        throw this.classifyFailure(error);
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
