# Data model

All tables live in the `public` schema. Every table has row level security
enabled with a service-only policy. The server uses the service role key, which
bypasses RLS. RLS protects against misuse of any anon key; server code is the
real authorization boundary.

| Table or bucket | Owner column | Purpose | Notes |
|---|---|---|---|
| `omera_users` | `id` | Product user record | `auth_user_id` stores the Clerk id |
| `omera_conversations` | `user_id` | Chat and form conversations | cascades to messages |
| `omera_messages` | via conversation | Message rows | role and content |
| `omera_form_sessions` | `user_id` | One upload and its answers | `fields_json`, `current_index`, `status`, `language_id`, `document_sha256`, `document_kind`, `revision`, `brief_json` |
| `omera_request_counts` | `user_id` | Quota windows | Per-feature daily counters (`feature` column; chat and spreadsheet analyses counted separately, reset at midnight UTC) — consumed by `consumeQuota` |
| `storage.objects` bucket `omera-forms` | path prefix `<userId>/` | Private document bytes | Bucket is not public; 20 MB max, PDF/Word/Excel MIME types |

Columns are defined in `supabase/migrations/`. Read the migration before you
change a query.

## Storage

- Bucket: `omera-forms`, private.
- Path: `<userId>/<sessionId>/<file>`. The server derives every segment.
- Upload limit: 20 MB, with four MIME types (`application/pdf`, `application/msword`, the `.docx` MIME, and the `.xlsx` MIME), enforced in code and in the bucket (final bucket state after migration `20261205120000_allow_spreadsheet_bucket.sql`).
- No public URL is issued. Downloads go through an authenticated route.

## RLS

Every table uses:

```sql
alter table public.<table> enable row level security;
create policy "<table>_service_only" on public.<table>
  for all using (false) with check (false);
```

`using (false)` blocks anon and authenticated roles. Only the service role,
which bypasses RLS, can read or write.

## Retention

No automatic purge job exists. Conversations, messages, form sessions, and
objects persist until the product deletes them or the operator removes them.
A retention schedule is an owner decision, recorded in `docs/operations.md`.

## Personal data

| Data | Table or bucket | Sensitivity |
|---|---|---|
| Clerk user id | `omera_users.auth_user_id` | identifier |
| Email | `omera_users.email` | personal |
| Chat text | `omera_messages.content` | may contain business and personal data |
| Form answers | `omera_form_sessions.fields_json` | may contain identity data |
| Uploaded documents | `omera-forms` | may contain identity data |
| Audio | not stored | sent to Lelapa, or OpenRouter Whisper when configured as fallback |

See `docs/security/privacy-popia.md`.
