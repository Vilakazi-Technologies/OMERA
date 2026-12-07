# Form support (I4)

Completed forms: upload a PDF, a Word document (`.doc` / `.docx`), or an
Excel spreadsheet (`.xlsx`), answer one question at a time, review every
answer, then download a completed document. No demo fields, no text-only
chat as the success output, no automatic speech output.

## Supported document classes

| Class | Path | Limits |
|---|---|---|
| AcroForm PDF with fillable fields | C10 codec inspect (`inspectPdfFields`) → Xavani labels/prompts (`extractFormFields`) → C10 fill (`fillPdfFields`) on export | ≤ 20 000 000 byte upload (20 MB, `FORM_PDF_FILE_LIMIT_MB=20` in `src/lib/forms/pdf-limits.ts`; Vercel may still 413 near 4.5 MB); ≤ **40 pages** for in-place fill; ≤ 100 fillable fields; approved font `assets/fonts/NotoSans-Regular.ttf`; export response ≤ 24 000 000 bytes. Inspect keeps ≤ 250 fields for briefing/Q&A, but questions are capped at 100 |
| Mixed / flat PDF (tender, RFP, RFQ, no AcroForm, or over 40 pages) | Text extract (first **80 pages**, 80 000 characters) → document briefing → field inference (heuristic + AI; vision only when text is sparse) → answers appendix on export | Missing AcroForm is not a failure. A valid unencrypted PDF starts a session unless storage upload or session creation fails. If there are no fill-in questions, Omera still saves the file and briefing and asks for a form that needs completing (it does not invent identity questions). ≤ 100 inferred fields; download adds a **Completed answers** page |
| XFA PDF | Codec inspect throws `UNSUPPORTED_XFA`; analyze falls back to questions inferred from the printed text → answers appendix on export | In-place fill of XFA widgets is still impossible, but the upload is **not** hard-rejected (no 422): the printed questions are asked and the download is the original plus a **Completed answers** page. When printed questions are found, the briefing message explains this (`XFA_FALLBACK_MESSAGE`); when none are found, no XFA message is shown |
| Word document (`.doc` / `.docx`) | Text path (`prepareTextForm` / `readOfficeText`: `.docx` via mammoth, `.doc` via word-extractor, printable-text fallback) → field inference from that text → completed DOCX on export | Same 20 MB upload limit. Export is a completed `.docx` (`buildCompletedDocx`); if that fails, export falls back to an answers-only PDF |
| Excel spreadsheet (`.xlsx`) | Text path (`spreadsheetToText` via JSZip) → field inference; when sheet text yields no blanks, a header bridge asks one question per plausible header column → answers-only PDF on export | Same 20 MB upload limit. A spreadsheet original cannot be filled in place, so the download is a completed answers document on its own |

### Signatures

AcroForm **signature widgets** are supported as **typed printed names**: Omera asks
for the signer's name and draws it in the signature box on export. This is not a
PKI digital signature and does not use certificate signing.

### Unsupported field tolerance

During AcroForm inspect, individual unsupported widgets are **skipped**, not
fatal (`describe()` in `src/lib/forms/pdf-fields.ts` returns null for them):
rich-formatted text fields, multiselect or editable dropdowns, and
unknown/other field types (for example option lists). Other fields on the
same form still fill in place. Honest limitation: a skipped field is not
asked about — even if it was marked required — so it will not be completed
in place.

### Table-cell blanks

Pipe-, tab-, or multi-space-separated table text (including spreadsheet
uploads, which arrive pipe-joined) asks one question per empty cell, labelled
`<row label> — <column header>` (or just the column header when the row has
no text label). Flat-PDF tables are the documented limitation: PDF text
extraction joins cells with single spaces and loses the cell boundaries, so
empty flat-PDF table cells are not reliably detected. Vision is used only
for thin/scanned text, not to recover flat-PDF table geometry.

### Question wording

