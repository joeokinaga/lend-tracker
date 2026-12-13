import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { CONTACT_NAME_MESSAGE, validateContactName } from "../../shared/contacts/rules";
import {
  KNOWN_LOAN_MESSAGES,
  LOAN_FIELD_MESSAGES,
  type LoanField,
  type LoanFormValues,
  type LoanInput,
  MAX_MEMO_LENGTH,
  validateLoanForm,
} from "../../shared/loans/rules";
import { ApiError } from "../api/client";
import { href } from "../routes";
import type { ContactItem } from "./api";

/** The value of the contact <select> that means "create a new contact here". */
export const NEW_CONTACT = "__new__";

/** The date field is "the day it was lent" or "the day it was borrowed", whichever the record is. */
const DATE_LABEL = {
  "": "貸した日・借りた日",
  lent: "貸した日",
  borrowed: "借りた日",
} as const;

type FieldKey = LoanField | "newContactName";
type Errors = { [K in FieldKey]?: string | undefined };

// Top to bottom, as on the screen: the first wrong one gets the focus.
const ORDER: FieldKey[] = [
  "contactId",
  "newContactName",
  "direction",
  "amountYen",
  "lentOn",
  "dueOn",
  "memo",
];
const FOCUS_ID: Record<FieldKey, string> = {
  contactId: "loan-contact",
  newContactName: "loan-new-contact",
  direction: "loan-direction-lent",
  amountYen: "loan-amount",
  lentOn: "loan-lent-on",
  dueOn: "loan-due-on",
  memo: "loan-memo",
};

// The form's value names and the error names differ for the amount (`amount` is what was typed,
// `amountYen` is the number the API takes).
const ERROR_KEY_OF: Record<keyof LoanFormValues, FieldKey> = {
  contactId: "contactId",
  direction: "direction",
  amount: "amountYen",
  lentOn: "lentOn",
  dueOn: "dueOn",
  memo: "memo",
};

const MESSAGES = {
  contactGone: "選んだ相手が見つかりません。選び直してください。",
  recordGone: "この記録は見つかりません。削除された可能性があります。",
  loggedOut: "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
  network:
    "通信できませんでした。電波の良い場所で、もう一度お試しください。入力した内容は残っています。",
  server:
    "エラーが発生しました。しばらくしてから、もう一度お試しください。入力した内容は残っています。",
  invalid: "入力内容を確認してください。",
} as const;

/** Text for a field, but only text this app already knows: never the server's own wording. */
function knownMessage(field: string, text: string): string | undefined {
  if (!(field in LOAN_FIELD_MESSAGES)) return undefined;
  return KNOWN_LOAN_MESSAGES.includes(text) ? text : LOAN_FIELD_MESSAGES[field as LoanField];
}

type Failure = { errors?: Errors; formError?: string };

/** What to tell the user about a failed request. Never shows anything the server wrote. */
function describeFailure(error: unknown, scope: "contact" | "loan"): Failure {
  if (!(error instanceof ApiError)) return { formError: MESSAGES.server };
  if (error.status === 0) return { formError: MESSAGES.network };
  if (error.status === 401) return { formError: MESSAGES.loggedOut };
  if (error.status === 400) {
    if (scope === "contact") return { errors: { newContactName: CONTACT_NAME_MESSAGE } };
    const errors: Errors = {};
    for (const [field, text] of Object.entries(error.fields)) {
      const message = knownMessage(field, text);
      if (message) errors[field as LoanField] = message;
    }
    return Object.keys(errors).length > 0 ? { errors } : { formError: MESSAGES.invalid };
  }
  if (error.status === 404) {
    return error.code === "contact_not_found"
      ? { errors: { contactId: MESSAGES.contactGone } }
      : { formError: MESSAGES.recordGone };
  }
  return { formError: MESSAGES.server };
}

