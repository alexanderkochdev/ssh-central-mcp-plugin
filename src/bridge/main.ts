import { createInterface } from 'node:readline';
import { readConfiguration, StdioBridge } from './bridge';

function main(): void {
  try {
    const bridge = new StdioBridge(readConfiguration(process.env), {
      send: (message) => process.stdout.write(`${message}\n`),
    });
    // Beendet der Client die Pipe, darf ein Schreibfehler keinen Stacktrace ausgeben.
    process.stdout.on('error', () => process.exit(0));
    createInterface({ input: process.stdin, crlfDelay: Infinity })
      .on('line', (line) => bridge.forward(line))
      .on('close', () => void bridge.close());
  } catch (error) {
    process.stderr.write(`ssh-central-mcp-bridge: ${error instanceof Error ? error.message : 'start failed'}\n`);
    process.exitCode = 1;
  }
}

main();