Amount, quantity, date, and number questions are asked as such ("What
amount / quantity / date / number should I enter for …?"); other fields use
"What should I enter for …?" (`askForFillItem` in
`src/lib/forms/fill-item-filter.ts`).

## Upload MIME types

Accepted uploads are PDFs, Word documents, and Excel spreadsheets, classified
by extension, MIME type, and file header (`classifyReceivedFile` in
`src/lib/forms/received-document.ts`):

- **PDF** — `%PDF-` magic bytes, or a `.pdf` name / PDF MIME alias
  (`application/pdf`, common aliases, and `application/octet-stream` when
  the bytes are still a PDF).
- **Word** — `.doc` / `.docx` by name or MIME
  (`application/msword`, the `.docx` document MIME), OLE bytes for `.doc`,
  or a zip carrying `word/document.xml` for `.docx`.
- **Excel** — `.xlsx` by name or MIME
  (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`), or a
  zip carrying `xl/workbook.xml`.

Anything else is rejected as `UNSUPPORTED_FORMAT` (415). Originals are stored
under their real MIME type for their kind. The Supabase `omera-forms` bucket
allows 20 MB and the four MIME types `application/pdf`,
`application/msword`, the `.docx` MIME, and the `.xlsx` MIME after
`20261205120000_allow_spreadsheet_bucket.sql`. Apply the migrations with or
before this code (`7ab5348` stores real Word/Excel MIME types): against an
older PDF-only bucket, Word/Excel uploads fail storage and surface as 502.
Uploads always send the stored `Content-Type` for their classified kind.
Until the 20 MB migration is applied on production Supabase
(`lpnlyethmoilqwoekvmc`), a smaller bucket rejects after the file is read
(`STORAGE_UPLOAD_FAILED` or `FILE_TOO_LARGE`).

## Rejected documents

- Encrypted documents (422) — never decrypted server-side.
- Unsupported file types (415 `UNSUPPORTED_FORMAT`) — not a PDF, Word
  document, or Excel spreadsheet on the analyze route.
- Files over 20 000 000 bytes (413 `FILE_TOO_LARGE`); multipart bodies over
  20 400 000 bytes (413 `REQUEST_TOO_LARGE`). A non-JSON 413 from the platform
  (Vercel caps request bodies near 4.5 MB) is shown as `FILE_TOO_LARGE`.
- Malformed PDFs are not rejected with 422 `MALFORMED_PDF` at analyze. Bad
  magic bytes that are not recognisable as a PDF, Word document, or
  spreadsheet by name, MIME type, or header are `UNSUPPORTED_FORMAT` (415,
  above). A `.pdf`-named upload whose bytes do not start with `%PDF-`
  (`trustedPdf: false`) takes the printable-text path instead: tiny or thin
  text creates a 201 briefing session with no inferred fields. When the
  `%PDF-` magic passes but text extraction then fails (other than an
  encrypted PDF, which is 422 `ENCRYPTED_PDF`), analyze substitutes an empty
  document and the inspect failure (`MALFORMED_PDF` / `INVALID_PDF`) falls
  back to inference — still a 201 briefing session, not a hard rejection.
  Long packs without AcroForm are inferred, not rejected. A valid document
  with no blanks still gets a briefing and is not treated as
  `UNREADABLE_DOCUMENT` or `STORAGE_UPLOAD_FAILED`.
- Text that exceeds an approved rectangle (422, `VALUE_TOO_LONG`); choices
  outside the stored options (400/422, `INVALID_CHOICE`); missing required
  values (400/422, `MISSING_REQUIRED_VALUE` / `REQUIRED_FIELD`).

XFA forms are **not** rejected: they fall back to printed questions plus
answers pages (see above). `UNSUPPORTED_XFA` remains an internal inspect
signal and an export-fill error code; its user-facing copy now describes the
questions-and-answers fallback rather than asking for a re-exported PDF.

## Export modes

Every export response carries `X-Form-Export-Mode`; the form screen reads it
and tells the user what they downloaded (appendix and answers-pdf notes).

- **`acroform`**: fields filled in place in the original PDF.
- **`appendix`**: original PDF plus appended **Completed answers** page.
  Used for `documentKind: flat` (including XFA fallbacks) and as a fallback
  when in-place fill cannot run. The UI note says the completed PDF includes
  the original pages plus a "Completed answers" page at the end.
- **`hybrid`**: AcroForm fields filled in place in the original PDF, with
  printed-text answers (slug ids inferred from extracted text, which are not
  AcroForm fields) listed on an appended **Completed answers** page. Used for
  mixed forms that have both widget fields and printed blanks.
- **`docx`**: a completed Word document for `.doc` / `.docx` uploads.
- **`answers-pdf`**: a standalone completed-answers PDF, used for
  spreadsheet uploads, as the fallback when DOCX export fails, and when the
  flat answers-appendix export fails. The UI
  note says this download is a completed answers document on its own and the
  original form could not be filled in place.

## Session integrity

- Private storage paths derive from trusted server IDs only
  (`<userId>/<sessionId>/<file>`); client-supplied paths are rejected
  (`CLIENT_PATH_REJECTED`).
- The original bytes are stored before a usable session exists; a failed
  session write removes the orphaned object.
- Answer patches only: stored definitions and document metadata are never
  client-writable (`CLIENT_METADATA_REJECTED`).
- Every patch carries the current revision; stale revisions get HTTP 409
  (`REVISION_CONFLICT`).
- Export verifies the SHA-256 of the stored bytes, fills through the C10
  codec when possible, and returns the completed document as a safe
  attachment with `Cache-Control: private, no-store`. A failed export keeps
  the session in `review`.
- Deletion removes the owned session row plus its private objects, retrying
  transient object failures.

## Storage bucket

The `omera-forms` bucket matches the application boundary: 20 MB maximum and
`application/pdf`, `application/msword`, the `.docx` MIME, and the `.xlsx`
MIME. Larger or other types are rejected before upload. The migrations below
leave the bucket in exactly this state; if the live bucket is missing or
stale, run this in the Supabase SQL editor for project
`lpnlyethmoilqwoekvmc`:

```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'omera-forms',
  'omera-forms',
  false,
  20000000,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
```

Confirm with:

```sql
select id, public, file_size_limit, allowed_mime_types
from storage.buckets
where id = 'omera-forms';
```

`file_size_limit` must be `20000000` (not `10000000` or `4000000`). The
service-role JWT must belong to the same project as `SUPABASE_URL`.

## Migrations

All migrations in `supabase/migrations/`, in apply order:

1. `20261005100000_omera_platform.sql` — platform tables (users, chats, form sessions)
2. `20261014090000_omera_identity.sql` — verified identity linked to Supabase Auth
3. `20261014091000_omera_request_limits.sql` — per-user request quotas
4. `20261014092000_omera_form_documents.sql` — immutable document metadata + review status (`document_sha256`)
5. `20261017000000_clerk_identity.sql` — Clerk user ids replace Supabase Auth linkage
6. `20261024090000_tighten_form_bucket.sql` — bucket aligned to 4 MB, PDF-only
7. `20261116124000_form_session_brief.sql` — `brief_json` briefing column
8. `20261116130000_form_bucket_10mb.sql` — bucket raised to 10 MB
9. `20261116220000_ensure_form_bucket.sql` — creates the bucket row if missing (10 MB, PDF-only)
10. `20261121120000_form_brief_and_20mb.sql` — ensures `brief_json`, bucket raised to 20 MB
11. `20261205120000_allow_spreadsheet_bucket.sql` — bucket MIME allow-list: PDF + Word + Excel
12. `20261206120000_quota_per_feature_daily.sql` — per-feature daily request quotas (`feature` column on `omera_request_counts`; chat and spreadsheet counters separate, reset at midnight UTC)

Final bucket state after migration 12: 20 000 000 bytes; MIME types
`application/pdf`, `application/msword`,
`application/vnd.openxmlformats-officedocument.wordprocessingml.document`,
`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.

Deploy coupling: apply these migrations with or before the code that stores
real Word/Excel MIME types (`7ab5348`), or Word/Excel uploads fail storage
and surface as 502 against a PDF-only bucket.
