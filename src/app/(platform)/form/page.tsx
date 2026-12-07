"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileUp,
  Loader2,
} from "lucide-react";
import { ChatComposer } from "@/components/chat-composer";
import { FormAnswerComposer } from "@/components/form-answer-composer";
import { FormDocumentBriefPanel } from "@/components/form-document-brief";
import { PersonCsvPanel } from "@/components/person-csv-panel";
import { LanguageSelect } from "@/components/language-select";
import { useApp } from "@/context/app-provider";
import { activeQuestion } from "@/lib/forms/questions";
import {
  formErrorMessage,
  formUploadFailure,
  missingRequiredFields,
} from "@/lib/forms/form-errors";
import {
  fallbackDocumentBrief,
  tryParseDocumentBrief,
} from "@/lib/forms/document-brief-schema";
import type { FormDocumentBrief } from "@/lib/forms/document-brief-schema";
import { FORM_PDF_FILE_LIMIT, FORM_PDF_FILE_LIMIT_MB } from "@/lib/forms/pdf-limits";
import { isStartFillingUtterance } from "@/lib/forms/start-filling";
import { confirmedSpeechAnswer, stageSpeechTranscript } from "@/lib/forms/speech-answer";
import { prefillForLabel, type PersonFromCsv } from "@/lib/csv/person-from-csv";
import { cn } from "@/lib/cn";

type Step = "upload" | "briefing" | "questions" | "review" | "complete";

type ClientField = {
  id: string;
  label: string;
  prompt: string;
  required: boolean;
  kind?: "text" | "checkbox" | "choice" | "signature";
  options?: string[];
  value?: string | boolean;
};

type LocalSession = {
  sessionId: string;
  fileName: string;
  fields: ClientField[];
  currentIndex: number;
  languageId: string;
  revision: number;
  status: string;
  brief: FormDocumentBrief | null;
};

const FORM_REF_KEY = "omera-form-ref";

// Generic client guidance only: the recorded legal name used for
// registration pairing lives server-side and is applied at PATCH time.
const REGISTRATION_LABEL =
  /\b(registration number|company registration|ck number|cipc)\b/i;

function withGenericRegistrationGuidance(label: string, prompt: string): string {
  if (!REGISTRATION_LABEL.test(label)) return prompt;
  if (prompt.toLowerCase().includes("registered name")) return prompt;
  const trimmed = prompt.trim().replace(/[.]+$/, "");
  return `${trimmed}. You can write the registration number and the registered name together in this answer.`;
}

function normalizeField(raw: unknown): ClientField | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return null;
  const value = record.value;
  return {
    id: record.id,
    label: typeof record.label === "string" ? record.label : record.id,
    prompt:
      typeof record.prompt === "string"
        ? record.prompt
        : `Please provide a value for ${record.id}.`,
    required: record.required === true,
    kind:
      record.kind === "checkbox" ||
      record.kind === "choice" ||
      record.kind === "signature"
        ? record.kind
        : "text",
    options: Array.isArray(record.options)
      ? record.options.filter(
          (option): option is string => typeof option === "string",
        )
      : undefined,
    value:
      typeof value === "string" || typeof value === "boolean"
        ? value
        : undefined,
  };
}

function normalizeBrief(raw: unknown): FormDocumentBrief | null {
  return tryParseDocumentBrief(raw);
}

function briefFromPayload(
  raw: unknown,
  fileName: string,
  fields: ClientField[],
): FormDocumentBrief {
  return (
    tryParseDocumentBrief(raw) ??
    fallbackDocumentBrief({
      fileName,
      fieldLabels: fields.map((field) => field.label),
    })
  );
}

function displayValue(field: ClientField): string {
  if (typeof field.value === "boolean") return field.value ? "Yes" : "No";
  return field.value ?? "—";
}

