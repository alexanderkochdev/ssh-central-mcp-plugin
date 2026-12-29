# SSH Central MCP Plugin

MCP-Server-Plugin fuer [SSH Central](https://github.com/alexanderkochdev/ssh-central):
Lokale MCP-Clients (Claude, Codex, u. a.) erhalten Token-geschuetzten Zugriff auf die in
SSH Central gepflegten Hosts, ohne dass Secrets den Client erreichen.

- **Status**: MVP v0.2.0
- **Lizenz**: GPL-3.0-only
- **Stack**: TypeScript (strict), `@ssh-central/plugin-sdk` 2.0.0, `@modelcontextprotocol/sdk`
- **Plattformen**: Windows 10/11, Linux

## Features

- Loopback-MCP-Server (Streamable HTTP, Default `http://127.0.0.1:3845/mcp`) mit
  Token-Pflicht, Host-/Origin-Pruefung und Limits.
- stdio-Bridge (`dist/bridge.cjs`) fuer Clients ohne HTTP-Unterstuetzung.
- Client-Profile mit eigenen Tokens (anlegen, rotieren, widerrufen, kopieren).
- Tools: `server_status`, `hosts_list`, `hosts_get`, `ssh_exec`,
  `ssh_session_end`, `files_list`,
  `files_stat`, `files_read`, `files_write`, `files_mkdir`, `files_rename`,
  `files_remove`, `files_upload`, `files_download`.
- Dauerhafte SSH-Session je Client und Host: eine Anmeldung fuer viele Befehle, auf Wunsch sichtbar im Fenster.
- Plugin-UI (DE/EN): Clients, Server, Einstellungen, Audit-Log.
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

Die Berechtigungen `hosts`, `exec`, `terminal` und `sftp` fragt SSH Central beim ersten Zugriff ab, `windows` erst mit
dem ersten Session-Fenster.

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

### SSH-Sessions

Der erste Befehl oeffnet eine Session, alle weiteren laufen nacheinander darin. Verzeichnis (`cd`) und Variablen bleiben
erhalten, Dateioperationen nutzen dieselbe Verbindung. Jede Antwort nennt unter `session` das aktuelle Verzeichnis und ob
die Session neu ist. `exit` beendet sie, `ssh_session_end` startet gezielt neu.

Im Tab **MCP** -> **Einstellungen**:

- **Session oeffnen**: versteckt (Standard) oder als Fenster. Im Fenster laufen die Befehle sichtbar mit, und Rueckfragen
  wie ein sudo-Passwort lassen sich beantworten. Schliessen beendet die Session.
- **Beenden nach Inaktivitaet**: 5, 15 (Standard) oder 60 Minuten, oder nie.
- **Grenzwerte** fuer Ausgabe, Dateien und Timeouts.

Laeuft ein Befehl in den Timeout, endet die Session, damit nichts davon weiterlaeuft.

Ab SSH Central 1.6.0 laufen versteckte Sessions; vor 1.7.0 kann ein abgebrochener Befehl auf dem Host weiterlaufen. Fenster brauchen eine Version mit `api.windows.attachSession` (neuer als
1.7.2). Laesst ein Host keine Shell zu, laufen Befehle einzeln wie zuvor (`session.state: none`).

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
