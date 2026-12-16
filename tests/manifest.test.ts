import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function readText(file: string): string {
  return readFileSync(join(root, file), 'utf8');
}

describe('repository standards', () => {
  it('uses the GPL-3.0-only license required by the SSH Central ecosystem', () => {
    const license = readText('LICENSE');
    expect(license).toContain('GNU GENERAL PUBLIC LICENSE');
    expect(license).toContain('Version 3, 29 June 2007');
    expect(license).toContain('SSH Central MCP Plugin');
  });

  it('declares a valid SSH Central plugin manifest', () => {
    const manifest = JSON.parse(readText('package.json')) as {
      name?: string;
      version?: string;
      license?: string;
      main?: string;
      sshCentral?: { permissions?: Record<string, boolean> };
    };

    expect(manifest.name).toBe('ssh-central-mcp-plugin');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect(manifest.license).toBe('GPL-3.0-only');
    expect(manifest.main).toBe('dist/index.cjs');
    expect(manifest.sshCentral?.permissions).toBeDefined();
  });

  it('ignores local secrets and vault files', () => {
    const ignore = readText('.gitignore');
    expect(ignore).toContain('*.kdbx');
    expect(ignore).toContain('.env');
    expect(ignore).toContain('node_modules/');
  });
});
