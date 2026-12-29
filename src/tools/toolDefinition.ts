import type { Host } from '@ssh-central/plugin-sdk';
import type { z } from 'zod';
import type { Settings } from '../config/settings';
import type { HostCapabilities } from '../hostApi';
import type { ClientGateway } from '../hosts/hostGateway';
import type { ClientIdentity } from '../security/clientRegistry';
import type { Redactor } from '../security/redactor';
import type { VaultState } from '../vault/vaultMonitor';

export type ToolResult = Record<string, unknown>;

/** Gepruefter, aber noch nicht ausgefuehrter Aufruf. */
export interface PreparedCall {
  /** Kurzbeschreibung fuer Audit und Log; wird dort redigiert. */
  summary: string;
  execute(signal: AbortSignal): Promise<ToolResult>;
}

export interface ToolContext {
  client: ClientIdentity;
  settings: Readonly<Settings>;
  gateway: ClientGateway;
  redactor: Redactor;
  capabilities: HostCapabilities;
  vaultState: VaultState;
  listHosts(): Promise<Host[]>;
}

export interface HostContext extends ToolContext {
  host: Host;
}

interface ToolDescription {
  name: string;
  title: string;
  description: string;
  isReadOnly: boolean;
  isDestructive: boolean;
}

interface GeneralTool<Input> extends ToolDescription {
  inputSchema: z.ZodType<Input>;
  isVaultRequired: boolean;
  prepare(input: Input, context: ToolContext): Promise<PreparedCall> | PreparedCall;
}

interface HostTool<Input extends { hostId: string }> extends ToolDescription {
  inputSchema: z.ZodType<Input>;
  prepare(input: Input, context: HostContext): Promise<PreparedCall> | PreparedCall;
}

/**
 * Einheitliche Form fuer die Registrierung. `bind` prueft die Eingabe gegen das Schema und liefert den
 * typisierten Aufruf, sodass der Router keine Eingabetypen kennen muss.
 */
export type RegisteredTool = ToolDescription & { inputSchema: z.ZodType; isVaultRequired: boolean } & (
    | { kind: 'general'; bind(input: unknown): { prepare(context: ToolContext): Promise<PreparedCall> } }
    | { kind: 'host'; bind(input: unknown): { hostId: string; prepare(context: HostContext): Promise<PreparedCall> } }
  );

export function registerGeneralTool<Input>(tool: GeneralTool<Input>): RegisteredTool {
  return {
    ...tool,
    kind: 'general',
    bind: (input) => {
      const parsed = tool.inputSchema.parse(input);
      return { prepare: async (context) => tool.prepare(parsed, context) };
    },
  };
}

export function registerHostTool<Input extends { hostId: string }>(tool: HostTool<Input>): RegisteredTool {
  return {
    ...tool,
    kind: 'host',
    isVaultRequired: true,
    bind: (input) => {
      const parsed = tool.inputSchema.parse(input);
      return { hostId: parsed.hostId, prepare: async (context) => tool.prepare(parsed, context) };
    },
  };
}
