import fontkit from "@pdf-lib/fontkit";
import {
  PDFButton, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFField, PDFHexString,
  PDFName, PDFObject, PDFPage, PDFRadioGroup, PDFSignature, PDFString, PDFTextField, PDFFont, rgb,
} from "pdf-lib";
import {
  FORM_PDF_FILE_LIMIT,
  FORM_PDF_FILL_PAGE_LIMIT,
  FORM_PDF_INSPECT_FIELD_LIMIT,
} from "@/lib/forms/pdf-limits";

/** Field maxLength counts unicode code points, not UTF-16 units. */
export function countFieldCharacters(value: string): number {
  return [...value].length;
}

/**
 * pdf-lib's transpiled ExceededMaxLengthError never sets `this.name`
 * (and `instanceof` is false for the same reason): a genuine throw
 * from PDFTextField.setText has name/constructor "Error" and the exact
 * message "Attempted to set text with length=<n> for TextField with
 * maxLength=<n> and name=<field>". Classify by that message prefix,
 * keeping the name check for builds that do set it. Other pdf-lib
 * errors (e.g. radio select's TypeError) pass through unchanged.
 */
export function isPdfMaxLengthError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ExceededMaxLengthError") return true;
  return error.message.startsWith("Attempted to set text with length=");
}

function setFieldValue<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (isPdfMaxLengthError(error)) {
      throw new Error("VALUE_TOO_LONG");
    }
    throw error;
  }
}

export type PdfFieldInfo = {
  id: string;
  kind: "text" | "checkbox" | "choice" | "signature";
  required: boolean;
  initialValue: string | boolean;
  options?: string[];
  maxLength?: number;
  widgetLabel?: string;
};

function pageForWidget(pdf: PDFDocument, widget: { P?: () => unknown }): PDFPage {
  const pageRef = widget.P?.();
  const pages = pdf.getPages();
  if (!pageRef) return pages[0];
  for (const page of pages) {
    if (page.ref === pageRef) return page;
  }
  return pages[0];
}

function drawSignatureLabel(
  pdf: PDFDocument,
  field: PDFSignature,
  text: string,
  font: PDFFont,
) {
  const widgets = field.acroField.getWidgets();
  for (const widget of widgets) {
    const rect = widget.getRectangle();
    const page = pageForWidget(pdf, widget);
    const size = Math.min(12, Math.max(8, rect.height * 0.55));
    const signed = text.trim();
    page.drawText(signed, {
      x: rect.x + 2,
      y: rect.y + (rect.height - size) / 2,
      size,
      font,
      color: rgb(0, 0, 0.35),
      maxWidth: Math.max(4, rect.width - 4),
    });
  }
}

/**
 * Resolve a dict entry (following indirect refs) without typed lookup:
 * `lookupMaybe(key, Type)` throws UnexpectedObjectTypeError when the entry
 * is present but wrong-typed, which would discard every field on the form
 * for one malformed dict. Untyped `lookup` never throws for wrong types;
 * callers instanceof-check the result. The try/catch is belt-and-braces.
 */
function safeDictValue(dict: PDFDict, key: string): PDFObject | undefined {
  try {
    return dict.lookup(PDFName.of(key));
  } catch {
    return undefined;
  }
}

function pdfDictText(dict: PDFDict, key: string): string | undefined {
  const value = safeDictValue(dict, key);
  if (!(value instanceof PDFString) && !(value instanceof PDFHexString)) {
    return undefined;
  }
  const text = value.decodeText().replace(/\s+/g, " ").trim();
  return text || undefined;
}

function widgetLabelFromDict(dict: PDFDict): string | undefined {
  return pdfDictText(dict, "TU") ?? pdfDictText(dict, "TM");
}

function withWidgetLabel(
  info: PdfFieldInfo,
  label: string | undefined,
): PdfFieldInfo {
  if (!label || label === info.id) return info;
  return { ...info, widgetLabel: label.slice(0, 160) };
}

