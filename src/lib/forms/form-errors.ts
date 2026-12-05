import { FORM_PDF_FILE_LIMIT_MB } from "@/lib/forms/pdf-limits";

/** Server env var for the OpenRouter vision route that reads scanned pages. */
export const VISION_KEY_ENV_VAR = "OPENROUTER_API_KEY";

/**
 * A scan still returns whatever text was extracted. This names the missing
 * key instead of telling the person the file cannot be read.
 */
export function scanNeedsVisionKeyMessage(): string {
  return `This scan needs the vision key before the page images can be read. Set ${VISION_KEY_ENV_VAR} on the server. The briefing includes whatever text could be extracted, and any questions found there can still be answered.`;
}

/** Shown on the briefing when a readable PDF has no questions to complete. */
export const NO_FILL_IN_PLACES_MESSAGE =
  "Omera read this document and briefed it below. It has no fill-in blanks, so there is nothing to complete in place — the briefing explains what the document is about and what it asks.";

/**
 * Shown when an XFA form is read through its printed questions instead of
 * its widgets: the bidder answers questions here and downloads completed
 * answers pages alongside the original.
 */
export const XFA_FALLBACK_MESSAGE =
  "This form uses a special format (XFA) that Omera cannot fill in place, so Omera read the questions printed on it instead. Answer the questions here, then download the completed answers pages with your answers.";

/** User-facing copy for form API error codes. */
export function formErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case "UNREADABLE_DOCUMENT":
      return "If this PDF is a scan or a photo of pages, the text is hard to use. Export a clearer copy or photograph each page in good light, then upload again.";
    case "NO_FILLABLE_FIELDS":
      return NO_FILL_IN_PLACES_MESSAGE;
    case "PDF_PAGE_LIMIT":
      return "This PDF is longer than Omera can fill in place (40 pages). Upload the returnable forms section, or a pack of at most 80 pages so Omera can still brief you and add an answers page.";
    case "INVALID_PDF_SIZE":
    case "FILE_TOO_LARGE":
    case "REQUEST_TOO_LARGE":
      return `This PDF is larger than the ${FORM_PDF_FILE_LIMIT_MB} MB upload limit (the host may still block files above about 4.5 MB). Compress it or split the tender pack, then try again.`;
    case "ENCRYPTED_PDF":
      return "This PDF is password-protected. Remove the password in your PDF app (unlock it), then upload the unlocked copy.";
    case "UNSUPPORTED_XFA":
      return "This PDF uses a special form format we cannot complete yet. Export it as a regular PDF from Adobe or your browser, then upload that file.";
    case "FORM_INFERENCE_FAILED":
    case "CHAT_UNAVAILABLE":
      return "Omera could not read this form right now (the AI is busy). Wait a moment and try again.";
    case "FORM_TRANSLATION_FAILED":
      return "Omera could not read the field labels right now. Wait a moment and try again.";
    case "MALFORMED_PDF":
    case "INVALID_PDF":
      return "This file does not look like a usable PDF. Try exporting or printing it to PDF again.";
    case "FORMS_STORAGE_UNAVAILABLE":
      return "Form storage is not configured on the server. Supabase is required for upload and export.";
    case "STORAGE_UPLOAD_FAILED":
    case "SESSION_CREATE_FAILED":
      return "The file was read, but storage or the database did not finish the session. This is not a scan or password problem — try again in a minute.";
    case "INCOMPLETE_FORM":
    case "MISSING_REQUIRED_VALUE":
    case "REQUIRED_FIELD":
      return "Some required fields are still empty. Complete every required answer, then download again.";
    case "UNSUPPORTED_CHARACTER":
      return "An answer uses characters this PDF font cannot display. Try simpler spelling or English for that field.";
    case "UNAUTHORIZED":
      return "Sign in to Omera, then upload your form again.";
    case "ORIGIN_FORBIDDEN":
      return "This session could not be verified. Refresh the page, sign in, and try again.";
    case "QUOTA_EXCEEDED":
    case "RATE_LIMITED":
      return "Too many requests right now. Wait a minute and try again.";
    case "SERVICE_UNAVAILABLE":
      return "Omera is temporarily unavailable. Check AI keys on Vercel and try again.";
    case "ANALYZE_TIMEOUT":
      return "Reading this PDF took too long. Upload a smaller file or the returnable forms section only, then try again.";
    case "ANALYZE_FAILED":
      return "Omera hit a server error while reading this PDF. Try again in a minute. This is not a password or file-size problem.";
    case "PDF_FIELD_LIMIT":
      return "This form has more questions than Omera can take in one pass. Upload the returnable section only, then try again.";
    case "UNSUPPORTED_FORMAT":
      return "Choose a PDF, a Word document, or an Excel spreadsheet (.pdf, .doc, .docx, or .xlsx).";
    case "INVALID_MULTIPART":
    case "NO_FILE":
    case "EMPTY_FILE":
      return "Choose the PDF, Word, or Excel file again and retry.";
    case "NETWORK_ERROR":
      return "The upload did not reach Omera. Check your connection and try again.";
    case "UPLOAD_FAILED":
      return "Omera could not finish this upload. Try again in a moment and check the error code below.";
    default:
      return fallback;
  }
}

export function formUploadFailure(
  status: number,
  body: { error?: unknown },
): { message: string; code: string } {
  const fromBody = typeof body.error === "string" ? body.error.trim() : "";
  const code =
    fromBody ||
    (status === 413
      ? "FILE_TOO_LARGE"
      : status === 429
        ? "RATE_LIMITED"
        : status === 401 || status === 403 || status === 404
          ? "UNAUTHORIZED"
          : status === 504 || status === 408
            ? "ANALYZE_TIMEOUT"
            : status === 503 || status === 502
              ? "SERVICE_UNAVAILABLE"
              : status === 500
                ? "ANALYZE_FAILED"
                : "UPLOAD_FAILED");
  return {
    code,
    message: formErrorMessage(
      code,
      "Omera could not finish this upload. Try again in a moment and check the error code below.",
    ),
  };
}

export function missingRequiredFields(
  fields: { id: string; label: string; required: boolean; value?: string | boolean }[],
): { id: string; label: string }[] {
  return fields
    .filter((field) => {
      if (!field.required) return false;
      if (typeof field.value === "boolean") return field.value !== true;
      if (typeof field.value === "string") return !field.value.trim();
      return true;
    })
    .map((field) => ({ id: field.id, label: field.label }));
}
