# AGENTS.md

Leitfaden fuer Entwicklung an diesem Plugin (SSH Central MCP Plugin, GPL-3.0-only).

## Projekt

- Lokaler MCP-Server als SSH-Central-Plugin (`@ssh-central/plugin-sdk` 2.0.0, Plugin-API 2.0.0).
- Verbindet MCP-Clients sicher mit SSH-Central-Hosts (SSH-Exec, SFTP), ohne Secrets preiszugeben.
- Plattformen: Windows 10/11, Linux. TypeScript strict, pnpm, Vitest.

## Sicherheitsregeln (nicht verhandelbar)

1. Secrets (Passwoerter, Keys, Passphrasen, Tokens) bleiben im Main-Process von SSH Central.
2. Jede Ausgabe laeuft durch den Redaktionsfilter (bekannte Werte + Muster, fail-closed).
3. MCP-Server nur auf Loopback (`127.0.0.1`/`::1`), Token-Pflicht, Host-/Origin-Pruefung, Limits.
4. Vault-Lock lehnt Host-Operationen ab (`VAULT_LOCKED`) und bricht laufende Aufrufe ab.
5. Keine Secrets auf Platte: Tokens nur via `api.secrets`, nie in Logs/Audit/Storage.
6. Pfade validieren: Remote absolut (kein `..`/Backslash), lokal absolut (keine UNC-/Geraete-Pfade).
7. Aktuell kein Rechtesystem: Jedes gueltige Token darf alle Tools/Hosts. Ein neues
   Rechtesystem wird separat aufgebaut; bis dahin keine versteckten Policy-Reste einführen.

## Aufbau

```
src/
  index.ts, pluginRuntime.ts   Einstieg + Verdrahtung
  config/                      Settings (VERSION 2) + Migration von v1
  mcp/                         HTTP-Server, Session, Request-Guards, Cancellation
  tools/                       Tool-Definitionen, Router, Validierung
  hosts/                       HostGateway, dauerhafte Sessions, Shell-Protokoll, Timeouts
  security/                    Tokens, Redaktion, Pfad-Normalisierung, Audit, Limiter
  vault/                       Vault-Zustand + Lock-Signal
  ui/                          IPC-Handler, Client-Snippets
  bridge/                      stdio-Bridge (dist/bridge.cjs)
ui/                            Statische Plugin-UI (DE/EN): Clients, Server, Einstellungen, Audit
tests/                         Vitest (Unit + Integration, Fake-SSH-Central)
docs/security.md               Kurzes Security-Overview
```

## Commands

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build-pack    # Build + Plugin-ZIP
pnpm verify        # Typecheck, Lint, Coverage, Build + Pack
```

## Konventionen

- TypeScript strict, `unknown` statt `any`, keine Emojis in Code/Docs/Configs.
- Prettier (2 Spaces, single quotes, LF, 120), ESLint.
- Tests in `tests/` (nie in `src/`); externe Systeme ueber Ports gemockt.
- Fehler: stabile Codes, keine Secrets in Meldungen; async-Operationen absichern.
- Ressourcen (Listener, Timer, Server) in `dispose` freigeben.
- UI-Texte in `ui/translations.js` (DE + EN), kein Token im UI-State.
- Keine Version-Bumps oder Commits ohne ausdruecklichen Wunsch.
- Docs bewusst knapp halten; keine neuen ADR-/Langdokumente anlegen.

## Wichtige Details

- **Tool-Router** (`src/tools/toolRouter.ts`): `listTools` liefert immer alle Tools. Pro
  Aufruf: Tool vorhanden -> Schema -> Vault -> Host -> Ausfuehrung; Token-Widerruf und
  Vault-Zustand werden vor der Ausfuehrung erneut geprueft. Unbekannte Tools: `TOOL_DISABLED`.
- **Sessions** (`src/hosts/hostSessions.ts`, `src/hosts/sessionShell.ts`): je Client + Host eine Shell ueber
  `api.ssh.openSession`/`run`. Sie haelt auch die Verbindung fuer Dateioperationen (`HostSessions.use`). Nach Abbruch oder
  unklarem Zustand wird die Session geschlossen; ein Kommando wird nur wiederholt, wenn SSH Central es nie gestartet hat.
  Terminal-Steuerzeichen muessen VOR der Redaktion raus. Ohne Fenster ist stdin `/dev/null`.
- **SSH-Exec** (`src/hosts/hostGateway.ts`, `src/hosts/shell.ts`): `api.ssh.exec` bleibt fuer `stdin` und Hosts ohne
  nutzbare Shell; `workingDirectory` gilt nur fuer das eine Kommando,
  Ausgabe auf `maxOutputBytes` gekuerzt (UTF-8-sicher). `files_remove` immer nicht rekursiv.
- **Redaktion**: `HostGateway` verlangt `assertHostObserved(hostId)`; `files_write` lehnt
  `[REDACTED]` ab. Secret-Werte werden passiv ueber `resolveConnectionConfig` beobachtet.
- **Settings**: v2 enthaelt Server, Sprache, Session, Limits; v1 und v2 ohne `session` werden ergaenzt. Client-Profile:
  `id`, `name`, `createdAt`, `token` (altes `maximumMode` wird verworfen).
- **UI**: Clients, Server, Einstellungen, Audit-Log (Token nur ueber Kopieraktion, auditiert).
- **Vault**: Zustand startet `unknown`; `unlocked` wird beim Oeffnen des MCP-Tabs oder bei
  Verbindungsaufloesung bestaetigt.
