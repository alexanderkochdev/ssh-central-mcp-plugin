# Architektur

Das Plugin laeuft im Main-Process von SSH Central (Electron/Node) und stellt lokal einen
MCP-Server bereit. Clients verbinden sich per Loopback-HTTP (Bearer-Token) oder ueber die
mitgelieferte stdio-Bridge.

## Komponenten

- **Einstieg/Runtime** (`src/index.ts`, `src/pluginRuntime.ts`): registriert Hooks, Events,
  UI-Tab, IPC und startet den Server; `dispose` raeumt alles auf.
- **MCP-Server** (`src/mcp/`): zustandsloses Streamable HTTP auf Loopback (`/mcp`),
  Request-Guards (Host/Origin, Token, Rate- und Body-Limits), Session mit Tool-Liste und
  Tool-Aufrufen. `tools/list` liefert immer alle Tools.
- **Tools/Router** (`src/tools/`): `server_status`, `hosts_list`, `hosts_get`, `ssh_exec`, `ssh_session_end`,
  `files_*` (inkl. `files_upload`/`files_download`). Reihenfolge pro Aufruf: Tool -> Schema
  -> Vault -> Host -> Ausfuehrung; Ergebnis und Fehler werden redigiert und auditiert.
- **Host-Gateway** (`src/hosts/`): nutzt die native Plugin-API (`api.ssh`, `api.sftp`). Je Client und
  Host haelt `HostSessions` eine Shell offen, optional sichtbar (`api.windows.attachSession`),
  Feature-Erkennung fuer aeltere SSH-Central-Versionen (`NOT_SUPPORTED`), Timeouts,
  Parallelitaetsbegrenzung pro Host. FTP/FTPS ist nicht implementiert.
- **Security** (`src/security/`): Client-Registry (Tokens in `api.secrets`, Rotation,
  Widerruf), Redaktor + Secret-Registry (fail-closed), Pfad-Normalisierung, Audit-Ringpuffer,
  Rate-Limiter.
- **Vault** (`src/vault/`): ueberwacht `vault:event`; bei Lock werden laufende Aufrufe
  abgebrochen und Secret-Caches geleert.
- **UI** (`ui/`, `src/ui/`): statische DE/EN-Seite mit Reitern Clients, Server, Einstellungen,
  Audit-Log;
  Kommunikation ueber `window.sshCentral` und Plugin-IPC.

## Trust-Boundaries

- **MCP-Client**: nicht vertrauenswuerdig. Token-Auth, Loopback, Host-/Origin-Pruefung,
  Limits, Schema-Validierung; niemals Secrets in Antworten oder Fehlern.
- **SSH Central Main**: vertrauenswuerdig; Secrets bleiben dort. Das Plugin nutzt nur die
  Plugin-API und baut keine eigenen SSH/SFTP-Verbindungen auf.
- **Zielhosts**: Zugriffe ueber Policy/Rechte werden spaeter neu aufgebaut; aktuell hat
  jedes gueltige Token Vollzugriff. Technische Grenzen: Timeouts, Ausgabe-/Dateilimits,
  absolut validierte Pfade, nicht rekurisives Loeschen.
- **Lokales Dateisystem**: Uploads/Downloads sind derzeit nicht auf Roots beschraenkt;
  Pfadformat und Ueberschreibschutz werden geprueft.

## Aktueller Stand

- Das Rechte-/Policy-System (Host-Modi, Tool-Gruppen, Kommando-/Pfadregeln, Approvals,
  Grants) ist voruebergehend entfernt und wird separat neu entworfen.
- Aktiv bleiben: Token-Authentifizierung, Loopback-Bindung, Vault-Lock, Secret-Redaktion,
  Audit und technische Limits.
- Settings-Schema Version 2 (Server, Sprache, Session, Limits) mit Migration von Version 1.
