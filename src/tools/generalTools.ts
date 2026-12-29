import type { Host } from '@ssh-central/plugin-sdk';
import { z } from 'zod';
import { registerGeneralTool, registerHostTool, type RegisteredTool } from './toolDefinition';

export const hostIdSchema = z.string().min(1).max(200).describe('Stable host ID from hosts_list.');

/** Positivliste: neue Host-Felder von SSH Central werden nicht automatisch nach aussen gegeben. */
function describeHost(host: Host): Record<string, unknown> {
  return {
    id: host.id,
    name: host.name,
    host: host.host,
    port: host.port,
    username: host.username,
    tags: host.tags ?? [],
    notes: host.notes ?? '',
  };
}

const serverStatus = registerGeneralTool({
  name: 'server_status',
  title: 'Server status',
  description: 'Shows vault state, available capabilities and limits. Works while the vault is locked.',
  inputSchema: z.strictObject({}),
  isReadOnly: true,
  isDestructive: false,
  isVaultRequired: false,
  prepare: (_input, { client, settings, capabilities, vaultState }) => ({
    summary: '',
    execute: async () => ({
      vault: vaultState,
      client: { name: client.name },
      capabilities: {
        sshExec: capabilities.executeCommand !== undefined,
        sftp: capabilities.files !== undefined,
        sessions: capabilities.sessions !== undefined,
        ftp: false,
        ftps: false,
      },
      session: { mode: settings.session.mode, idleMinutes: settings.session.idleMinutes },
      limits: settings.limits,
    }),
  }),
});

const hostsList = registerGeneralTool({
  name: 'hosts_list',
  title: 'List hosts',
  description: 'Lists all hosts from SSH Central (metadata only). Filter by free text and tags.',
  inputSchema: z.strictObject({
    search: z.string().max(200).optional().describe('Matches name, address, user, tags and notes.'),
    tags: z.array(z.string().max(100)).max(20).optional().describe('Only hosts that have all of these tags.'),
  }),
  isReadOnly: true,
  isDestructive: false,
  isVaultRequired: true,
  prepare: (input, { listHosts }) => ({
    summary: [input.search && `search=${input.search}`, input.tags && `tags=${input.tags.join(',')}`]
      .filter(Boolean)
      .join(' '),
    execute: async () => {
      const search = input.search?.trim().toLowerCase() ?? '';
      const wantedTags = (input.tags ?? []).map((tag) => tag.toLowerCase());
      const hosts = (await listHosts()).filter((host) => {
        const tags = (host.tags ?? []).map((tag) => tag.toLowerCase());
        const searchable = [host.name, host.host, host.username, host.notes ?? '', ...tags].join('\n').toLowerCase();
        return searchable.includes(search) && wantedTags.every((tag) => tags.includes(tag));
      });
      return { count: hosts.length, hosts: hosts.map(describeHost) };
    },
  }),
});

const hostsGet = registerHostTool({
  name: 'hosts_get',
  title: 'Get host',
  description: 'Returns metadata of one host.',
  inputSchema: z.strictObject({ hostId: hostIdSchema }),
  isReadOnly: true,
  isDestructive: false,
  prepare: (_input, { host }) => ({
    summary: '',
    execute: async () => describeHost(host),
  }),
});

export const generalTools: readonly RegisteredTool[] = [serverStatus, hostsList, hostsGet];
