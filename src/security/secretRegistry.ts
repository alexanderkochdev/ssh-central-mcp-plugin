/** Secrets unterhalb dieser Laenge werden nur als eigenstaendiges Wort ersetzt (sonst waere jede Ausgabe zerstoert). */
const MINIMUM_SUBSTRING_LENGTH = 4;
const MINIMUM_KEY_LINE_LENGTH = 16;
/** Ab dieser Laenge wird auch ueber Leerraum/Umbrueche hinweg gesucht. */
const MINIMUM_FOLDED_LENGTH = 8;

export const REDACTED = '[REDACTED]';

export interface ConnectionSecrets {
  password?: string | undefined;
  privateKey?: string | undefined;
  passphrase?: string | undefined;
}

/**
 * Kennt Secret-Werte ausschliesslich zum Abgleich mit Ausgaben.
 * Es gibt bewusst keine Methode, die gespeicherte Werte zurueckgibt.
 */
export class SecretRegistry {
  private readonly variantsByHost = new Map<string, readonly string[]>();
  private tokenVariants: readonly string[] = [];
  private variants: readonly string[] = [];

  rememberHost(hostId: string, secrets: ConnectionSecrets): void {
    const values = [secrets.password, secrets.passphrase].filter(isPresent).flatMap(createVariants);
    if (isPresent(secrets.privateKey)) values.push(...createKeyVariants(secrets.privateKey));
    this.variantsByHost.set(hostId, values);
    this.rebuild();
  }

  setTokens(tokens: readonly string[]): void {
    this.tokenVariants = tokens.flatMap(createVariants);
    this.rebuild();
  }

  isHostObserved(hostId: string): boolean {
    return this.variantsByHost.has(hostId);
  }

  clearHosts(): void {
    this.variantsByHost.clear();
    this.rebuild();
  }

  clear(): void {
    this.tokenVariants = [];
    this.clearHosts();
  }

  replaceIn(text: string): string {
    let result = text;
    for (const variant of this.variants) {
      if (variant.length >= MINIMUM_SUBSTRING_LENGTH) result = result.replaceAll(variant, REDACTED);
      else if (result.includes(variant)) result = result.replace(createWordPattern(variant), REDACTED);
    }
    return result;
  }

  isContainedIn(text: string): boolean {
    const isDirectHit = this.variants.some((variant) =>
      variant.length >= MINIMUM_SUBSTRING_LENGTH ? text.includes(variant) : createWordPattern(variant).test(text),
    );
    if (isDirectHit) return true;
    const folded = text.replace(/\s+/g, '');
    return this.variants.some((variant) => variant.length >= MINIMUM_FOLDED_LENGTH && folded.includes(variant));
  }

  /** Entfernt am Ende einer abgeschnittenen Ausgabe den Anfang eines Secrets. */
  trimPartialSecret(text: string): string {
    let cut = text.length;
    for (const variant of this.variants) {
      const longest = Math.min(variant.length - 1, text.length);
      for (let length = longest; length > 0; length -= 1) {
        if (text.endsWith(variant.slice(0, length))) {
          cut = Math.min(cut, text.length - length);
          break;
        }
      }
    }
    return text.slice(0, cut);
  }

  private rebuild(): void {
    const all = new Set([...this.variantsByHost.values(), this.tokenVariants].flat());
    // Laengste zuerst, damit ein enthaltener kuerzerer Wert keinen Rest eines laengeren stehen laesst.
    this.variants = [...all].sort((left, right) => right.length - left.length);
  }
}

function isPresent(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function createWordPattern(value: string): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu');
}

function createVariants(secret: string): string[] {
  const bytes = Buffer.from(secret, 'utf8');
  const hex = bytes.toString('hex');
  const candidates = [
    secret,
    secret.trim(),
    JSON.stringify(secret).slice(1, -1),
    encodeUri(secret),
    encodeUri(secret).replaceAll('%20', '+'),
    encodeUri(secret).replace(/%[0-9A-F]{2}/g, (sequence) => sequence.toLowerCase()),
  ];
  // Kodierte Formen sehr kurzer Werte waeren so kurz, dass sie beliebigen Text treffen.
  if (bytes.length >= MINIMUM_SUBSTRING_LENGTH) {
    candidates.push(hex, hex.toUpperCase(), ...createBase64Variants(bytes));
  }
  return [...new Set(candidates.filter((candidate) => candidate !== ''))];
}

/** Base64 haengt von der Byte-Position ab: je Ausrichtung bleibt nur der vom Secret allein bestimmte Teil. */
function createBase64Variants(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes])
      .toString('base64')
      .replace(/=+$/, '');
    const start = Math.ceil((offset * 8) / 6);
    const end = Math.floor(((offset + bytes.length) * 8) / 6);
    const stable = encoded.slice(start, end);
    if (stable.length < MINIMUM_SUBSTRING_LENGTH) return [];
    return [stable, stable.replaceAll('+', '-').replaceAll('/', '_')];
  });
}

function createKeyVariants(privateKey: string): string[] {
  const lines = privateKey
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= MINIMUM_KEY_LINE_LENGTH && !line.startsWith('-----') && !line.includes(': '));
  return [...createVariants(privateKey.trim()), ...lines, lines.join('')].filter((value) => value !== '');
}

function encodeUri(value: string): string {
  try {
    return encodeURIComponent(value);
  } catch {
    // Einzelne Surrogates lassen sich nicht URL-kodieren; die uebrigen Varianten greifen weiterhin.
    return value;
  }
}