export default function FormFillPage() {
  const { languageId, setLanguageId } = useApp();
  const [step, setStep] = useState<Step>("upload");
  const [session, setSession] = useState<LocalSession | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [editingFromReview, setEditingFromReview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // Password retry state lives only in this component: never persisted.
  const [password, setPassword] = useState("");
  const [passwordFile, setPasswordFile] = useState<File | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [speechDraft, setSpeechDraft] = useState<string | null>(null);
  const [person, setPerson] = useState<PersonFromCsv | null>(null);
  const skipRestoreRef = useRef(false);
  const flowRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const draftKey = `${session?.sessionId ?? ""}|${session?.currentIndex ?? ""}|${step}`;
  const [prevDraftKey, setPrevDraftKey] = useState(draftKey);
  if (prevDraftKey !== draftKey) {
    setPrevDraftKey(draftKey);
    setSpeechDraft(null);
  }

  // Restore through the server session ID after a refresh. Only the session
  // reference lives in local storage — never form answers. Identity is
  // rechecked before any recovered data is shown.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = localStorage.getItem(FORM_REF_KEY);
        if (!raw) return;
        let sessionId: string | null = null;
        try {
          sessionId = (JSON.parse(raw) as { sessionId?: unknown }).sessionId as string ?? null;
          if (typeof sessionId !== "string" || !sessionId) return;
        } catch {
          localStorage.removeItem(FORM_REF_KEY);
          return;
        }
        const identity = await fetch("/api/auth/session", {
          cache: "no-store",
        });
        if (!identity.ok || cancelled) {
          if (!cancelled && !identity.ok) {
            localStorage.removeItem(FORM_REF_KEY);
          }
          return;
        }
        const res = await fetch(`/api/forms/sessions/${sessionId}`, {
          cache: "no-store",
        });
        if (!res.ok || cancelled) {
          if (!cancelled && res.status === 404) {
            localStorage.removeItem(FORM_REF_KEY);
          }
          return;
        }
        const data = (await res.json()) as { session: Record<string, unknown> };
        const fields = Array.isArray(data.session.fields)
          ? (data.session.fields
              .map(normalizeField)
              .filter((field): field is ClientField => field !== null))
          : [];
        const currentIndex =
          typeof data.session.currentIndex === "number"
            ? data.session.currentIndex
            : 0;
        if (cancelled || skipRestoreRef.current) return;
        const restored: LocalSession = {
          sessionId: String(data.session.id),
          fileName: String(data.session.fileName ?? "form.pdf"),
          fields,
          currentIndex,
          languageId:
            typeof data.session.languageId === "string"
              ? data.session.languageId
              : languageId,
          revision:
            typeof data.session.revision === "number"
              ? data.session.revision
              : 1,
          status:
            typeof data.session.status === "string"
              ? data.session.status
              : "in_progress",
          brief: briefFromPayload(
            data.session.brief,
            String(data.session.fileName ?? "form.pdf"),
            fields,
          ),
        };
        setSession(restored);
        // Never skip briefing on a fresh analyze (index 0), even if AcroForm
        // widgets already have default / empty / false values.
        if (currentIndex >= fields.length && fields.length > 0) {
          setStep("review");
        } else if (currentIndex > 0) {
          setStep("questions");
        } else {
          setStep("briefing");
        }
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = session
    ? activeQuestion({
        fields: session.fields,
        currentIndex: session.currentIndex,
        languageId: session.languageId,
      })
    : null;

  async function savePatch(
    answers: Record<string, string | boolean>,
    nextIndex: number,
  ): Promise<boolean> {
    if (!session) return false;
    const generation = flowRef.current;
    const sessionId = session.sessionId;
    const res = await fetch(`/api/forms/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        answers,
        revision: session.revision,
        currentIndex: nextIndex,
      }),
    });
    if (flowRef.current !== generation) return false;
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      const code = body.error ?? String(res.status);
      setError(
        `Save failed (${code}). Your answer was not recorded — try again.`,
      );
      setErrorCode(code);
      return false;
    }
    const data = (await res.json()) as {
      session: Record<string, unknown>;
      revision: number;
    };
    const fields = Array.isArray(data.session.fields)
      ? (data.session.fields
          .map(normalizeField)
          .filter((field): field is ClientField => field !== null))
      : null;
    if (flowRef.current !== generation) return false;
    setSession((current) => {
      if (!current || current.sessionId !== sessionId) return current;
      const nextFields = fields ?? current.fields;
      return {
        ...current,
        fields: nextFields,
        currentIndex:
          typeof data.session.currentIndex === "number"
            ? data.session.currentIndex
            : nextIndex,
        revision: data.revision,
        status:
          typeof data.session.status === "string"
            ? data.session.status
            : current.status,
        brief:
          normalizeBrief(data.session.brief) ??
          current.brief ??
          fallbackDocumentBrief({
            fileName: current.fileName,
            fieldLabels: nextFields.map((field) => field.label),
          }),
      };
    });
    return true;
  }

  async function uploadFile(file: File, passwordForUpload?: string) {
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const generation = flowRef.current + 1;
    flowRef.current = generation;
    skipRestoreRef.current = true;
    setUploading(true);
    setError(null);
    setErrorCode(null);
    setPasswordFile(null);
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 130_000);
    try {
      if (file.size > FORM_PDF_FILE_LIMIT) {
        const alert = formUploadFailure(413, { error: "FILE_TOO_LARGE" });
        setError(alert.message);
        setErrorCode(alert.code);
        return;
      }
      const body = new FormData();
      body.append("file", file);
      body.append("languageId", languageId);
      if (passwordForUpload) body.append("password", passwordForUpload);
      const res = await fetch("/api/forms/analyze", {
        method: "POST",
        body,
        signal: controller.signal,
      });
      if (flowRef.current !== generation) return;
      if (!res.ok) {
        if (res.status === 401 || res.status === 307 || res.status === 302) {
          setError(
            formErrorMessage(
              "UNAUTHORIZED",
              "Sign in to Omera, then upload your form again.",
            ),
          );
          setErrorCode("UNAUTHORIZED");
          return;
        }
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        const alert = formUploadFailure(res.status, data);
        setError(alert.message);
        setErrorCode(alert.code);
        if (alert.code === "ENCRYPTED_PDF") setPasswordFile(file);
        return;
      }
      const data = (await res.json()) as {
        sessionId: string;
        fileName: string;
        fields: unknown[];
        revision: number;
        status: string;
        brief?: unknown;
      };
      const fields = data.fields
        .map(normalizeField)
        .filter((field): field is ClientField => field !== null);
      if (flowRef.current !== generation) return;
      skipRestoreRef.current = true;
      localStorage.setItem(
        FORM_REF_KEY,
        JSON.stringify({ sessionId: data.sessionId }),
      );
      setSession({
        sessionId: data.sessionId,
        fileName: data.fileName,
        fields,
        currentIndex: 0,
        languageId,
        revision: data.revision,
        status: data.status,
        brief: briefFromPayload(data.brief, data.fileName, fields),
      });
      setStep("briefing");
    } catch (error) {
      if (flowRef.current !== generation) return;
      const aborted =
        (error instanceof DOMException && error.name === "AbortError") ||
        (error instanceof Error && error.name === "AbortError");
      if (aborted && !timedOut) return;
      const code = timedOut ? "ANALYZE_TIMEOUT" : "NETWORK_ERROR";
      setError(
        formErrorMessage(
          code,
          timedOut
            ? "Reading this PDF took too long. Upload a smaller file or the returnable forms section only, then try again."
            : "The upload did not reach Omera. Check your connection and try again.",
        ),
      );
      setErrorCode(code);
    } finally {
      window.clearTimeout(timer);
      // The password is spent after this one attempt (success or failure).
      setPassword("");
      if (flowRef.current === generation) {
        setUploading(false);
        if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      }
    }
  }

  function retryWithPassword() {
    if (!passwordFile || !password || uploading) return;
    void uploadFile(passwordFile, password);
  }

  function resetToUpload() {
    flowRef.current += 1;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    skipRestoreRef.current = true;
    localStorage.removeItem(FORM_REF_KEY);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setSession(null);
    setError(null);
    setErrorCode(null);
    setPassword("");
    setPasswordFile(null);
    setExportNote(null);
    setEditingFromReview(false);
    setSaving(false);
    setExporting(false);
    setUploading(false);
    setStep("upload");
  }

  function startFilling() {
    if (!session) return;
    setError(null);
    setErrorCode(null);
    if (!session.fields.length) {
      resetToUpload();
      return;
    }
    setStep("questions");
  }

  async function submitAnswer(text: string) {
    if (!session || !current || saving) return;
    const field = current.field as ClientField;
    const value =
      field.kind === "checkbox"
        ? /^(yes|y|true|1)\b/i.test(text.trim())
        : text;
    setSaving(true);
    setError(null);
    try {
      const nextIndex = session.currentIndex + 1;
      const saved = await savePatch({ [field.id]: value }, nextIndex);
      if (!saved) return;
      setSpeechDraft(null);
      if (editingFromReview) {
        setEditingFromReview(false);
        setStep("review");
        return;
      }
      setStep(nextIndex >= session.fields.length ? "review" : "questions");
    } finally {
      setSaving(false);
    }
  }

  async function submitChoice(value: string | boolean) {
    if (!session || !current || saving) return;
    setSaving(true);
    setError(null);
    try {
      const nextIndex = session.currentIndex + 1;
      const saved = await savePatch({ [current.field.id]: value }, nextIndex);
      if (!saved) return;
      if (editingFromReview) {
        setEditingFromReview(false);
        setStep("review");
        return;
      }
      setStep(nextIndex >= session.fields.length ? "review" : "questions");
    } finally {
      setSaving(false);
    }
  }

  async function skipCurrent() {
    if (!session || !current || saving) return;
    if (current.field.required) return;
    setSaving(true);
    setError(null);
    try {
      const nextIndex = session.currentIndex + 1;
      const saved = await savePatch({}, nextIndex);
      if (!saved) return;
      if (editingFromReview) {
        setEditingFromReview(false);
        setStep("review");
        return;
      }
      setStep(nextIndex >= session.fields.length ? "review" : "questions");
    } finally {
      setSaving(false);
    }
  }

  async function goBack() {
    if (!session || saving) return;
    setError(null);
    const nextIndex = Math.max(0, session.currentIndex - 1);
    setSaving(true);
    try {
      const saved = await savePatch({}, nextIndex);
      if (!saved) return;
      setStep("questions");
    } finally {
      setSaving(false);
    }
  }

  function editField(index: number) {
    if (!session) return;
    setError(null);
    setEditingFromReview(true);
    setSession({ ...session, currentIndex: index });
    setStep("questions");
  }

  async function exportPdf() {
    if (!session || exporting) return;
    const missing = missingRequiredFields(session.fields);
    if (missing.length) {
      setError(
        `Complete required fields first: ${missing.map((f) => f.label).join(", ")}.`,
      );
      setErrorCode("INCOMPLETE_FORM");
      return;
    }
    setExporting(true);
    setError(null);
    setExportNote(null);
    try {
      const res = await fetch(
        `/api/forms/sessions/${session.sessionId}/export`,
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        const alert = formUploadFailure(res.status, body);
        setError(
          formErrorMessage(
            body.error,
            `Export failed (${body.error ?? res.status}). Fix answers and try again.`,
          ),
        );
        setErrorCode(alert.code);
        return;
      }
      const mode = res.headers.get("X-Form-Export-Mode");
      if (mode === "appendix") {
        setExportNote(
          "Your completed PDF includes the original pages plus a “Completed answers” page at the end.",
        );
      } else if (mode === "answers-pdf") {
        setExportNote(
          "This download is a completed answers document on its own — your original form could not be filled in place.",
        );
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = match?.[1] ?? `${session.fileName}-completed.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setStep("complete");
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 px-4 py-3">
        <div>
          <h1 className="text-sm font-medium text-white">Form fill</h1>
          <p className="text-xs text-slate-500">
            Upload · briefing · fill only the questions · download PDF
          </p>
        </div>
        <div className="flex items-center gap-2">
          {session && step !== "upload" ? (
            <button
              type="button"
              onClick={() => resetToUpload()}
              className="rounded-full border border-white/20 px-4 py-1.5 text-sm text-white hover:bg-white/10"
            >
              {step === "briefing" ? "Upload another" : "Replace document"}
            </button>
          ) : null}
          <LanguageSelect value={languageId} onChange={setLanguageId} />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6">
        {error && (
          <p
            role="alert"
            className="mx-auto mb-4 max-w-lg rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2 text-sm text-red-300"
          >
            {error}
            {errorCode ? (
              <span className="mt-1 block font-mono text-[11px] tracking-wide text-red-300/55">
                {errorCode}
              </span>
            ) : null}
          </p>
        )}

        {restoring && (
          <div className="mx-auto flex max-w-lg flex-col items-center pt-[8vh] text-center">
            <Loader2 className="size-6 animate-spin text-slate-400" />
            <p className="mt-3 text-sm text-slate-400">
              Restoring your session…
            </p>
          </div>
        )}

        {!restoring && step === "upload" && (
          <div className="mx-auto flex max-w-lg flex-col items-center pt-[8vh] text-center">
            <div className="flex w-full flex-col items-center rounded-2xl border border-dashed border-white/20 bg-white/5 px-6 py-12">
              <FileUp className="size-10 text-white/80" />
              <h2 className="mt-4 text-lg font-semibold text-white">
                Upload your form
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                Tenders, RFPs, RFQs, RFB/RFI/EOI packs, applications, and
                ordinary forms. Upload a PDF, a Word file (.doc, .docx),
                or an Excel spreadsheet (.xlsx). Omera reads the document,
                says what it is, then asks the blanks.
                You can speak an answer and confirm it before it is saved.
                Max {FORM_PDF_FILE_LIMIT_MB}&nbsp;MB. Password-protected
                PDFs are welcome — Omera will ask for the password.
              </p>
              <label className="mt-6 cursor-pointer rounded-full bg-white px-5 py-2.5 text-sm font-medium text-black hover:bg-white/90 focus-within:ring-2 focus-within:ring-amber-300/60 focus-within:ring-offset-2 focus-within:ring-offset-black">
                {uploading ? "Reading your form…" : "Choose file"}
                <input
                  ref={fileInputRef}
                  type="file"
                  className="sr-only"
                  accept=".pdf,.doc,.docx,.xlsx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  disabled={uploading}
                  aria-busy={uploading}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadFile(f);
                    e.target.value = "";
                  }}
                />
              </label>
              {errorCode === "ENCRYPTED_PDF" && passwordFile ? (
                <div className="mt-6 flex w-full max-w-sm flex-col items-stretch gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-left">
                  <p className="text-sm font-medium text-amber-200">
                    {formErrorMessage(
                      "ENCRYPTED_PDF",
                      "This PDF is password-protected.",
                    )}
                  </p>
                  <label
                    htmlFor="pdf-password"
                    className="text-xs font-medium text-slate-300"
                  >
                    Password
                  </label>
                  <input
                    id="pdf-password"
                    type="password"
                    autoComplete="off"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") retryWithPassword();
                    }}
                    className="rounded-lg border border-white/20 bg-black/40 px-3 py-2 text-sm text-white"
                    disabled={uploading}
                  />
                  <button
                    type="button"
                    onClick={() => retryWithPassword()}
                    disabled={!password || uploading}
                    className="rounded-full bg-white px-5 py-2.5 text-sm font-medium text-black hover:bg-white/90 disabled:opacity-50"
                  >
                    Read document
                  </button>
                </div>
              ) : null}
              {uploading && (
                <div className="mt-4 flex flex-col items-center gap-2">
                  <Loader2 className="size-6 animate-spin text-slate-400" />
                  <p className="text-sm text-slate-400">
                    Reading the whole document… then a briefing you can scroll.
                  </p>
                  <button
                    type="button"
                    onClick={() => resetToUpload()}
                    className="mt-2 rounded-full border border-white/20 px-4 py-1.5 text-sm text-white hover:bg-white/10"
                  >
                    Cancel upload
                  </button>
                </div>
              )}
            </div>
            <PersonCsvPanel person={person} onPerson={setPerson} />
          </div>
        )}

        {!restoring && step === "briefing" && session && (
          <div className="mx-auto w-full max-w-2xl pb-4">
            <FormDocumentBriefPanel
              brief={session.brief}
              fileName={session.fileName}
              questionCount={session.fields.length}
              fieldLabels={session.fields.map((field) => field.label)}
            />
            <PersonCsvPanel person={person} onPerson={setPerson} />
            {session.fields.length ? (
              <>
                <button
                  type="button"
                  onClick={() => startFilling()}
                  className="mt-5 w-full rounded-full bg-white py-2.5 text-sm font-medium text-black hover:bg-white/90"
                >
                  Start filling
                </button>
                <button
                  type="button"
                  onClick={() => resetToUpload()}
                  className="mt-3 w-full rounded-full border border-white/20 py-2.5 text-sm text-white hover:bg-white/10"
                >
                  Upload another
                </button>
                <p className="mt-2 text-center text-xs text-slate-500">
                  Or say “start filling” — type or tap the microphone.
                </p>
              </>
            ) : (
              <button
                type="button"
                onClick={() => resetToUpload()}
                className="mt-5 w-full rounded-full bg-white py-2.5 text-sm font-medium text-black hover:bg-white/90"
              >
                Upload a form with questions
              </button>
            )}
          </div>
        )}

        {!restoring && (step === "questions" || step === "review" || step === "complete") && session && (
          <div className="mx-auto grid max-w-4xl gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
              <p className="text-xs uppercase tracking-wider text-slate-500">
                Document
              </p>
              <p className="mt-1 truncate text-sm font-medium text-white">
                {session.fileName}
              </p>
              <PersonCsvPanel person={person} onPerson={setPerson} />
              <button
                type="button"
                onClick={() => resetToUpload()}
                className="mt-3 rounded-full border border-white/20 px-4 py-1.5 text-sm text-white hover:bg-white/10"
              >
                Replace document
              </button>
              {step === "questions" && current && (
                <>
                  <p className="mt-6 text-xs text-white/50">
                    Field {current.index + 1} of {current.total}
                    {current.field.required ? (
                      <span className="ml-2 text-amber-400/90">Required</span>
                    ) : (
                      <span className="ml-2 text-white/35">Optional</span>
                    )}
                  </p>
                  <div className="mt-3 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-4 text-sm text-slate-100">
                    {withGenericRegistrationGuidance(current.field.label, current.field.prompt)}
                  </div>
                  {(current.field as ClientField).kind === "checkbox" ? (
                    <div className="mt-4 flex gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void submitChoice(true)}
                        className="flex-1 rounded-full bg-white py-2 text-sm font-medium text-black disabled:opacity-50"
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void submitChoice(false)}
                        className="flex-1 rounded-full border border-white/20 py-2 text-sm text-white disabled:opacity-50"
                      >
                        No
                      </button>
                    </div>
                  ) : (current.field as ClientField).kind === "choice" &&
                    (current.field as ClientField).options?.length ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {((current.field as ClientField).options ?? []).map(
                        (option) => (
                          <button
                            key={option}
                            type="button"
                            disabled={saving}
                            onClick={() => void submitChoice(option)}
                            className="rounded-full border border-white/20 px-4 py-1.5 text-sm text-white disabled:opacity-50"
                          >
                            {option}
                          </button>
                        ),
                      )}
                    </div>
                  ) : null}
                  <div className="mt-4 flex gap-2">
                    {session.currentIndex > 0 && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void goBack()}
                        className="rounded-full border border-white/20 px-4 py-1.5 text-sm text-white disabled:opacity-50"
                      >
                        Back
                      </button>
                    )}
                    {!current.field.required && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void skipCurrent()}
                        className="rounded-full border border-white/20 px-4 py-1.5 text-sm text-white disabled:opacity-50"
                      >
                        Skip
                      </button>
                    )}
                  </div>
                  <p className="mt-3 text-xs text-slate-500">
                    Type and send, or speak and tap Use this. A spoken answer
                    is not saved until you confirm it.
                  </p>
                </>
              )}
              {(step === "review" || step === "complete") && (
                <div className="mt-6">
                  <h2 className="text-sm font-medium text-white">
                    {step === "complete"
                      ? "Your completed PDF has downloaded."
                      : "Review your answers"}
                  </h2>
                  {step === "review" && (
                    <p className="mt-1 text-xs text-slate-500">
                      Nothing is final until you download the completed PDF.
                    </p>
                  )}
                  {step === "complete" && (
                    <div className="mt-2 flex items-start gap-2 text-sm text-emerald-400">
                      <CheckCircle2 className="size-5 shrink-0" />
                      <p>
                        {exportNote ??
                          "Saved as a completed PDF — not a text summary."}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <p className="mb-3 text-xs font-medium uppercase tracking-wider text-slate-500">
                Captured answers
              </p>
              <ul className="space-y-2">
                {session.fields.map((f, index) => (
                  <li
                    key={f.id}
                    className={cn(
                      "rounded-xl border px-3 py-2 text-sm",
                      f.required &&
                        (f.value === undefined ||
                          f.value === "" ||
                          (f.kind === "checkbox" && f.value !== true))
                        ? "border-amber-500/40 bg-amber-500/5"
                        : f.value !== undefined && f.value !== ""
                          ? "border-emerald-500/30 bg-emerald-500/5"
                          : "border-white/8 bg-white/3 text-slate-500",
                    )}
                  >
                    <span className="text-xs text-slate-500">
                      {f.label}
                      {f.required ? (
                        <span className="ml-1 text-amber-400/80">*</span>
                      ) : null}
                    </span>
                    <p className="text-slate-100">{displayValue(f)}</p>
                    {(step === "review" || step === "complete") && (
                      <button
                        type="button"
                        aria-label={`Edit ${f.label}`}
                        onClick={() => editField(index)}
                        className="mt-1 text-xs text-indigo-300 underline"
                      >
                        Edit
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {(step === "review" || step === "complete") && (
                <button
                  type="button"
                  onClick={() => void exportPdf()}
                  disabled={exporting}
                  className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-white py-2.5 text-sm font-medium text-black disabled:opacity-50"
                >
                  <Download className="size-4" />
                  {exporting ? "Preparing PDF…" : "Download completed PDF"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {!restoring && step === "briefing" && session && session.fields.length > 0 && (
        <ChatComposer
          onSend={(text) => {
            if (isStartFillingUtterance(text)) {
              startFilling();
            }
          }}
          placeholder="Say “start filling”, or type it…"
          showLanguage={false}
        />
      )}

      {!restoring &&
        step === "questions" &&
        current &&
        ((current.field as ClientField).kind === "text" ||
          (current.field as ClientField).kind === "signature") && (
        <FormAnswerComposer
          key={`${session?.sessionId ?? "form"}:${current.field.id}:${session?.currentIndex ?? 0}`}
          speechDraft={speechDraft}
          onSpeechDraft={(transcript) => {
            setSpeechDraft(stageSpeechTranscript(transcript));
          }}
          onEditSpeechDraft={setSpeechDraft}
          onUseSpeech={() => {
            const answer = confirmedSpeechAnswer(speechDraft, "use");
            if (!answer) return;
            void submitAnswer(answer);
          }}
          onSend={(text) => void submitAnswer(text)}
          disabled={saving}
          seed={person ? (prefillForLabel(person, current.field.label) ?? "") : ""}
        />
      )}
    </>
  );
}
