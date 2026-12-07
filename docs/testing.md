# Testing

## Suites

| Suite | Command | Count or state |
|---|---|---|
| Unit, routes, components | `npm run test` | Run it for current file/test counts |
| Typecheck | `npm run typecheck` | 0 errors |
| Lint | `npm run lint` | clean |
| Build | `npm run build` | succeeds |
| Integration | `npm run test:integration` | BLOCKED without an isolated database (see recipe below) |
| End to end | `npm run test:e2e` | BLOCKED: needs a Clerk test instance and installed browsers |

Run one file:

```bash
npx vitest run tests/unit/xavani-client.test.ts
```

## Rules

1. Write the failing test first. Paste the failing output in the commit note.
2. A missing external input produces `BLOCKED`, never a skip.
3. A syntax error is not behavioral red evidence.
4. Every security control has a test. The table below is the list.

## Security guard tests

| Control | Test |
|---|---|
| Security headers | `tests/unit/security-headers.test.ts` |
| Origin on every mutating route | `tests/unit/route-guards.test.ts` |
| Rate limiter math | `tests/unit/rate-limit.test.ts` |
| Form analysis limiter | `tests/routes/forms-analyze.test.ts` (limiter mocked) + `tests/unit/rate-limit.test.ts` |
| Constant-time store secret | `tests/unit/store-gateway.test.ts` |
| Form text treated as data | `tests/unit/extract-fields-prompt.test.ts` |

## Integration recipe

Integration suites refuse to run unless the target is a database isolated
from production. Set exactly these four variables:

```bash
OMERA_PRODUCTION_SUPABASE_URL=https://<production-ref>.supabase.co
OMERA_INTEGRATION_SUPABASE_URL=https://<isolated-ref>.supabase.co
SUPABASE_URL=<isolated project URL>
SUPABASE_SERVICE_ROLE_KEY=<isolated project service-role key>
```

- `OMERA_PRODUCTION_SUPABASE_URL` must be the truthful production URL;
  `OMERA_INTEGRATION_SUPABASE_URL` (and `SUPABASE_URL`) must point at the
  isolated project.
- Never point any of these at production: the production project ref host
  is hard-denied in code (`ISOLATED_DATABASE_REQUIRED`), even if the
  declared production URL differs.
- The isolated database needs all migrations in `supabase/migrations/`
  applied and the private `omera-forms` bucket (20 MB, PDF/Word/Excel
  MIME types — see `docs/form-support.md` §Migrations).

Then run `npm run test:integration`.

## What tests do not cover

- Live provider inference. `/api/health` reports `unverified` until a real call.
- Real PDF forms. Three owner PDFs are still needed.
- Voice quality. Recordings and reviewers are still needed.
- Browser E2E. BLOCKED: needs a Clerk test instance (test keys) and
  installed Playwright browsers with fake media devices.

> **Warning — Playwright env:** the Playwright `webServer` inherits
> `.env.local`, which locally contains the production Supabase URL.
> Never run `npm run test:e2e` with a production-pointing env. E2E needs
> an isolated env (isolated Supabase project, as in the integration
> recipe above) plus Clerk test keys — never production keys.

**Clerk e2e keys (accountless recovery):** the Clerk keys in `.env.local`
come from `npx clerk init --framework next --accountless -y --no-skills --pm npm`
run in a scratch directory — an unclaimed temporary test instance. If they
stop working (401/setup failure), re-mint by re-running that init with
`--fresh` in a scratch directory and replacing the two Clerk lines in
`.env.local`, or use real test-instance keys from dashboard.clerk.com →
your app → API keys (Test keys). The harness only accepts `pk_test_` /
`sk_test_` keys on a `*.clerk.accounts.dev` host. Never commit `.env.local`.
