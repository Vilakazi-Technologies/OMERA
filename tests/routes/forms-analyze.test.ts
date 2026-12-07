import { createHash } from "node:crypto";
import JSZip from "jszip";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-identity", () => ({
  requireIdentity: vi.fn(),
  isClerkUserId: (userId: string) => userId.startsWith("user_"),
}));
vi.mock("@/lib/auth/request-origin", () => ({
  requireRequestOrigin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: vi.fn(),
  isSupabaseConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/forms/pdf-fields", () => ({
  inspectPdfFields: vi.fn(),
}));
vi.mock("@/lib/forms/extract-fields", () => ({
  extractFormFields: vi.fn(),
}));
vi.mock("@/lib/forms/infer-form-fields", () => ({
  inferFormFieldsFromDocument: vi.fn(),
}));
vi.mock("@/lib/forms/pdf-text", () => ({
  extractPdfDocument: vi.fn(),
}));
vi.mock("@/lib/forms/document-brief", () => ({
  buildDocumentBrief: vi.fn(),
}));
vi.mock("@/lib/db/form-sessions", () => ({
  createFormSession: vi.fn(),
}));
vi.mock("@/lib/limits/rate-limit", () => ({
  allowRequest: vi.fn(() => true),
}));
vi.mock("@/lib/forms/infer-from-text", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/forms/infer-from-text")>();
  return {
    ...actual,
    inferFieldsFromExtractedText: vi.fn(actual.inferFieldsFromExtractedText),
  };
});
import { requireIdentity } from "@/lib/auth/require-identity";
import { allowRequest } from "@/lib/limits/rate-limit";
import { inferFieldsFromExtractedText } from "@/lib/forms/infer-from-text";
import { requireRequestOrigin } from "@/lib/auth/request-origin";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { inspectPdfFields } from "@/lib/forms/pdf-fields";
import { extractFormFields } from "@/lib/forms/extract-fields";
import { inferFormFieldsFromDocument } from "@/lib/forms/infer-form-fields";
import { extractPdfDocument } from "@/lib/forms/pdf-text";
import { buildDocumentBrief } from "@/lib/forms/document-brief";
import { createFormSession, type StoredFormField } from "@/lib/db/form-sessions";
import { POST } from "@/app/api/forms/analyze/route";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";

const BRIEF = {
  title: "Leave application",
  documentKind: "application" as const,
  summary: "Staff leave form.",
  eligibility: "Employees.",
  deadlines: [],
  requiredAttachments: [],
  actionsNow: ["Complete the applicant details."],
  implications: [],
  fillableSections: ["Applicant details"],
  sections: ["Applicant details"],
  keyFacts: [],
  parties: [],
  whatWasRead: {
    pagesRead: 1,
    pageCount: 1,
    truncated: false,
    note: "Omera read all 1 page that could be extracted as text.",
  },
};

const PDF_BYTES = new Uint8Array([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3,
]);

