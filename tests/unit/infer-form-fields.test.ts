import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/ai/chat-runtime", () => ({
  completeConfiguredJson: vi.fn(),
}));
vi.mock("@/lib/ai/openrouter-client", () => ({
  completeOpenRouterVisionJson: vi.fn(),
  getOpenRouterVisionConfig: vi.fn(() => ({ apiKey: "k", model: "vision" })),
  isOpenRouterConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/forms/pdf-text", () => ({
  extractPdfDocument: vi.fn(),
  extractTextFromPdf: vi.fn(),
  screenshotPdfPages: vi.fn(),
}));

import { completeConfiguredJson } from "@/lib/ai/chat-runtime";
import {
  completeOpenRouterVisionJson,
  isOpenRouterConfigured,
} from "@/lib/ai/openrouter-client";
import {
  extractPdfDocument,
  screenshotPdfPages,
  type PdfTextDocument,
} from "@/lib/forms/pdf-text";

function textDoc(text: string): PdfTextDocument {
  return {
    pages: text ? [{ pageNumber: 1, text }] : [],
    text,
    totalPages: 1,
    truncated: false,
  };
}
import {
  inferFormFieldsFromDocument,
  readPdfApplication,
} from "@/lib/forms/infer-form-fields";

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);

const NAME_FIELD = {
  fields: [
    {
      label: "Full name",
      prompt: "What is your full name?",
      kind: "text",
      required: true,
    },
  ],
};

beforeEach(() => {
  vi.mocked(extractPdfDocument).mockReset();
  vi.mocked(screenshotPdfPages).mockReset();
  vi.mocked(completeConfiguredJson).mockReset();
  vi.mocked(completeOpenRouterVisionJson).mockReset();
  vi.mocked(screenshotPdfPages).mockResolvedValue([]);
  vi.mocked(isOpenRouterConfigured).mockReturnValue(true);
});

it("adds printed Name: ____ blanks when the model omitted them", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc(
      "REQUEST FOR PROPOSAL\nSBD 4\nNAME OF BIDDER: ______\nCSD number: ______\nSignature: ______",
    ),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, _input, parse) =>
      parse({
        fields: [
          {
            label: "SBD 4",
            prompt: "Attach or confirm the completed SBD 4.",
            kind: "text",
            required: true,
          },
        ],
      }),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  const labels = fields.map((field) => field.label).join(" | ");
  expect(labels).toMatch(/SBD 4/i);
  expect(labels).toMatch(/Bidder name/i);
  expect(labels).toMatch(/CSD/i);
  expect(fields.some((field) => field.kind === "signature")).toBe(true);
});

it("maps inferred AI fields to stored session fields", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc("Application for leave\nName: ______\nSignature: ______"),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, _input, parse) =>
      parse({
        fields: [
          {
            label: "Full name",
            prompt: "What is your full name?",
            kind: "text",
            required: true,
          },
          {
            label: "Signature",
            prompt: "Type your name to sign",
            kind: "signature",
            required: true,
          },
        ],
      }),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toHaveLength(2);
  expect(fields[0].id).toMatch(/^field_1_/);
  expect(fields[1].kind).toBe("signature");
  expect(completeOpenRouterVisionJson).not.toHaveBeenCalled();
});

it("names a missing vision key and still returns extracted text", async () => {
  const doc = textDoc("scan");
  vi.mocked(isOpenRouterConfigured).mockReturnValue(false);
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(doc);
  const read = await readPdfApplication(PDF_BYTES, {
    languageId: "eng",
    document: doc,
  });
  expect(read.visionKeyMissing).toBe(true);
  expect(read.briefingText).toBe("scan");
  expect(read.fields).toEqual([]);
  expect(completeOpenRouterVisionJson).not.toHaveBeenCalled();
  expect(doc.visionKeyMissing).toBe(true);
});

