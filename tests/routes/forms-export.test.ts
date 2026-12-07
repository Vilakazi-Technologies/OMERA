import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});
vi.mock("@/lib/auth/require-identity", () => ({
  requireIdentity: vi.fn(),
  isClerkUserId: (userId: string) => userId.startsWith("user_"),
}));
vi.mock("@/lib/limits/rate-limit", () => ({
  allowRequest: vi.fn(() => true),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(),
}));
vi.mock("@/lib/db/form-sessions", () => ({
  getFormSession: vi.fn(),
  updateFormSession: vi.fn(),
}));
import { requireIdentity } from "@/lib/auth/require-identity";
import { allowRequest } from "@/lib/limits/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { getFormSession, updateFormSession } from "@/lib/db/form-sessions";
import type {
  FormSessionRecord,
  StoredFormField,
} from "@/lib/db/form-sessions";
import {
  EXPORT_RESPONSE_LIMIT,
  GET,
} from "@/app/api/forms/sessions/[id]/export/route";
import { FORM_PDF_FILE_LIMIT } from "@/lib/forms/pdf-limits";

const SESSION_ID = "session-1";

async function fixturePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const form = pdf.getForm();
  const name = form.createTextField("full_name");
  name.enableRequired();
  name.addToPage(page, { x: 40, y: 700, width: 350, height: 24 });
  const method = form.createDropdown("method");
  method.addOptions(["Email", "Phone"]);
  method.addToPage(page, { x: 40, y: 600, width: 200, height: 24 });
  return pdf.save();
}

async function prefillFixturePdf(
  options: { nameRequired?: boolean } = {},
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const form = pdf.getForm();
  const name = form.createTextField("full_name");
  if (options.nameRequired !== false) name.enableRequired();
  name.setText("ISSUER VALUE");
  name.addToPage(page, { x: 40, y: 700, width: 350, height: 24 });
  const consent = form.createCheckBox("agree");
  consent.check();
  consent.addToPage(page, { x: 40, y: 650, width: 20, height: 20 });
  return pdf.save();
}

async function emptyOptionsPdf(
  options: { withTextField?: boolean } = {},
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const form = pdf.getForm();
  if (options.withTextField) {
    const name = form.createTextField("full_name");
    name.addToPage(page, { x: 40, y: 700, width: 350, height: 24 });
  }
  const method = form.createDropdown("method");
  method.addToPage(page, { x: 40, y: 600, width: 200, height: 24 });
  return pdf.save();
}

function sessionWithFields(
  bytes: Uint8Array,
  fields: StoredFormField[],
): FormSessionRecord {
  return { ...sessionFor(bytes, {}), fields, documentKind: "acroform" };
}

