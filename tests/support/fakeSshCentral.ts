import type { CommandResult, Host, HostConnectionConfig, PluginApi } from '@ssh-central/plugin-sdk';
import { posix } from 'node:path';
import type { RemoteEntry } from '../../src/hostApi';

/** Klar erkennbare Testwerte; keine echten Zugangsdaten. */
export const TEST_PASSWORD = 'Test-Passwort+Ünique/42';

type Middleware = (host: Host, next: () => Promise<HostConnectionConfig>) => Promise<HostConnectionConfig>;

export function createHost(id: string, overrides: Partial<Host> = {}): Host {
  return {
    id,
    name: `Server ${id}`,
    host: `${id}.example.test`,
    port: 22,
    username: 'tester',
    authMethod: 'password',
    secrets: { passwordRef: `vault-reference-${id}` },
    tags: ['test'],
    notes: '',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

/** Bildet das beobachtete Verhalten von SSH Central nach, ohne Electron, SSH oder Dateisystem. */
export class FakeSshCentral {
  hosts: Host[] = [createHost('alpha'), createHost('beta')];
  connection: Partial<HostConnectionConfig> = { password: TEST_PASSWORD };
  isVaultUnlocked = true;
  isKeystoreAvailable = true;
  /** Andere Plugins koennen die Middleware-Kette abkuerzen, ohne `next` aufzurufen. */
  isMiddlewareBypassed = false;
  readonly logs: string[] = [];
  readonly storage = new Map<string, string>();
  readonly secrets = new Map<string, string>();
  readonly dialogs: Array<{ title: string; message: string }> = [];
  readonly operations: string[] = [];
  readonly files = new Map<string, Buffer>();
  readonly modes = new Map<string, number>();
  answerDialog: () => Promise<unknown> = async () => true;
  executeCommand: (
    command: string,
    options?: { timeoutMs?: number; stdin?: string },
  ) => Promise<Partial<CommandResult>> = async () => ({
    success: true,
    exitCode: 0,
    output: 'ok\n',
  });
  transfer: (direction: string, localPath: string, remotePath: string) => 'done' | 'error' = () => 'done';
  lastExecCommand = '';
  lastExecOptions: { timeoutMs?: number; stdin?: string } | undefined;

  readonly handlers = new Map<string, (payload: unknown) => Promise<unknown>>();
  private middlewares: Middleware[] = [];
  private listeners: Array<(channel: string, payload: unknown) => void> = [];
  private tabProvider: ((id: string, context?: { url?: string }) => Promise<unknown>) | undefined;

  constructor(private readonly options: { hasExtendedApi: boolean } = { hasExtendedApi: true }) {
    this.addDirectory('/');
    this.addDirectory('/srv');
    this.addDirectory('/srv/app');
    this.addFile('/srv/app/readme.txt', 'hello\n');
  }

  addFile(path: string, content: string | Buffer): void {
    this.files.set(path, Buffer.from(content));
    this.modes.set(path, 0o100644);
  }

  addDirectory(path: string): void {
    this.modes.set(path, 0o040755);
  }

  addSymlink(path: string): void {
    this.modes.set(path, 0o120777);
  }

  emit(channel: string, payload: unknown): void {
    for (const listener of this.listeners) listener(channel, payload);
  }

  lock(type: 'locked' | 'autoLocked' = 'locked'): void {
    this.isVaultUnlocked = false;
    this.emit('vault:event', { type });
  }

  async openTab(): Promise<unknown> {
    return this.tabProvider?.('mcp', { url: 'plugin://ssh-central-mcp-plugin/ui/index.html' });
  }

  async invoke<Result = unknown>(channel: string, payload: unknown = {}): Promise<Result> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`Kanal ${channel} fehlt.`);
    return (await handler(payload)) as Result;
  }

  /** Wie in SSH Central: erst Vault-Pruefung, dann Middleware, dann Verbindung. */
  async connect(hostId: string): Promise<void> {
    const host = this.hosts.find((candidate) => candidate.id === hostId);
    if (!host) throw new Error('Host nicht gefunden.');
    if (!this.isVaultUnlocked) throw new Error('Der Tresor ist gesperrt. Bitte zuerst entsperren.');
    if (this.isMiddlewareBypassed) return;
    const base = { host: host.host, port: host.port, username: host.username, ...this.connection };
    await this.middlewares.reduceRight<() => Promise<HostConnectionConfig>>(
      (next, middleware) => () => middleware(host, next),
      async () => base,
    )();
  }

  createApi(): PluginApi {
    const unused = async (): Promise<never> => {
      throw new Error('Nicht erwarteter API-Aufruf.');
    };
    const api = {
      meta: { id: () => 'ssh-central-mcp-plugin' },
      log: {
        info: (message: string) => void this.logs.push(message),
        warn: (message: string) => void this.logs.push(message),
        error: (message: string) => void this.logs.push(message),
      },
      hooks: { resolveConnectionConfig: (middleware: Middleware) => void this.middlewares.push(middleware) },
      events: { on: (listener: (channel: string, payload: unknown) => void) => void this.listeners.push(listener) },
      tabs: {
        register: (_tab: unknown, provider: typeof this.tabProvider) => void (this.tabProvider = provider),
        onFocus: () => undefined,
      },
      ipc: {
        handle: (channel: string, handler: (payload: unknown) => Promise<unknown>) =>
          void this.handlers.set(channel, handler),
      },
      dialog: {
        confirm: async (dialog: { title: string; message: string }) => {
          this.dialogs.push(dialog);
          return this.answerDialog();
        },
      },
      secrets: {
        get: async (key: string) => this.secrets.get(key),
        set: async (key: string, value: string) => {
          if (!this.isKeystoreAvailable) throw new Error('System-Keystore nicht verfuegbar.');
          this.secrets.set(key, value);
        },
      },
      storage: {
        get: async (key: string) => this.storage.get(key),
        set: async (key: string, value: string) => void this.storage.set(key, value),
      },
      services: {
        hosts: {
          list: async () => this.hosts,
          get: async (hostId: string) => this.hosts.find((host) => host.id === hostId),
        },
      },
      sftp: {
        upload: (hostId: string, local: string, remote: string) => this.startTransfer('upload', hostId, local, remote),
        download: (hostId: string, local: string, remote: string) =>
          this.startTransfer('download', hostId, local, remote),
        cancel: async () => undefined,
        ...(this.options.hasExtendedApi ? this.createFileApi() : {}),
      },
      terminal: { open: unused },
      ...(this.options.hasExtendedApi
        ? {
            ssh: {
              exec: async (hostId: string, command: string, options?: { timeoutMs?: number; stdin?: string }) => {
                await this.connect(hostId);
                this.operations.push(`exec ${command}`);
                this.lastExecCommand = command;
                this.lastExecOptions = options;
                return {
                  hostId,
                  success: true,
                  exitCode: 0,
                  output: '',
                  ...(await this.executeCommand(command, options)),
                };
              },
            },
          }
        : {}),
    };
    return api as unknown as PluginApi;
  }

  private async startTransfer(direction: string, hostId: string, local: string, remote: string) {
    await this.connect(hostId);
    this.operations.push(`${direction} ${remote}`);
    const id = `transfer-${this.operations.length}`;
    const status = this.transfer(direction, local, remote);
    this.emit('sftp:event', { type: 'transferProgress', transfer: { id, status } });
    return { id };
  }

  private createEntry(path: string): RemoteEntry {
    const mode = this.modes.get(path);
    if (mode === undefined) throw new Error('No such file');
    const isDirectory = (mode & 0o170000) === 0o040000;
    const size = this.files.get(path)?.length ?? 0;
    return { name: posix.basename(path), path, isDirectory, size, mode, modifiedAt: 0 };
  }

  private createFileApi() {
    const run = async <Result>(hostId: string, name: string, operation: () => Result): Promise<Result> => {
      await this.connect(hostId);
      this.operations.push(name);
      return operation();
    };
    const remove = (path: string): void => {
      this.createEntry(path);
      this.files.delete(path);
      this.modes.delete(path);
    };
    return {
      list: (hostId: string, path: string) =>
        run(hostId, `list ${path}`, () => {
          this.createEntry(path);
          return [...this.modes.keys()]
            .filter((candidate) => candidate !== '/' && posix.dirname(candidate) === path)
            .map((candidate) => this.createEntry(candidate));
        }),
      stat: (hostId: string, path: string) => run(hostId, `stat ${path}`, () => this.createEntry(path)),
      mkdir: (hostId: string, path: string) => run(hostId, `mkdir ${path}`, () => this.addDirectory(path)),
      rename: (hostId: string, from: string, to: string) =>
        run(hostId, `rename ${from}`, () => {
          this.addFile(to, this.files.get(from) ?? '');
          remove(from);
        }),
      remove: (hostId: string, path: string, _options?: { recursive?: boolean }) =>
        run(hostId, `remove ${path}`, () => remove(path)),
      readFile: (hostId: string, path: string, options?: { encoding?: 'utf8' | 'base64' }) =>
        run(hostId, `read ${path}`, () => (this.files.get(path) ?? Buffer.alloc(0)).toString(options?.encoding)),
      writeFile: (hostId: string, path: string, data: string, options?: { encoding?: 'utf8' | 'base64' }) =>
        run(hostId, `write ${path}`, () => this.addFile(path, Buffer.from(data, options?.encoding))),
    };
  }
}
