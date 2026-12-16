import { build } from 'esbuild';

// Die SDK-CLI buendelt nur src/index.ts; die stdio-Bridge ist ein eigenes Programm (docs/adr/0002).
await build({
  entryPoints: ['src/bridge/main.ts'],
  outfile: 'dist/bridge.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
});
process.stdout.write('Gebaut: dist/bridge.cjs\n');
