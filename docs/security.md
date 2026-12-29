# Security

- **Secrets** (Passwoerter, Keys, Passphrasen, Tokens) bleiben im Main-Process von SSH
  Central und verlassen ihn nicht in Richtung MCP-Client, UI, Logs oder Audit.
- **Redaktion**: Jede Ausgabe (Tool-Ergebnisse, Fehler, Logs, Audit) laeuft durch den
  Redaktionsfilter (bekannte Werte inkl. Base64/Hex/URL-Encoding + Muster, fail-closed).
- **Loopback**: Der MCP-Server bindet nur an `127.0.0.1`/`::1` und verlangt ein Token
  (`Authorization: Bearer ...`); Host-/Origin-Pruefung, Rate-Limits und Groessenlimits
  sind aktiv.
- **Vault-Lock**: Bei gesperrtem Vault werden Host-Operationen abgelehnt
  (`VAULT_LOCKED`), laufende Aufrufe abgebrochen und Secret-Caches geleert.
- **Sessions**: Jeder Client hat je Host eine eigene Shell, ohne Verlaufsdatei auf dem Host. Vault-Lock, Widerruf des
  Tokens und Inaktivitaet beenden sie. Ein Session-Fenster zeigt die Ausgabe ungeschwaerzt, aber nur lokal;
  was der Nutzer dort eintippt, erreicht den MCP-Client nur, wenn ein Kommando es ausgibt.
- **Token**: `scmcp_` + 32 Zufallsbytes, gespeichert in `api.secrets`; Rotation/Widerruf
  wirken sofort. Aktuell hat jedes gueltige Token Vollzugriff auf alle Tools und Hosts
  (das Rechtesystem wird neu aufgebaut).
- **Pfade**: Remote-Pfade muessen absolut sein (kein `..`, kein Backslash);
  lokale Pfade muessen absolut sein (keine UNC-/Geraete-/Stream-Pfade).
- **Limits**: Groessen-, Timeout-, Parallelitaets- und Rate-Limits werden serverseitig
  erzwungen.
- **Keine Secrets auf Platte**: Tokens nur ueber `api.secrets`, keine Credentials in
  Storage/Logs. FTP/FTPS ist nicht implementiert.
