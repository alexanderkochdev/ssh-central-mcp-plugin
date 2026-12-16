import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PluginError } from '../errors';

const SECRET_KEY = 'clients';
const TOKEN_BYTES = 32;
const TOKEN_PREFIX = 'scmcp_';
const MAXIMUM_CLIENTS = 20;

const clientNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{N} ._-]+$/u);
const clientSchema = z.object({
  id: z.string().min(1).max(100),
  name: clientNameSchema,
  createdAt: z.string().max(40),
  token: z.string().min(40).max(200),
});
type Client = z.infer<typeof clientSchema>;

/** Client-Profil ohne Token; nur diese Form verlaesst die Registry. */
export interface ClientIdentity {
  id: string;
  name: string;
  createdAt: string;
}

export interface SecretStorage {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
}

/** Verwaltet benannte Clients. Jedes gueltige Token hat vollstaendigen Zugriff. */
export class ClientRegistry {
  private clients: readonly Client[] = [];

  constructor(
    private readonly storage: SecretStorage,
    private readonly onTokensChanged: (tokens: readonly string[]) => void,
  ) {}

  /** Laedt die Profile; beim ersten Start entsteht ein Profil. */
  async load(): Promise<void> {
    const stored = await this.storage.get(SECRET_KEY);
    if (stored === undefined) {
      await this.create('default');
      return;
    }
    const parsed = z.array(clientSchema).max(MAXIMUM_CLIENTS).safeParse(parseJson(stored));
    if (!parsed.success) throw new PluginError('OPERATION_FAILED', 'The stored client profiles are unreadable.');
    this.setClients(parsed.data);
  }

  list(): ClientIdentity[] {
    return this.clients.map(toIdentity);
  }

  async create(name: unknown): Promise<ClientIdentity> {
    const parsedName = clientNameSchema.safeParse(name);
    if (!parsedName.success) {
      throw new PluginError('INVALID_INPUT', 'The client name is invalid.');
    }
    if (this.clients.length >= MAXIMUM_CLIENTS) throw new PluginError('INVALID_INPUT', 'Too many client profiles.');
    const client: Client = {
      id: randomUUID(),
      name: parsedName.data,
      createdAt: new Date().toISOString(),
      token: createToken(),
    };
    await this.persist([...this.clients, client]);
    return toIdentity(client);
  }

  async rotate(id: string): Promise<void> {
    await this.replace(id, (client) => ({ ...client, token: createToken() }));
  }

  async revoke(id: string): Promise<void> {
    this.require(id);
    await this.persist(this.clients.filter((client) => client.id !== id));
  }

  /** Nur fuer die bewusste Kopieraktion in der UI. Ergebnis nie loggen oder speichern. */
  revealToken(id: string): string {
    return this.require(id).token;
  }

  find(id: string): ClientIdentity | undefined {
    const client = this.clients.find((candidate) => candidate.id === id);
    return client && toIdentity(client);
  }

  /** Vergleicht immer gegen alle Clients, damit die Laufzeit nichts ueber Treffer verraet. */
  authenticate(token: string): ClientIdentity | undefined {
    const candidate = hash(token);
    let match: Client | undefined;
    for (const client of this.clients) {
      if (timingSafeEqual(hash(client.token), candidate)) match = client;
    }
    return match && toIdentity(match);
  }

  clear(): void {
    this.setClients([]);
  }

  private require(id: string): Client {
    const client = this.clients.find((candidate) => candidate.id === id);
    if (!client) throw new PluginError('INVALID_INPUT', 'Unknown client profile.');
    return client;
  }

  private async replace(id: string, change: (client: Client) => Client): Promise<void> {
    this.require(id);
    await this.persist(this.clients.map((client) => (client.id === id ? change(client) : client)));
  }

  private async persist(next: readonly Client[]): Promise<void> {
    const previousTokens = new Set(this.clients.map((client) => client.token));
    // Widerruf und Rotation wirken sofort, nicht erst nach dem Schreibvorgang.
    this.setClients(next);
    try {
      await this.storage.set(SECRET_KEY, JSON.stringify(next));
    } catch {
      // Neue, nicht gespeicherte Tokens verwerfen; ersetzte oder widerrufene bleiben ungueltig.
      this.setClients(this.clients.filter((client) => previousTokens.has(client.token)));
      throw new PluginError('OPERATION_FAILED', 'The system keystore is not available; the change was not saved.');
    }
  }

  private setClients(clients: readonly Client[]): void {
    this.clients = clients;
    this.onTokensChanged(clients.map((client) => client.token));
  }
}

function createToken(): string {
  return TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString('base64url');
}

function hash(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function toIdentity({ id, name, createdAt }: Client): ClientIdentity {
  return { id, name, createdAt };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
