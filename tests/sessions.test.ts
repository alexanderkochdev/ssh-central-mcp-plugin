import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/config/settings';
import { cleanTerminalText, createSessionCommand, parseSessionOutput } from '../src/hosts/sessionShell';
import { FakeSshCentral, TEST_PASSWORD } from './support/fakeSshCentral';
import { PluginHarness } from './support/pluginHarness';

const harnesses: PluginHarness[] = [];

async function startHarness(
  options: { canAttachWindow?: boolean } = { canAttachWindow: true },
  ...rest: [Parameters<typeof PluginHarness.start>[1]?]
): Promise<PluginHarness> {
  const app = new FakeSshCentral({ hasExtendedApi: true, hasSessions: true, ...options });
  const harness = await PluginHarness.start(app, ...rest);
  harnesses.push(harness);
  return harness;
}

const execute = (harness: PluginHarness, command: string, input: Record<string, unknown> = {}) =>
  harness.call('ssh_exec', { hostId: 'alpha', command, ...input });

afterEach(async () => {
  vi.useRealTimers();
  for (const harness of harnesses.splice(0)) await harness.stop();
});

describe('persistent sessions', () => {
  it('keeps one shell per host and reports its directory', async () => {
    const harness = await startHarness();
    const first = await execute(harness, 'cd /srv');
    const second = await execute(harness, 'ls');

    expect(first.data.session).toEqual({ state: 'new', directory: '/srv' });
    expect(second.data.session).toEqual({ state: 'continued', directory: '/srv' });
    expect(harness.app.sessions.size).toBe(1);

    await harness.call('ssh_exec', { hostId: 'beta', command: 'ls' });
    expect(harness.app.sessions.size).toBe(2);
  });

  it('gives every client its own shell', async () => {
    const harness = await startHarness();
    await harness.app.invoke('client:create', { name: 'second' });
    const clients = harness.runtime.clients.list();
    const signal = new AbortController().signal;
    const { router } = harness.runtime.server['ports'];
    for (const client of clients) await router.call(client, 'ssh_exec', { hostId: 'alpha', command: 'ls' }, signal);
    expect(harness.app.sessions.size).toBe(2);

    await harness.app.invoke('client:revoke', { id: clients[0]?.id });
    expect(harness.app.sessions.size).toBe(1);
  });

  it('holds the connection during file operations', async () => {
    const harness = await startHarness();
    await harness.call('files_stat', { hostId: 'alpha', path: '/srv' });
    expect(harness.app.sessions.size).toBe(1);
    expect(harness.app.sessionRuns).toHaveLength(0);
  });

  it('runs commands with stdin next to the shell in its directory', async () => {
    const harness = await startHarness();
    await execute(harness, 'cd /srv');
    const result = await execute(harness, 'cat', { stdin: 'input' });
    expect(harness.app.lastExecCommand).toBe("cd -- '/srv' && cat");
    expect(result.data.session).toEqual({ state: 'none', directory: '/srv' });
  });

  it('opens a new shell after the connection was lost', async () => {
    const harness = await startHarness();
    await execute(harness, 'cd /srv');
    harness.app.closeSession('session-1');
    expect((await execute(harness, 'ls')).data.session).toEqual({ state: 'new', directory: '/root' });
  });

  it('repeats a command only if SSH Central never started it', async () => {
    const harness = await startHarness();
    await execute(harness, 'ls');
    // Das Ereignis fehlt: SSH Central kennt die Session nicht mehr, das Plugin schon.
    harness.app.sessions.clear();
    expect((await execute(harness, 'touch a')).data.session).toMatchObject({ state: 'new' });
    expect(harness.app.sessionRuns.filter((run) => run.script.includes('touch a'))).toHaveLength(1);
  });

  it('reports a command that ended the shell without repeating it', async () => {
    const harness = await startHarness();
    harness.app.runInSession = async (command) =>
      command === 'exit 3' ? { output: 'bye\r\n', error: 'Session geschlossen' } : {};
    const result = await execute(harness, 'exit 3');
    expect(result.data).toMatchObject({ success: false, output: 'bye\n', session: { state: 'ended' } });
    expect(harness.app.sessionRuns).toHaveLength(1);
    expect((await execute(harness, 'ls')).data.session).toMatchObject({ state: 'new' });
  });

  it('ends the session after a timeout so that the rest of the command cannot continue', async () => {
    const harness = await startHarness();
    harness.app.runInSession = async (command) => (command === 'sleep 99' ? { error: 'Timeout nach 1000 ms' } : {});
    expect((await execute(harness, 'sleep 99')).errorCode).toBe('TIMEOUT');
    expect(harness.app.sessions.size).toBe(0);
    expect((await execute(harness, 'ls')).data.session).toMatchObject({ state: 'new' });
  });

  it('never runs a queued command after its token was revoked', async () => {
    const harness = await startHarness();
    let finish = (): void => undefined;
    harness.app.runInSession = (command) =>
      command === 'first' ? new Promise((resolve) => (finish = () => resolve({}))) : Promise.resolve({});
    await harness.connectClient();
    const calls = [execute(harness, 'first'), execute(harness, 'second')];
    await vi.waitFor(() => expect(harness.app.sessionRuns).toHaveLength(1));
    await harness.runtime.revokeClient(harness.runtime.clients.list()[0]?.id ?? '');
    finish();
    const codes = (await Promise.all(calls)).map((call) => call.errorCode);
    expect(codes).toEqual(['AUTH_INVALID', 'AUTH_INVALID']);
    expect(harness.app.sessionRuns).toHaveLength(1);
    expect(harness.app.sessions.size).toBe(0);
  });

  it('does not run a command whose session was ended while opening', async () => {
    const harness = await startHarness();
    let answerProbe = (): void => undefined;
    harness.app.runInSession = () => new Promise((resolve) => (answerProbe = () => resolve({})));
    await harness.connectClient();
    const call = execute(harness, 'touch a');
    await vi.waitFor(() => expect(harness.app.sessions.size).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await harness.call('ssh_session_end', { hostId: 'alpha' })).data.ended).toBe(true);
    answerProbe();
    expect((await call).errorCode).toBe('CANCELLED');
    expect(harness.app.sessionRuns).toHaveLength(0);
    expect(harness.app.operations).toHaveLength(0);
  });

  it('keeps the session when a command is cancelled before it started', async () => {
    const limits = { ...DEFAULT_SETTINGS.limits, maxParallelPerHost: 1 };
    const harness = await startHarness(undefined, { limits });
    await execute(harness, 'cd /srv');
    const gateway = harness.runtime['gateway'];
    const clientId = harness.runtime.clients.list()[0]?.id ?? '';
    let release = (): void => undefined;
    const blocker = gateway['semaphore'].run(
      'alpha',
      1,
      new AbortController().signal,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const controller = new AbortController();
    const options = { command: 'ls', workingDirectory: undefined, timeoutMs: 1000, maximumBytes: 1024 };
    const call = gateway.executeCommand(clientId, 'alpha', options, controller.signal);
    setTimeout(() => controller.abort(new Error('cancelled')), 20);
    await expect(call).rejects.toThrow();
    release();
    await blocker;
    expect((await execute(harness, 'ls')).data.session).toEqual({ state: 'continued', directory: '/srv' });
  });

  it('asks for the directory again when the output was cut off', async () => {
    const harness = await startHarness();
    await execute(harness, 'cd /srv');
    let isResponsive = true;
    harness.app.runInSession = async (command) =>
      command === 'yes' ? { output: 'y', truncated: true, isCutOff: true } : isResponsive ? {} : undefined;
    expect((await execute(harness, 'yes')).data.session).toEqual({ state: 'continued', directory: '/srv' });
    isResponsive = false;
    expect((await execute(harness, 'yes')).data.session).toEqual({ state: 'ended' });
    expect(harness.app.sessions.size).toBe(0);
  });

  it('runs commands one after another', async () => {
    const harness = await startHarness();
    const order: string[] = [];
    harness.app.runInSession = async (command) => {
      order.push(`start ${command}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(`end ${command}`);
      return {};
    };
    await harness.connectClient();
    await Promise.all([execute(harness, 'one'), execute(harness, 'two')]);
    const commands = order.filter((entry) => !entry.endsWith(':'));
    expect(commands).toEqual(['start one', 'end one', 'start two', 'end two']);
  });

  it('falls back to single commands when no usable shell is available', async () => {
    const refused = await startHarness();
    refused.app.openSessionError = 'Berechtigung "terminal" wurde verweigert.';
    expect((await execute(refused, 'ls')).data).toMatchObject({ success: true, session: { state: 'none' } });

    const foreign = await startHarness();
    foreign.app.runInSession = async () => undefined;
    expect((await execute(foreign, 'ls')).data).toMatchObject({ success: true, session: { state: 'none' } });
    // Die Session bleibt offen: sie haelt weiterhin die Verbindung.
    expect(foreign.app.sessions.size).toBe(1);
  });

  it('reports connection failures instead of trying a second login', async () => {
    const harness = await startHarness();
    harness.app.openSessionError = 'connect ECONNREFUSED';
    expect((await execute(harness, 'ls')).errorCode).toBe('CONNECTION_FAILED');
    expect(harness.app.operations).toHaveLength(0);
  });

  it('closes sessions on vault lock and on request', async () => {
    const harness = await startHarness();
    await execute(harness, 'ls');
    expect((await harness.call('ssh_session_end', { hostId: 'alpha' })).data.ended).toBe(true);
    expect((await harness.call('ssh_session_end', { hostId: 'alpha' })).data.ended).toBe(false);
    await execute(harness, 'ls');
    harness.app.lock();
    expect(harness.app.sessions.size).toBe(0);
  });

  it('closes an idle session and never touches a busy one', async () => {
    const harness = await startHarness(undefined, { session: { ...DEFAULT_SETTINGS.session, idleMinutes: 5 } });
    const { sessions } = harness.runtime['gateway'];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const signal = new AbortController().signal;
    let finish = (): void => undefined;
    const busy = sessions?.use('client', 'alpha', signal, () => new Promise<void>((resolve) => (finish = resolve)));
    await vi.waitFor(() => expect(harness.app.sessions.size).toBe(1));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(harness.app.sessions.size).toBe(1);
    finish();
    await busy;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(harness.app.sessions.size).toBe(0);
  });

  it('redacts a password that is interrupted by terminal colors', async () => {
    const harness = await startHarness();
    const half = TEST_PASSWORD.length / 2;
    const colored = `${TEST_PASSWORD.slice(0, half)}\x1b[31m${TEST_PASSWORD.slice(half)}\x1b[0m\r\n`;
    harness.app.runInSession = async () => ({ output: colored });
    expect((await execute(harness, 'env')).data.output).toBe('[REDACTED]\n');
  });
});

describe('session window', () => {
  const session = { mode: 'window' as const, shouldFocusWindow: false, idleMinutes: 15 as const };

  it('stays hidden by default', async () => {
    const harness = await startHarness();
    await execute(harness, 'ls');
    expect(harness.app.windows).toHaveLength(0);
    expect(harness.app.sessionRuns[0]?.script).toContain('</dev/null');
  });

  it('shows the readable command and accepts input in the window', async () => {
    const harness = await startHarness(undefined, { session });
    await execute(harness, 'sudo id');
    await execute(harness, 'ls', { workingDirectory: '/srv' });
    expect(harness.app.windows).toEqual([{ sessionId: 'session-1', focus: false }]);
    expect(harness.app.sessionRuns.map((run) => run.label)).toEqual(['sudo id', '[/srv] ls']);
    expect(harness.app.sessionRuns[0]?.script).not.toContain('</dev/null');
  });

  it('attaches a running hidden session after the setting changed', async () => {
    const harness = await startHarness();
    await execute(harness, 'ls');
    await harness.app.invoke('settings:update', { session: { ...session, shouldFocusWindow: true } });
    await execute(harness, 'ls');
    expect(harness.app.windows).toEqual([{ sessionId: 'session-1', focus: true }]);
  });

  it('stays hidden on SSH Central versions without session windows', async () => {
    const harness = await startHarness({ canAttachWindow: false }, { session });
    expect((await execute(harness, 'ls')).data.session).toMatchObject({ state: 'new' });
    expect(harness.app.sessionRuns[0]?.script).toContain('</dev/null');
    const state = await harness.app.invoke<{ capabilities: object }>('state');
    expect(state.capabilities).toMatchObject({ sessions: true, sessionWindow: false });
  });
});

describe('stored settings', () => {
  it('keeps port and limits of settings saved before sessions existed', async () => {
    const app = new FakeSshCentral();
    const { session: _session, ...previous } = DEFAULT_SETTINGS;
    const limits = { ...previous.limits, commandTimeoutMs: 45_000 };
    app.storage.set('settings', JSON.stringify({ ...previous, isServerEnabled: false, port: 4000, limits }));
    const harness = await PluginHarness.start(app);
    harnesses.push(harness);
    expect(harness.runtime.settings.current).toEqual({
      ...DEFAULT_SETTINGS,
      isServerEnabled: false,
      port: 4000,
      limits,
    });
  });
});

describe('session shell protocol', () => {
  it('separates output and directory', () => {
    const raw = 'a\x1b[1mb\x1b[0m\r\n\x1b]7717;directory;/srv/my app\x07';
    expect(parseSessionOutput(raw)).toEqual({ output: 'ab\n', directory: '/srv/my app' });
    expect(parseSessionOutput('cut off')).toEqual({ output: 'cut off', directory: undefined });
    expect(cleanTerminalText('\x1b]0;title\x07x\x1b(By')).toBe('xy');
  });

  it('stays below the line limit of a terminal', () => {
    for (const character of ["'", 'ä', '€', '😀']) {
      const script = createSessionCommand(character.repeat(2000), { isInteractive: false });
      expect(Math.max(...script.split('\n').map((line) => Buffer.byteLength(line)))).toBeLessThan(4096);
    }
  });

  it.skipIf(process.platform === 'win32')('behaves correctly in a real shell', () => {
    const run = (commands: Array<[string, string?]>) => {
      const script = commands
        .map(([command, workingDirectory]) => createSessionCommand(command, { workingDirectory, isInteractive: false }))
        .join('\nprintf "<%s>" "$?"\n');
      const { stdout } = spawnSync('sh', ['-s'], { input: `${script}\nprintf "<%s>" "$?"\n`, encoding: 'utf8' });
      return stdout.replaceAll('\x1b]7717;directory;', '{').replaceAll('\x07', '}');
    };
    expect(run([['cd /usr; X=1'], ['pwd; echo $X'], ['pwd', '/'], ['pwd']])).toBe(
      '{/usr}<0>/usr\n1\n{/usr}<0>/\n{/usr}<0>/usr\n{/usr}<0>',
    );
    // Offene Anfuehrungszeichen und lesende Kommandos duerfen die Session nicht blockieren.
    expect(run([['cd /; echo "open'], ['cat; echo done'], ['(exit 7)']])).toMatch(/<[12]>done\n\{.*\}<0>\{.*\}<7>$/);
    const long = `"${"é'".repeat(900)}"`;
    expect(run([[`printf %s ${long} | wc -c`]])).toMatch(/^\s*2700\n/);
  });
});
