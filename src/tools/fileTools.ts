import { z } from 'zod';
import { PluginError } from '../errors';
import { REDACTED } from '../security/secretRegistry';
import { hostIdSchema } from './generalTools';
import {
  assertFileSize,
  assertSupportedProtocol,
  describeEntry,
  guardMutablePath,
  guardPath,
  pathExists,
  protocolSchema,
  remotePathSchema,
  statReadableFile,
} from './remoteFiles';
import { registerHostTool, type RegisteredTool } from './toolDefinition';

const pathInput = { hostId: hostIdSchema, path: remotePathSchema, protocol: protocolSchema };
const encodingSchema = z.enum(['utf8', 'base64']).default('utf8');

const filesList = registerHostTool({
  name: 'files_list',
  title: 'List directory',
  description: 'Lists a remote directory over SFTP, sorted by name, with pagination.',
  inputSchema: z.strictObject({
    ...pathInput,
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(1000).default(200),
  }),
  isReadOnly: true,
  isDestructive: false,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardPath(input.path);
    return {
      summary: path,
      execute: async (signal) => {
        const entries = (await context.gateway.list(input.hostId, path, signal))
          .filter((entry) => entry.name !== '.' && entry.name !== '..')
          .sort((left, right) => (left.name < right.name ? -1 : 1));
        const page = entries.slice(input.offset, input.offset + input.limit);
        const hasMore = input.offset + page.length < entries.length;
        return { path, total: entries.length, offset: input.offset, hasMore, entries: page.map(describeEntry) };
      },
    };
  },
});

const filesStat = registerHostTool({
  name: 'files_stat',
  title: 'Get file metadata',
  description: 'Returns type, size, permissions and modification time of a remote path.',
  inputSchema: z.strictObject(pathInput),
  isReadOnly: true,
  isDestructive: false,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardPath(input.path);
    return {
      summary: path,
      execute: async (signal) => describeEntry(await context.gateway.stat(input.hostId, path, signal)),
    };
  },
});

const filesRead = registerHostTool({
  name: 'files_read',
  title: 'Read file',
  description:
    'Reads a whole remote file as UTF-8 text or base64. Detected credentials are replaced by [REDACTED]; ' +
    'binary content with detected credentials is withheld.',
  inputSchema: z.strictObject({ ...pathInput, encoding: encodingSchema }),
  isReadOnly: true,
  isDestructive: false,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardPath(input.path);
    return {
      summary: `${path} (${input.encoding})`,
      execute: async (signal) => {
        await statReadableFile(path, context, signal);
        // Immer binaer uebertragen: nur so faellt Nicht-UTF-8 auf, statt still veraendert zu werden.
        const bytes = Buffer.from(await context.gateway.readFile(input.hostId, path, 'base64', signal), 'base64');
        assertFileSize(bytes.length, context.settings.limits.maxFileBytes);
        if (input.encoding === 'base64') context.redactor.assertCleanBinary(bytes);
        const content = input.encoding === 'base64' ? bytes.toString('base64') : decodeText(bytes);
        return { path, encoding: input.encoding, size: bytes.length, content };
      },
    };
  },
});

const filesWrite = registerHostTool({
  name: 'files_write',
  title: 'Write file',
  description:
    'Creates a remote file, or replaces it when "overwrite" is true. Not atomic. ' +
    'Content that contains the [REDACTED] placeholder is rejected.',
  inputSchema: z.strictObject({
    ...pathInput,
    content: z.string(),
    encoding: encodingSchema,
    overwrite: z.boolean().default(false),
  }),
  isReadOnly: false,
  isDestructive: true,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardMutablePath(input.path);
    const bytes = encodeContent(input.content, input.encoding);
    assertFileSize(bytes.length, context.settings.limits.maxFileBytes);
    return {
      summary: `${path} (${bytes.length} bytes${input.overwrite ? ', overwrite' : ''})`,
      execute: async (signal) => {
        if (!input.overwrite && (await pathExists(path, context, signal))) {
          throw new PluginError('INVALID_INPUT', 'The file already exists; set "overwrite" to replace it.');
        }
        const content = { data: bytes.toString('base64'), encoding: 'base64' } as const;
        await context.gateway.writeFile(input.hostId, path, content, signal);
        return { path, size: bytes.length };
      },
    };
  },
});

const filesMkdir = registerHostTool({
  name: 'files_mkdir',
  title: 'Create directory',
  description: 'Creates one remote directory; the parent must exist.',
  inputSchema: z.strictObject(pathInput),
  isReadOnly: false,
  isDestructive: false,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardMutablePath(input.path);
    return {
      summary: path,
      execute: async (signal) => {
        await context.gateway.makeDirectory(input.hostId, path, signal);
        return { path };
      },
    };
  },
});

const filesRename = registerHostTool({
  name: 'files_rename',
  title: 'Rename or move',
  description: 'Renames or moves a remote path. Existing targets are never replaced.',
  inputSchema: z.strictObject({ ...pathInput, newPath: remotePathSchema }),
  isReadOnly: false,
  isDestructive: true,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardMutablePath(input.path);
    const newPath = guardMutablePath(input.newPath);
    return {
      summary: `${path} -> ${newPath}`,
      execute: async (signal) => {
        if (await pathExists(newPath, context, signal)) {
          throw new PluginError('INVALID_INPUT', 'The target path already exists.');
        }
        await context.gateway.rename(input.hostId, path, newPath, signal);
        return { path, newPath };
      },
    };
  },
});

const filesRemove = registerHostTool({
  name: 'files_remove',
  title: 'Delete',
  description: 'Deletes a remote file or an empty directory. Never recursive.',
  inputSchema: z.strictObject(pathInput),
  isReadOnly: false,
  isDestructive: true,
  prepare: (input, context) => {
    assertSupportedProtocol(input.protocol);
    const path = guardMutablePath(input.path);
    return {
      summary: path,
      execute: async (signal) => {
        await context.gateway.remove(input.hostId, path, signal);
        return { path };
      },
    };
  },
});

function decodeText(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new PluginError('INVALID_INPUT', 'The file is not valid UTF-8 text; read it with encoding "base64".');
  }
}

function encodeContent(content: string, encoding: 'utf8' | 'base64'): Buffer {
  const bytes = Buffer.from(content, encoding);
  if (encoding === 'base64' && bytes.toString('base64') !== content) {
    throw new PluginError('INVALID_INPUT', 'The content is not valid base64.');
  }
  // Schutz vor dem Zurueckschreiben redigierter Dateien: der echte Wert ginge verloren.
  if (bytes.includes(REDACTED)) {
    throw new PluginError('INVALID_INPUT', 'The content contains the [REDACTED] placeholder and would destroy data.');
  }
  return bytes;
}

export const fileTools: readonly RegisteredTool[] = [
  filesList,
  filesStat,
  filesRead,
  filesWrite,
  filesMkdir,
  filesRename,
  filesRemove,
];
