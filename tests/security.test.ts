import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readConfiguration } from '../src/bridge/bridge';
import { PluginError } from '../src/errors';
import { commandWithWorkingDirectory, quoteShellArgument, truncateToBytes } from '../src/hosts/shell';
import { TransferTracker } from '../src/hosts/transferTracker';
import { ClientRegistry } from '../src/security/clientRegistry';
import { KeyedSemaphore, RateLimiter } from '../src/security/limiters';
import { guardLocalSource, guardLocalTarget } from '../src/security/localPathGuard';
import { Redactor } from '../src/security/redactor';
import { normalizeRemotePath } from '../src/security/remotePathGuard';
import { SecretRegistry } from '../src/security/secretRegistry';

function errorCode(operation: () => unknown): string | undefined {
  try {
    operation();
  } catch (error) {
    return error instanceof PluginError ? error.code : 'other';
  }
  return undefined;
}

describe('shell helpers', () => {
  it('quotes shell arguments and prefixes a working directory', () => {
    expect(quoteShellArgument("it's")).toBe("'it'\\''s'");
    expect(commandWithWorkingDirectory('echo hi', undefined)).toBe('echo hi');
    expect(commandWithWorkingDirectory('echo hi', "/srv/it's")).toBe("cd -- '/srv/it'\\''s' && echo hi");
  });

  it('truncates output at a byte limit without splitting multi-byte characters', () => {
    expect(truncateToBytes('hello', 10)).toEqual({ text: 'hello', isTruncated: false });
    expect(truncateToBytes('äöü', 4)).toEqual({ text: 'äö', isTruncated: true });
  });
});

