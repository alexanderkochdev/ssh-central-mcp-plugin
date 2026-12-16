import { PluginError } from '../errors';
import {
  DEFAULT_SETTINGS,
  describeIssues,
  migrateLegacySettings,
  settingsSchema,
  settingsUpdateSchema,
  type Settings,
} from './settings';

const STORAGE_KEY = 'settings';

export interface SettingsStorage {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
}

/** Haelt die validierte, nicht-geheime Konfiguration. Defekte Daten fuehren zu sicheren Defaults. */
export class SettingsStore {
  private settings: Settings = structuredClone(DEFAULT_SETTINGS);
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: SettingsStorage,
    private readonly warn: (message: string) => void,
  ) {}

  get current(): Readonly<Settings> {
    return this.settings;
  }

  async load(): Promise<void> {
    const stored = await this.storage.get(STORAGE_KEY);
    if (stored === undefined) return;
    const raw = parseJson(stored);
    const parsed = settingsSchema.safeParse(migrateLegacySettings(raw));
    if (parsed.success) {
      this.settings = parsed.data;
    } else {
      this.warn('Stored settings are invalid or from an unsupported version; using safe defaults.');
    }
  }

  async update(update: unknown): Promise<Settings> {
    const parsed = settingsUpdateSchema.safeParse(update);
    if (!parsed.success) {
      throw new PluginError('INVALID_INPUT', describeIssues(parsed.error).join('; '));
    }
    const definedEntries = Object.entries(parsed.data).filter(([, value]) => value !== undefined);
    const next: Settings = { ...this.settings, ...(Object.fromEntries(definedEntries) as Partial<Settings>) };
    await this.persist(next);
    return this.settings;
  }

  private async persist(next: Settings): Promise<void> {
    // Im Speicher sofort wirksam, Schreibvorgaenge nacheinander.
    this.settings = next;
    const write = this.pendingWrite.then(() => this.storage.set(STORAGE_KEY, JSON.stringify(next)));
    this.pendingWrite = write.catch(() => undefined);
    await write;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