function describe(field: PDFField): PdfFieldInfo | null {
  const tooltip = widgetLabelFromDict(field.acroField.dict);
  if (field instanceof PDFSignature) {
    return withWidgetLabel(
      {
        id: field.getName(),
        kind: "signature",
        required: field.isRequired(),
        initialValue: "",
      },
      tooltip,
    );
  }
  if (field instanceof PDFButton || field.isReadOnly()) return null;
  const base = { id: field.getName(), required: field.isRequired() };
  if (field instanceof PDFTextField) {
    // Rich-formatted text is skipped, not fatal: one such field must not
    // discard every supported field on the form.
    if (field.isRichFormatted()) return null;
    return withWidgetLabel(
      { ...base, kind: "text", initialValue: field.getText() ?? "", maxLength: field.getMaxLength() },
      tooltip,
    );
  }
  if (field instanceof PDFCheckBox) {
    return withWidgetLabel(
      { ...base, kind: "checkbox", initialValue: field.isChecked() },
      tooltip,
    );
  }
  if (field instanceof PDFDropdown) {
    if (field.isMultiselect() || field.isEditable()) return null;
    return withWidgetLabel(
      { ...base, kind: "choice", options: field.getOptions(), initialValue: field.getSelected()[0] ?? "" },
      tooltip,
    );
  }
  if (field instanceof PDFRadioGroup) {
    return withWidgetLabel(
      { ...base, kind: "choice", options: field.getOptions(), initialValue: field.getSelected() ?? "" },
      tooltip,
    );
  }
  // Unknown/other field types (e.g. option lists) are skipped like the
  // unsupported cases above instead of losing the whole form.
  return null;
}

/**
 * Many producers put FT (and T/TU) on the parent field dict and leave the
 * widget with only appearance/Rect. Walk widget -> Parent chain (max 5 hops)
 * so each key falls back to the nearest ancestor that carries it; the
 * widget's own values take precedence because it is first in the chain.
 */
function widgetDictChain(annot: PDFDict): PDFDict[] {
  const chain: PDFDict[] = [annot];
  let current: PDFDict = annot;
  for (let hop = 0; hop < 5; hop += 1) {
    const parent = safeDictValue(current, "Parent");
    if (!(parent instanceof PDFDict) || chain.includes(parent)) break;
    chain.push(parent);
    current = parent;
  }
  return chain;
}

function chainDictText(chain: PDFDict[], key: string): string | undefined {
  for (const dict of chain) {
    const text = pdfDictText(dict, key);
    if (text) return text;
  }
  return undefined;
}

function describeWidgetAnnot(annot: PDFDict, index: number): PdfFieldInfo | null {
  const subtype = safeDictValue(annot, "Subtype");
  if (subtype instanceof PDFName && subtype.toString() !== "/Widget") return null;
  const chain = widgetDictChain(annot);
  let ft: string | undefined;
  for (const dict of chain) {
    const value = safeDictValue(dict, "FT");
    if (value instanceof PDFName) {
      ft = value.toString();
      break;
    }
  }
  if (!ft) return null;
  const id =
    chainDictText(chain, "T") ??
    chainDictText(chain, "TM") ??
    `widget_${index}`;
  const tooltip = chainDictText(chain, "TU") ?? chainDictText(chain, "TM");
  const required = false;
  if (ft === "/Sig") {
    return withWidgetLabel({ id, kind: "signature", required, initialValue: "" }, tooltip);
  }
  if (ft === "/Tx") {
    return withWidgetLabel({ id, kind: "text", required, initialValue: "" }, tooltip);
  }
  if (ft === "/Ch") {
    return withWidgetLabel({ id, kind: "choice", required, initialValue: "", options: [] }, tooltip);
  }
  if (ft === "/Btn") {
    return withWidgetLabel({ id, kind: "checkbox", required, initialValue: false }, tooltip);
  }
  return null;
}

function describePageWidgets(pdf: PDFDocument): PdfFieldInfo[] {
  const fields: PdfFieldInfo[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i += 1) {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict)) continue;
      const info = describeWidgetAnnot(annot, index);
      index += 1;
      if (!info || seen.has(info.id)) continue;
      seen.add(info.id);
      fields.push(info);
    }
  }
  return fields;
}

function isEncryptedPdfError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "EncryptedPDFError" ||
    error.message === "ENCRYPTED_PDF" ||
    /encrypt/i.test(error.message)
  );
}