const PRIVACY_MARKER = "SECRET_MARKER_analyze_7c2e";

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function buildXlsxBytes(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Qty</t></is></c><c r="C1" t="inlineStr"><is><t>Unit price</t></is></c></row>` +
      `<row r="2"><c r="A2" t="inlineStr"><is><t>Widget</t></is></c><c r="B2" t="inlineStr"><is><t>2</t></is></c><c r="C2" t="inlineStr"><is><t>12.5</t></is></c></row>` +
      `<row r="3"><c r="A3" t="inlineStr"><is><t>Gadget</t></is></c><c r="B3" t="inlineStr"><is><t>1</t></is></c><c r="C3" t="inlineStr"><is><t>4</t></is></c></row>` +
      `</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const DEFS = [
  { id: "full_name", kind: "text", required: true, initialValue: "" },
];

const INTERPRETED: StoredFormField[] = [
  {
    id: "full_name",
    label: "Full name",
    type: "text",
    required: true,
    prompt: "What should I enter for Full name?",
    kind: "text",
  },
];

function postPdf(
  bytes: Uint8Array,
  options: {
    fileName?: string;
    mime?: string;
    languageId?: string;
    password?: string;
  } = {},
): Request {
  const form = new FormData();
  form.append(
    "file",
    new File([bytes as unknown as BlobPart], options.fileName ?? "form.pdf", {
      type: options.mime ?? "application/pdf",
    }),
  );
  if (options.languageId) form.append("languageId", options.languageId);
  if (options.password) form.append("password", options.password);
  return new Request("https://omera.example/api/forms/analyze", {
    method: "POST",
    body: form,
  });
}

function fakeBucket(state: {
  uploaded: string[];
  removed: string[];
  contentTypes: string[];
  failUpload?: boolean;
  uploadError?: unknown;
  failRemove?: boolean;
  removeError?: unknown;
}) {
  return {
    upload: vi.fn(
      async (
        path: string,
        _bytes?: unknown,
        opts?: { contentType?: string },
      ) => {
        if (state.failUpload) {
          return { error: state.uploadError ?? new Error("disk full") };
        }
        state.uploaded.push(path);
        state.contentTypes.push(opts?.contentType ?? "");
        return { error: null };
      },
    ),
    remove: vi.fn(async (paths: string[]) => {
      state.removed.push(...paths);
      if (state.failRemove) {
        return { error: state.removeError ?? new Error("remove failed") };
      }
      return { error: null };
    }),
  };
}

const bucketState = {
  uploaded: [] as string[],
  removed: [] as string[],
  contentTypes: [] as string[],
  failUpload: false,
  uploadError: undefined as unknown,
  failRemove: false,
  removeError: undefined as unknown,
};

beforeEach(() => {
  bucketState.uploaded.length = 0;
  bucketState.removed.length = 0;
  bucketState.contentTypes.length = 0;
  bucketState.failUpload = false;
  bucketState.uploadError = undefined;
  bucketState.failRemove = false;
  bucketState.removeError = undefined;
  vi.mocked(allowRequest).mockReturnValue(true);
  vi.mocked(inferFieldsFromExtractedText).mockClear();
  vi.mocked(requireIdentity).mockResolvedValue({
    userId: "omera-user-1",
    authUserId: "auth-1",
  } as never);
  vi.mocked(requireRequestOrigin).mockReturnValue(undefined);
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    storage: { from: () => fakeBucket(bucketState) },
  } as never);
  vi.mocked(inspectPdfFields).mockResolvedValue(DEFS as never);
  vi.mocked(extractFormFields).mockResolvedValue(INTERPRETED as never);
  vi.mocked(inferFormFieldsFromDocument).mockReset();
  vi.mocked(extractPdfDocument).mockResolvedValue({
    pages: [{ pageNumber: 1, text: "Full name: ______" }],
    text: "Full name: ______",
    totalPages: 1,
    truncated: false,
  });
  vi.mocked(buildDocumentBrief).mockResolvedValue(BRIEF);
  vi.mocked(createFormSession).mockImplementation(async (input) => ({
    id: "session-1",
    fileName: input.fileName,
    fields: input.fields,
    currentIndex: 0,
    languageId: input.languageId,
    storagePath: input.storagePath ?? null,
    documentSha256: input.documentSha256 ?? null,
    documentKind: input.documentKind ?? "acroform",
    revision: 1,
    status: "in_progress",
    brief: input.brief ?? BRIEF,
  }) as never);
});

it("passes language and page coverage into the briefing", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: Array.from({ length: 80 }, (_, index) => ({
      pageNumber: index + 1,
      text: "tender",
    })),
    text: "Invitation to tender",
    totalPages: 120,
    truncated: true,
  });
  const response = await POST(postPdf(PDF_BYTES, { languageId: "zul" }));
  expect(response.status).toBe(201);
  expect(vi.mocked(buildDocumentBrief).mock.calls[0][1]).toMatchObject({
    languageId: "zul",
    pagesRead: 80,
    pageCount: 120,
    truncated: true,
  });
});

it("acroform_analyze_returns_brief_and_fields", async () => {
  const response = await POST(postPdf(PDF_BYTES, { fileName: "gauteng-tender.pdf" }));
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    brief: unknown;
    fields: unknown[];
    hasFillableQuestions: boolean;
  };
  expect(body.brief).toEqual(BRIEF);
  expect(body.fields).toStrictEqual(INTERPRETED);
  expect(body.hasFillableQuestions).toBe(true);
  expect(vi.mocked(buildDocumentBrief)).toHaveBeenCalled();
  expect(vi.mocked(buildDocumentBrief).mock.calls[0][1]).toMatchObject({
    fileName: "gauteng-tender.pdf",
    fields: [{ label: "Full name", kind: "text" }],
  });
});

