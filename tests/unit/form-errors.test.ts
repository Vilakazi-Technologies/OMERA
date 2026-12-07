import { expect, it } from "vitest";
import {
  formErrorMessage,
  formUploadFailure,
  NO_FILL_IN_PLACES_MESSAGE,
  scanNeedsVisionMessage,
} from "@/lib/forms/form-errors";

it("never mentions AcroForm or fillable jargon", () => {
  const codes = [
    "NO_FILLABLE_FIELDS",
    "UNREADABLE_DOCUMENT",
    "ENCRYPTED_PDF",
    "UNSUPPORTED_XFA",
    "FORM_INFERENCE_FAILED",
    "MALFORMED_PDF",
    "UNAUTHORIZED",
    "PDF_PAGE_LIMIT",
    "FILE_TOO_LARGE",
    "REQUEST_TOO_LARGE",
    "RATE_LIMITED",
    "SESSION_CREATE_FAILED",
    "ANALYZE_TIMEOUT",
  ];
  for (const code of codes) {
    const message = formErrorMessage(code, "fallback");
    expect(message).not.toMatch(/acroform/i);
    expect(message).not.toMatch(/fillable/i);
    expect(message.length).toBeGreaterThan(20);
  }
});

it("keeps scan, password, size, AI, storage, and sign-in as distinct copy", () => {
  const scan = formErrorMessage("UNREADABLE_DOCUMENT", "fallback");
  const password = formErrorMessage("ENCRYPTED_PDF", "fallback");
  const size = formErrorMessage("FILE_TOO_LARGE", "fallback");
  const ai = formErrorMessage("FORM_INFERENCE_FAILED", "fallback");
  const storage = formErrorMessage("SESSION_CREATE_FAILED", "fallback");
  const signIn = formErrorMessage("UNAUTHORIZED", "fallback");
  const messages = [scan, password, size, ai, storage, signIn];
  expect(new Set(messages).size).toBe(6);
  expect(scan).toMatch(/scan|text/i);
  expect(scan).not.toMatch(/password/i);
  expect(password).toMatch(/password/i);
  expect(password).not.toMatch(/4\.5 MB|20 MB/i);
  expect(size).toMatch(/20 MB/i);
  expect(ai).toMatch(/AI is busy/i);
  expect(storage).toMatch(/database|storage/i);
  expect(signIn).toMatch(/sign in/i);
});

it("aligns XFA copy with the questions-and-answers fallback", () => {
  const message = formErrorMessage("UNSUPPORTED_XFA", "fallback");
  expect(message).toMatch(/cannot fill in place/i);
  expect(message).toMatch(/answers pages/i);
  expect(message).not.toMatch(/Export it as a regular PDF/i);
});

it("maps HTML platform failures to a real code instead of the old combined fallback", () => {
  expect(formUploadFailure(413, {}).code).toBe("FILE_TOO_LARGE");
  expect(formUploadFailure(504, {}).code).toBe("ANALYZE_TIMEOUT");
  expect(formUploadFailure(502, {}).code).toBe("SERVICE_UNAVAILABLE");
  expect(formUploadFailure(500, {}).code).toBe("ANALYZE_FAILED");
  expect(formUploadFailure(429, {}).code).toBe("RATE_LIMITED");
  expect(formUploadFailure(422, { error: "UNREADABLE_DOCUMENT" }).code).toBe(
    "UNREADABLE_DOCUMENT",
  );
  expect(formUploadFailure(502, { error: "SESSION_CREATE_FAILED" }).message).toMatch(
    /database|storage/i,
  );
  expect(formErrorMessage("UPLOAD_FAILED", "fallback")).not.toMatch(
    /unlock|print/i,
  );
  expect(formErrorMessage("ANALYZE_FAILED", "fallback")).not.toMatch(
    /unlock|print/i,
  );
});

it("uses a human fallback without fillable jargon", () => {
  expect(formErrorMessage("WEIRD", "Omera could not finish this upload.")).toBe(
    "Omera could not finish this upload.",
  );
});

it("describes a thin scan without naming any server configuration", () => {
  const message = scanNeedsVisionMessage();
  expect(message).not.toMatch(/OPENROUTER_API_KEY|_API_KEY|env/i);
  expect(message).toMatch(/scan/i);
  expect(message).toMatch(/text layer|too thin/i);
  expect(message).toMatch(/clearer|original/i);
  expect(message).not.toMatch(/can't be read|cannot be read|format not accepted/i);
});

it("keeps password, format, and size errors instructive", () => {
  // Password copy changed with the password prompt: enter it here instead
  // of being told to remove it elsewhere; it is never saved, and a wrong
  // password can simply be checked and retried.
  expect(formErrorMessage("ENCRYPTED_PDF", "fallback")).toMatch(/password/i);
  expect(formErrorMessage("ENCRYPTED_PDF", "fallback")).toMatch(/never saved/i);
  expect(formErrorMessage("ENCRYPTED_PDF", "fallback")).toMatch(/wrong/i);
  expect(formErrorMessage("UNSUPPORTED_FORMAT", "fallback")).toMatch(
    /PDF.*Word.*Excel|Word document/i,
  );
  expect(formErrorMessage("FILE_TOO_LARGE", "fallback")).toMatch(/20 MB/);
});

it("briefs a document honestly when there are no fill-in places", () => {
  expect(NO_FILL_IN_PLACES_MESSAGE).toMatch(/^Omera /);
  expect(NO_FILL_IN_PLACES_MESSAGE).toMatch(/no fill-in blanks/i);
  expect(NO_FILL_IN_PLACES_MESSAGE).toMatch(/briefing/i);
  expect(NO_FILL_IN_PLACES_MESSAGE).not.toMatch(/upload a form/i);
  expect(NO_FILL_IN_PLACES_MESSAGE).not.toMatch(/Omero|Omira/);
  expect(formErrorMessage("NO_FILLABLE_FIELDS", "fallback")).toBe(
    NO_FILL_IN_PLACES_MESSAGE,
  );
});
