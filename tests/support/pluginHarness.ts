import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { SettingsUpdate } from '../../src/config/settings';
import { DEFAULT_SETTINGS } from '../../src/config/settings';
import { PluginRuntime } from '../../src/pluginRuntime';
import { registerIpcHandlers } from '../../src/ui/ipcHandlers';
import { FakeSshCentral } from './fakeSshCentral';

export interface PluginState {
  server: { isRunning: boolean; endpoint?: string; isFallbackPort: boolean; problem?: string };
  vault: string;
  clients: Array<{ id: string; name: string }>;
}

export interface ToolResponse {
  isError: boolean;
  data: Record<string, unknown>;
  errorCode: string | undefined;
}

interface AuditRow {
  kind: string;
  action: string;
  status: string;
  code?: string;
  summary?: string;
  hostId?: string;
  clientName?: string;
  durationMs?: number;
}

/** Hoher Zufallsport, damit parallele Testdateien und eine laufende Installation sich nicht stoeren. */
function choosePort(): number {
  return 20_000 + Math.floor(Math.random() * 40_000);
}

/** Startet das Plugin gegen die nachgebildete API und spricht es ueber einen echten MCP-Client an. */
export class PluginHarness {
  private connectedClients: Client[] = [];

  private constructor(
    readonly app: FakeSshCentral,
    readonly runtime: PluginRuntime,
  ) {}

  static async start(app = new FakeSshCentral(), update: SettingsUpdate = {}): Promise<PluginHarness> {
    if (!app.storage.has('settings')) {
      app.storage.set('settings', JSON.stringify({ ...DEFAULT_SETTINGS, port: choosePort(), ...update }));
    }
    const api = app.createApi();
    const runtime = new PluginRuntime(api, { bundleDirectory: '/data/plugins/mcp/dist', version: '0.0.0-test' });
    runtime.register();
    registerIpcHandlers(api, runtime);
    await runtime.start();
    await app.openTab();
    return new PluginHarness(app, runtime);
  }

  state(): Promise<PluginState> {
    return this.app.invoke<PluginState>('state');
  }

  audit(): Promise<AuditRow[]> {
    return this.app.invoke<AuditRow[]>('audit');
  }

  async token(): Promise<string> {
    const { clients } = await this.state();
    return this.app.invoke<string>('client:revealToken', { id: clients[0]?.id });
  }

  async endpoint(): Promise<URL> {
    return new URL((await this.state()).server.endpoint ?? '');
  }

  async connectClient(): Promise<Client> {
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const headers = { Authorization: `Bearer ${await this.token()}` };
    // Das MCP-SDK deklariert `sessionId` abweichend optional; zur Laufzeit ist der Transport kompatibel.
    await client.connect(new StreamableHTTPClientTransport(await this.endpoint(), { requestInit: { headers } }));
    this.connectedClients.push(client);
    return client;
  }

  async call(name: string, input: Record<string, unknown> = {}): Promise<ToolResponse> {
    const client = this.connectedClients[0] ?? (await this.connectClient());
    const response = await client.callTool({ name, arguments: input });
    const data = response.structuredContent as Record<string, unknown>;
    return { isError: response.isError === true, data, errorCode: (data['error'] as { code?: string })?.code };
  }

  async stop(): Promise<void> {
    await Promise.all(this.connectedClients.map((client) => client.close()));
    this.connectedClients = [];
    this.runtime.dispose();
  }
}
