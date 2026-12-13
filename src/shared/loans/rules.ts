import { isJstDate } from "../notification/jst-date";

// The rules for entering a loan, in ONE place for both sides: the server enforces them (with
// Zod, in src/server/loans/routes.ts, which imports the numbers and messages below) and the form
// checks them first (validateLoanForm). A parity test sends the same inputs to the real API and to
// validateLoanForm and fails if they ever disagree.

export const MIN_AMOUNT_YEN = 1;
export const MAX_AMOUNT_YEN = 10_000_000;
export const MAX_MEMO_LENGTH = 500;

// What a form shows next to each input (Japanese). The server sends the same text in
// `error.fields`, and the screen only ever shows text that is in this file.
export const LOAN_FIELD_MESSAGES = {
  contactId: "相手を選んでください。",
  direction: "貸した／借りたを選んでください。",
  amountYen: "金額は1円〜10,000,000円の整数で入力してください。",
  lentOn: "貸した日・借りた日を正しい日付で入力してください。",
  dueOn: "返却期限を正しい日付で入力してください。",
  memo: `メモは${MAX_MEMO_LENGTH}文字以内で入力してください。`,
} as const;
export const DUE_BEFORE_LENT = "返却期限は貸した日・借りた日以降にしてください。";
export const LENT_AFTER_DUE = "貸した日・借りた日は返却期限以前にしてください。";

export type LoanField = keyof typeof LOAN_FIELD_MESSAGES;

/** Every message a loan field can show. Used to accept only known text from the server. */
export const KNOWN_LOAN_MESSAGES: readonly string[] = [
  ...Object.values(LOAN_FIELD_MESSAGES),
  DUE_BEFORE_LENT,
  LENT_AFTER_DUE,
];

/** What the person typed, exactly as in the inputs (all strings). */
export type LoanFormValues = {
  contactId: string;
  direction: "" | "lent" | "borrowed";
  amount: string;
  lentOn: string;
  dueOn: string;
  memo: string;
};

/** What the API takes: the values after they have passed validation. */
export type LoanInput = {
  contactId: string;
  direction: "lent" | "borrowed";
  amountYen: number;
  lentOn: string;
  dueOn: string | null;
  memo: string | null;
};

/**
 * The yen amount typed by a person, as a number, or null if it is not made of digits only.
 * Full-width digits (１２３) and the usual decoration (commas, spaces, 円, ¥) are accepted, since
 * that is how people type on a Japanese keyboard. A fraction or a sign is not.
 */
export function parseAmount(raw: string): number | null {
  const plain = raw.normalize("NFKC").replace(/[,\s円¥]/g, "");
  return /^\d+$/.test(plain) ? Number(plain) : null;
}

export type LoanFormResult =
  | { ok: true; data: LoanInput }
  | { ok: false; errors: Partial<Record<LoanField, string>> };

/**
 * Checks what was typed. `contactOptional` is for when a new contact is being created in the same
 * form: its ID does not exist yet, so only the other fields are checked here.
 */
export function validateLoanForm(
  values: LoanFormValues,
  options: { contactOptional?: boolean } = {},
): LoanFormResult {
  const errors: Partial<Record<LoanField, string>> = {};

  if (!options.contactOptional && values.contactId.trim() === "") {
    errors.contactId = LOAN_FIELD_MESSAGES.contactId;
  }
  if (values.direction !== "lent" && values.direction !== "borrowed") {
    errors.direction = LOAN_FIELD_MESSAGES.direction;
  }

  const amountYen = parseAmount(values.amount);
  if (amountYen === null || amountYen < MIN_AMOUNT_YEN || amountYen > MAX_AMOUNT_YEN) {
    errors.amountYen = LOAN_FIELD_MESSAGES.amountYen;
  }

  const lentOnOk = isJstDate(values.lentOn);
  if (!lentOnOk) errors.lentOn = LOAN_FIELD_MESSAGES.lentOn;

  if (values.dueOn !== "") {
    if (!isJstDate(values.dueOn)) errors.dueOn = LOAN_FIELD_MESSAGES.dueOn;
    else if (lentOnOk && values.dueOn < values.lentOn) errors.dueOn = DUE_BEFORE_LENT;
  }

  const memo = values.memo.trim();
  if (memo.length > MAX_MEMO_LENGTH) errors.memo = LOAN_FIELD_MESSAGES.memo;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    data: {
      contactId: values.contactId.trim(),
      direction: values.direction as "lent" | "borrowed",
      amountYen: amountYen as number,
      lentOn: values.lentOn,
      dueOn: values.dueOn === "" ? null : values.dueOn,
      memo: memo === "" ? null : memo,
    },
  };
}
