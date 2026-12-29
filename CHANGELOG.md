# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung: SemVer.

## [Unreleased]

## [0.2.0] - 2026-12-29

### Added

- Dauerhafte SSH-Session je Client und Host: eine Anmeldung fuer viele Befehle, auch fuer Dateioperationen.
  Verzeichnis (`cd`) und Variablen bleiben erhalten (ab SSH Central 1.6.0).
- Session auf Wunsch als Fenster, in dem Befehle live mitlaufen und sich Rueckfragen wie ein sudo-Passwort beantworten
  lassen (braucht SSH Central neuer als 1.7.2, derzeit im Develop-Kanal).
- Tab **Einstellungen**: Session versteckt oder als Fenster, Vordergrund, Ende nach Inaktivitaet.
- Tool `ssh_session_end` beendet eine Session gezielt.
- `ssh_exec` nennt unter `session` das aktuelle Verzeichnis und ob die Session neu ist.

### Changed

- Neue Berechtigungen `terminal` und `windows`; SSH Central fragt nach dem Update danach.
- Befehle eines Clients laufen je Host nacheinander. `exit` und ein Timeout beenden die Session.
- Die Grenzwerte sind vom Tab **Server** in den Tab **Einstellungen** umgezogen. Gespeicherte Werte bleiben erhalten.

### Security

- Der Widerruf eines Tokens beendet dessen Sessions und verwirft wartende Befehle.
- Terminal-Steuerzeichen werden vor der Schwaerzung entfernt.

## [0.1.1] - 2026-12-23

Erstes oeffentliches Release.

### Added

- Installation per GitHub-Link und Updates direkt in SSH Central (neuer als 1.6.0).

### Removed

- Rechtesystem (Host-Modi, Tool-Gruppen, Kommando-/Pfadregeln, Approvals, Grants) und
  Hosts-Reiter der Plugin-UI entfernt; jedes gueltige Token hat Vollzugriff.
- Hex-Capture-Huelle (`commandEnvelope`), ersetzt durch native `api.ssh.exec`-API.

### Changed

- Upgrade auf `@ssh-central/plugin-sdk` 2.0.0: `api.ssh.exec`, vollstaendiges `api.sftp`,
  asynchrone Host-Liste; Feature-Erkennung fuer aeltere Versionen (`NOT_SUPPORTED`).
- `ssh_exec` liefert `exitCode`, `success`, kombinierte `output`, `truncated`, `durationMs`
  und optional `stdin`/`workingDirectory`.
- Settings-Schema Version 2 mit Migration; Client-Profile ohne `maximumMode`.
- `tools/list` liefert immer alle Tools.

### Breaking

- `ssh_exec`: Felder `stdout`, `stderr`, `isStdoutTruncated`, `isStderrTruncated` entfallen
  zugunsten von `output`, `success`, `truncated`.

## [0.1.0]

- Loopback-MCP-Server, stdio-Bridge, Client-Tokens, Secret-Redaktion, Audit-Log,
  Host-Tools (`hosts_*`, `ssh_exec`, `files_*`), Plugin-UI (DE/EN) und Tests.
