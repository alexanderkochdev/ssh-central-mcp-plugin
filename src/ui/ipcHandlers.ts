import type { PluginApi } from '@ssh-central/plugin-sdk';
import { z } from 'zod';
import { PluginError, toPluginError } from '../errors';
import type { PluginRuntime } from '../pluginRuntime';
import { createClientSnippets, createEndpoint } from './clientSnippets';

const clientReferenceSchema = z.strictObject({ id: z.string().min(1).max(100) });
const clientInputSchema = z.strictObject({ name: z.string() });

/** Zustand fuer die UI. Enthaelt bewusst weder Tokens noch Secret-Referenzen. */
function describeState(runtime: PluginRuntime): Record<string, unknown> {
  const { address, clientActivity } = runtime.server;
  const endpoint = address && createEndpoint(address);
  return {
    server: {
      isRunning: address !== undefined,
      endpoint,
      isFallbackPort: address?.isFallbackPort ?? false,
      problem: runtime.startupProblem,
    },
    vault: runtime.vault.state,
    capabilities: {
      sshExec: runtime.capabilities.executeCommand !== undefined,
      sftp: runtime.capabilities.files !== undefined,
      sessions: runtime.capabilities.sessions !== undefined,
      sessionWindow: runtime.capabilities.sessions?.attachWindow !== undefined,
    },
    settings: runtime.settings.current,
    clients: runtime.clients.list().map((client) => ({ ...client, lastSeenAt: clientActivity.get(client.id) })),
    snippets: endpoint === undefined ? [] : createClientSnippets(endpoint, runtime.bridgePath),
  };
}

export function registerIpcHandlers(api: PluginApi, runtime: PluginRuntime): void {
  /** SSH Central reicht Fehlermeldungen an die UI durch; deshalb nur Code und redigierten Text werfen. */
  const handle = <Input>(channel: string, schema: z.ZodType<Input>, operation: (input: Input) => unknown): void => {
    api.ipc.handle(channel, async (payload) => {
      try {
        const parsed = schema.safeParse(payload);
        if (!parsed.success) throw new PluginError('INVALID_INPUT', 'The request is invalid.');
        return await operation(parsed.data);
      } catch (error) {
        const { code, message } = toPluginError(error);
        // eslint-disable-next-line preserve-caught-error -- der Rohfehler darf den Main-Process nicht verlassen
        throw new Error(`${code}: ${runtime.redactor.redactForDisplay(message)}`);
      }
    });
  };
  const noInput = z.unknown();

  handle('state', noInput, () => describeState(runtime));
  handle('audit', noInput, () => runtime.audit.list());
  handle('settings:update', z.unknown(), async (update) => {
    await runtime.updateSettings(update);
    return describeState(runtime);
  });
  handle('client:create', clientInputSchema, async ({ name }) => {
    await runtime.clients.create(name);
    runtime.recordSecurityEvent('client_created', 'info');
  });
  handle('client:rotate', clientReferenceSchema, async ({ id }) => {
    await runtime.clients.rotate(id);
    runtime.recordSecurityEvent('token_rotated', 'info');
  });
  handle('client:revoke', clientReferenceSchema, async ({ id }) => {
    await runtime.revokeClient(id);
    runtime.recordSecurityEvent('token_revoked', 'info');
  });
  // Einziger Kanal mit einem Token: nur fuer die bewusste Kopieraktion, jede Nutzung wird auditiert.
  handle('client:revealToken', clientReferenceSchema, ({ id }) => {
    const token = runtime.clients.revealToken(id);
    runtime.recordSecurityEvent('token_copied', 'info');
    return token;
  });
}
