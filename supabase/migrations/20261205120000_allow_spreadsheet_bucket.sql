-- Must apply with/before code commit 7ab5348 (stores real Word/Excel MIME types) or uploads 502.
-- Spreadsheet originals (.xlsx) are now accepted as form documents and
-- stored under their real MIME type. The effective allow-list from
-- 20261116220000_ensure_form_bucket.sql was array['application/pdf'];
-- add the spreadsheet mime, and restore the Word mimes (present in the
-- original 20261005100000 bucket) now that Word originals are also
-- stored under their real types instead of as application/pdf.
update storage.buckets
set allowed_mime_types = array[
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]
where id = 'omera-forms';