it("reads every blank from a scan transcript instead of stopping at the first field", async () => {
  const doc = textDoc("");
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(doc);
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([
    "data:image/png;base64,aaa",
    "data:image/png;base64,bbb",
  ]);
  vi.mocked(completeOpenRouterVisionJson).mockImplementationOnce(
    async (_config, _system, _input, _images, parse) =>
      parse({
        subject: "This is a housing tender for social housing units.",
        transcript: [
          "Name: ______",
          "Surname: ______",
          "ID number: ______",
          "Physical address: ______",
          "Signature: ______",
          "The bid will be disqualified automatically.",
        ].join("\n"),
        fields: [
          {
            label: "Name",
            prompt: "What is your name?",
            kind: "text",
            required: true,
          },
        ],
      }),
  );
  const read = await readPdfApplication(PDF_BYTES, {
    languageId: "eng",
    document: doc,
  });
  expect(read.visionKeyMissing).toBe(false);
  expect(read.briefingText).toMatch(/housing tender/i);
  expect(read.fields.map((field) => field.label)).toEqual(
    expect.arrayContaining([
      "Name",
      "Surname",
      "ID number",
      "Physical address",
      "Signature",
    ]),
  );
  expect(read.fields.map((field) => field.label).join(" ")).not.toMatch(/disqualif/i);
  expect(doc.briefingText).toMatch(/housing tender/i);
});

it("threads a password into the vision screenshot call for encrypted scans", async () => {
  const doc = textDoc("");
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([
    "data:image/png;base64,aaa",
  ]);
  vi.mocked(completeOpenRouterVisionJson).mockImplementationOnce(
    async (_config, _system, _input, _images, parse) =>
      parse({ subject: "A form.", transcript: "Name: ______", fields: [] }),
  );
  await readPdfApplication(PDF_BYTES, {
    languageId: "eng",
    document: doc,
    password: "test1234",
  });
  expect(screenshotPdfPages).toHaveBeenCalledWith(
    PDF_BYTES,
    expect.any(Number),
    expect.anything(),
    { password: "test1234" },
  );
});

it("vision_chunk_slug_collisions_stay_unique_across_chunks", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(textDoc(""));
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([
    "data:image/png;base64,1",
    "data:image/png;base64,2",
    "data:image/png;base64,3",
    "data:image/png;base64,4",
    "data:image/png;base64,5",
  ]);
  vi.mocked(completeOpenRouterVisionJson).mockImplementation(
    async (_config, _system, _input, images, parse) =>
      parse({
        subject: "",
        transcript: "",
        fields: [
          {
            label:
              images.length > 1
                ? "Supplier contact person for written correspondence alpha"
                : "Supplier contact person for written correspondence beta",
            prompt: "What is your supplier contact person?",
            kind: "text",
            required: true,
          },
        ],
      }),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toHaveLength(2);
  const ids = fields.map((field) => field.id);
  expect(new Set(ids).size).toBe(2);
});

it("uses vision when extracted text is too short", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(textDoc("short"));
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([
    "data:image/png;base64,aaa",
  ]);
  vi.mocked(completeOpenRouterVisionJson).mockImplementationOnce(
    async (_config, _system, _input, images, parse) => {
      expect(images).toEqual(["data:image/png;base64,aaa"]);
      return parse(NAME_FIELD);
    },
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toHaveLength(1);
  expect(fields[0].label).toBe("Full name");
  expect(completeConfiguredJson).not.toHaveBeenCalled();
});

it("skips vision when a text PDF has extractable labels", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc("Application for leave\nName: ______\nDate: ______"),
  );
  vi.mocked(completeConfiguredJson).mockRejectedValueOnce(
    new Error("INVALID_INFERRED_FIELDS"),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Name", "Date"]),
  );
  expect(screenshotPdfPages).not.toHaveBeenCalled();
  expect(completeOpenRouterVisionJson).not.toHaveBeenCalled();
});

it("returns no questions when a valid PDF has no extractable text", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(textDoc(""));
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([]);
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toEqual([]);
});

