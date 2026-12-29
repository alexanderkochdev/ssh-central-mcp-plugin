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
    'Runs a command on a host and returns exit code plus combined stdout/stderr. Commands of one client share a ' +
    'persistent shell per host and run one after another: cd, variables and functions stay in effect. ' +
    'session.directory is where the next command runs; check it before relative paths. session.state "new" means ' +
    'earlier shell state is gone. exit and set -e end the session, so wrap them in ( ). ' +
    'Detected credentials are replaced by [REDACTED].',
  inputSchema: z.strictObject({
    hostId: hostIdSchema,
    command: commandSchema,
    workingDirectory: z
      .string()
      .min(1)
      .max(4096)
      .optional()
      .describe('Absolute remote directory for this command only; the session keeps its directory.'),
    timeoutMs: z.number().int().min(1000).max(600_000).optional().describe('Capped by the configured limit.'),
    maxOutputBytes: z.number().int().min(1).optional().describe('Capped by the configured limit.'),
    stdin: z
      .string()
      .max(MAXIMUM_STDIN_LENGTH)
      .optional()
      .describe('Optional input. The command then runs outside the shell, in its directory but without its variables.'),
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
          session: result.session,
          durationMs: Math.round(performance.now() - startedAt),
        };
      },
    };
  },
});

const sshSessionEnd = registerHostTool({
  name: 'ssh_session_end',
  title: 'End SSH session',
  description:
    'Ends the persistent shell of this client on a host, including a running command. ' +
    'The next ssh_exec starts a new one with a clean state.',
  inputSchema: z.strictObject({ hostId: hostIdSchema }),
  isReadOnly: false,
  isDestructive: true,
  prepare: (input, { gateway }) => ({
    summary: '',
    execute: async () => ({ ended: gateway.endSession(input.hostId) }),
  }),
});

export const sshTools: readonly RegisteredTool[] = [sshExec, sshSessionEnd];
