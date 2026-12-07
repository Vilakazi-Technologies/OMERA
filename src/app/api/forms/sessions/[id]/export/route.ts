import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { ApiError, apiErrorResponse } from "@/lib/http/api-error";
import {
  isClerkUserId,
  requireIdentity,
} from "@/lib/auth/require-identity";
import { requireRequestOrigin } from "@/lib/auth/request-origin";
import { allowRequest } from "@/lib/limits/rate-limit";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  getFormSession,
  updateFormSession,
} from "@/lib/db/form-sessions";
import {
  fillPdfFields,
  inspectPdfFields,
  type PdfFieldInfo,
} from "@/lib/forms/pdf-fields";
import {
  appendAnswersSummaryPdf,
  buildAnswersOnlyPdf,
} from "@/lib/forms/pdf-answers-appendix";
import { buildCompletedDocx } from "@/lib/forms/completed-docx";
import { classifyReceivedFile } from "@/lib/forms/received-document";
import {
  validateAnswerPatch,
  type CanonicalFieldDef,
} from "@/lib/forms/contracts";
import { FORM_PDF_FILE_LIMIT } from "@/lib/forms/pdf-limits";
import { FORMS_BUCKET } from "@/lib/forms/storage";

export const maxDuration = 60;

type Params = { params: Promise<{ id: string }> };

const APPROVED_FONT_PATH = join(
  process.cwd(),
  "assets",
  "fonts",
  "NotoSans-Regular.ttf",
);
export const EXPORT_RESPONSE_LIMIT = FORM_PDF_FILE_LIMIT + 4_000_000;

const FILL_ERRORS = new Set([
  "REQUIRED_FIELD",
  "INVALID_TEXT",
  "INVALID_CHECKBOX",
  "INVALID_CHOICE",
  "VALUE_TOO_LONG",
  "UNKNOWN_FIELD",
  "FIELD_TYPE_MISMATCH",
  "UNSUPPORTED_CHARACTER",
  "INVALID_PDF",
  "INVALID_PDF_SIZE",
  "PDF_PAGE_LIMIT",
  "PDF_FIELD_LIMIT",
  "NO_FILLABLE_FIELDS",
  "UNSUPPORTED_XFA",
  "ENCRYPTED_PDF",
]);

function safeFileName(fileName: string, extension: "pdf" | "docx"): string {
  const base =
    fileName
      .replace(/\.(pdf|docx?|xlsx)$/i, "")
      .replace(/[^\w.\-]+/g, "_")
      .slice(0, 80) || "form";
  return `${base}-completed.${extension}`;
}

