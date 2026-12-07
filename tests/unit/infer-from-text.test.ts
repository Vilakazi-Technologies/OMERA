import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, it } from "vitest";
import { inferFieldsFromExtractedText } from "@/lib/forms/infer-from-text";
import { extractTextFromPdf } from "@/lib/forms/pdf-text";

/** Fixture lines from GPL RFP PR10069056 — not the real PDF. */
const GAUTENG_RFP_FIXTURE = [
  "REQUEST FOR PROPOSAL",
  "APPOINTMENT OF A SERVICE PROVIDER TO REDEVELOP THE WEBSITE FOR THE GPL",
  "RFQ NO :PR10069056",
  "NON-COMPULSORY : 14 OCTOBER 2026 BRIEFING SESSION VENUE: MICROSOFT TEAMS",
  "These are documents required for this bidding. Should the bidder fail to submit the following documents, the bid will be disqualified automatically:",
  "the bid will be disqualified automatically:",
  "the paid will be disqualified automatically: ______",
  "Page 4 of 12",
  "— 3 —",
  "what is your paid",
  "Bidders must submit relevant signed reference letters for",
  "The bidder shall submit:",
  "2. Pricing Schedule (Firm Pricing) SBD 3.3 Yes",
  "3. Bidders Disclosure (SBD 4) Original completed and signed.",
  "NAME OF BIDDER: …………………………………………………",
  "CSD number: ______",
  "Tax reference: ______",
  "Signature: …………………………………………………",
].join("\n");

it("does not turn RFP disqualification scraps into questions", () => {
  const fields = inferFieldsFromExtractedText(GAUTENG_RFP_FIXTURE);
  const blob = fields.map((field) => `${field.label} ${field.prompt}`).join(" | ");
  expect(blob).not.toMatch(/disqualif/i);
  expect(blob).not.toMatch(/what is your paid/i);
  expect(blob).not.toMatch(/non-?compulsory briefing/i);
  expect(blob).not.toMatch(/\bpage\s+\d+/i);
  expect(fields.map((field) => field.label)).toEqual([
    "Bidder name",
    "CSD number",
    "Tax reference",
    "SBD 4 — Bidders disclosure",
    "SBD 3.3 — Pricing schedule",
    "Signature",
  ]);
});

it("asks name and surname on a letter and drops a disqualification sentence", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Dear Hiring Manager",
      "Please accept this letter of introduction.",
      "Name: ______",
      "Surname: ______",
      "The bid will be disqualified automatically if the letter is late.",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Name", "Surname"]),
  );
  expect(fields.map((field) => `${field.label} ${field.prompt}`).join(" ")).not.toMatch(
    /disqualif/i,
  );
});

it("reads labels separated by empty space on the same line", () => {
  const fields = inferFieldsFromExtractedText("Name:          Surname:");
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Name", "Surname"]),
  );
});

it("reads a label when a blank line sits above the dotted line", () => {
  const fields = inferFieldsFromExtractedText(["Address", "", "____________________"].join("\n"));
  expect(fields.map((field) => field.label)).toEqual(expect.arrayContaining(["Address"]));
});

it("walks every labeled blank instead of stopping after the first two", () => {
  const lines = ["Housing tender returnable schedule"];
  for (let index = 1; index <= 12; index += 1) {
    lines.push(`Witness ${index} name: ______`);
  }
  lines.push("Failure to submit documents means the bid will be disqualified automatically.");
  const fields = inferFieldsFromExtractedText(lines.join("\n"));
  expect(fields).toHaveLength(12);
  expect(fields.map((field) => field.label).join(" ")).not.toMatch(/disqualif/i);
});

it("reads a blank on the line under a short label", () => {
  const fields = inferFieldsFromExtractedText(
    ["Staff details", "Surname", "________________", "Signature", "________________"].join(
      "\n",
    ),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Surname", "Signature"]),
  );
});

it("reads a box after a colon as a fill-in", () => {
  const fields = inferFieldsFromExtractedText("Yes / No answer: [ ]");
  expect(fields.map((field) => field.label).join(" ")).toMatch(/Yes \/ No answer/i);
});

