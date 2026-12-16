import { PluginError } from '../errors';

type CancelTransfer = {
  cancel(id: string): Promise<void>;
};

type TransferOutcome = 'done' | 'error' | 'canceled';

const EARLY_OUTCOME_LIMIT = 100;

function readOutcome(payload: unknown): { id: string; outcome: TransferOutcome } | undefined {
  if (typeof payload !== 'object' || payload === null || !('transfer' in payload)) return undefined;
  const { transfer } = payload;
  if (typeof transfer !== 'object' || transfer === null || !('id' in transfer) || !('status' in transfer)) {
    return undefined;
  }
  const { id, status } = transfer;
  const isFinal = status === 'done' || status === 'error' || status === 'canceled';
  return typeof id === 'string' && isFinal ? { id, outcome: status } : undefined;
}

/** Ordnet `sftp:event`-Meldungen den vom Plugin gestarteten Uebertragungen zu. */
export class TransferTracker {
  private readonly waiting = new Map<string, (outcome: TransferOutcome) => void>();
  /** Kleine Dateien koennen fertig sein, bevor die ID beim Plugin ankommt. */
  private readonly earlyOutcomes = new Map<string, TransferOutcome>();
  private startingCount = 0;

  constructor(private readonly sftp: CancelTransfer) {}

  handleEvent(payload: unknown): void {
    const event = readOutcome(payload);
    if (!event) return;
    const resolve = this.waiting.get(event.id);
    if (resolve) resolve(event.outcome);
    else if (this.startingCount > 0 && this.earlyOutcomes.size < EARLY_OUTCOME_LIMIT) {
      this.earlyOutcomes.set(event.id, event.outcome);
    }
  }

  async run(start: () => Promise<{ id: string }>, signal: AbortSignal): Promise<void> {
    this.startingCount += 1;
    let id: string;
    try {
      ({ id } = await start());
    } catch (error) {
      this.finishStart();
      throw error;
    }
    const early = this.earlyOutcomes.get(id);
    this.finishStart();
    const outcome = early ?? (await this.waitForOutcome(id, signal));
    if (outcome !== 'done') throw new PluginError('OPERATION_FAILED', 'The transfer did not complete.');
  }

  private finishStart(): void {
    this.startingCount -= 1;
    if (this.startingCount === 0) this.earlyOutcomes.clear();
  }

  private async waitForOutcome(id: string, signal: AbortSignal): Promise<TransferOutcome> {
    const cancel = (): void => {
      this.sftp.cancel(id).catch(() => undefined);
      this.waiting.get(id)?.('canceled');
    };
    try {
      return await new Promise<TransferOutcome>((resolve) => {
        this.waiting.set(id, resolve);
        if (signal.aborted) cancel();
        else signal.addEventListener('abort', cancel, { once: true });
      });
    } finally {
      this.waiting.delete(id);
      signal.removeEventListener('abort', cancel);
    }
  }
}
