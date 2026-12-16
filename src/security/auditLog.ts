import type { Redactor } from './redactor';

const CAPACITY = 500;
const MAXIMUM_TEXT_LENGTH = 300;

export type AuditStatus = 'success' | 'error' | 'denied' | 'info';

export interface AuditEntry {
  id: number;
  time: string;
  kind: 'tool' | 'security';
  /** Tool-Name oder Sicherheitsereignis. */
  action: string;
  status: AuditStatus;
  clientId?: string | undefined;
  clientName?: string | undefined;
  hostId?: string | undefined;
  code?: string | undefined;
  summary?: string | undefined;
  durationMs?: number | undefined;
}

/** Ring-Puffer im Speicher. Freitext wird beim Schreiben redigiert, nicht erst bei der Anzeige. */
export class AuditLog {
  private entries: AuditEntry[] = [];
  private nextId = 1;

  constructor(private readonly redactor: Redactor) {}

  append(entry: Omit<AuditEntry, 'id' | 'time'>): void {
    this.entries.push({
      ...entry,
      id: this.nextId,
      time: new Date().toISOString(),
      action: this.clean(entry.action),
      hostId: entry.hostId === undefined ? undefined : this.clean(entry.hostId),
      summary: entry.summary === undefined ? undefined : this.clean(entry.summary),
    });
    this.nextId += 1;
    if (this.entries.length > CAPACITY) this.entries.shift();
  }

  /** Neueste Eintraege zuerst. */
  list(): AuditEntry[] {
    return this.entries.toReversed();
  }

  private clean(text: string): string {
    // Erst redigieren, dann kuerzen: sonst koennte ein angeschnittenes Secret unerkannt bleiben.
    const redacted = this.redactor.redactForDisplay(text);
    return redacted.length > MAXIMUM_TEXT_LENGTH ? `${redacted.slice(0, MAXIMUM_TEXT_LENGTH)}...` : redacted;
  }
}