export async function GET(req: Request, { params }: Params) {
  try {
    const identity = await requireIdentity();
    requireRequestOrigin(req);
    if (isClerkUserId(identity.userId)) {
      throw new ApiError("SERVICE_UNAVAILABLE", 503);
    }
    if (!allowRequest(`forms-export:${identity.userId}`, 20, 60_000)) {
      throw new ApiError("RATE_LIMITED", 429);
    }
    const { id } = await params;
    const session = await getFormSession(id, identity.userId);
    if (!session) throw new ApiError("NOT_FOUND", 404);
    if (!session.storagePath || !session.documentSha256) {
      throw new ApiError("OBJECT_NOT_FOUND", 404);
    }

    const bucket = getSupabaseAdmin().storage.from(FORMS_BUCKET);
    const { data, error } = await bucket.download(session.storagePath);
    if (error || !data) throw new ApiError("OBJECT_NOT_FOUND", 404);
    const original = new Uint8Array(await data.arrayBuffer());

    const digest = createHash("sha256").update(original).digest("hex");
    if (digest !== session.documentSha256) {
      await updateFormSession(id, identity.userId, {
        status: "review",
      }).catch(() => undefined);
      throw new ApiError("DOCUMENT_MISMATCH", 422);
    }

    const answers: Record<string, string | boolean> = {};
    for (const field of session.fields) {
      const raw = (field as { value?: unknown }).value;
      // Untouched fields (never supplied, not even as "") are omitted so
      // fillPdfFields falls back to the widget's issuer prefill instead of
      // clearing it. An explicit ""/false means the user blanked it.
      if (raw === undefined) continue;
      if (field.kind === "checkbox") {
        answers[field.id] = raw === true || raw === "true";
      } else {
        answers[field.id] = typeof raw === "string" ? raw : "";
      }
    }

    // Required completeness is enforced here, not during incremental
    // saves: an incomplete session cannot produce a completed PDF.
    try {
      const defs: CanonicalFieldDef[] = session.fields.map((field) => ({
        id: field.id,
        kind: field.kind ?? "text",
        required: field.required,
        options: field.options,
        initialValue: field.initialValue,
      }));
      validateAnswerPatch(defs, answers);
    } catch (validationError) {
      await updateFormSession(id, identity.userId, {
        status: "review",
      }).catch(() => undefined);
      throw new ApiError(
        validationError instanceof Error
          ? validationError.message
          : "INCOMPLETE_FORM",
        422,
      );
    }

    // Lazy: the DOCX branch never needs the appendix font, so a missing
    // font file must not brick a Word export that would otherwise succeed.
    let fontBytesCache: Promise<Uint8Array> | undefined;
    const getFontBytes = () => {
      fontBytesCache ??= readFile(APPROVED_FONT_PATH).then(
        (bytes) => new Uint8Array(bytes),
      );
      return fontBytesCache;
    };
    const received = classifyReceivedFile({
      fileName: session.fileName,
      contentType: "",
      bytes: original,
    });
    const word = received?.kind === "doc" || received?.kind === "docx";
    const spreadsheet = received?.kind === "xlsx";
    let filled: Uint8Array;
    let exportMode:
      | "acroform"
      | "appendix"
      | "hybrid"
      | "docx"
      | "answers-pdf" = "acroform";
    let contentType = "application/pdf";
    let downloadName = safeFileName(session.fileName, "pdf");
    if (spreadsheet) {
      // A spreadsheet original cannot take the Word path, and the flat
      // appendix path expects PDF bytes. Export the answers as their
      // own PDF — same honesty as a flat PDF, from stored-byte class only.
      filled = await buildAnswersOnlyPdf(
        session.fields,
        answers,
        await getFontBytes(),
      );
      exportMode = "answers-pdf";
    } else if (word) {
      try {
        filled = await buildCompletedDocx({
          fileName: session.fileName,
          fields: session.fields,
          answers,
        });
        exportMode = "docx";
        contentType =
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        downloadName = safeFileName(session.fileName, "docx");
      } catch (error) {
        console.error(
          "[forms/export] DOCX_EXPORT_FAILED",
          error instanceof Error ? error.name : "UnknownError",
        );
        filled = await buildAnswersOnlyPdf(
          session.fields,
          answers,
          await getFontBytes(),
        );
        exportMode = "answers-pdf";
      }
    } else if (session.documentKind === "flat") {
      try {
        filled = await appendAnswersSummaryPdf(
          original,
          session.fields,
          answers,
          await getFontBytes(),
        );
        exportMode = "appendix";
      } catch (error) {
        console.error(
          "[forms/export] APPENDIX_EXPORT_FAILED",
          error instanceof Error ? error.name : "UnknownError",
        );
        filled = await buildAnswersOnlyPdf(
          session.fields,
          answers,
          await getFontBytes(),
        );
        exportMode = "answers-pdf";
      }
    } else {
      // Hybrid forms: analyze merges printed-text fields (slug ids like
      // `field_1_name_of_bidder`) into acroform sessions. Those ids are not
      // AcroForm fields, so filling with all answers throws UNKNOWN_FIELD
      // and the session could never download. Partition by inspecting the
      // original: widget fields fill in place, printed fields go on an
      // appended answers page. On inspect failure the id set stays empty,
      // so this falls through to the existing fill-and-fallback behavior.
      // Optionless choice widgets are not fillable either: analyze stores
      // them as free-text questions, so their answers belong on the
      // appendix even though the id is a real widget id.
      let inspectedFields: PdfFieldInfo[] = [];
      let inspectOk = false;
      try {
        inspectedFields = await inspectPdfFields(original);
        inspectOk = true;
      } catch {
        inspectedFields = [];
      }
      const widgetIds = new Set(
        inspectedFields
          .filter(
            (field) =>
              !(field.kind === "choice" && !field.options?.length),
          )
          .map((field) => field.id),
      );
      const widgetFields = session.fields.filter((field) =>
        widgetIds.has(field.id),
      );
      const printedFields = session.fields.filter(
        (field) => !widgetIds.has(field.id),
      );
      const hybrid = widgetFields.length > 0 && printedFields.length > 0;
      try {
        const fontBytes = await getFontBytes();
        if (
          inspectOk &&
          widgetFields.length === 0 &&
          printedFields.length > 0 &&
          session.documentKind === "acroform"
        ) {
          filled = await appendAnswersSummaryPdf(
            original,
            session.fields,
            answers,
            fontBytes,
          );
          exportMode = "appendix";
        } else if (hybrid) {
          const widgetAnswers: Record<string, string | boolean> = {};
          for (const field of widgetFields) {
            if (Object.prototype.hasOwnProperty.call(answers, field.id)) {
              widgetAnswers[field.id] = answers[field.id];
            }
          }
          const filledWidgets = await fillPdfFields(
            original,
            widgetAnswers,
            fontBytes,
          );
          filled = await appendAnswersSummaryPdf(
            filledWidgets,
            printedFields,
            answers,
            fontBytes,
          );
          exportMode = "hybrid";
        } else {
          filled = await fillPdfFields(original, answers, fontBytes);
        }
      } catch (fillError) {
        const code =
          fillError instanceof Error && FILL_ERRORS.has(fillError.message)
            ? fillError.message
            : "EXPORT_FAILED";
        if (
          code === "REQUIRED_FIELD" ||
          code === "NO_FILLABLE_FIELDS" ||
          code === "PDF_PAGE_LIMIT" ||
          code === "PDF_FIELD_LIMIT" ||
          code === "UNKNOWN_FIELD" ||
          code === "EXPORT_FAILED"
        ) {
          filled = await appendAnswersSummaryPdf(
            original,
            session.fields,
            answers,
            await getFontBytes(),
          );
          exportMode = "appendix";
        } else {
          await updateFormSession(id, identity.userId, {
            status: "review",
          }).catch(() => undefined);
          throw new ApiError(code, 422);
        }
      }
    }

    if (filled.length > EXPORT_RESPONSE_LIMIT) {
      await updateFormSession(id, identity.userId, {
        status: "review",
      }).catch(() => undefined);
      throw new ApiError("EXPORT_TOO_LARGE", 502);
    }

    try {
      // CAS on the revision read at export start: a PATCH that landed
      // mid-export (reopening the session) must not be overwritten back
      // to completed. A conflict is logged (name only) and the file is
      // still returned below.
      await updateFormSession(
        id,
        identity.userId,
        { status: "completed" },
        { expectedRevision: session.revision },
      );
    } catch (error) {
      console.error(
        "[forms/export] COMPLETED_STATUS_UPDATE_FAILED",
        error instanceof Error ? error.name : "UnknownError",
      );
    }

    return new NextResponse(Buffer.from(filled), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${downloadName}"`,
        "Cache-Control": "private, no-store",
        "X-Form-Export-Mode": exportMode,
        "Content-Length": String(filled.length),
      },
    });
  } catch (routeError) {
    return apiErrorResponse(routeError);
  }
}
