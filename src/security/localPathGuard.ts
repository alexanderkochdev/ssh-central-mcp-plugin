import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { PluginError } from '../errors';

function denyPath(message: string): never {
  throw new PluginError('PATH_NOT_ALLOWED', message);
}

/** Aufgeloester Pfad oder `undefined`, wenn er nicht existiert. */
async function resolveExisting(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

function assertPlainAbsolutePath(path: string): void {
  if (!isAbsolute(path) || /\p{Cc}/u.test(path)) {
    throw new PluginError('INVALID_INPUT', 'The local path must be absolute and free of control characters.');
  }
  // UNC- und Geraetepfade wuerden Netzwerkzugriffe ausloesen; ":" hinter dem Laufwerk adressiert NTFS-Streams.
  if (/^[\\/]{2}/.test(path) || (process.platform === 'win32' && path.slice(2).includes(':'))) {
    denyPath('Network, device and stream paths are not allowed.');
  }
}

/** Prueft eine vorhandene lokale Datei fuer den Upload und liefert aufgeloesten Pfad und Groesse. */
export async function guardLocalSource(path: string): Promise<{ path: string; size: number }> {
  assertPlainAbsolutePath(path);
  const resolved = await resolveExisting(path);
  if (resolved === undefined) throw new PluginError('PATH_NOT_FOUND', 'The local file does not exist.');
  const information = await lstat(resolved);
  if (!information.isFile()) throw new PluginError('INVALID_INPUT', 'The local path is not a regular file.');
  return { path: resolved, size: information.size };
}

/** Prueft das lokale Ziel eines Downloads. Vorhandene Dateien werden nie ueberschrieben. */
export async function guardLocalTarget(path: string): Promise<string> {
  assertPlainAbsolutePath(path);
  const directory = await resolveExisting(dirname(path));
  if (directory === undefined) throw new PluginError('PATH_NOT_FOUND', 'The local target directory does not exist.');
  const resolved = join(directory, basename(path));
  const existing = await lstat(resolved).catch(() => undefined);
  if (existing !== undefined) throw new PluginError('INVALID_INPUT', 'The local target already exists.');
  return resolved;
}
