import { z } from 'zod';
import { hostIdSchema } from './generalTools';
import { guardPath } from './remoteFiles';
import { registerHostTool, type RegisteredTool } from './toolDefinition';

/** So kurz, dass Audit und Logs das Kommando nicht unnoetig aufblaehen. */
const MAXIMUM_COMMAND_LENGTH = 2000;
const MAXIMUM_STDIN_LENGTH = 64 * 1024;

const commandSchema = z
  .string()
  .max(MAXIMUM_COMMAND_LENGTH)
  .refine((command) => command.trim() !== '', 'must not be empty')
  .refine((command) => !/[^\P{Cc}\n\t]/u.test(command), 'must not contain control characters');

const sshExec = registerHostTool({
  name: 'ssh_exec',
  title: 'Run SSH command',
  description:
    'Runs one non-interactive command on a host and returns exit code plus combined stdout/stderr. ' +
    'Detected credentials are replaced by [REDACTED].',
  inputSchema: z.strictObject({
    hostId: hostIdSchema,
    command: commandSchema,
    workingDirectory: z.string().min(1).max(4096).optional().describe('Absolute remote directory.'),
    timeoutMs: z.number().int().min(1000).max(600_000).optional().describe('Capped by the configured limit.'),
    maxOutputBytes: z.number().int().min(1).optional().describe('Capped by the configured limit.'),
    stdin: z.string().max(MAXIMUM_STDIN_LENGTH).optional().describe('Optional input written to the command stream.'),
  }),
  isReadOnly: false,
  isDestructive: true,
  prepare: (input, context) => {
    const { gateway, redactor } = context;
    const { limits } = context.settings;
    const workingDirectory = input.workingDirectory === undefined ? undefined : guardPath(input.workingDirectory);
    const timeoutMs = Math.min(input.timeoutMs ?? limits.commandTimeoutMs, limits.commandTimeoutMs);
    const maximumBytes = Math.min(input.maxOutputBytes ?? limits.maxOutputBytes, limits.maxOutputBytes);
    return {
      summary: workingDirectory === undefined ? input.command : `[${workingDirectory}] ${input.command}`,
      execute: async (signal) => {
        const startedAt = performance.now();
        const result = await gateway.executeCommand(
          input.hostId,
          { command: input.command, workingDirectory, timeoutMs, maximumBytes, stdin: input.stdin },
          signal,
        );
        const output = result.isTruncated ? redactor.redactTruncated(result.output) : result.output;
        return {
          exitCode: result.exitCode,
          success: result.success,
          output,
          truncated: result.isTruncated,
          durationMs: Math.round(performance.now() - startedAt),
        };
      },
    };
  },
});

export const sshTools: readonly RegisteredTool[] = [sshExec];
