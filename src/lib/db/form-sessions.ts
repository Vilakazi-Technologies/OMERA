import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type {
  FormAnswerValue,
  FormDocumentKind,
  FormDocumentStatus,
} from "@/lib/forms/contracts";
import type { FormDocumentBrief } from "@/lib/forms/document-brief-schema";
import type { FormField, FormSession } from "@/lib/types";
import { ApiError } from "@/lib/http/api-error";

/** Zero rows matched the revision predicate: a concurrent writer won. */
export class RevisionConflictError extends ApiError {
  constructor() {
    super("REVISION_CONFLICT", 409);
    this.name = "RevisionConflictError";
  }
}

function isZeroRowsError(error: { code?: string } | null): boolean {
  // PostgREST .single() on zero rows.
  return error?.code === "PGRST116";
}

export type StoredFormField = FormField & {
  kind?: "text" | "checkbox" | "choice" | "signature";
  options?: string[];
  initialValue?: string | boolean;
};

export type FormSessionRecord = {
  id: string;
  fileName: string;
  storagePath: string | null;
  fields: StoredFormField[];
  currentIndex: number;
  languageId: string;
  documentSha256: string | null;
  documentKind: FormDocumentKind | null;
  revision: number;
  status: FormDocumentStatus;
  brief: FormDocumentBrief | null;
};

const FULL_COLUMNS =
  "id, file_name, storage_path, fields_json, current_index, language_id, document_sha256, document_kind, revision, status, brief_json";

const LEGACY_COLUMNS =
  "id, file_name, storage_path, fields_json, current_index, language_id, document_sha256, document_kind, revision, status";

function missingBriefColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return (
    /brief_json/i.test(error.message ?? "") ||
    error.code === "PGRST204" ||
    error.code === "42703"
  );
}

function toRecord(data: {
  id: string;
  file_name: string;
  storage_path: string | null;
  fields_json: StoredFormField[];
  current_index: number;
  language_id: string;
  document_sha256: string | null;
  document_kind: FormDocumentKind | null;
  revision: number;
  status: FormDocumentStatus;
  brief_json?: FormDocumentBrief | null;
}): FormSessionRecord {
  return {
    id: data.id,
    fileName: data.file_name,
    storagePath: data.storage_path,
    fields: data.fields_json,
    currentIndex: data.current_index,
    languageId: data.language_id,
    documentSha256: data.document_sha256,
    documentKind: data.document_kind,
    revision: data.revision,
    status: data.status,
    brief: data.brief_json ?? null,
  };
}

export async function createFormSession(input: {
  userId: string;
  fileName: string;
  storagePath?: string | null;
  fields: StoredFormField[];
  languageId: string;
  conversationId?: string;
  documentSha256?: string | null;
  documentKind?: FormDocumentKind | null;
  status?: FormDocumentStatus;
  brief?: FormDocumentBrief | null;
}): Promise<FormSessionRecord> {
  const supabase = getSupabaseAdmin();
  const row = {
    user_id: input.userId,
    file_name: input.fileName,
    storage_path: input.storagePath ?? null,
    fields_json: input.fields,
    current_index: 0,
    language_id: input.languageId,
    conversation_id: input.conversationId ?? null,
    document_sha256: input.documentSha256 ?? null,
    document_kind: input.documentKind ?? null,
    revision: 1,
    status: input.status ?? "in_progress",
    brief_json: input.brief ?? null,
  };
  let { data, error } = await supabase
    .from("omera_form_sessions")
    .insert(row)
    .select(FULL_COLUMNS)
    .single();

  if (missingBriefColumn(error)) {
    const { brief_json: _ignored, ...withoutBrief } = row;
    const retry = await supabase
      .from("omera_form_sessions")
      .insert(withoutBrief)
      .select(
        "id, file_name, storage_path, fields_json, current_index, language_id, document_sha256, document_kind, revision, status",
      )
      .single();
    data = retry.data as typeof data;
    error = retry.error;
  }

  if (error) throw error;

  return toRecord(
    data as unknown as Parameters<typeof toRecord>[0],
  );
}

