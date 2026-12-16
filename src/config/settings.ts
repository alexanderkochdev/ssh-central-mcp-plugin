import { z } from 'zod';

export const SETTINGS_VERSION = 2;

const MEBIBYTE = 1024 * 1024;

export const settingsSchema = z.strictObject({
  version: z.literal(SETTINGS_VERSION),
  isServerEnabled: z.boolean(),
  bindAddress: z.enum(['127.0.0.1', '::1']),
  port: z.number().int().min(1024).max(65535),
  language: z.enum(['de', 'en']),
  limits: z.strictObject({
    maxOutputBytes: z.number().int().min(1024).max(MEBIBYTE),
    maxFileBytes: z
      .number()
      .int()
      .min(1024)
      .max(5 * MEBIBYTE),
    commandTimeoutMs: z.number().int().min(1000).max(600_000),
    fileTimeoutMs: z.number().int().min(1000).max(600_000),
    maxParallelCalls: z.number().int().min(1).max(16),
    maxParallelPerHost: z.number().int().min(1).max(4),
    requestsPerMinute: z.number().int().min(10).max(1000),
  }),
});
export type Settings = z.infer<typeof settingsSchema>;
export type Limits = Settings['limits'];

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  isServerEnabled: true,
  bindAddress: '127.0.0.1',
  port: 3845,
  language: 'de',
  limits: {
    maxOutputBytes: 256 * 1024,
    maxFileBytes: MEBIBYTE,
    commandTimeoutMs: 30_000,
    fileTimeoutMs: 60_000,
    maxParallelCalls: 4,
    maxParallelPerHost: 2,
    requestsPerMinute: 120,
  },
};

/** Felder, die die UI aendern darf. */
export const settingsUpdateSchema = settingsSchema.omit({ version: true }).partial().strict();
export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>;

/**
 * Uebernimmt Server-/Limit-Einstellungen aus dem frueheren Policy-Schema (Version 1), damit
 * nach dem Entfernen des Rechtesystems Port und Limits nicht unerwartet zurueckfallen.
 */
export function migrateLegacySettings(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const legacy = value as Record<string, unknown>;
  if (legacy['version'] !== 1) return value;
  const legacyLimits = legacy['limits'];
  const limits: Record<string, unknown> =
    typeof legacyLimits === 'object' && legacyLimits !== null ? { ...legacyLimits } : {};
  delete limits['approvalTimeoutMs'];
  return {
    version: SETTINGS_VERSION,
    isServerEnabled: legacy['isServerEnabled'],
    bindAddress: legacy['bindAddress'],
    port: legacy['port'],
    language: legacy['language'],
    limits,
  };
}

export function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || 'settings'}: ${issue.message}`);
}
