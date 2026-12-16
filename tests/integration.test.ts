import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TEST_PASSWORD } from './support/fakeSshCentral';
import { PluginHarness } from './support/pluginHarness';

const harnesses: PluginHarness[] = [];

async function startHarness(...args: Parameters<typeof PluginHarness.start>): Promise<PluginHarness> {
  const harness = await PluginHarness.start(...args);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.stop();
});

describe('MCP server integration', () => {
  it('starts on loopback and exposes endpoint and client tokens only through the UI IPC', async () => {
    const harness = await startHarness();
    const state = await harness.state();

    expect(state.server.isRunning).toBe(true);
    expect(state.server.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(state.vault).toBe('unlocked');
    expect(state.clients).toHaveLength(1);
    expect(state.clients[0]).toMatchObject({ name: 'default' });
    expect(state.clients[0]).not.toHaveProperty('maximumMode');

    const token = await harness.token();
    expect(token).toMatch(/^scmcp_[A-Za-z0-9_-]{20,}$/);
    expect(JSON.stringify(state)).not.toContain(token);
  });

  it('rejects requests without a valid bearer token', async () => {
    const harness = await startHarness();
    const response = await fetch((await harness.endpoint()).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer invalid-token' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'unauthorized', version: '1.0.0' },
        },
      }),
    });

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error: { data: { code: string } } };
    expect(payload.error.data.code).toBe('AUTH_INVALID');
  });

  it('exposes all tools and all hosts to a valid token without further policy', async () => {
    const harness = await startHarness();
    const client = await harness.connectClient();
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(tools).toEqual(
      expect.arrayContaining([
        'server_status',
        'hosts_list',
        'hosts_get',
        'ssh_exec',
        'files_list',
        'files_stat',
        'files_read',
        'files_write',
        'files_mkdir',
        'files_rename',
        'files_remove',
        'files_upload',
        'files_download',
      ]),
    );

    const listed = await harness.call('hosts_list');
    expect(listed.isError).toBe(false);
    expect(listed.data.count).toBe(2);
    const hosts = listed.data.hosts as Array<Record<string, unknown>>;
    expect(hosts.map((host) => host.id)).toEqual(['alpha', 'beta']);
    expect(JSON.stringify(listed.data)).not.toContain('vault-reference');
    expect(hosts[0]).not.toHaveProperty('mode');

    const host = await harness.call('hosts_get', { hostId: 'beta' });
    expect(host.isError).toBe(false);
    expect(host.data).toMatchObject({ id: 'beta', name: 'Server beta' });
  });

  it('executes an SSH command through the native SDK API and redacts the observed password', async () => {
    const harness = await startHarness();
    harness.app.executeCommand = async () => ({
      success: true,
      exitCode: 0,
      output: `hello ${TEST_PASSWORD}!\n`,
    });

    const result = await harness.call('ssh_exec', { hostId: 'alpha', command: 'echo hello' });

    expect(result.isError).toBe(false);
    expect(result.data.exitCode).toBe(0);
    expect(result.data.success).toBe(true);
    expect(result.data.output).toBe('hello [REDACTED]!\n');
    expect(result.data.truncated).toBe(false);
    expect(JSON.stringify(result.data)).not.toContain(TEST_PASSWORD);
    expect(harness.app.dialogs).toHaveLength(0);
  });

  it('supports working directory, stdin and upstream truncation in ssh_exec', async () => {
    const harness = await startHarness();
    harness.app.executeCommand = async () => ({
      success: true,
      exitCode: 0,
      output: 'partial output',
      truncated: true,
    });

    const result = await harness.call('ssh_exec', {
      hostId: 'alpha',
      command: 'cat',
      workingDirectory: '/srv/app',
      stdin: 'input',
      maxOutputBytes: 5,
    });

    expect(result.isError).toBe(false);
    expect(result.data.output).toBe('parti');
    expect(result.data.truncated).toBe(true);
    expect(harness.app.lastExecCommand).toBe("cd -- '/srv/app' && cat");
    expect(harness.app.lastExecOptions?.stdin).toBe('input');
  });

  it('runs commands without command policy or approval dialogs', async () => {
    const harness = await startHarness();

    const result = await harness.call('ssh_exec', { hostId: 'alpha', command: 'rm -rf /' });

    expect(result.isError).toBe(false);
    expect(harness.app.lastExecCommand).toBe('rm -rf /');
    expect(harness.app.dialogs).toHaveLength(0);
  });

  it('reads, writes, creates, renames and deletes remote files without extra switches', async () => {
    const harness = await startHarness();

    const read = await harness.call('files_read', { hostId: 'alpha', path: '/srv/app/readme.txt' });
    expect(read.isError).toBe(false);
    expect(read.data.content).toBe('hello\n');

    const written = await harness.call('files_write', {
      hostId: 'alpha',
      path: '/srv/app/new.txt',
      content: 'created',
    });
    expect(written.isError).toBe(false);
    expect(written.data).toMatchObject({ path: '/srv/app/new.txt', size: 7 });

    const overwriteRefused = await harness.call('files_write', {
      hostId: 'alpha',
      path: '/srv/app/new.txt',
      content: 'replaced',
    });
    expect(overwriteRefused.errorCode).toBe('INVALID_INPUT');

    const overwritten = await harness.call('files_write', {
      hostId: 'alpha',
      path: '/srv/app/new.txt',
      content: 'replaced',
      overwrite: true,
    });
    expect(overwritten.isError).toBe(false);

    const made = await harness.call('files_mkdir', { hostId: 'alpha', path: '/srv/app/sub' });
    expect(made.isError).toBe(false);

    const renamed = await harness.call('files_rename', {
      hostId: 'alpha',
      path: '/srv/app/new.txt',
      newPath: '/srv/app/renamed.txt',
    });
    expect(renamed.isError).toBe(false);

    const listed = await harness.call('files_list', { hostId: 'alpha', path: '/srv/app' });
    expect(listed.isError).toBe(false);
    const names = (listed.data.entries as Array<{ name: string }>).map((entry) => entry.name);
    expect(names).toEqual(['readme.txt', 'renamed.txt', 'sub']);

    const removed = await harness.call('files_remove', { hostId: 'alpha', path: '/srv/app/renamed.txt' });
    expect(removed.isError).toBe(false);
    expect(harness.app.files.has('/srv/app/renamed.txt')).toBe(false);
    expect(harness.app.dialogs).toHaveLength(0);
  });

  it('allows local file uploads and downloads without local root restrictions', async () => {
    const harness = await startHarness();
    const directory = await mkdtemp(join(tmpdir(), 'ssh-central-mcp-'));
    try {
      const source = join(directory, '.hidden-source');
      await writeFile(source, 'payload');

      const uploaded = await harness.call('files_upload', {
        hostId: 'alpha',
        localPath: source,
        remotePath: '/srv/app/uploaded.txt',
      });
      expect(uploaded.isError).toBe(false);
      expect(uploaded.data).toMatchObject({ remotePath: '/srv/app/uploaded.txt', size: 7 });

      const target = join(directory, 'downloaded.txt');
      const downloaded = await harness.call('files_download', {
        hostId: 'alpha',
        localPath: target,
        remotePath: '/srv/app/readme.txt',
      });
      expect(downloaded.isError).toBe(false);
      expect(downloaded.data).toMatchObject({ size: 6 });
      expect(String(downloaded.data.localPath)).toContain('downloaded.txt');
      expect(harness.app.dialogs).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects host operations while the vault is locked', async () => {
    const harness = await startHarness();
    await harness.connectClient();
    harness.app.lock();

    const result = await harness.call('hosts_list');
    expect(result.isError).toBe(true);
    expect(result.errorCode).toBe('VAULT_LOCKED');
  });

  it('invalidates the previous token when rotating it', async () => {
    const harness = await startHarness();
    const before = await harness.state();
    const clientId = before.clients[0]?.id;
    expect(clientId).toBeDefined();
    const oldToken = await harness.token();

    await harness.app.invoke('client:rotate', { id: clientId });
    const newToken = await harness.token();
    expect(newToken).not.toBe(oldToken);

    const response = await fetch((await harness.endpoint()).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${oldToken}` },
      body: '{}',
    });
    expect(response.status).toBe(401);
  });

  it('reports missing extended host capabilities on older SSH Central versions', async () => {
    const oldApp = new (await import('./support/fakeSshCentral')).FakeSshCentral({ hasExtendedApi: false });
    const harness = await startHarness(oldApp);
    await harness.connectClient();

    const status = await harness.call('server_status');
    expect(status.data.capabilities).toMatchObject({ sshExec: false, sftp: false });

    const exec = await harness.call('ssh_exec', { hostId: 'alpha', command: 'echo hello' });
    expect(exec.errorCode).toBe('NOT_SUPPORTED');
  });
});
