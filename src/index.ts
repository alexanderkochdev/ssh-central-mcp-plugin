import { definePlugin } from '@ssh-central/plugin-sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginRuntime } from './pluginRuntime';
import { registerIpcHandlers } from './ui/ipcHandlers';

// Das Modul bleibt im require-Cache von SSH Central und wird nach `dispose` erneut registriert.
let runtime: PluginRuntime | undefined;

function readVersion(): string {
  const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
  return manifest.version;
}

/** Einstiegspunkt: `register` startet alle Dienste, `dispose` beendet sie vollstaendig. */
export default definePlugin({
  register(api) {
    runtime?.dispose();
    const current = new PluginRuntime(api, { bundleDirectory: __dirname, version: readVersion() });
    runtime = current;
    current.register();
    registerIpcHandlers(api, current);
    current.start().catch(() => current.logError('The plugin could not be started.'));
  },
  dispose() {
    runtime?.dispose();
    runtime = undefined;
  },
});
