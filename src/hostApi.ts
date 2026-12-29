import type { CommandResult, Host, PluginApi, SftpEntry, ShellCommandResult } from '@ssh-central/plugin-sdk';

/** Feature-Erkennung fuer aeltere SSH-Central-Versionen ohne die erweiterte Host-API (SDK 2.0.0). */
export type RemoteEncoding = 'utf8' | 'base64';
export type RemoteEntry = SftpEntry;

export type ExecuteCommand = (
  hostId: string,
  command: string,
  options?: { timeoutMs?: number; stdin?: string },
) => Promise<CommandResult>;

export type RemoteFileApi = Pick<
  PluginApi['sftp'],
  'list' | 'stat' | 'mkdir' | 'rename' | 'remove' | 'readFile' | 'writeFile'
>;

/** Dauerhafte Shell-Session. `attachWindow` fehlt in SSH-Central-Versionen, die kein Fenster anhaengen koennen. */
export interface SessionApi {
  open(hostId: string): Promise<{ sessionId: string }>;
  run(
    sessionId: string,
    command: string,
    options?: { timeoutMs?: number; label?: string },
  ): Promise<ShellCommandResult>;
  close(sessionId: string): Promise<void>;
  attachWindow: ((sessionId: string, options?: { focus?: boolean }) => Promise<{ id: string }>) | undefined;
}

export interface HostCapabilities {
  executeCommand: ExecuteCommand | undefined;
  sessions: SessionApi | undefined;
  files: RemoteFileApi | undefined;
}

const FILE_FUNCTIONS = ['list', 'stat', 'mkdir', 'rename', 'remove', 'readFile', 'writeFile'] as const;

const SESSION_FUNCTIONS = ['openSession', 'run', 'closeSession'] as const;

function createSessionApi(api: PluginApi, windows: unknown): SessionApi {
  const attach = isRecord(windows) ? windows['attachSession'] : undefined;
  return {
    open: (hostId) => api.ssh.openSession(hostId),
    run: (sessionId, command, options) => api.ssh.run(sessionId, command, options),
    close: (sessionId) => api.ssh.closeSession(sessionId),
    attachWindow:
      typeof attach === 'function' ? (attach as NonNullable<SessionApi['attachWindow']>).bind(windows) : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function detectCapabilities(api: PluginApi): HostCapabilities {
  const extended = api as unknown as Record<string, unknown>;
  const ssh = extended['ssh'];
  const sftp = extended['sftp'];
  const windows = extended['windows'];
  const hasSessions = isRecord(ssh) && SESSION_FUNCTIONS.every((name) => typeof ssh[name] === 'function');
  const hasExecute = isRecord(ssh) && typeof ssh['exec'] === 'function';
  const hasFiles = isRecord(sftp) && FILE_FUNCTIONS.every((name) => typeof sftp[name] === 'function');
  return {
    executeCommand: hasExecute ? (ssh['exec'] as ExecuteCommand).bind(ssh) : undefined,
    sessions: hasSessions ? createSessionApi(api, windows) : undefined,
    files: hasFiles ? (sftp as unknown as RemoteFileApi) : undefined,
  };
}

/** `services.hosts.list()` ist in SDK 2.0.0 ein Promise; `await` vertraegt auch aeltere synchrone APIs. */
export async function listHosts(api: PluginApi): Promise<Host[]> {
  const hosts: unknown = await api.services.hosts.list();
  return Array.isArray(hosts) ? (hosts as Host[]) : [];
}
