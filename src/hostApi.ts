import type { CommandResult, Host, PluginApi, SftpEntry } from '@ssh-central/plugin-sdk';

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

export interface HostCapabilities {
  executeCommand: ExecuteCommand | undefined;
  files: RemoteFileApi | undefined;
}

const FILE_FUNCTIONS = ['list', 'stat', 'mkdir', 'rename', 'remove', 'readFile', 'writeFile'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function detectCapabilities(api: PluginApi): HostCapabilities {
  const extended = api as unknown as Record<string, unknown>;
  const ssh = extended['ssh'];
  const sftp = extended['sftp'];
  const hasExecute = isRecord(ssh) && typeof ssh['exec'] === 'function';
  const hasFiles = isRecord(sftp) && FILE_FUNCTIONS.every((name) => typeof sftp[name] === 'function');
  return {
    executeCommand: hasExecute ? (ssh['exec'] as ExecuteCommand).bind(ssh) : undefined,
    files: hasFiles ? (sftp as unknown as RemoteFileApi) : undefined,
  };
}

/** `services.hosts.list()` ist in SDK 2.0.0 ein Promise; `await` vertraegt auch aeltere synchrone APIs. */
export async function listHosts(api: PluginApi): Promise<Host[]> {
  const hosts: unknown = await api.services.hosts.list();
  return Array.isArray(hosts) ? (hosts as Host[]) : [];
}
