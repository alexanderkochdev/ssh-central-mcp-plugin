import { posix } from 'node:path';
import { PluginError } from '../errors';

const MAXIMUM_PATH_LENGTH = 4096;

function denyPath(message: string): never {
  throw new PluginError('PATH_NOT_ALLOWED', message);
}

/** Akzeptiert nur absolute POSIX-Pfade ohne Traversal und liefert die Normalform ohne Schraegstrich am Ende. */
export function normalizeRemotePath(path: string): string {
  if (path.length > MAXIMUM_PATH_LENGTH || /\p{Cc}/u.test(path)) {
    throw new PluginError('INVALID_INPUT', 'The remote path is too long or contains control characters.');
  }
  if (!path.startsWith('/')) throw new PluginError('INVALID_INPUT', 'The remote path must be absolute.');
  // SFTP-Server auf Windows werten den Backslash als Trenner aus.
  if (path.includes('\\')) denyPath('Backslashes are not allowed in remote paths.');
  if (path.split('/').includes('..')) denyPath('Path traversal is not allowed.');
  return `/${posix.normalize(path).split('/').filter(Boolean).join('/')}`;
}
