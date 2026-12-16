/** Gleitendes Zeitfenster je Schluessel. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Zaehlt `cost` Treffer und meldet, ob das Limit eingehalten wurde. */
  tryConsume(key: string, limit: number, cost = 1): boolean {
    const currentTime = this.now();
    const recent = (this.hits.get(key) ?? []).filter((time) => currentTime - time < this.windowMs);
    const isAllowed = recent.length + cost <= limit;
    if (isAllowed) recent.push(...Array.from({ length: cost }, () => currentTime));
    if (recent.length > 0) this.hits.set(key, recent);
    else this.hits.delete(key);
    return isAllowed;
  }
}

/** Begrenzt gleichzeitige Operationen je Schluessel; weitere warten abbrechbar. */
export class KeyedSemaphore {
  private readonly active = new Map<string, number>();
  private readonly waiting = new Map<string, Set<() => void>>();

  async run<Result>(
    key: string,
    limit: number,
    signal: AbortSignal,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    while ((this.active.get(key) ?? 0) >= limit) await this.waitForRelease(key, signal);
    signal.throwIfAborted();
    this.active.set(key, (this.active.get(key) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      this.release(key);
    }
  }

  private async waitForRelease(key: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const waiters = this.waiting.get(key) ?? new Set();
    this.waiting.set(key, waiters);
    await new Promise<void>((resolve) => {
      waiters.add(resolve);
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    signal.throwIfAborted();
  }

  private release(key: string): void {
    const remaining = (this.active.get(key) ?? 1) - 1;
    if (remaining > 0) this.active.set(key, remaining);
    else this.active.delete(key);
    // Alle wecken: jeder prueft das Limit selbst erneut; die Wartemenge ist durch das Client-Limit klein.
    const waiters = this.waiting.get(key);
    this.waiting.delete(key);
    waiters?.forEach((wake) => wake());
  }
}