describe('secret redaction', () => {
  const password = 'S3cret-Passwort!';
  const registry = new SecretRegistry();
  const redactor = new Redactor(registry);
  registry.rememberHost('host-1', {
    password,
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nkey-material-0123456789abcdef\n-----END OPENSSH PRIVATE KEY-----',
  });

  it('removes known values in plain, encoded and token forms', () => {
    const base64 = Buffer.from(password).toString('base64');
    const hexValue = Buffer.from(password).toString('hex');
    const urlEncoded = encodeURIComponent(password);
    const text = redactor.redactText(
      `plain=${password} base64=${base64} hex=${hexValue} url=${urlEncoded} token=scmcp_abcdefghijklmnopqrstuvwxyz`,
    );

    for (const secret of [password, base64, hexValue, urlEncoded, 'scmcp_abcdefghijklmnopqrstuvwxyz']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[REDACTED]');
  });

  it('removes common secret patterns and supports truncated secrets', () => {
    expect(redactor.redactText('password=hunter2')).toBe('password=[REDACTED]');
    expect(redactor.redactText('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).toContain('[REDACTED]');
    expect(redactor.redactText('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----')).toBe(
      '[REDACTED]',
    );
    expect(redactor.redactTruncated('prefix S3cre')).toBe('prefix ');
  });

  it('fails closed for unobserved hosts and binary data', () => {
    expect(errorCode(() => redactor.assertHostObserved('unknown-host'))).toBe('REDACTION_BLOCKED');
    expect(() => redactor.assertCleanBinary(Buffer.from(`x ${password} y`))).toThrowError(PluginError);
    expect(() => redactor.assertCleanBinary(Buffer.from('clean content'))).not.toThrow();
  });
});

describe('bridge configuration', () => {
  it('accepts loopback endpoints and rejects missing credentials or non-loopback URLs', () => {
    const configuration = readConfiguration({
      SSH_CENTRAL_MCP_URL: 'http://127.0.0.1:3845/mcp',
      SSH_CENTRAL_MCP_TOKEN: 'scmcp_valid-token',
    });
    expect(configuration.endpoint.hostname).toBe('127.0.0.1');
    expect(configuration.token).toBe('scmcp_valid-token');

    expect(() => readConfiguration({ SSH_CENTRAL_MCP_URL: 'http://127.0.0.1:3845/mcp' })).toThrow(
      /SSH_CENTRAL_MCP_TOKEN/,
    );
    expect(() =>
      readConfiguration({
        SSH_CENTRAL_MCP_URL: 'http://example.test:3845/mcp',
        SSH_CENTRAL_MCP_TOKEN: 'scmcp_valid-token',
      }),
    ).toThrow(/loopback/);
    expect(() =>
      readConfiguration({
        SSH_CENTRAL_MCP_URL: 'https://127.0.0.1:3845/mcp',
        SSH_CENTRAL_MCP_TOKEN: 'scmcp_valid-token',
      }),
    ).toThrow(/loopback/);
  });
});

describe('remote path guard', () => {
  it('normalizes paths and rejects traversal, backslashes and relative input', () => {
    expect(normalizeRemotePath('/srv//app/')).toBe('/srv/app');
    expect(normalizeRemotePath('/home/user/.ssh/id_rsa')).toBe('/home/user/.ssh/id_rsa');
    expect(errorCode(() => normalizeRemotePath('/srv/../etc'))).toBe('PATH_NOT_ALLOWED');
    expect(errorCode(() => normalizeRemotePath('/srv\\app'))).toBe('PATH_NOT_ALLOWED');
    expect(errorCode(() => normalizeRemotePath('srv/app'))).toBe('INVALID_INPUT');
  });
});

describe('client registry', () => {
  async function createRegistry(isWritable = true): Promise<{ registry: ClientRegistry; store: Map<string, string> }> {
    const store = new Map<string, string>();
    const registry = new ClientRegistry(
      {
        get: async (key) => store.get(key),
        set: async (key, value) => {
          if (!isWritable) throw new Error('keystore unavailable');
          store.set(key, value);
        },
      },
      () => undefined,
    );
    await registry.load();
    return { registry, store };
  }

  it('creates a default client and authenticates its token without exposing it in lists', async () => {
    const { registry } = await createRegistry();
    const clients = registry.list();
    expect(clients).toHaveLength(1);
    expect(clients[0]).toMatchObject({ name: 'default' });
    expect(clients[0]).not.toHaveProperty('maximumMode');
    const token = registry.revealToken(clients[0]?.id ?? '');
    expect(token).toMatch(/^scmcp_/);
    expect(registry.authenticate(token)).toMatchObject({ name: 'default' });
    expect(registry.authenticate('scmcp_wrong')).toBeUndefined();
    expect(JSON.stringify(clients)).not.toContain(token);
  });

  it('loads legacy profiles that still contain a maximumMode', async () => {
    const store = new Map<string, string>();
    const token = `scmcp_${'a'.repeat(43)}`;
    store.set(
      'clients',
      JSON.stringify([{ id: 'legacy', name: 'default', maximumMode: 'read-only', createdAt: '2026-01-01', token }]),
    );
    const registry = new ClientRegistry(
      {
        get: async (key) => store.get(key),
        set: async (key, value) => void store.set(key, value),
      },
      () => undefined,
    );
    await registry.load();
    expect(registry.list()[0]).toMatchObject({ id: 'legacy', name: 'default' });
    expect(registry.list()[0]).not.toHaveProperty('maximumMode');
    expect(registry.authenticate(token)).toMatchObject({ id: 'legacy' });
  });

  it('rotates and revokes tokens immediately', async () => {
    const { registry } = await createRegistry();
    const id = registry.list()[0]?.id ?? '';
    const oldToken = registry.revealToken(id);
    await registry.rotate(id);
    const newToken = registry.revealToken(id);
    expect(newToken).not.toBe(oldToken);
    expect(registry.authenticate(oldToken)).toBeUndefined();
    expect(registry.authenticate(newToken)).toBeDefined();

    await registry.revoke(id);
    expect(registry.list()).toHaveLength(0);
    expect(registry.authenticate(newToken)).toBeUndefined();
  });
});

describe('lockers and vault monitor', () => {
  it('enforces rate limits per key', () => {
    let now = 0;
    const limiter = new RateLimiter(1000, () => now);
    expect(limiter.tryConsume('client', 2)).toBe(true);
    expect(limiter.tryConsume('client', 2)).toBe(true);
    expect(limiter.tryConsume('client', 2)).toBe(false);
    now = 1500;
    expect(limiter.tryConsume('client', 2)).toBe(true);
  });

  it('limits concurrency per key and supports cancellation', async () => {
    const semaphore = new KeyedSemaphore();
    let releaseFirst = (): void => undefined;
    const first = semaphore.run(
      'host',
      1,
      new AbortController().signal,
      () => new Promise<void>((resolve) => (releaseFirst = resolve)),
    );
    const controller = new AbortController();
    const second = semaphore.run('host', 1, controller.signal, async () => 'never');
    controller.abort(new PluginError('CANCELLED', 'cancelled'));
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' });
    releaseFirst();
    await first;
  });

  it('tracks transfer completion events even before the transfer ID returns', async () => {
    const tracker = new TransferTracker({ cancel: async () => undefined });
    await expect(
      tracker.run(async () => {
        tracker.handleEvent({ transfer: { id: 'transfer-1', status: 'done' } });
        return { id: 'transfer-1' };
      }, new AbortController().signal),
    ).resolves.toBeUndefined();
  });
});

describe('local path guard', () => {
  it('accepts absolute files anywhere and checks shape, existence and overwrite protection', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ssh-central-mcp-'));
    try {
      const allowed = join(directory, 'notes.txt');
      const hidden = join(directory, '.secret');
      const key = join(directory, 'private.key');
      await writeFile(allowed, 'hello');
      await writeFile(hidden, 'hidden');
      await writeFile(key, 'key');

      await expect(guardLocalSource(allowed)).resolves.toMatchObject({ size: 5 });
      await expect(guardLocalSource(hidden)).resolves.toMatchObject({ size: 6 });
      await expect(guardLocalSource(key)).resolves.toMatchObject({ size: 3 });
      await expect(guardLocalSource(join(directory, 'missing.txt'))).rejects.toMatchObject({
        code: 'PATH_NOT_FOUND',
      });
      await expect(guardLocalSource('relative.txt')).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      const target = join(directory, 'new.txt');
      await expect(guardLocalTarget(target)).resolves.toContain('new.txt');
      await expect(guardLocalTarget(allowed)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(guardLocalTarget(join(directory, 'missing', 'new.txt'))).rejects.toMatchObject({
        code: 'PATH_NOT_FOUND',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
