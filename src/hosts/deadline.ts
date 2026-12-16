import { PluginError } from '../errors';

/**
 * Beendet das Warten nach Ablauf der Zeit oder bei Abbruch. Die Plugin-API kennt keinen Abbruch;
 * die Operation kann auf dem Host weiterlaufen, ihr Ergebnis wird aber verworfen.
 */
export async function withDeadline<Result>(
  operation: Promise<Result>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<Result> {
  let timer: NodeJS.Timeout | undefined;
  let abort = (): void => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new PluginError('TIMEOUT', 'The operation timed out and may still be running on the host.')),
      timeoutMs,
    );
    abort = () => reject(signal.reason as Error);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([operation, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    // Nach dem Rennen darf ein spaeter Fehler nicht als unbehandelte Ablehnung in SSH Central landen.
    operation.catch(() => undefined);
  }
}