it("keeps name, identity, and signature blanks on an insurance application", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Metropolitan Life",
      "Application for life cover",
      "Full name: ______",
      "ID number: ______",
      "Signature: ______",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Full name", "ID number", "Signature"]),
  );
  expect(fields.find((field) => field.label === "Signature")?.kind).toBe(
    "signature",
  );
});

it("turns labeled blanks into a question list", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Application for leave",
      "Full name: ______",
      "ID number: ______",
      "Date: ______",
      "Signature: ______",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Full name", "ID number", "Date", "Signature"]),
  );
  expect(fields.find((field) => field.label === "Signature")?.kind).toBe(
    "signature",
  );
});

it("ignores empty or instruction-only text", () => {
  expect(inferFieldsFromExtractedText("Please complete this form.")).toEqual([]);
});

it("skips a brochure-style narrative with no blanks", () => {
  expect(
    inferFieldsFromExtractedText(
      [
        "VILATECH company brochure",
        "We build Omera for South African municipalities.",
        "Contact our office for a demo of the platform.",
      ].join("\n"),
    ),
  ).toEqual([]);
});

it("skips narrative paragraphs that are not fill-in lines", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "The appointed firm must produce annual financial statements for three years without asking the user to type that paragraph.",
      "Company name: ______",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(["Company name"]);
});

it("infers RFPO blanks without turning warnings into questions", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "RFPO appointment of a service provider",
      "These documents are required. Failure to submit means the bid will be disqualified automatically:",
      "the paid will be disqualified automatically:",
      "NAME OF BIDDER: ______",
      "SBD 4",
      "Signature: ______",
    ].join("\n"),
  );
  const blob = fields.map((field) => `${field.label} ${field.prompt}`).join(" | ");
  expect(blob).not.toMatch(/disqualif/i);
  expect(blob).not.toMatch(/what is your paid/i);
  expect(fields.map((field) => field.label).join(" ")).toMatch(/Bidder name/i);
  expect(fields.some((field) => /SBD 4/i.test(field.label))).toBe(true);
});

it("infers a simple fillable form without dropping labeled blanks", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Staff details form",
      "First name: ______",
      "Department: ______",
      "Employee number: ______",
      "Signature: ______",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining([
      "First name",
      "Department",
      "Employee number",
      "Signature",
    ]),
  );
});

it("infers RFQ returnables including MBD forms", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "REQUEST FOR QUOTATION",
      "RFQ NO: Q-2026-11",
      "Company name: ______",
      "CSD number: ______",
      "Returnable: MBD 4",
      "Pricing schedule: ______",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label).join(" | ");
  expect(labels).toMatch(/Company name/i);
  expect(labels).toMatch(/CSD/i);
  expect(labels).toMatch(/MBD 4/i);
  expect(labels).not.toMatch(/disqualif/i);
});

it("infers SBD returnables and ellipsis blanks without AcroForm", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "REQUEST FOR PROPOSAL website for the GPL RFQ NO :PR10069056",
      "CLOSING DATE: :19 OCTOBER 2026",
      "Pricing Schedule SBD 3.3",
      "Bidders Disclosure (SBD 4)",
      "NAME OF BIDDER: …………………………………………………",
      "Signature: …………………………………………………",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label).join(" | ");
  expect(labels).toMatch(/Bidder name/i);
  expect(labels).toMatch(/SBD 3\.3/i);
  expect(labels).toMatch(/SBD 4/i);
  expect(fields.some((field) => field.kind === "signature")).toBe(true);
});

