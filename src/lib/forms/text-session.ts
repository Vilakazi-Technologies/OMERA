import { readSpreadsheetTable } from "@/lib/csv/read-spreadsheet";
import type { StoredFormField } from "@/lib/db/form-sessions";
import { buildDocumentBrief } from "@/lib/forms/document-brief";
import {
  defaultWhatWasRead,
  fallbackDocumentBrief,
  thinTextBrief,
  type FormDocumentBrief,
} from "@/lib/forms/document-brief-schema";
import {
  askForFillItem,
  humanQuestionLabel,
  isPlausibleFieldLabel,
} from "@/lib/forms/fill-item-filter";
import { NO_FILL_IN_PLACES_MESSAGE } from "@/lib/forms/form-errors";
import { inferFieldsFromExtractedText } from "@/lib/forms/infer-from-text";
import { printableExcerpt, readOfficeText } from "@/lib/forms/office-text";
import { FORM_MIN_READABLE_CHARS } from "@/lib/forms/pdf-limits";

const READY_MESSAGE =
  "I've read your document. Confirm to start filling — I will only ask the questions on the form.";

const THIN_MESSAGE =
  "The text is thin. The briefing says what Omera could read. You can continue or replace the file.";

function slugId(label: string, index: number): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return `field_${index}_${base || "item"}`;
}

/**
 * Interim table bridge for spreadsheets: when sheet text yielded no
 * fill-in blanks, ask one question per plausible header column. Full
 * table-blank logic (empty cells in data rows) is a later batch; headers
 * alone give a pricing sheet questions today. Empty / over-budget sheets
 * already logged in office-text, so failures here simply yield no fields.
 */
async function synthesizeSpreadsheetHeaderFields(
  bytes: Uint8Array,
): Promise<StoredFormField[]> {
  let table: Awaited<ReturnType<typeof readSpreadsheetTable>>;
  try {
    table = await readSpreadsheetTable(bytes);
  } catch {
    return [];
  }
  if (table.headers.length < 2 || table.rows.length < 1) return [];
  const fields: StoredFormField[] = [];
  const seen = new Set<string>();
  for (const header of table.headers) {
    if (fields.length >= 100) break;
    const human = humanQuestionLabel(header);
    if (!human || !isPlausibleFieldLabel(human)) continue;
    const key = human.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fields.push({
      id: slugId(human, fields.length + 1),
      label: human,
      type: "text",
      required: false,
      prompt: askForFillItem(human, "text"),
      kind: "text",
    });
  }
  return fields;
}

export async function prepareTextForm(input: {
  kind: "pdf" | "docx" | "doc" | "xlsx";
  bytes: Uint8Array;
  fileName: string;
  languageId: string;
}): Promise<{
  fields: StoredFormField[];
  brief: FormDocumentBrief;
  message: string;
  thin: boolean;
}> {
  let text = "";
  try {
    text =
      input.kind === "pdf"
        ? printableExcerpt(input.bytes)
        : await readOfficeText(input.kind, input.bytes);
  } catch (error) {
    console.error(
      "[forms/text]",
      error instanceof Error ? error.name : "UnknownError",
    );
    text = "";
  }

  const trimmed = text.replace(/\s+/g, " ").trim();
  const thin = trimmed.length < FORM_MIN_READABLE_CHARS;
  let fields = thin ? [] : inferFieldsFromExtractedText(text);
  let effectiveThin = thin;
  if (input.kind === "xlsx" && fields.length === 0) {
    const synthesized = await synthesizeSpreadsheetHeaderFields(input.bytes);
    if (synthesized.length > 0) {
      fields = synthesized;
      effectiveThin = false;
    }
  }
  const coverage = defaultWhatWasRead(effectiveThin ? 0 : 1, 1, false);
  if (effectiveThin) {
    return {
      fields,
      brief: thinTextBrief({ fileName: input.fileName, excerpt: trimmed }),
      message: THIN_MESSAGE,
      thin: true,
    };
  }

  const fieldHints = fields.map((field) => ({
    label: field.label,
    kind: field.kind,
  }));
  const brief = await buildDocumentBrief(text, {
    languageId: input.languageId,
    fileName: input.fileName,
    pagesRead: 1,
    pageCount: 1,
    truncated: false,
    fields: fieldHints,
  }).catch(() =>
    fallbackDocumentBrief({
      fileName: input.fileName,
      fieldLabels: fieldHints.map((field) => field.label),
      coverage,
    }),
  );
  return {
    fields,
    brief,
    message: fields.length > 0 ? READY_MESSAGE : NO_FILL_IN_PLACES_MESSAGE,
    thin: false,
  };
}
