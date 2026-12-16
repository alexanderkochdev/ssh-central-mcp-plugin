# Security Policy

## Meldung von Schwachstellen

Bitte Schwachstellen **nicht oeffentlich** als Issue oder PR melden, sondern direkt an
Alexander Koch ueber <https://www.alexanderkoch.dev/> mit Version, Auswirkung und
Reproduktionsschritten. Eingang wird innerhalb von 5 Werktagen bestaetigt.

## Sicherheitsprinzipien

- Secrets (Passwoerter, Keys, Passphrasen, Tokens) bleiben im Main-Process von SSH Central.
- Jede Ausgabe laeuft durch den Redaktionsfilter (fail-closed).
- MCP-Server nur auf Loopback, mit Token-Pflicht, Host-/Origin-Pruefung und Limits.
- Vault-Lock lehnt Host-Operationen ab und bricht laufende Aufrufe ab.
- Keine Secrets auf Platte; Tokens nur ueber `api.secrets`.
- Aktuell kein Rechtesystem: Jedes gueltige Token hat Vollzugriff. Token-Auth, Redaktion,
  Vault-Lock und Audit bleiben aktiv.

Details: [`docs/security.md`](docs/security.md).

## Abhaengigkeiten

Lockfile (`pnpm-lock.yaml`) ist gepinnt; neue Laufzeitabhaengigkeiten brauchen Begruendung
und `pnpm audit --prod` ohne kritische Findings.
