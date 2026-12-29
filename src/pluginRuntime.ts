import type { Host, HostConnectionConfig, PluginApi } from '@ssh-central/plugin-sdk';
import { join } from 'node:path';
import type { Settings } from './config/settings';
import { SettingsStore } from './config/settingsStore';
import { toPluginError } from './errors';
import { detectCapabilities, listHosts, type HostCapabilities } from './hostApi';
import { HostGateway } from './hosts/hostGateway';
import { TransferTracker } from './hosts/transferTracker';
import { McpHttpServer } from './mcp/httpServer';
import { AuditLog, type AuditStatus } from './security/auditLog';
import { ClientRegistry } from './security/clientRegistry';
import { RateLimiter } from './security/limiters';
import { Redactor } from './security/redactor';
import { SecretRegistry } from './security/secretRegistry';
import { ToolRouter } from './tools/toolRouter';
import { VaultMonitor } from './vault/vaultMonitor';

const TAB_ID = 'mcp';
/** Verhindert, dass ein fremder Prozess den Audit-Ring-Puffer mit Fehlversuchen leert. */
const REQUEST_EVENTS_PER_MINUTE = 20;

export interface RuntimeEnvironment {
  /** Verzeichnis des geladenen Bundles: `<userData>/plugins/<name>/dist`. */
  bundleDirectory: string;
  version: string;
}

export type StartupProblem = 'storage' | 'address';

/** Setzt alle Dienste zusammen und koppelt sie an den Lebenszyklus des Plugins. */
export class PluginRuntime {
  readonly settings: SettingsStore;
  readonly clients: ClientRegistry;
  readonly audit: AuditLog;
  readonly redactor: Redactor;
  readonly server: McpHttpServer;
  readonly vault: VaultMonitor;
  readonly capabilities: HostCapabilities;
  /** Kennung fuer die UI, falls Start oder Neustart fehlschlug. */
  startupProblem: StartupProblem | undefined;

  private readonly secrets = new SecretRegistry();
  private readonly gateway: HostGateway;
  private readonly transfers: TransferTracker;
  private readonly requestEvents = new RateLimiter(60_000);
  private serverTask: Promise<void> = Promise.resolve();
  private isDisposed = false;

  constructor(
    private readonly api: PluginApi,
    private readonly environment: RuntimeEnvironment,
  ) {
    this.redactor = new Redactor(this.secrets);
    this.audit = new AuditLog(this.redactor);
    this.settings = new SettingsStore(api.storage, (message) => this.logWarning(message));
    this.clients = new ClientRegistry(api.secrets, (tokens) => this.secrets.setTokens(tokens));
    this.vault = new VaultMonitor((reason) => this.handleLock(reason));
    this.capabilities = detectCapabilities(api);
    this.transfers = new TransferTracker(api.sftp);
    this.gateway = new HostGateway({
      api,
      capabilities: this.capabilities,
      vault: this.vault,
      redactor: this.redactor,
      transfers: this.transfers,
      settings: () => this.settings.current,
      logWarning: (message) => this.logWarning(message),
    });
    const router = new ToolRouter({
      settings: this.settings,
      clients: this.clients,
      vault: this.vault,
      audit: this.audit,
      redactor: this.redactor,
      gateway: this.gateway,
      capabilities: this.capabilities,
      listHosts: () => this.listHosts(),
      logError: (message) => this.logError(message),
    });
    this.server = new McpHttpServer({
      router,
      settings: () => this.settings.current,
      authenticate: (token) => this.clients.authenticate(token),
      recordSecurityEvent: (action, code) => this.recordRequestEvent(action, code),
      logError: (message) => this.logError(message),
      version: environment.version,
    });
  }

  get bridgePath(): string {
    return join(this.environment.bundleDirectory, 'bridge.cjs');
  }

  /** Registriert Listener synchron; alles Asynchrone laeuft danach abgesichert im Hintergrund. */
  register(): void {
    this.api.hooks.resolveConnectionConfig((host, next) => this.observeConnection(host, next));
    this.api.events.on((channel, payload) => {
      if (this.isDisposed) return;
      if (channel === 'vault:event') this.vault.handleEvent(payload);
      if (channel === 'ssh:event') this.gateway.sessions?.handleEvent(payload);
      if (channel === 'sftp:event') this.transfers.handleEvent(payload);
    });
    this.api.tabs.register({ id: TAB_ID, label: 'MCP' }, async (_tabId, context) => {
      // SSH Central rendert Plugin-Tabs nur im entsperrten Arbeitsbereich (ADR 0001).
      if (!this.isDisposed) this.vault.confirmUnlocked();
      return context?.url === undefined ? { title: 'MCP' } : { title: 'MCP', url: context.url };
    });
  }