it("still_returns_a_heuristic_brief_when_brief_ai_throws", async () => {
  vi.mocked(buildDocumentBrief).mockRejectedValueOnce(new Error("CHAT_UNAVAILABLE"));
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const body = (await response.json()) as { brief: { summary?: string; title?: string } };
  expect(body.brief?.title ?? body.brief?.summary).toBeTruthy();
  const created = vi.mocked(createFormSession).mock.calls.at(-1)?.[0] as {
    brief: { summary: string; fillableSections: string[] };
  };
  expect(created.brief.summary).toMatch(/Full name|fill-in question/i);
});

it("a_valid_pdf_creates_a_session", async () => {
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    sessionId: string;
    fields: unknown[];
    revision: number;
    status: string;
  };
  expect(body.sessionId).toBe("session-1");
  expect(body.fields).toStrictEqual(INTERPRETED);
  expect(body.revision).toBe(1);
  expect(body.status).toBe("in_progress");
  expect(
    (body as { hasFillableQuestions?: boolean }).hasFillableQuestions,
  ).toBe(true);
  expect(bucketState.uploaded).toHaveLength(1);
  expect(bucketState.uploaded[0]).toContain("omera-user-1/");
  const created = vi.mocked(createFormSession).mock.calls[0][0] as unknown as Record<string, unknown>;
  expect(created.storagePath).toBe(bucketState.uploaded[0]);
  expect(created.documentSha256).toBe(
    createHash("sha256").update(PDF_BYTES).digest("hex"),
  );
  expect(created.documentKind).toBe("acroform");
  expect(created.brief).toEqual(BRIEF);
});

it("a named pdf that is not a real pdf is still briefed from its text", async () => {
  const response = await POST(
    postPdf(new TextEncoder().encode("definitely not a pdf")),
  );
  expect(response.status).toBe(201);
  expect(vi.mocked(inspectPdfFields)).not.toHaveBeenCalled();
  expect(vi.mocked(createFormSession)).toHaveBeenCalled();
  const body = (await response.json()) as { message: string };
  expect(body.message).not.toMatch(/format not accepted|can't be read|cannot be read/i);
});

it("a_scan_falls_back_to_inference_when_ai_finds_fields", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce(INTERPRETED);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    documentKind: string;
  };
  expect(created.documentKind).toBe("flat");
});

it("a_valid_pdf_with_no_blanks_still_starts_a_session", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce([]);
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: [],
    text: "",
    totalPages: 1,
    truncated: false,
  });
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    hasFillableQuestions: boolean;
    fields: unknown[];
    message: string;
  };
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    fields: { id: string }[];
  };
  expect(created.fields).toEqual([]);
  expect(body.fields).toEqual([]);
  expect(body.hasFillableQuestions).toBe(false);
  expect(body.message).toMatch(/no fill-in blanks/i);
  expect(bucketState.uploaded).toHaveLength(1);
});

it("a_long_pack_without_acroform_is_inferred_not_rejected", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce(INTERPRETED);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    documentKind: string;
    brief: unknown;
  };
  expect(created.documentKind).toBe("flat");
  expect(created.brief).toEqual(BRIEF);
});

it("readable_text_with_no_blanks_still_creates_a_briefing_session", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce([]);
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: [{ pageNumber: 1, text: "Invitation to tender for accounting services. Closing date 12 December 2026." }],
    text: "Invitation to tender for accounting services. Closing date 12 December 2026.",
    totalPages: 12,
    truncated: false,
  });
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    fields: { id: string }[];
    brief: unknown;
  };
  expect(created.brief).toEqual(BRIEF);
  expect(created.fields).toEqual([]);
  const body = (await response.json()) as {
    hasFillableQuestions: boolean;
    message: string;
  };
  expect(body.hasFillableQuestions).toBe(false);
  expect(body.message).toMatch(/no fill-in blanks/i);
});

