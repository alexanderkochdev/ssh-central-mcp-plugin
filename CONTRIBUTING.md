# Contributing

Danke fuer Beitraege! Bitte vor Aenderungen [`AGENTS.md`](AGENTS.md) lesen.

- Standard-Branch: `develop` (nie direkt auf `main`).
- Branches: `feature/<kuerzel>`, `fix/<kuerzel>`, `docs/<kuerzel>`, `security/<kuerzel>`.
- Commits: Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`,
  `security:`).
- Vor jedem PR: `pnpm verify` (Typecheck, Lint, Tests+Coverage, Build+Pack) gruen.
- Tests in `tests/`, keine echten Secrets/Hosts in Fixtures.
- Sicherheitsluecken nicht oeffentlich melden: siehe [`SECURITY.md`](SECURITY.md).