async function load(bytes: Uint8Array, options: { enforceFillLimits?: boolean } = {}) {
  const enforceFillLimits = options.enforceFillLimits !== false;
  if (!bytes.length || bytes.length > FORM_PDF_FILE_LIMIT) throw new Error("INVALID_PDF_SIZE");
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw new Error("INVALID_PDF");
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
  } catch (error) {
    if (isEncryptedPdfError(error)) throw new Error("ENCRYPTED_PDF");
    throw new Error("INVALID_PDF");
  }
  if (enforceFillLimits && pdf.getPageCount() > FORM_PDF_FILL_PAGE_LIMIT) {
    throw new Error("PDF_PAGE_LIMIT");
  }
  if (pdf.catalog.getAcroForm()?.dict.has(PDFName.of("XFA"))) throw new Error("UNSUPPORTED_XFA");
  const form = pdf.getForm();
  const fromForm = form.getFields().map(describe).filter((field): field is PdfFieldInfo => field !== null);
  const fields = fromForm.length ? fromForm : describePageWidgets(pdf);
  if (!fields.length) throw new Error("NO_FILLABLE_FIELDS");
  if (enforceFillLimits && fields.length > 100) throw new Error("PDF_FIELD_LIMIT");
  if (!enforceFillLimits && fields.length > FORM_PDF_INSPECT_FIELD_LIMIT) {
    return { pdf, form, fields: fields.slice(0, FORM_PDF_INSPECT_FIELD_LIMIT) };
  }
  return { pdf, form, fields };
}

export async function inspectPdfFields(bytes: Uint8Array): Promise<PdfFieldInfo[]> {
  return (await load(bytes, { enforceFillLimits: false })).fields;
}

export async function fillPdfFields(
  bytes: Uint8Array,
  answers: Record<string, string | boolean>,
  fontBytes: Uint8Array,
): Promise<Uint8Array> {
  const { pdf, form, fields } = await load(bytes);
  const names = new Set(fields.map((field) => field.id));
  for (const name of Object.keys(answers)) {
    if (!names.has(name)) throw new Error("UNKNOWN_FIELD");
  }
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fontBytes, { subset: true });
  const supportedCodepoints = new Set(font.getCharacterSet());
  function validateGlyphs(value: string) {
    for (const character of value) {
      if (character === "\r" || character === "\n" || character === "\t") continue;
      if (!supportedCodepoints.has(character.codePointAt(0)!)) throw new Error("UNSUPPORTED_CHARACTER");
    }
  }
  for (const info of fields) {
    const supplied = Object.prototype.hasOwnProperty.call(answers, info.id);
    const value = supplied ? answers[info.id] : info.initialValue;
    const field = form.getField(info.id);
    if (info.kind === "checkbox") {
      if (typeof value !== "boolean") throw new Error("INVALID_CHECKBOX");
      if (info.required && !value) throw new Error("REQUIRED_FIELD");
      if (!(field instanceof PDFCheckBox)) throw new Error("FIELD_TYPE_MISMATCH");
      if (value) field.check();
      else field.uncheck();
      continue;
    }
    if (typeof value !== "string") throw new Error("INVALID_TEXT");
    if (info.required && !value.trim()) throw new Error("REQUIRED_FIELD");
    if (
      info.maxLength !== undefined &&
      countFieldCharacters(value) > info.maxLength
    )
      throw new Error("VALUE_TOO_LONG");
    if (info.kind === "signature") {
      if (!(field instanceof PDFSignature)) throw new Error("FIELD_TYPE_MISMATCH");
      if (typeof value !== "string") throw new Error("INVALID_TEXT");
      if (info.required && !value.trim()) throw new Error("REQUIRED_FIELD");
      if (value.trim()) {
        validateGlyphs(value);
        drawSignatureLabel(pdf, field, value, font);
      }
      continue;
    }
    if (info.kind === "text") {
      if (!(field instanceof PDFTextField)) throw new Error("FIELD_TYPE_MISMATCH");
      validateGlyphs(value);
      setFieldValue(() => field.setText(value));
    } else {
      if (value && !info.options?.includes(value)) throw new Error("INVALID_CHOICE");
      validateGlyphs(value);
      if (field instanceof PDFDropdown || field instanceof PDFRadioGroup) {
        if (value) setFieldValue(() => field.select(value));
        else field.clear();
      } else {
        throw new Error("FIELD_TYPE_MISMATCH");
      }
    }
  }
  form.updateFieldAppearances(font);
  return pdf.save({ updateFieldAppearances: false });
}