type Aria = { "aria-describedby": string | undefined; "aria-invalid": true | undefined };

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: (aria: Aria) => ReactNode;
}) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
      {children({
        "aria-describedby": describedBy || undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {error && (
        <p id={`${id}-error`} className="field-error">
          <span aria-hidden="true">⚠ </span>
          <span className="visually-hidden">エラー：</span>
          {error}
        </p>
      )}
    </div>
  );
}

export function LoanForm({
  mode,
  contacts,
  initial,
  onCreateContact,
  onSubmit,
}: {
  mode: "create" | "edit";
  contacts: ContactItem[];
  initial: LoanFormValues;
  onCreateContact: (name: string) => Promise<ContactItem>;
  onSubmit: (input: LoanInput) => Promise<void>;
}) {
  const [values, setValues] = useState(initial);
  const [newContactName, setNewContactName] = useState("");
  // Contacts made on this screen. If saving the loan fails after the contact was created, it stays
  // selected here, so trying again does not create the same person twice.
  const [created, setCreated] = useState<ContactItem[]>([]);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);

  useEffect(() => {
    if (focus) document.getElementById(focus.id)?.focus();
  }, [focus]);

  const options = [...contacts, ...created];
  const adding = values.contactId === NEW_CONTACT;

  const set = <K extends keyof LoanFormValues>(key: K, value: LoanFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    // Editing a field clears its own message; the next submit checks everything again.
    const errorKey = ERROR_KEY_OF[key];
    setErrors((e) => (e[errorKey] ? { ...e, [errorKey]: undefined } : e));
  };

  const showErrors = (next: Errors) => {
    setErrors(next);
    const first = ORDER.find((key) => next[key]);
    if (first) setFocus((f) => ({ id: FOCUS_ID[first], n: (f?.n ?? 0) + 1 }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const result = validateLoanForm(
      { ...values, contactId: adding ? "" : values.contactId },
      { contactOptional: adding },
    );
    const found: Errors = result.ok ? {} : { ...result.errors };
    if (adding) {
      const message = validateContactName(newContactName);
      if (message) found.newContactName = message;
    }
    if (!result.ok || found.newContactName) return showErrors(found);

    setSubmitting(true);
    let contactId = result.data.contactId;
    try {
      if (adding) {
        try {
          const contact = await onCreateContact(newContactName.trim());
          contactId = contact.id;
          setCreated((list) => [...list, contact]);
          setValues((v) => ({ ...v, contactId: contact.id }));
          setNewContactName("");
        } catch (error) {
          const failure = describeFailure(error, "contact");
          if (failure.errors) showErrors(failure.errors);
          else setFormError(failure.formError ?? MESSAGES.server);
          return;
        }
      }
      try {
        await onSubmit({ ...result.data, contactId });
      } catch (error) {
        const failure = describeFailure(error, "loan");
        if (failure.errors) showErrors(failure.errors);
        else setFormError(failure.formError ?? MESSAGES.server);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const errorCount = Object.values(errors).filter(Boolean).length;

  return (
    <form onSubmit={submit} noValidate aria-busy={submitting}>
      {errorCount > 0 && (
        <p role="alert" className="error">
          入力内容に誤りがあります。{errorCount}か所を確認してください。
        </p>
      )}

      <Field
        id="loan-contact"
        label="相手（必須）"
        error={errors.contactId}
        hint={
          options.length === 0
            ? "まだ相手が登録されていません。呼び名を入力して追加してください。"
            : undefined
        }
      >
        {(aria) => (
          <select
            id="loan-contact"
            value={values.contactId}
            onChange={(e) => set("contactId", e.target.value)}
            {...aria}
          >
            <option value="">選んでください</option>
            {options.map((contact) => (
              <option key={contact.id} value={contact.id}>
                {contact.name}
              </option>
            ))}
            <option value={NEW_CONTACT}>＋ 新しい相手を追加する</option>
          </select>
        )}
      </Field>

      {adding && (
        <Field
          id="loan-new-contact"
          label="新しい相手の呼び名（必須）"
          hint="例：ケンタ（バイト）。あなたにだけ表示される名前です。"
          error={errors.newContactName}
        >
          {(aria) => (
            <input
              id="loan-new-contact"
              type="text"
              value={newContactName}
              onChange={(e) => {
                setNewContactName(e.target.value);
                setErrors((prev) =>
                  prev.newContactName ? { ...prev, newContactName: undefined } : prev,
                );
              }}
              autoComplete="off"
              {...aria}
            />
          )}
        </Field>
      )}

      <fieldset
        className="field"
        aria-describedby={errors.direction ? "loan-direction-error" : undefined}
        aria-invalid={errors.direction ? true : undefined}
      >
        <legend>どちらの記録ですか（必須）</legend>
        <div className="choices">
          {(
            [
              ["lent", "貸した"],
              ["borrowed", "借りた"],
            ] as const
          ).map(([value, text]) => (
            <label key={value} className="choice">
              <input
                id={`loan-direction-${value}`}
                type="radio"
                name="direction"
                value={value}
                checked={values.direction === value}
                onChange={() => set("direction", value)}
              />
              {text}
            </label>
          ))}
        </div>
        {errors.direction && (
          <p id="loan-direction-error" className="field-error">
            <span aria-hidden="true">⚠ </span>
            <span className="visually-hidden">エラー：</span>
            {errors.direction}
          </p>
        )}
      </fieldset>

      <Field
        id="loan-amount"
        label="金額（円）（必須）"
        hint="1円から10,000,000円まで。例：3,000"
        error={errors.amountYen}
      >
        {(aria) => (
          <input
            id="loan-amount"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={values.amount}
            onChange={(e) => set("amount", e.target.value)}
            {...aria}
          />
        )}
      </Field>

      <Field
        id="loan-lent-on"
        label={`${DATE_LABEL[values.direction]}（必須）`}
        error={errors.lentOn}
      >
        {(aria) => (
          <input
            id="loan-lent-on"
            type="date"
            value={values.lentOn}
            onChange={(e) => set("lentOn", e.target.value)}
            {...aria}
          />
        )}
      </Field>

      <Field
        id="loan-due-on"
        label="返却期限（任意）"
        hint="空のままにすると、期限のお知らせは届きません。"
        error={errors.dueOn}
      >
        {(aria) => (
          <input
            id="loan-due-on"
            type="date"
            min={values.lentOn || undefined}
            value={values.dueOn}
            onChange={(e) => set("dueOn", e.target.value)}
            {...aria}
          />
        )}
      </Field>

      <Field
        id="loan-memo"
        label="メモ（任意）"
        hint={`相手には表示されません。${MAX_MEMO_LENGTH}文字までです。`}
        error={errors.memo}
      >
        {(aria) => (
          <textarea
            id="loan-memo"
            rows={3}
            value={values.memo}
            onChange={(e) => set("memo", e.target.value)}
            {...aria}
          />
        )}
      </Field>

      {formError && (
        <p role="alert" className="error">
          {formError}
        </p>
      )}

      <div className="form-actions">
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? "送信しています…" : mode === "create" ? "登録する" : "保存する"}
        </button>
        <a className="button button-secondary" href={href.home}>
          やめる
        </a>
      </div>
    </form>
  );
}
