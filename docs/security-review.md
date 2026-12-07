# Security review — dependency audit (2026-12-06)

The full dependency-audit register lives in
[`security/dependency-audit.md`](./security/dependency-audit.md), per the
policy in [`security/dependency-policy.md`](./security/dependency-policy.md).
Summary of the fresh `npm audit` run on 2026-12-06:

```text
3 vulnerabilities (1 low, 1 high, 1 critical)

To address all issues, run:
  npm audit fix
```

| Package | Severity | Advisory | Fix availability |
|---|---|---|---|
| cross-spawn 7.0.0 – 7.1.0 | critical | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (Windows command/argument injection via batch files) | Fix available via `npm audit fix` (non-force) |
| ws 8.0.0 – 8.22.2 | high | GHSA-37g9-w4hg-h9qr (memory exhaustion DoS via unbounded automatic pong responses) | Fix available via `npm audit fix` (non-force) |
| minimatch 11.0.6 – 11.0.9 | low | GHSA-3924-r96c-gp9w (proto key bypasses cache-key weighting in shared matcher cache) | Fix available via `npm audit fix` (non-force) |

- `next` is already at **16.4.6** (`package.json`, bump `984daa9`); this
  audit lists no `next`/`postcss`/`sharp` findings, so the older Next.js
  advisories are resolved — verified by the audit run, not assumed.
- SheetJS (`xlsx`) remains rejected for spreadsheet reading (advisories with
  no fix at decision time); `.xlsx` reading uses JSZip instead.
- Owner-gated next step: `npm audit fix` (non-force) is available for all
  three findings — apply on an isolated branch with the full gate (lint,
  typecheck, tests, build, fresh audit) plus owner sign-off. No force fix.
  This register does not claim zero vulnerabilities.
