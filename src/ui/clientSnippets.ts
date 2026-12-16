import type { ListeningAddress } from '../mcp/httpServer';

/** Platzhalter in angezeigten Konfigurationen; das echte Token kommt nur ueber die Kopieraktion dazu. */
const TOKEN_PLACEHOLDER = '<TOKEN>';
const TOKEN_VARIABLE = 'SSH_CENTRAL_MCP_TOKEN';

export type SnippetId = 'codex' | 'claudeCode' | 'claudeDesktop' | 'genericHttp' | 'genericBridge';

export interface ClientSnippet {
  id: SnippetId;
  text: string;
  /** Das Token steht in einer Umgebungsvariable und ist nicht Teil des Textes. */
  isTokenInEnvironment: boolean;
}

export function createEndpoint({ address, port }: ListeningAddress): string {
  return `http://${address.includes(':') ? `[${address}]` : address}:${port}/mcp`;
}

export function createClientSnippets(endpoint: string, bridgePath: string): ClientSnippet[] {
  const bridgeServer = {
    command: 'node',
    args: [bridgePath],
    env: { SSH_CENTRAL_MCP_URL: endpoint, [TOKEN_VARIABLE]: TOKEN_PLACEHOLDER },
  };
  const header = (value: string): object => ({ Authorization: `Bearer ${value}` });
  return [
    {
      id: 'codex',
      text: `[mcp_servers.ssh-central]\nurl = "${endpoint}"\nbearer_token_env_var = "${TOKEN_VARIABLE}"\n`,
      isTokenInEnvironment: true,
    },
    {
      id: 'claudeCode',
      text: format({
        mcpServers: { 'ssh-central': { type: 'http', url: endpoint, headers: header(`\${${TOKEN_VARIABLE}}`) } },
      }),
      isTokenInEnvironment: true,
    },
    {
      id: 'claudeDesktop',
      text: format({ mcpServers: { 'ssh-central': bridgeServer } }),
      isTokenInEnvironment: false,
    },
    {
      id: 'genericHttp',
      text: format({ url: endpoint, headers: header(TOKEN_PLACEHOLDER) }),
      isTokenInEnvironment: false,
    },
    { id: 'genericBridge', text: format(bridgeServer), isTokenInEnvironment: false },
  ];
}

function format(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
