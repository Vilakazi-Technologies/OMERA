import type { PdfFieldInfo } from "@/lib/forms/pdf-fields";
import type { StoredFormField } from "@/lib/db/form-sessions";

export function humanizeFieldId(id: string): string {
  const spaced = id
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim();
  if (!spaced) return id;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function fallbackFormFields(
  inspected: PdfFieldInfo[],
): StoredFormField[] {
  return inspected.map((field) => {
    const label = field.widgetLabel?.trim() || humanizeFieldId(field.id);
    let prompt = `What is your ${label.toLowerCase()}?`;
    if (field.kind === "signature") {
      prompt = `Type your full name to sign "${label}" (printed signature — not a digital certificate).`;
    } else if (field.kind === "checkbox") {
      prompt = `Is this true: ${label}? (yes or no)`;
    } else if (field.kind === "choice" && field.options?.length) {
      prompt = `Choose one for ${label}: ${field.options.join(", ")}`;
    }
    return {
      id: field.id,
      label,
      type: "text" as const,
      required: field.required,
      prompt,
      // An optionless choice can never accept an answer (every non-empty
      // value is INVALID_CHOICE), so ask it as a free-text question.
      kind:
        field.kind === "choice" && !field.options?.length ? "text" : field.kind,
      ...(field.options?.length ? { options: field.options } : {}),
      ...(field.initialValue !== undefined
        ? { initialValue: field.initialValue }
        : {}),
    };
  });
}