it("reads a long tender pack: spaced blanks, yes/no, and late SBD returnables", () => {
  const preamble = Array.from({ length: 30 }, (_, index) =>
    index % 2 === 0
      ? "The service provider shall deliver the website in line with the scope of work and the evaluation criteria."
      : "Failure to submit documents means the bid will be disqualified automatically.",
  );
  const dots = ". ".repeat(40);
  const fields = inferFieldsFromExtractedText(
    [
      ...preamble,
      "the paid will be disqualified automatically: ______",
      `NAME OF BIDDER ${dots}`,
      "Tax reference: _ _ _ _ _ _ _",
      "E-mail address: ______ Cell number: ______",
      "Are you or any person connected with the bidder presently employed by the state? YES / NO",
      "INITIALS AND SURNAME",
      "SBD 6.1",
      "SBD 8",
      "SBD 9",
      "Signature of bidder",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  const blob = fields.map((field) => `${field.label} ${field.prompt}`).join(" | ");
  expect(blob).not.toMatch(/disqualif/i);
  expect(blob).not.toMatch(/what is your paid/i);
  expect(blob).not.toMatch(/scope of work/i);
  expect(labels).toEqual(expect.arrayContaining(["Bidder name", "Tax reference", "Email address", "Cell number"]));
  expect(labels.some((label) => /employed by the state/i.test(label))).toBe(true);
  expect(labels.some((label) => /SBD 6\.1/i.test(label))).toBe(true);
  expect(labels.some((label) => /SBD 8/i.test(label))).toBe(true);
  expect(labels.some((label) => /SBD 9/i.test(label))).toBe(true);
  expect(fields.some((field) => field.kind === "signature")).toBe(true);
  expect(fields.find((field) => field.label === "Bidder name")?.prompt).toMatch(/Bidder name/i);
});

it("asks for empty cells under pipe-table column headers", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Item | Qty | Unit price | Amount",
      "Widget |  |  | ",
      "Gadget | 3 | R 10.00 | R 30.00",
      "Thing | 2 |  | ",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels).toEqual(
    expect.arrayContaining([
      "Widget — Qty",
      "Widget — Unit price",
      "Widget — Amount",
      "Thing — Unit price",
      "Thing — Amount",
    ]),
  );
  // Filled cells and the filled row produce no table questions.
  expect(labels).not.toContain("Widget — Item");
  expect(labels).not.toContain("Thing — Qty");
  expect(labels.some((label) => label.includes("Gadget"))).toBe(false);
});

it("produces no table fields when every pipe-table cell is filled", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Item | Qty | Unit price | Amount",
      "Gadget | 3 | R 10.00 | R 30.00",
      "Widget | 1 | R 5.00 | R 5.00",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual([]);
});

it("labels an empty pipe-table cell by its column when the row has no text label", () => {
  const fields = inferFieldsFromExtractedText(
    ["Item | Qty | Unit price | Amount", " | 2 |  | R 5.00"].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels).toContain("Unit price");
  expect(labels).not.toContain("Qty");
});

it("asks for a trailing empty cell in a multi-space-separated table", () => {
  const fields = inferFieldsFromExtractedText(
    [
      ["Item", "Qty", "Unit price", "Amount"].join("    "),
      ["Widget", "3", "R 10.00", ""].join("    "),
      ["Gadget", "2", "R 5.00", "R 10.00"].join("    "),
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels).toContain("Widget — Amount");
  expect(labels.some((label) => label.includes("Gadget"))).toBe(false);
});

it("asks spaced colon labels on one line instead of swallowing them as a table header", () => {
  // Regression: "Name:    Surname:    City:" is 3 plausible cells, so the
  // table pass registered it as a header and consumed it — [] came back.
  const fields = inferFieldsFromExtractedText("Name:    Surname:    City:");
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Name", "Surname", "City"]),
  );
});

it("registers a 2-of-4 colon header, mines its colon cells, and asks table empties", () => {
  const fields = inferFieldsFromExtractedText(
    ["Item | Qty: | Amount: | Note", "Widget |  |  | "].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  // Colon cells on the header line are mined as their own questions…
  expect(labels).toEqual(expect.arrayContaining(["Qty", "Amount"]));
  // …and the header still registers, so empty data cells are asked per column.
  expect(labels).toEqual(
    expect.arrayContaining(["Widget — Qty", "Widget — Amount", "Widget — Note"]),
  );
});

it("finds signature blanks on the line after a spaced colon-label line", () => {
  // Regression: the colon-label line became a bogus header, so the
  // signature line was consumed as a fully-filled data row — [] came back.
  const fields = inferFieldsFromExtractedText(
    [
      "Name:    Surname:    City:",
      "Signature: ______    Date: ______    Witness: ______",
    ].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Name", "Surname", "City", "Signature", "Date", "Witness"]),
  );
  expect(fields.find((field) => field.label === "Signature")?.kind).toBe("signature");
});

it("restarts the table when a second header follows the first table's rows", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Item | Qty | Amount",
      "Widget |  | 5",
      "Name | Date | Signature",
      "Thing |  | ",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels).toContain("Widget — Qty");
  // The second table's empties are labelled under the SECOND header, not the first.
  expect(labels).toContain("Thing — Date");
  expect(labels).toContain("Thing — Signature");
  expect(labels).not.toContain("Thing — Qty");
  expect(labels).not.toContain("Thing — Amount");
});

