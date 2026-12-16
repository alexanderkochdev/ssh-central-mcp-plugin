import { PluginError } from '../errors';
import { REDACTED, type SecretRegistry } from './secretRegistry';

interface SecretPattern {
  expression: RegExp;
  replacement: string;
}

/** Schluesselwoerter, deren zugewiesener Wert als Secret gilt. */
const SECRET_NAMES =
  'password|passwd|passwort|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?';

const SECRET_PATTERNS: readonly SecretPattern[] = [
  // Auch unvollstaendige Bloecke (abgeschnittene Ausgabe) bis zum Textende entfernen.
  {
    expression:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
    replacement: REDACTED,
  },
  { expression: /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)[^\r\n"']+/gi, replacement: `$1${REDACTED}` },
  { expression: /\b(bearer)\s+[A-Za-z0-9+/_=.~-]{12,}/gi, replacement: `$1 ${REDACTED}` },
  { expression: /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{0,256}:)[^\s@/]{1,512}@/gi, replacement: `$1${REDACTED}@` },
  {
    expression: new RegExp(
      `((?:${SECRET_NAMES})[A-Za-z0-9_-]{0,40}["']?\\s{0,8}(?:=>|[:=])\\s{0,8})("[^"\\r\\n]+"|'[^'\\r\\n]+'|[^\\s"',;&]+)`,
      'gi',
    ),
    replacement: `$1${REDACTED}`,
  },
  {
    expression:
      /\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abeoprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{30,}|scmcp_[A-Za-z0-9_-]{20,})/g,
    replacement: REDACTED,
  },
  { expression: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, replacement: REDACTED },
  { expression: /\$(?:1|2[abxy]?|5|6|7|y|gy|argon2(?:id|i|d))\$[A-Za-z0-9./$=,+-]{16,}/g, replacement: REDACTED },
];

/** Zentrale Redaktionsschicht. Jede Ausgabe zu MCP-Client, Audit, Log, Dialog und UI laeuft hier durch. */
export class Redactor {
  constructor(private readonly registry: SecretRegistry) {}

  /** Ersetzt bekannte Werte und Muster. Verwirft den Text, wenn danach noch ein bekannter Wert erkennbar ist. */
  redactText(text: string): string {
    const redacted = replacePatterns(this.registry.replaceIn(text));
    if (this.registry.isContainedIn(redacted)) throw createBlockedError();
    return redacted;
  }

  /** Fuer Logs, Audit und Dialoge: dort darf die Redaktion nicht werfen, der Inhalt aber auch nicht durchrutschen. */
  redactForDisplay(text: string): string {
    try {
      return this.redactText(text);
    } catch {
      return REDACTED;
    }
  }

  /** Entfernt bei abgeschnittener Ausgabe zusaetzlich ein angeschnittenes Secret am Ende. */
  redactTruncated(text: string): string {
    return this.redactText(this.registry.trimPartialSecret(this.registry.replaceIn(text)));
  }

  /** Redigiert alle Texte einer JSON-Struktur. Schluesselnamen stammen aus dem Plugin und bleiben unveraendert. */
  redactValue<Value>(value: Value): Value {
    return this.redactNode(value) as Value;
  }

  /** Binaerdaten lassen sich nicht verlustfrei schwaerzen und werden bei jedem Treffer komplett verworfen. */
  assertCleanBinary(content: Buffer): void {
    for (const text of [content.toString('utf8'), content.toString('latin1'), content.toString('utf16le')]) {
      if (this.registry.isContainedIn(text) || replacePatterns(text) !== text) throw createBlockedError();
    }
  }

  /** Ohne beobachtete Secret-Werte kann eine Host-Ausgabe nicht sicher geprueft werden (fail-closed). */
  assertHostObserved(hostId: string): void {
    if (!this.registry.isHostObserved(hostId)) {
      throw new PluginError(
        'REDACTION_BLOCKED',
        'The output was withheld because it could not be checked against the credentials of this host.',
      );
    }
  }

  private redactNode(node: unknown): unknown {
    if (typeof node === 'string') return this.redactText(node);
    if (Array.isArray(node)) return node.map((item) => this.redactNode(item));
    if (typeof node === 'object' && node !== null) {
      return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, this.redactNode(value)]));
    }
    return node;
  }
}

function replacePatterns(text: string): string {
  return SECRET_PATTERNS.reduce((current, pattern) => current.replace(pattern.expression, pattern.replacement), text);
}

function createBlockedError(): PluginError {
  return new PluginError('REDACTION_BLOCKED', 'The output was withheld because it contains protected credentials.');
}
