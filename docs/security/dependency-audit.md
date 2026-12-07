# Dependency audit (2026-12-06)

Fresh `npm audit` run on 2026-12-06 reports **3 vulnerabilities: 1 critical,
1 high, 1 low**. All three are transitive findings with a non-force fix
available. This supersedes the 2026-10-24 register below in History.

## Current advisories

| Package | Severity | Advisories | Fix availability |
|---|---|---|---|
| cross-spawn 7.0.0 – 7.1.0 | critical | GHSA-ghv9-86vm-4v8m (command injection on Windows when spawning batch files), GHSA-m6qr-m48x-3xhh (argument injection on Windows via backslashes before a double quote), GHSA-w3gc-668g-rf8f (command injection on Windows when the command is not a plain program name or path) | Fix available via `npm audit fix` (non-force) |
| ws 8.0.0 – 8.22.2 | high | GHSA-37g9-w4hg-h9qr (memory exhaustion DoS via unbounded automatic pong responses) | Fix available via `npm audit fix` (non-force) |
| minimatch 11.0.6 – 11.0.9 | low | GHSA-3924-r96c-gp9w (proto key bypasses cache-key weighting in minimatch's shared matcher cache) | Fix available via `npm audit fix` (non-force) |

The minimatch copy is nested under
`@typescript-eslint/typescript-estree` (dev tooling). The other two are
transitive dependencies, not direct dependencies.

## Raw audit summary (verbatim)

```text
# npm audit report

cross-spawn  7.0.0 - 7.1.0
Severity: critical
cross-spawn: Command injection on Windows when spawning batch files - https://github.com/advisories/GHSA-ghv9-86vm-4v8m
cross-spawn: Argument injection on Windows via backslashes before a double quote - https://github.com/advisories/GHSA-m6qr-m48x-3xhh
cross-spawn: Command injection on Windows when the command is not a plain program name or path - https://github.com/advisories/GHSA-w3gc-668g-rf8f
fix available via `npm audit fix`
node_modules/cross-spawn

minimatch  11.0.6 - 11.0.9
minimatch: Proto Key Bypasses Cache-Key Weighting in minimatch's Shared Matcher Cache - https://github.com/advisories/GHSA-3924-r96c-gp9w
fix available via `npm audit fix`
node_modules/@typescript-eslint/typescript-estree/node_modules/minimatch

ws  8.0.0 - 8.22.2
Severity: high
ws: Memory exhaustion DoS via unbounded automatic pong responses - https://github.com/advisories/GHSA-37g9-w4hg-h9qr
fix available via `npm audit fix`
node_modules/ws

3 vulnerabilities (1 low, 1 high, 1 critical)

To address all issues, run:
  npm audit fix
```

## Next.js posture

`next` is already at **16.4.6** in `package.json` (bumped in commit
`984daa9`, "chore(deps): bump next to 16.4.6 for security advisories"). The
advisories in the earlier register that pointed at older Next.js versions are
resolved: this fresh audit lists **no** `next`, `postcss`, or `sharp`
findings. That is verified by the audit output above, not assumed from the
version pin.

## Spreadsheet reading dependency

SheetJS (`xlsx`) was rejected for `.xlsx` reading: its advisories had no fix
available at decision time. Spreadsheet reading uses **JSZip** instead
(`src/lib/csv/read-spreadsheet.ts`, `jszip` in `package.json`); no `xlsx`
package is installed.

## Owner-gated next step

`npm audit fix` (non-force) is available for all three current findings —
apply it on an isolated branch with the full gate (lint, typecheck, full
test suite, build, then a fresh `npm audit`) and owner sign-off, per
[`dependency-policy.md`](./dependency-policy.md). No `npm audit fix --force`
without approval. This register does **not** claim zero vulnerabilities.

## History

- 2026-10-24: register recorded 3 findings (1 critical, 2 high) on
  `next@16.2.12`, all resolving with `next@16.4.3`; the upgrade was staged on
  `security/next-16.4.3` and merged into `feat/omera-integration` after owner
  approval (no force fix). The posture note at that time recorded
  `npm audit` reporting 0 vulnerabilities — that was true for that run and is
  superseded by the 2026-12-06 register above.
- 2026-11-21: commit `984daa9` bumped `next` to 16.4.6 for security
  advisories.
- 2026-12-06: fresh `npm audit` reports 3 vulnerabilities (cross-spawn
  critical, ws high, minimatch low); see Current advisories above.
