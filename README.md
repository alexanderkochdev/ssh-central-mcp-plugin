# SSH Central MCP Plugin

MCP-Server-Plugin fuer [SSH Central](https://github.com/alexanderkochdev/ssh-central):
Lokale MCP-Clients (Claude, Codex, u. a.) erhalten Token-geschuetzten Zugriff auf die in
SSH Central gepflegten Hosts, ohne dass Secrets den Client erreichen.

- **Status**: MVP v0.1.1
- **Lizenz**: GPL-3.0-only
- **Stack**: TypeScript (strict), `@ssh-central/plugin-sdk` 2.0.0, `@modelcontextprotocol/sdk`
- **Plattformen**: Windows 10/11, Linux

## Features

- Loopback-MCP-Server (Streamable HTTP, Default `http://127.0.0.1:3845/mcp`) mit
  Token-Pflicht, Host-/Origin-Pruefung und Limits.
- stdio-Bridge (`dist/bridge.cjs`) fuer Clients ohne HTTP-Unterstuetzung.
- Client-Profile mit eigenen Tokens (anlegen, rotieren, widerrufen, kopieren).
- Tools: `server_status`, `hosts_list`, `hosts_get`, `ssh_exec`, `files_list`,
  `files_stat`, `files_read`, `files_write`, `files_mkdir`, `files_rename`,
  `files_remove`, `files_upload`, `files_download`.
- Plugin-UI (DE/EN): Clients, Server, Audit-Log.
- **Hinweis**: Das Rechte-/Policy-System ist voruebergehend entfernt; jedes gueltige Token
  darf alle Tools und Hosts nutzen. Token-Pflicht, Vault-Lock, Secret-Redaktion und Audit
  bleiben aktiv. Details: [`docs/security.md`](docs/security.md).

## Installation

Voraussetzung: SSH Central neuer als 1.6.0 (derzeit im Update-Kanal **Develop**).

1. In SSH Central **Plugins** oeffnen.
2. Diesen Link einfuegen und auf **Installieren** klicken:

   ```text
   https://github.com/alexanderkochdev/ssh-central-mcp-plugin
   ```

3. Vorschau pruefen, **Installieren und aktivieren** waehlen und den Tab **MCP** oeffnen.

Die Berechtigungen `hosts`, `exec` und `sftp` fragt SSH Central beim ersten Zugriff ab.

**Updates** meldet SSH Central beim Start; **Aktualisieren** genuegt. Ein Neustart ist nicht
noetig, Tokens und Einstellungen bleiben erhalten. MCP-Clients verlieren dabei kurz die Verbindung.

**SSH Central 1.6.0**: ZIP aus dem
[neuesten Release](https://github.com/alexanderkochdev/ssh-central-mcp-plugin/releases/latest)
laden, ueber **Plugins -> ZIP installieren** einspielen und das Plugin freigeben. Beim
Ueberschreiben einer vorhandenen Installation setzt diese Version die Server-Einstellungen
(z. B. Port) zurueck, und SSH Central muss neu gestartet werden.

## Nutzung

1. Tab **MCP** -> **Clients**: Token kopieren oder Snippet erzeugen.
2. Client konfigurieren (URL `http://127.0.0.1:3845/mcp`, Header
   `Authorization: Bearer <token>` oder stdio-Bridge).
3. Tools aufrufen. Host-IDs liefert `hosts_list`.

## Sicherheit

Secrets verlassen SSH Central nicht; alle Ausgaben laufen durch die Redaktion. Loopback,
Token-Auth, Vault-Lock und Limits sind immer aktiv. Siehe [`docs/security.md`](docs/security.md).

## Entwicklung

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build-pack    # dist/index.cjs + dist/bridge.cjs + ZIP
```

Konventionen und Architektur: [`AGENTS.md`](AGENTS.md), [`ARCHITECTURE.md`](ARCHITECTURE.md).
