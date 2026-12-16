import { describe, expect, it, vi } from 'vitest';
import plugin from '../src/index';
import { DEFAULT_SETTINGS } from '../src/config/settings';
import { FakeSshCentral } from './support/fakeSshCentral';

interface State {
  server: { isRunning: boolean; endpoint?: string };
}

describe('plugin entry', () => {
  it('registers, starts the loopback server and disposes cleanly', async () => {
    const app = new FakeSshCentral();
    app.storage.set(
      'settings',
      JSON.stringify({ ...DEFAULT_SETTINGS, port: 21_000 + Math.floor(Math.random() * 30_000) }),
    );
    const api = app.createApi();
    plugin.register(api);

    await vi.waitFor(async () => {
      const state = await app.invoke<State>('state');
      if (!state.server.isRunning) throw new Error('Server not started yet.');
    });

    const running = await app.invoke<State>('state');
    expect(running.server.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

    plugin.dispose?.(api);
    const stopped = await app.invoke<State>('state');
    expect(stopped.server.isRunning).toBe(false);
  });
});