  async start(): Promise<void> {
    try {
      await this.settings.load();
      await this.clients.load();
      if (this.isDisposed) {
        this.clients.clear();
        return;
      }
    } catch (error) {
      this.startupProblem = 'storage';
      this.logError(`Startup failed: ${toPluginError(error).message}`);
      return;
    }
    await this.applyServerSettings();
  }

  /** Startet, stoppt oder verlegt den Server passend zur Konfiguration; Aufrufe laufen nacheinander. */
  applyServerSettings(): Promise<void> {
    this.serverTask = this.serverTask.then(async () => {
      const { isServerEnabled, bindAddress, port } = this.settings.current;
      if (this.isDisposed || !isServerEnabled) {
        this.server.stop();
        return;
      }
      try {
        await this.server.start(bindAddress, port);
        if (this.isDisposed) {
          this.server.stop();
          return;
        }
        this.startupProblem = undefined;
        this.logInfo(`MCP server listens on loopback port ${this.server.address?.port ?? port}.`);
        if (this.server.address?.isFallbackPort) this.recordSecurityEvent('port_occupied', 'info');
      } catch {
        this.startupProblem = 'address';
        this.logError('The MCP server could not be started on the configured address and port.');
      }
    });
    return this.serverTask;
  }

  async updateSettings(update: unknown): Promise<void> {
    const before = this.settings.current;
    const after = await this.settings.update(update);
    this.recordSecurityEvent('settings_changed', 'info');
    this.gateway.sessions?.refreshIdleTimers();
    if (hasServerChange(before, after)) await this.applyServerSettings();
  }

  async listHosts(): Promise<Host[]> {
    return listHosts(this.api);
  }

  async revokeClient(id: string): Promise<void> {
    await this.clients.revoke(id);
    this.gateway.sessions?.revokeClient(id);
  }

  recordSecurityEvent(action: string, status: AuditStatus, code?: string): void {
    this.audit.append({ kind: 'security', action, status, code });
  }

  dispose(): void {
    if (this.isDisposed) return;
    // Sperren bricht laufende Aufrufe ab und verwirft Secrets.
    this.vault.lock('locked');
    this.isDisposed = true;
    this.server.stop();
    this.clients.clear();
    this.secrets.clear();
  }

  logError(message: string): void {
    this.api.log.error(this.redactor.redactForDisplay(message));
  }

  private logInfo(message: string): void {
    this.api.log.info(this.redactor.redactForDisplay(message));
  }

  private logWarning(message: string): void {
    this.api.log.warn(this.redactor.redactForDisplay(message));
  }

  private recordRequestEvent(action: string, code: string): void {
    if (this.requestEvents.tryConsume(action, REQUEST_EVENTS_PER_MINUTE)) {
      this.recordSecurityEvent(action, 'denied', code);
    }
  }

  private handleLock(reason: string): void {
    this.gateway.sessions?.closeAll();
    this.secrets.clearHosts();
    this.recordSecurityEvent(reason === 'autoLocked' ? 'vault_auto_locked' : 'vault_locked', 'info');
  }

  /**
   * Passive Beobachtung laut ADR 0005: Das Ergebnis geht unveraendert zurueck, gemerkt werden nur
   * Abgleichswerte fuer die Redaktion.
   */
  private async observeConnection(
    host: Host,
    next: () => Promise<HostConnectionConfig>,
  ): Promise<HostConnectionConfig> {
    if (!this.isDisposed) this.vault.confirmUnlocked();
    const configuration = await next();
    try {
      if (!this.isDisposed && this.vault.state === 'unlocked') {
        this.secrets.rememberHost(host.id, configuration);
      }
    } catch {
      // Die Verbindung des Nutzers darf nie an der Redaktion scheitern; Ausgaben bleiben dann gesperrt.
      this.logError('Connection values could not be registered for redaction.');
    }
    return configuration;
  }
}

function hasServerChange(before: Readonly<Settings>, after: Readonly<Settings>): boolean {
  return (
    before.isServerEnabled !== after.isServerEnabled ||
    before.bindAddress !== after.bindAddress ||
    before.port !== after.port
  );
}
