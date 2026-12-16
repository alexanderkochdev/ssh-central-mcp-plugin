import { PluginError } from '../errors';

interface ActiveCall {
  clientId: string;
  requestId: string | number;
  controller: AbortController;
}

/**
 * Verbindet `notifications/cancelled` mit laufenden Aufrufen. Der HTTP-Transport ist zustandslos, die
 * Meldung kommt deshalb in einem eigenen Request an.
 */
export class CallRegistry {
  private readonly calls = new Set<ActiveCall>();

  /** Liefert ein Signal fuer den Aufruf, das zusaetzlich auf eine Abbruchmeldung reagiert. */
  track(clientId: string, requestId: string | number, signal: AbortSignal, finished: AbortSignal): AbortSignal {
    const call: ActiveCall = { clientId, requestId, controller: new AbortController() };
    this.calls.add(call);
    finished.addEventListener('abort', () => this.calls.delete(call), { once: true });
    return AbortSignal.any([signal, call.controller.signal]);
  }

  handleMessage(clientId: string, message: unknown): void {
    if (typeof message !== 'object' || message === null || !('method' in message) || !('params' in message)) return;
    const { method, params } = message;
    if (method !== 'notifications/cancelled' || typeof params !== 'object' || params === null) return;
    const requestId = 'requestId' in params ? params.requestId : undefined;
    const matches = [...this.calls].filter((call) => call.clientId === clientId && call.requestId === requestId);
    // Mehrere Instanzen mit demselben Token koennen gleiche IDs nutzen; dann wird nichts Fremdes abgebrochen.
    if (matches.length === 1) {
      matches[0]?.controller.abort(new PluginError('CANCELLED', 'The call was cancelled by the client.'));
    }
  }
}