async function buildXlsxBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", "<workbook><sheets/></workbook>");
  zip.file(
    "xl/worksheets/sheet1.xml",
    "<worksheet><sheetData/></worksheet>",
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

function sessionFor(
  bytes: Uint8Array,
  values: { full_name?: string; method?: string },
): FormSessionRecord {
  return {
    id: SESSION_ID,
    fileName: "my form (1).pdf",
    storagePath: "omera-user-1/session-1/my_form.pdf",
    fields: [
      {
        id: "full_name",
        label: "Full name",
        type: "text",
        required: true,
        prompt: "What is your full name?",
        kind: "text",
        value: values.full_name,
      },
      {
        id: "method",
        label: "Contact method",
        type: "text",
        required: false,
        prompt: "How should we contact you?",
        kind: "choice",
        options: ["Email", "Phone"],
        value: values.method ?? "",
      },
    ],
    currentIndex: 2,
    languageId: "eng",
    documentSha256: createHash("sha256").update(bytes).digest("hex"),
    documentKind: "acroform",
    revision: 4,
    status: "review",
    brief: null,
  };
}

function downloadFor(bytes: Uint8Array | null) {
  return {
    storage: {
      from: () => ({
        download: async () =>
          bytes
            ? { data: new Blob([bytes as unknown as BlobPart]), error: null }
            : { data: null, error: new Error("not found") },
      }),
    },
  } as never;
}

function getRequest(): Request {
  return new Request(
    `https://omera.example/api/forms/sessions/${SESSION_ID}/export`,
    { headers: { Origin: "https://omera.example" } },
  );
}

const params = { params: Promise.resolve({ id: SESSION_ID }) };

beforeEach(() => {
  process.env["APP_ORIGIN"] = "https://omera.example";
  vi.mocked(allowRequest).mockReturnValue(true);
  vi.mocked(requireIdentity).mockResolvedValue({
    userId: "omera-user-1",
    authUserId: "auth-1",
  } as never);
  vi.mocked(updateFormSession).mockImplementation(
    async () => ({}) as never,
  );
});

afterEach(() => {
  delete process.env["APP_ORIGIN"];
});

it("a_missing_origin_is_forbidden", async () => {
  const response = await GET(
    new Request(
      `https://omera.example/api/forms/sessions/${SESSION_ID}/export`,
    ),
    params,
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toStrictEqual({ error: "ORIGIN_FORBIDDEN" });
  expect(vi.mocked(getFormSession)).not.toHaveBeenCalled();
});

it("a_completed_session_returns_a_pdf", async () => {
  const source = await fixturePdf();
  vi.mocked(getFormSession).mockResolvedValueOnce(
    sessionFor(source, { full_name: "Thendo", method: "Email" }),
  );
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/pdf");
  expect(response.headers.get("X-Form-Export-Mode")).toBe("acroform");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const disposition = response.headers.get("Content-Disposition") ?? "";
  expect(disposition).toContain("attachment");
  expect(disposition).toContain("-completed.pdf");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  expect(vi.mocked(updateFormSession)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
    { status: "completed" },
    { expectedRevision: 4 },
  );
});

it("the_pdf_contains_the_filled_values", async () => {
  const source = await fixturePdf();
  vi.mocked(getFormSession).mockResolvedValueOnce(
    sessionFor(source, { full_name: "Thendo", method: "Phone" }),
  );
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getPageCount()).toBe(1);
  expect(filled.getPages()[0].getSize()).toEqual({ width: 600, height: 800 });
  expect(filled.getForm().getFields().map((field) => field.getName())).toEqual(
    ["full_name", "method"],
  );
  expect(filled.getForm().getTextField("full_name").getText()).toBe("Thendo");
  expect(filled.getForm().getDropdown("method").getSelected()).toEqual([
    "Phone",
  ]);
});

it("a_missing_object_returns_404", async () => {
  const source = await fixturePdf();
  vi.mocked(getFormSession).mockResolvedValueOnce(
    sessionFor(source, { full_name: "Thendo" }),
  );
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(null));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(404);
  expect(await response.json()).toStrictEqual({ error: "OBJECT_NOT_FOUND" });
});

it("another_users_session_returns_404", async () => {
  vi.mocked(getFormSession).mockResolvedValueOnce(null);
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(404);
  expect(vi.mocked(getFormSession)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
  );
});

it("a_failed_fill_keeps_the_session_in_review", async () => {
  // The flow is complete first: every required field answered, session in
  // review. The fill then fails on its own (bytes the filler rejects),
  // proving the failure path independent of completeness validation.
  const corrupt = new TextEncoder().encode("not a pdf at all");
  vi.mocked(getFormSession).mockResolvedValueOnce(
    sessionFor(corrupt, { full_name: "Thendo", method: "Email" }),
  );
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(corrupt));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(422);
  expect(await response.json()).toStrictEqual({ error: "INVALID_PDF" });
  expect(vi.mocked(updateFormSession)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
    { status: "review" },
  );
});