async function xfaPdfBytes(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Name: ______", { x: 40, y: 700, size: 12, font });
  pdf.getForm().acroForm.dict.set(
    PDFName.of("XFA"),
    pdf.context.obj("<xfa>structural fixture</xfa>"),
  );
  return pdf.save({ updateFieldAppearances: false });
}

it("an_xfa_form_falls_back_to_questions_and_answers_pages", async () => {
  // Real inspect throws UNSUPPORTED_XFA on the XFA fixture (see
  // pdf-fields tests); extract returns the drawn labeled blank.
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(new Error("UNSUPPORTED_XFA"));
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce(INTERPRETED);
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: [{ pageNumber: 1, text: "Name: ______" }],
    text: "Name: ______",
    totalPages: 1,
    truncated: false,
  });
  const response = await POST(
    postPdf(await xfaPdfBytes(), { fileName: "xfa-form.pdf" }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    fields: unknown[];
    message: string;
  };
  expect(body.fields.length).toBeGreaterThanOrEqual(1);
  expect(body.message).toMatch(/questions/i);
  expect(body.message).toMatch(/answers pages/i);
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    documentKind: string;
  };
  expect(created.documentKind).toBe("flat");
});

it("an_xfa_form_with_no_found_questions_keeps_the_no_fill_in_places_message", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(new Error("UNSUPPORTED_XFA"));
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce([]);
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: [{ pageNumber: 1, text: "" }],
    text: "",
    totalPages: 1,
    truncated: false,
  });
  const response = await POST(
    postPdf(await xfaPdfBytes(), { fileName: "xfa-form.pdf" }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    fields: unknown[];
    message: string;
  };
  expect(body.fields).toEqual([]);
  expect(body.message).toMatch(/no fill-in blanks/i);
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    documentKind: string;
  };
  expect(created.documentKind).toBe("flat");
});

it("an_encrypted_pdf_is_rejected_without_inference", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(new Error("ENCRYPTED_PDF"));
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(422);
  expect(await response.json()).toStrictEqual({ error: "ENCRYPTED_PDF" });
  expect(vi.mocked(inferFormFieldsFromDocument)).not.toHaveBeenCalled();
});

it("an_encrypted_pdf_with_a_password_creates_a_flat_session_without_inspecting_or_echoing_it", async () => {
  const PW = "S3cretPW-must-not-leak";
  vi.mocked(extractPdfDocument).mockImplementation(
    async (...args: unknown[]) => {
      const opts = args[1] as { password?: string } | undefined;
      if (opts?.password !== PW) throw new Error("ENCRYPTED_PDF");
      return {
        pages: [{ pageNumber: 1, text: "Full name: ______" }],
        text: "Full name: ______",
        totalPages: 1,
        truncated: false,
      };
    },
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce(INTERPRETED);
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await POST(postPdf(PDF_BYTES, { password: PW }));
  expect(response.status).toBe(201);
  const bodyText = JSON.stringify(await response.json());
  expect(bodyText).not.toContain(PW);
  expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(PW);
  spy.mockRestore();
  expect(vi.mocked(inspectPdfFields)).not.toHaveBeenCalled();
  expect(vi.mocked(extractPdfDocument)).toHaveBeenCalledWith(
    expect.any(Buffer),
    { password: PW },
  );
  expect(vi.mocked(inferFormFieldsFromDocument)).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ password: PW }),
  );
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    documentKind: string;
  };
  expect(created.documentKind).toBe("flat");
  expect(JSON.stringify(created)).not.toContain(PW);
  expect(bucketState.uploaded).toHaveLength(1);
});

it("an_encrypted_pdf_without_a_password_is_422_from_extract", async () => {
  vi.mocked(extractPdfDocument).mockRejectedValueOnce(
    new Error("ENCRYPTED_PDF"),
  );
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(422);
  expect(await response.json()).toStrictEqual({ error: "ENCRYPTED_PDF" });
  expect(vi.mocked(inspectPdfFields)).not.toHaveBeenCalled();
  expect(vi.mocked(inferFormFieldsFromDocument)).not.toHaveBeenCalled();
});

