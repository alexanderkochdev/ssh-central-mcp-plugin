import { rm } from 'node:fs/promises';
import { z } from 'zod';
import { PluginError } from '../errors';
import { guardLocalSource, guardLocalTarget } from '../security/localPathGuard';
import { hostIdSchema } from './generalTools';
import {
  assertFileSize,
  guardMutablePath,
  guardPath,
  pathExists,
  remotePathSchema,
  statReadableFile,
} from './remoteFiles';
import { registerHostTool, type RegisteredTool } from './toolDefinition';

const transferInput = z.strictObject({
  hostId: hostIdSchema,
  localPath: z.string().min(1).max(4096).describe('Absolute local path.'),
  remotePath: remotePathSchema,
});

const filesUpload = registerHostTool({
  name: 'files_upload',
  title: 'Upload local file',
  description: 'Uploads a local file to a new remote path.',
  inputSchema: transferInput,
  isReadOnly: false,
  isDestructive: true,
  prepare: async (input, context) => {
    const remote = guardMutablePath(input.remotePath);
    const source = await guardLocalSource(input.localPath);
    assertFileSize(source.size, context.settings.limits.maxFileBytes);
    return {
      summary: `${source.path} -> ${remote} (${source.size} bytes)`,
      execute: async (signal) => {
        if (await pathExists(remote, context, signal)) {
          throw new PluginError('INVALID_INPUT', 'The remote target already exists.');
        }
        await context.gateway.transfer('upload', input.hostId, { local: source.path, remote }, signal);
        return { remotePath: remote, size: source.size };
      },
    };
  },
});

const filesDownload = registerHostTool({
  name: 'files_download',
  title: 'Download to local file',
  description: 'Saves a remote file to a new local path.',
  inputSchema: transferInput,
  isReadOnly: false,
  isDestructive: false,
  prepare: async (input, context) => {
    const remote = guardPath(input.remotePath);
    const target = await guardLocalTarget(input.localPath);
    return {
      summary: `${remote} -> ${target}`,
      execute: async (signal) => {
        const size = await statReadableFile(remote, context, signal);
        const local = await guardLocalTarget(input.localPath);
        try {
          await context.gateway.transfer('download', input.hostId, { local, remote }, signal);
        } catch (error) {
          // Das Ziel existierte vorher nicht; ein unvollstaendiger Rest stammt sicher von diesem Aufruf.
          await rm(local, { force: true }).catch(() => undefined);
          throw error;
        }
        return { localPath: local, size };
      },
    };
  },
});

export const localFileTools: readonly RegisteredTool[] = [filesUpload, filesDownload];