it("a_flat_session_appends_an_answers_page", async () => {
  const source = await fixturePdf();
  const flatSession = {
    ...sessionFor(source, { full_name: "Thendo", method: "Email" }),
    documentKind: "flat" as const,
  };
  vi.mocked(getFormSession).mockResolvedValueOnce(flatSession);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("appendix");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getPageCount()).toBe(2);
});

it("a_hybrid_session_fills_widget_fields_and_appends_printed_answers", async () => {
  const source = await fixturePdf();
  const base = sessionFor(source, { full_name: "Thendo", method: "Email" });
  const hybridSession: FormSessionRecord = {
    ...base,
    fields: [
      base.fields[0],
      {
        id: "field_1_name_of_bidder",
        label: "Name of bidder",
        type: "text",
        required: false,
        prompt: "What should I enter for Name of bidder?",
        kind: "text",
        value: "Acme Bidder (Pty) Ltd",
      },
    ],
    documentKind: "acroform",
  };
  vi.mocked(getFormSession).mockResolvedValueOnce(hybridSession);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/pdf");
  expect(response.headers.get("X-Form-Export-Mode")).toBe("hybrid");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getForm().getTextField("full_name").getText()).toBe("Thendo");
  expect(filled.getPageCount()).toBeGreaterThan(1);
});

it("an_xlsx_session_exports_an_answers_only_pdf", async () => {
  const source = await buildXlsxBytes();
  const xlsxSession = {
    ...sessionFor(source, { full_name: "Thendo", method: "Email" }),
    fileName: "pricing.xlsx",
    storagePath: "omera-user-1/session-1/pricing.xlsx",
    documentKind: "flat" as const,
  };
  vi.mocked(getFormSession).mockResolvedValueOnce(xlsxSession);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("answers-pdf");
  expect(response.headers.get("Content-Type")).toBe("application/pdf");
  const disposition = response.headers.get("Content-Disposition") ?? "";
  expect(disposition).toContain("-completed.pdf");
  expect(disposition).not.toContain(".xlsx-completed");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
});

it("an_incomplete_session_is_rejected_before_filling", async () => {
  const source = await fixturePdf();
  vi.mocked(getFormSession).mockResolvedValueOnce(
    sessionFor(source, { full_name: "" }),
  );
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(422);
  expect(await response.json()).toStrictEqual({
    error: "MISSING_REQUIRED_VALUE",
  });
  expect(vi.mocked(updateFormSession)).toHaveBeenCalledWith(
    SESSION_ID,
    "omera-user-1",
    { status: "review" },
  );
});

it("a_session_omitting_a_required_widget_falls_back_to_the_appendix", async () => {
  const source = await fixturePdf();
  const base = sessionFor(source, { full_name: "Thendo", method: "Email" });
  // The user was never asked about the required `full_name` widget, so the
  // stored session omits it entirely while the PDF still requires it.
  const session: FormSessionRecord = { ...base, fields: [base.fields[1]] };
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("appendix");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  const filled = await PDFDocument.load(bytes);
  expect(filled.getPageCount()).toBe(2);
});

it("a_flat_session_with_non_pdf_bytes_exports_an_answers_only_pdf", async () => {
  const source = new TextEncoder().encode("plain text, not a pdf");
  const flatSession = {
    ...sessionFor(source, { full_name: "Thendo", method: "Email" }),
    documentKind: "flat" as const,
  };
  vi.mocked(getFormSession).mockResolvedValueOnce(flatSession);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("answers-pdf");
  expect(response.headers.get("Content-Type")).toBe("application/pdf");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
});

it("a_flat_session_from_an_encrypted_original_exports_an_answers_only_pdf", async () => {
  // Password test1234 fixture: flat sessions store the still-encrypted
  // original; export must not try to decrypt it — the answers-only PDF
  // fallback (appendix load fails on encrypted bytes) is the 200 path.
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const source = new Uint8Array(
    readFileSync(join(process.cwd(), "tests/fixtures/encrypted-form.pdf")),
  );
  const flatSession = {
    ...sessionFor(source, { full_name: "Thendo", method: "Email" }),
    documentKind: "flat" as const,
  };
  vi.mocked(getFormSession).mockResolvedValueOnce(flatSession);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("answers-pdf");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  const filled = await PDFDocument.load(bytes);
  expect(filled.getPageCount()).toBeGreaterThanOrEqual(1);
});