export async function updateFormSession(
  sessionId: string,
  userId: string,
  patch: {
    fields?: StoredFormField[];
    currentIndex?: number;
    status?: FormDocumentStatus;
    revision?: number;
    documentSha256?: string;
    storagePath?: string | null;
  },
  opts?: { expectedRevision?: number },
): Promise<FormSessionRecord> {
  const supabase = getSupabaseAdmin();
  // Strip undefined keys explicitly: a status-only completion update must
  // never express a fields_json overwrite, regardless of how the database
  // client serializes missing values.
  const update: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (patch.fields !== undefined) update["fields_json"] = patch.fields;
  if (patch.currentIndex !== undefined) {
    update["current_index"] = patch.currentIndex;
  }
  if (patch.status !== undefined) update["status"] = patch.status;
  if (patch.revision !== undefined) update["revision"] = patch.revision;
  if (patch.documentSha256 !== undefined) {
    update["document_sha256"] = patch.documentSha256;
  }
  if (patch.storagePath !== undefined) {
    update["storage_path"] = patch.storagePath;
  }
  const runUpdate = async (columns: string) => {
    let query = supabase
      .from("omera_form_sessions")
      .update(update)
      .eq("id", sessionId)
      .eq("user_id", userId);
    if (opts?.expectedRevision !== undefined) {
      query = query.eq("revision", opts.expectedRevision);
    }
    return query.select(columns).single();
  };

  let { data, error } = await runUpdate(FULL_COLUMNS);

  if (missingBriefColumn(error)) {
    const retry = await runUpdate(LEGACY_COLUMNS);
    data = retry.data as typeof data;
    error = retry.error;
  }

  if (error) {
    if (opts?.expectedRevision !== undefined && isZeroRowsError(error)) {
      throw new RevisionConflictError();
    }
    throw error;
  }
  if (opts?.expectedRevision !== undefined && !data) {
    throw new RevisionConflictError();
  }
  return toRecord(
    data as unknown as Parameters<typeof toRecord>[0],
  );
}

export async function applyAnswerPatch(
  sessionId: string,
  userId: string,
  patch: {
    fields: StoredFormField[];
    currentIndex?: number;
    status?: FormDocumentStatus;
    revision: number;
  },
  opts?: { expectedRevision?: number },
): Promise<FormSessionRecord> {
  // CAS is the default for answer patches: the new revision is only
  // written when the stored revision is still the one the caller read.
  const expectedRevision = opts?.expectedRevision ?? patch.revision - 1;
  return updateFormSession(sessionId, userId, patch, { expectedRevision });
}

export async function getFormSession(
  sessionId: string,
  userId: string,
): Promise<FormSessionRecord | null> {
  const supabase = getSupabaseAdmin();
  let { data, error } = await supabase
    .from("omera_form_sessions")
    .select(FULL_COLUMNS)
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (missingBriefColumn(error)) {
    const retry = await supabase
      .from("omera_form_sessions")
      .select(LEGACY_COLUMNS)
      .eq("id", sessionId)
      .eq("user_id", userId)
      .maybeSingle();
    data = retry.data as typeof data;
    error = retry.error;
  }
  if (error) throw error;
  if (!data) return null;
  return toRecord(
    data as unknown as Parameters<typeof toRecord>[0],
  );
}

export async function listFormSessions(
  userId: string,
): Promise<FormSessionRecord[]> {
  const supabase = getSupabaseAdmin();
  let { data, error } = await supabase
    .from("omera_form_sessions")
    .select(FULL_COLUMNS)
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  if (missingBriefColumn(error)) {
    const retry = await supabase
      .from("omera_form_sessions")
      .select(LEGACY_COLUMNS)
      .eq("user_id", userId)
      .order("updated_at", { ascending: false });
    data = retry.data as typeof data;
    error = retry.error;
  }
  if (error) throw error;
  return ((data ?? []) as unknown as Parameters<typeof toRecord>[0][]).map(
    toRecord,
  );
}

export async function deleteFormSession(
  sessionId: string,
  userId: string,
): Promise<{ deleted: boolean; storagePath: string | null }> {
  const supabase = getSupabaseAdmin();
  const { data: existing, error: readError } = await supabase
    .from("omera_form_sessions")
    .select("id, storage_path")
    .eq("id", sessionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (readError) throw readError;
  if (!existing) return { deleted: false, storagePath: null };
  const { error: deleteError } = await supabase
    .from("omera_form_sessions")
    .delete()
    .eq("id", sessionId)
    .eq("user_id", userId);
  if (deleteError) throw deleteError;
  return {
    deleted: true,
    storagePath: (existing as { storage_path: string | null }).storage_path,
  };
}

export type { FormAnswerValue, FormSession };
