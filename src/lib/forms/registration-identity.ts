import "server-only";

/**
 * Company registration answers may include the registered name.
 * The legal name is the one on the company quotation:
 * "MPETHWA TECHNOLOGIES (Pty) Ltd". Pair it only when a registration
 * number is also supplied. Do not invent a number, and do not place
 * this name on the public site.
 */

export const RECORDED_LEGAL_NAME = "MPETHWA TECHNOLOGIES (Pty) Ltd";

const CIPC_NUMBER = /\b(\d{4}\/\d{5,7}\/\d{2})\b/;

const REGISTRATION_LABEL =
  /\b(registration number|company registration|ck number|cipc)\b/i;

export function isCompanyRegistrationLabel(label: string): boolean {
  return REGISTRATION_LABEL.test(label);
}

/**
 * Returns "number, legal name" only when both parts already exist.
 * A name alone, or a number we do not have, stays unset.
 */
export function pairRegistrationIdentity(
  registrationNumber: string | null | undefined,
  legalName: string | null | undefined,
): string | null {
  const number = registrationNumber?.trim() ?? "";
  const name = legalName?.trim() ?? "";
  const match = CIPC_NUMBER.exec(number);
  if (!match || !name) return null;
  if (number.toLowerCase().includes(name.toLowerCase())) {
    return number;
  }
  return `${match[1]}, ${name}`;
}