it("the_export_response_limit_exceeds_the_upload_limit", () => {
  expect(EXPORT_RESPONSE_LIMIT).toBeGreaterThan(FORM_PDF_FILE_LIMIT);
});

it("a_docx_export_does_not_require_the_appendix_font", async () => {
  const mockedReadFile = vi.mocked(readFile);
  const delegate = mockedReadFile.getMockImplementation();
  mockedReadFile.mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]).includes("NotoSans")) {
      throw new Error("ENOENT font");
    }
    return (delegate as (...a: unknown[]) => unknown)(...args);
  }) as never);
  try {
    const source = await buildXlsxBytes();
    const docxSession = {
      ...sessionFor(source, { full_name: "Thendo", method: "Email" }),
      fileName: "letter.docx",
      storagePath: "omera-user-1/session-1/letter.docx",
      documentKind: "flat" as const,
    };
    vi.mocked(getFormSession).mockResolvedValueOnce(docxSession);
    vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
    const response = await GET(getRequest(), params);
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Form-Export-Mode")).toBe("docx");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.slice(0, 2)).toEqual(new Uint8Array([0x50, 0x4b]));
  } finally {
    if (delegate) mockedReadFile.mockImplementation(delegate as never);
  }
});

it("a_failed_completed_status_write_still_returns_the_download", async () => {
  const source = await fixturePdf();
  vi.mocked(getFormSession).mockResolvedValueOnce(
    sessionFor(source, { full_name: "Thendo", method: "Email" }),
  );
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  vi.mocked(updateFormSession).mockRejectedValueOnce(new Error("DB_DOWN"));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
});

it("a_completed_write_revision_conflict_still_returns_the_download", async () => {
  const source = await fixturePdf();
  const session = sessionFor(source, {
    full_name: "Thendo",
    method: "Email",
  });
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const conflict = new Error("REVISION_CONFLICT");
  conflict.name = "RevisionConflictError";
  Object.assign(conflict, { code: "REVISION_CONFLICT", status: 409 });
  vi.mocked(updateFormSession).mockRejectedValueOnce(conflict);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await GET(getRequest(), params);
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    // The CAS predicate is what was passed for the completed write.
    expect(vi.mocked(updateFormSession)).toHaveBeenCalledWith(
      SESSION_ID,
      "omera-user-1",
      { status: "completed" },
      { expectedRevision: session.revision },
    );
    // Name-only logging on the conflict (no message / payload leakage).
    expect(errorSpy).toHaveBeenCalledWith(
      "[forms/export] COMPLETED_STATUS_UPDATE_FAILED",
      "RevisionConflictError",
    );
  } finally {
    errorSpy.mockRestore();
  }
});