it("keeps a short title instead of rejecting the pack", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc("Invitation to tender"),
  );
  vi.mocked(completeConfiguredJson).mockRejectedValue(
    new Error("CHAT_UNAVAILABLE"),
  );
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([]);
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toEqual([]);
});

it("returns no questions when screenshots exist but vision finds no blanks", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(textDoc(""));
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([
    "data:image/png;base64,ccc",
  ]);
  vi.mocked(completeOpenRouterVisionJson).mockRejectedValue(
    new Error("INVALID_OPENROUTER_VISION_RESPONSE"),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toEqual([]);
  expect(completeOpenRouterVisionJson).toHaveBeenCalled();
});

it("accepts slightly messy model JSON instead of failing the session", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc("Application for annual leave\nFull name: ______\nStart date: ______"),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, _input, parse) =>
      parse({
        fields: [
          {
            label: "Full name",
            prompt: "What is your full name?",
            kind: "date",
            required: "yes",
            options: ["unused"],
          },
        ],
      }),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(completeConfiguredJson).toHaveBeenCalled();
  expect(fields[0].label).toBe("Full name");
  expect(fields[0].kind).toBe("text");
});

it("starts a session from labeled blanks when AI is down", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc(
      "Application for leave\nFull name: ______\nDate: ______\nSignature: ______",
    ),
  );
  vi.mocked(completeConfiguredJson).mockRejectedValue(
    new Error("CHAT_UNAVAILABLE"),
  );
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([]);
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Full name", "Date", "Signature"]),
  );
  expect(fields.find((field) => field.kind === "signature")).toBeTruthy();
});

it("drops AI warning scraps and keeps bidder identity fields", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc(
      "REQUEST FOR PROPOSAL\nSBD 4\nNAME OF BIDDER: ______\nthe bid will be disqualified automatically:",
    ),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, _input, parse) =>
      parse({
        fields: [
          {
            label: "the paid will be disqualified automatically",
            prompt: "What is your paid",
            kind: "text",
            required: true,
          },
          {
            label: "Name of bidder",
            prompt: "What is the name of the bidding company?",
            kind: "text",
            required: true,
          },
        ],
      }),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields.map((field) => field.label).join(" ")).toMatch(/Bidder name/i);
  expect(fields.map((field) => `${field.label} ${field.prompt}`).join(" ")).not.toMatch(
    /disqualif|what is your paid/i,
  );
});

it("passes documentClass for RFPO into the text model", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc("RFPO website redevelopment\nNAME OF BIDDER: ______"),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, input, parse) => {
      expect(String(input)).toMatch(/"documentClass":"rfp"/);
      return parse({
        fields: [
          {
            label: "Name of bidder",
            prompt: "What is the name of bidder?",
            kind: "text",
            required: true,
          },
        ],
      });
    },
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields[0]?.label).toMatch(/Bidder name/i);
});

it("forces text inference for an RFP with SBD returnables", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc(
      "REQUEST FOR PROPOSAL\nRFQ NO :PR10069056\nSBD 4\nNAME OF BIDDER: ______\nSignature: ______",
    ),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, _input, parse) => parse({ fields: [] }),
  );
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields.map((field) => field.label).join(" ")).toMatch(/Bidder name/i);
  expect(fields.some((field) => /SBD 4/i.test(field.label))).toBe(true);
  expect(screenshotPdfPages).not.toHaveBeenCalled();
});

it("returns no questions for readable narrative instead of rejecting the pack", async () => {
  vi.mocked(extractPdfDocument).mockResolvedValueOnce(
    textDoc(
      "Invitation to tender\nThe municipality seeks a registered accounting firm.\nEvaluation criteria are listed in section 4.",
    ),
  );
  vi.mocked(completeConfiguredJson).mockImplementationOnce(
    async (_system, _input, parse) => parse({ fields: [] }),
  );
  vi.mocked(screenshotPdfPages).mockResolvedValueOnce([]);
  const fields = await inferFormFieldsFromDocument(PDF_BYTES, {
    languageId: "eng",
  });
  expect(fields).toEqual([]);
});