it("a_wrong_password_is_the_same_422_and_never_echoed", async () => {
  const PW = "WrongPW-must-not-leak";
  vi.mocked(extractPdfDocument).mockRejectedValueOnce(
    new Error("ENCRYPTED_PDF"),
  );
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await POST(postPdf(PDF_BYTES, { password: PW }));
  expect(response.status).toBe(422);
  const bodyText = JSON.stringify(await response.json());
  expect(bodyText).toStrictEqual(JSON.stringify({ error: "ENCRYPTED_PDF" }));
  expect(bodyText).not.toContain(PW);
  expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(PW);
  spy.mockRestore();
  expect(vi.mocked(inferFormFieldsFromDocument)).not.toHaveBeenCalled();
});

it("inference_busy_still_starts_a_briefing_session_without_invented_questions", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockRejectedValueOnce(
    new Error("FORM_INFERENCE_FAILED"),
  );
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: [{ pageNumber: 1, text: "Invitation to tender. Evaluation criteria are listed below." }],
    text: "Invitation to tender. Evaluation criteria are listed below.",
    totalPages: 1,
    truncated: false,
  });
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const created = vi.mocked(createFormSession).mock.calls[0][0] as {
    fields: { id: string }[];
    brief: unknown;
  };
  expect(created.fields).toEqual([]);
  expect(created.brief).toEqual(BRIEF);
});

it("acroform_widgets_still_pick_up_printed_blanks", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce({
    pages: [
      {
        pageNumber: 1,
        text: "Full name: (widget)\nCSD number: ______\nSignature: ______",
      },
    ],
    text: "Full name: (widget)\nCSD number: ______\nSignature: ______",
    totalPages: 1,
    truncated: false,
  });
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  const created = vi.mocked(createFormSession).mock.calls.at(-1)?.[0] as {
    fields: { id: string; label: string; kind?: string }[];
  };
  expect(created.fields.find((field) => field.id === "full_name")).toBeTruthy();
  expect(created.fields.map((field) => field.label).join(" ")).toMatch(/CSD/i);
  expect(created.fields.some((field) => field.kind === "signature")).toBe(true);
});

it("an_xlsx_pricing_sheet_creates_a_flat_session_with_header_questions", async () => {
  const bytes = await buildXlsxBytes();
  const response = await POST(
    postPdf(bytes, { fileName: "pricing.xlsx", mime: XLSX_MIME }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    hasFillableQuestions: boolean;
    fields: Array<{ label: string; kind?: string }>;
  };
  expect(body.hasFillableQuestions).toBe(true);
  expect(body.fields.map((field) => field.label)).toContain("Unit price");
  expect(vi.mocked(inspectPdfFields)).not.toHaveBeenCalled();
  const created = vi.mocked(createFormSession).mock.calls.at(-1)?.[0] as {
    documentKind: string;
  };
  expect(created.documentKind).toBe("flat");
  expect(bucketState.uploaded[0]).toContain("pricing.xlsx");
  expect(bucketState.contentTypes).toEqual([XLSX_MIME]);
});

it("an_unsupported_format_returns_415", async () => {
  const response = await POST(
    postPdf(new TextEncoder().encode("hello"), {
      fileName: "notes.txt",
      mime: "text/plain",
    }),
  );
  expect(response.status).toBe(415);
  expect(vi.mocked(inspectPdfFields)).not.toHaveBeenCalled();
});

it("a_long_pack_with_too_many_acroform_fields_is_inferred_not_rejected", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce(INTERPRETED);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  expect(vi.mocked(inferFormFieldsFromDocument)).toHaveBeenCalled();
});

it("an_oversized_file_returns_413", async () => {
  const { FORM_PDF_FILE_LIMIT } = await import("@/lib/forms/pdf-limits");
  const big = new Uint8Array(FORM_PDF_FILE_LIMIT + 1);
  big.set(PDF_BYTES);
  const response = await POST(postPdf(big));
  expect(response.status).toBe(413);
  expect(vi.mocked(inspectPdfFields)).not.toHaveBeenCalled();
  expect(vi.mocked(createFormSession)).not.toHaveBeenCalled();
});

it("a_storage_failure_returns_502", async () => {
  bucketState.failUpload = true;
  bucketState.uploadError = new Error(PRIVACY_MARKER);
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(502);
  expect(await response.json()).toStrictEqual({
    error: "STORAGE_UPLOAD_FAILED",
  });
  expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(PRIVACY_MARKER);
  expect(vi.mocked(createFormSession)).not.toHaveBeenCalled();
  spy.mockRestore();
});