it("an_untouched_prefilled_text_widget_keeps_its_issuer_value", async () => {
  const source = await prefillFixturePdf();
  const session = sessionWithFields(source, [
    {
      id: "full_name",
      label: "Full name",
      type: "text",
      required: false,
      prompt: "What is your full name?",
      kind: "text",
      initialValue: "ISSUER VALUE",
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("acroform");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getForm().getTextField("full_name").getText()).toBe(
    "ISSUER VALUE",
  );
});

it("an_untouched_prechecked_checkbox_stays_checked", async () => {
  const source = await prefillFixturePdf();
  const session = sessionWithFields(source, [
    {
      id: "agree",
      label: "Agree",
      type: "text",
      required: false,
      prompt: "Do you agree?",
      kind: "checkbox",
      initialValue: true,
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getForm().getCheckBox("agree").isChecked()).toBe(true);
});

it("an_explicitly_blanked_prefilled_field_stays_blank", async () => {
  const source = await prefillFixturePdf({ nameRequired: false });
  const session = sessionWithFields(source, [
    {
      id: "full_name",
      label: "Full name",
      type: "text",
      required: false,
      prompt: "What is your full name?",
      kind: "text",
      initialValue: "ISSUER VALUE",
      value: "",
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getForm().getTextField("full_name").getText() ?? "").toBe("");
});

it("a_required_untouched_field_with_an_initial_value_exports", async () => {
  const source = await prefillFixturePdf();
  const session = sessionWithFields(source, [
    {
      id: "full_name",
      label: "Full name",
      type: "text",
      required: true,
      prompt: "What is your full name?",
      kind: "text",
      initialValue: "ISSUER VALUE",
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getForm().getTextField("full_name").getText()).toBe(
    "ISSUER VALUE",
  );
});

it("a_required_untouched_field_with_an_empty_initial_is_rejected", async () => {
  const source = await fixturePdf();
  const session = sessionWithFields(source, [
    {
      id: "full_name",
      label: "Full name",
      type: "text",
      required: true,
      prompt: "What is your full name?",
      kind: "text",
      initialValue: "",
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(422);
  expect(await response.json()).toStrictEqual({
    error: "MISSING_REQUIRED_VALUE",
  });
});

it("a_dropdown_with_no_options_exports_via_the_answers_appendix", async () => {
  const source = await emptyOptionsPdf();
  const session = sessionWithFields(source, [
    {
      id: "method",
      label: "Contact method",
      type: "text",
      required: false,
      prompt: "How should we contact you?",
      kind: "text",
      initialValue: "",
      value: "Carrier pigeon",
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(["hybrid", "appendix"]).toContain(
    response.headers.get("X-Form-Export-Mode"),
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  const filled = await PDFDocument.load(bytes);
  expect(filled.getPageCount()).toBe(2);
});

it("a_clerk_fallback_identity_fails_closed", async () => {
  vi.mocked(requireIdentity).mockResolvedValueOnce({
    userId: "user_clerkfallback1",
    authUserId: "user_clerkfallback1",
  } as never);
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(503);
  expect(await response.json()).toStrictEqual({
    error: "SERVICE_UNAVAILABLE",
  });
  expect(vi.mocked(getFormSession)).not.toHaveBeenCalled();
});

it("export_is_rate_limited", async () => {
  vi.mocked(allowRequest).mockReturnValue(false);
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(429);
  expect(await response.json()).toStrictEqual({ error: "RATE_LIMITED" });
  expect(vi.mocked(allowRequest)).toHaveBeenCalledWith(
    "forms-export:omera-user-1",
    20,
    60_000,
  );
  expect(vi.mocked(getFormSession)).not.toHaveBeenCalled();
});

it("an_optionless_dropdown_with_other_widgets_exports_hybrid", async () => {
  const source = await emptyOptionsPdf({ withTextField: true });
  const session = sessionWithFields(source, [
    {
      id: "full_name",
      label: "Full name",
      type: "text",
      required: false,
      prompt: "What is your full name?",
      kind: "text",
      initialValue: "",
      value: "Thendo",
    },
    {
      id: "method",
      label: "Contact method",
      type: "text",
      required: false,
      prompt: "How should we contact you?",
      kind: "text",
      initialValue: "",
      value: "Carrier pigeon",
    },
  ]);
  vi.mocked(getFormSession).mockResolvedValueOnce(session);
  vi.mocked(getSupabaseAdmin).mockReturnValueOnce(downloadFor(source));
  const response = await GET(getRequest(), params);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Form-Export-Mode")).toBe("hybrid");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const filled = await PDFDocument.load(bytes);
  expect(filled.getForm().getTextField("full_name").getText()).toBe("Thendo");
  expect(filled.getPageCount()).toBe(2);
});