it("pins the stacked-table tradeoff: a fully-filled text row restarts the header", () => {
  // Deliberate limitation: an all-filled, all-text data row is indistinguishable
  // from a stacked table's header, so it restarts the header. That is preferred
  // over silently labelling the second table's empties under the first header.
  const fields = inferFieldsFromExtractedText(
    [
      "Item | Qty | Amount",
      "Alice | Smith | Johannesburg",
      "Widget |  | ",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels).toContain("Widget — Smith");
  expect(labels).toContain("Widget — Johannesburg");
  expect(labels).not.toContain("Widget — Qty");
});

it("keeps producing table fields after a bad-width row between good rows", () => {
  const fields = inferFieldsFromExtractedText(
    [
      "Item | Qty | Unit price | Amount",
      "Widget |  |  | ",
      "Bad | row | with | extra | pipes",
      "Thing | 2 |  | ",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels).toEqual(
    expect.arrayContaining([
      "Widget — Qty",
      "Widget — Unit price",
      "Widget — Amount",
      "Thing — Unit price",
      "Thing — Amount",
    ]),
  );
});

it("still finds a data row after a blank line under the header", () => {
  const fields = inferFieldsFromExtractedText(
    ["Item | Qty | Unit price | Amount", "", "Widget |  |  | "].join("\n"),
  );
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Widget — Qty", "Widget — Unit price", "Widget — Amount"]),
  );
});

it("pins trailing-pipe behavior: the 5-wide row is skipped, the next good row resumes", () => {
  // Pinned: a trailing pipe makes the row 5 cells wide, so it is skipped for
  // table purposes (no field for the spurious extra empty cell) while the
  // header is retained and the following good row still produces fields.
  const fields = inferFieldsFromExtractedText(
    [
      "Item | Qty | Unit price | Amount",
      "Widget | 3 | R 10.00 | R 30.00 |",
      "Thing |  |  | ",
    ].join("\n"),
  );
  const labels = fields.map((field) => field.label);
  expect(labels.some((label) => label.includes("Widget"))).toBe(false);
  expect(labels).toEqual(
    expect.arrayContaining(["Thing — Qty", "Thing — Unit price", "Thing — Amount"]),
  );
});

it("recovers empty cells from a flat-PDF table by layout reconstruction", async () => {
  // Previously pinned as a probe limitation (2026-12-06): the same fixture
  // extracted as "Item Qty Unit price Amount\nWidget\nGadget 3 R 10.00
  // R 30.00\nThing 2" with empty cells lost. pdf-text now clusters item
  // x-starts and emits pipe-joined cells, so the table pass asks per cell.
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const draw = (text: string, x: number, y: number) =>
    page.drawText(text, { x, y, size: 12, font });
  draw("Item", 40, 700);
  draw("Qty", 200, 700);
  draw("Unit price", 300, 700);
  draw("Amount", 450, 700);
  draw("Widget", 40, 670);
  draw("Gadget", 40, 640);
  draw("3", 200, 640);
  draw("R 10.00", 300, 640);
  draw("R 30.00", 450, 640);
  draw("Thing", 40, 610);
  draw("2", 200, 610);
  const text = await extractTextFromPdf(Buffer.from(await pdf.save()));
  expect(text).toBe(
    "Item | Qty | Unit price | Amount\nWidget |  |  |\nGadget | 3 | R 10.00 | R 30.00\nThing | 2 |  |",
  );
  const fields = inferFieldsFromExtractedText(text);
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining([
      "Widget — Qty",
      "Widget — Unit price",
      "Thing — Unit price",
      "Thing — Amount",
    ]),
  );
});

it("reads a generated flat PDF and lists the blanks", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Leave application", { x: 40, y: 720, size: 14, font });
  page.drawText("Full name: ______", { x: 40, y: 690, size: 12, font });
  page.drawText("Date: ______", { x: 40, y: 670, size: 12, font });
  const text = await extractTextFromPdf(Buffer.from(await pdf.save()));
  const fields = inferFieldsFromExtractedText(text);
  expect(fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["Full name", "Date"]),
  );
});
