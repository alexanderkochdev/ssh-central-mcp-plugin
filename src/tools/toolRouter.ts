import type { Host } from '@ssh-central/plugin-sdk';
import { z } from 'zod';
import type { SettingsStore } from '../config/settingsStore';
import { isDenial, PluginError, toPluginError } from '../errors';
import type { HostCapabilities } from '../hostApi';
import type { HostGateway } from '../hosts/hostGateway';
import type { AuditLog } from '../security/auditLog';
import type { ClientIdentity, ClientRegistry } from '../security/clientRegistry';
import type { Redactor } from '../security/redactor';
import type { VaultMonitor } from '../vault/vaultMonitor';
import { fileTools } from './fileTools';
import { generalTools } from './generalTools';
import { localFileTools } from './localFileTools';
import { sshTools } from './sshTools';
import type { PreparedCall, RegisteredTool, ToolContext, ToolResult } from './toolDefinition';

const TOOLS: ReadonlyMap<string, RegisteredTool> = new Map(
  [...generalTools, ...sshTools, ...fileTools, ...localFileTools].map((tool) => [tool.name, tool]),
);

export interface RouterPorts {
  settings: SettingsStore;
  clients: ClientRegistry;
  vault: VaultMonitor;
  audit: AuditLog;
  redactor: Redactor;
  gateway: HostGateway;
  capabilities: HostCapabilities;
  listHosts: () => Promise<Host[]>;
  logError: (message: string) => void;
}

export type ToolOutcome =
  { isSuccess: true; result: ToolResult } | { isSuccess: false; error: { code: PluginError['code']; message: string } };

interface AuditDetails {
  hostId: string | undefined;
  summary: string | undefined;
}

/** Einziger Weg zu den Tools. Jedes gueltige Token darf alle Tools auf allen Hosts nutzen. */
export class ToolRouter {
  private readonly activeCalls = new Map<string, number>();

  constructor(private readonly ports: RouterPorts) {}

  /** Stabiler Katalog fuer MCP-Clients: alle Tools werden immer angezeigt. */
  listTools(): RegisteredTool[] {
    return [...TOOLS.values()];
  }

  async call(client: ClientIdentity, name: string, input: unknown, signal: AbortSignal): Promise<ToolOutcome> {
    const { audit, redactor, vault, logError } = this.ports;
    const startedAt = performance.now();
    const details: AuditDetails = { hostId: undefined, summary: undefined };
    const record = (status: 'success' | 'error' | 'denied', code?: string): void =>
      audit.append({
        kind: 'tool',
        action: name,
        status,
        code,
        clientId: client.id,
        clientName: client.name,
        ...details,
        durationMs: Math.round(performance.now() - startedAt),
      });

    const callSignal = AbortSignal.any([signal, vault.lockSignal]);
    const currentCount = this.activeCalls.get(client.id) ?? 0;
    this.activeCalls.set(client.id, currentCount + 1);
    try {
      if (currentCount >= this.ports.settings.current.limits.maxParallelCalls) {
        throw new PluginError('RATE_LIMITED', 'Too many parallel calls for this client.');
      }
      const result = await this.run(client, name, input, callSignal, details);
      const redacted = redactor.redactValue(result);
      const isChanged = JSON.stringify(redacted) !== JSON.stringify(result);
      record('success');
      return { isSuccess: true, result: isChanged ? { ...redacted, redacted: true } : redacted };
    } catch (error) {
      const failure = toPluginError(callSignal.aborted ? (callSignal.reason ?? error) : error);
      if (!(error instanceof PluginError) && !callSignal.aborted) {
        logError(`Tool ${name} failed unexpectedly: ${error instanceof Error ? error.name : 'unknown error'}`);
      }
      record(isDenial(failure.code) ? 'denied' : 'error', failure.code);
      return {
        isSuccess: false,
        error: { code: failure.code, message: redactor.redactForDisplay(failure.message) },
      };
    } finally {
      const remaining = (this.activeCalls.get(client.id) ?? 1) - 1;
      if (remaining > 0) this.activeCalls.set(client.id, remaining);
      else this.activeCalls.delete(client.id);
    }
  }

  private async run(
    client: ClientIdentity,
    name: string,
    input: unknown,
    signal: AbortSignal,
    details: AuditDetails,
  ): Promise<ToolResult> {
    const { clients, vault } = this.ports;
    const tool = TOOLS.get(name);
    if (!tool) throw new PluginError('TOOL_DISABLED', 'This tool does not exist.');
    details.hostId = readHostId(input);
    const prepare = this.bindInput(tool, input);
    if (tool.isVaultRequired) vault.assertUnlocked();

    const { call } = await prepare(client);
    details.summary = call.summary;
    // Waehrend der Vorbereitung kann der Vault gesperrt oder das Token widerrufen werden.
    signal.throwIfAborted();
    if (tool.isVaultRequired) vault.assertUnlocked();
    if (!clients.find(client.id)) {
      throw new PluginError('AUTH_INVALID', 'The client token was revoked during the call.');
    }
    return call.execute(signal);
  }

  private bindInput(
    tool: RegisteredTool,
    input: unknown,
  ): (client: ClientIdentity) => Promise<{ call: PreparedCall; host?: Host }> {
    try {
      if (tool.kind === 'general') {
        const bound = tool.bind(input);
        return async (client) => ({ call: await bound.prepare(this.createContext(client)) });
      }
      const bound = tool.bind(input);
      return async (client) => {
        const context = this.createContext(client);
        const host = (await context.listHosts()).find((candidate) => candidate.id === bound.hostId);
        if (!host) throw new PluginError('HOST_NOT_FOUND', 'The host no longer exists in SSH Central.');
        return { host, call: await bound.prepare({ ...context, host }) };
      };
    } catch (error) {
      if (error instanceof z.ZodError) throw new PluginError('INVALID_INPUT', describeInputIssues(error));
      throw error;
    }
  }

  private createContext(client: ClientIdentity): ToolContext {
    const { capabilities, gateway, listHosts, redactor, settings, vault } = this.ports;
    return {
      client,
      settings: settings.current,
      gateway: gateway.forClient(client.id),
      redactor,
      capabilities,
      vaultState: vault.state,
      listHosts: async () => listHosts(),
    };
  }
}

function readHostId(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || !('hostId' in input)) return undefined;
  return typeof input.hostId === 'string' ? input.hostId : undefined;
}

/** Nennt Feld und Regel, aber keine Eingabewerte. */
function describeInputIssues(error: z.ZodError): string {
  const issues = error.issues.slice(0, 5).map((issue) => {
    const field = issue.path.join('.') || 'input';
    return `${field}: ${issue.code === 'custom' ? issue.message : issue.code}`;
  });
  return `Invalid input (${issues.join('; ')}).`;
}