it("a_bucket_size_limit_returns_413", async () => {
  bucketState.failUpload = true;
  bucketState.uploadError = {
    message: "The object exceeded the maximum allowed size",
    statusCode: 413,
  };
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(413);
  expect(await response.json()).toStrictEqual({ error: "FILE_TOO_LARGE" });
  expect(vi.mocked(createFormSession)).not.toHaveBeenCalled();
});

it("a_database_failure_returns_502", async () => {
  vi.mocked(createFormSession).mockRejectedValueOnce(
    new Error("db unavailable"),
  );
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(502);
  // The orphaned upload is cleaned up when the session write fails.
  expect(bucketState.uploaded).toHaveLength(1);
  expect(bucketState.removed).toEqual(bucketState.uploaded);
});

it("pdf_extract_failure_keeps_the_error_cause_out_of_the_log", async () => {
  const cause = new Error(PRIVACY_MARKER);
  vi.mocked(extractPdfDocument).mockRejectedValueOnce(
    Object.assign(new Error("MALFORMED_PDF"), { cause }),
  );
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(PRIVACY_MARKER);
  spy.mockRestore();
});

it("intake_caps_file_name_and_rejects_unknown_languages", async () => {
  const longName = `${"a".repeat(250)}.pdf`;
  const response = await POST(
    postPdf(PDF_BYTES, {
      fileName: longName,
      languageId: "not-a-known-language-x".repeat(3),
    }),
  );
  expect(response.status).toBe(201);
  const created = vi.mocked(createFormSession).mock.calls.at(-1)?.[0] as {
    fileName: string;
    languageId: string;
  };
  expect(created.fileName).toHaveLength(200);
  expect(created.languageId).toBe("eng");
});

it("a_clerk_fallback_identity_fails_closed", async () => {
  vi.mocked(requireIdentity).mockResolvedValueOnce({
    userId: "user_clerkfallback1",
    authUserId: "user_clerkfallback1",
  } as never);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(503);
  expect(await response.json()).toStrictEqual({
    error: "SERVICE_UNAVAILABLE",
  });
  expect(vi.mocked(createFormSession)).not.toHaveBeenCalled();
  expect(bucketState.uploaded).toEqual([]);
});

it("a_failed_orphan_cleanup_is_logged_by_name_only", async () => {
  bucketState.failRemove = true;
  bucketState.removeError = new Error(PRIVACY_MARKER);
  vi.mocked(createFormSession).mockRejectedValueOnce(
    new Error("db unavailable"),
  );
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const response = await POST(postPdf(PDF_BYTES));
    expect(response.status).toBe(502);
    expect(spy).toHaveBeenCalledWith(
      "[forms/analyze] ORPHAN_OBJECT_REMOVE_FAILED",
      "FormStorageError",
    );
    expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(
      PRIVACY_MARKER,
    );
  } finally {
    spy.mockRestore();
  }
});

it("the_fallback_path_does_not_merge_printed_fields_twice", async () => {
  vi.mocked(inspectPdfFields).mockRejectedValueOnce(
    new Error("NO_FILLABLE_FIELDS"),
  );
  vi.mocked(inferFormFieldsFromDocument).mockResolvedValueOnce(INTERPRETED);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  expect(vi.mocked(inferFormFieldsFromDocument)).toHaveBeenCalled();
  expect(vi.mocked(inferFieldsFromExtractedText)).not.toHaveBeenCalled();
});

it("the_acroform_path_merges_printed_fields", async () => {
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(201);
  expect(vi.mocked(inferFormFieldsFromDocument)).not.toHaveBeenCalled();
  expect(vi.mocked(inferFieldsFromExtractedText)).toHaveBeenCalled();
});

it("an_unexpected_error_keeps_its_message_out_of_the_log", async () => {
  vi.mocked(requireIdentity).mockRejectedValueOnce(new Error(PRIVACY_MARKER));
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await POST(postPdf(PDF_BYTES));
  expect(response.status).toBe(503);
  expect(await response.json()).toStrictEqual({ error: "SERVICE_UNAVAILABLE" });
  expect(spy.mock.calls.flat().map(String).join(" ")).not.toContain(PRIVACY_MARKER);
  spy.mockRestore();
});
