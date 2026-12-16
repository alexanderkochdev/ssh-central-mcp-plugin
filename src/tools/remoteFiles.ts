import { z } from 'zod';
import { PluginError } from '../errors';
import type { RemoteEntry } from '../hostApi';
import { normalizeRemotePath } from '../security/remotePathGuard';
import type { HostContext } from './toolDefinition';

export type RemoteFileType = 'file' | 'directory' | 'symlink' | 'other';

const FILE_TYPE_MASK = 0o170000;
const FILE_TYPES: Readonly<Record<number, RemoteFileType>> = {
  0o100000: 'file',
  0o040000: 'directory',
  0o120000: 'symlink',
};

export const remotePathSchema = z.string().min(1).max(4096).describe('Absolute remote path without "..".');
export const protocolSchema = z
  .enum(['sftp', 'ftp', 'ftps'])
  .default('sftp')
  .describe('Only "sftp" is available. SSH Central hosts have no FTP configuration.');

export function assertSupportedProtocol(protocol: z.infer<typeof protocolSchema>): void {
  if (protocol === 'sftp') return;
  throw new PluginError(
    'NOT_SUPPORTED',
    'FTP and FTPS are not available: SSH Central provides neither FTP settings nor a secure credential path. Use SFTP.',
  );
}

export function remoteFileType(entry: RemoteEntry): RemoteFileType {
  if (entry.mode === undefined) return entry.isDirectory ? 'directory' : 'other';
  return FILE_TYPES[entry.mode & FILE_TYPE_MASK] ?? 'other';
}

export function describeEntry(entry: RemoteEntry): Record<string, unknown> {
  return {
    name: entry.name,
    path: entry.path,
    type: remoteFileType(entry),
    size: entry.size,
    permissions: entry.mode === undefined ? undefined : (entry.mode & 0o7777).toString(8).padStart(4, '0'),
    modifiedAt: entry.modifiedAt === undefined ? undefined : new Date(entry.modifiedAt).toISOString(),
  };
}

export function guardPath(path: string): string {
  return normalizeRemotePath(path);
}

export function guardMutablePath(path: string): string {
  return normalizeRemotePath(path);
}

export async function pathExists(path: string, context: HostContext, signal: AbortSignal): Promise<boolean> {
  try {
    await context.gateway.stat(context.host.id, path, signal);
    return true;
  } catch (error) {
    if (error instanceof PluginError && error.code === 'PATH_NOT_FOUND') return false;
    throw error;
  }
}

/** Prueft Typ und Groesse vor dem Lesen, weil SSH Central Dateien unbegrenzt in den Speicher laedt. */
export async function statReadableFile(path: string, context: HostContext, signal: AbortSignal): Promise<number> {
  const entry = await context.gateway.stat(context.host.id, path, signal);
  if (remoteFileType(entry) !== 'file') throw new PluginError('INVALID_INPUT', 'The path is not a regular file.');
  if (entry.size === undefined) throw new PluginError('OPERATION_FAILED', 'The host did not report the file size.');
  assertFileSize(entry.size, context.settings.limits.maxFileBytes);
  return entry.size;
}

export function assertFileSize(size: number, maximumBytes: number): void {
  if (size > maximumBytes) {
    throw new PluginError('SIZE_LIMIT_EXCEEDED', `The file exceeds the limit of ${maximumBytes} bytes.`);
  }
}
