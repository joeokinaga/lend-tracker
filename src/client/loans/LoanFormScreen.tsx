import { useCallback, useEffect, useState } from "react";
import type { LoanFormValues, LoanInput } from "../../shared/loans/rules";
import { toJstDate } from "../../shared/notification/jst-date";
import { ApiError } from "../api/client";
import type { AppDeps } from "../deps";
import { href } from "../routes";
import {
  type ContactItem,
  createContact,
  createLoan,
  getLoan,
  listContacts,
  updateLoan,
} from "./api";
import { LoanForm, NEW_CONTACT } from "./LoanForm";

type Loaded =
  | { status: "loading" }
  | { status: "error"; reason: "network" | "not-found" | "other" }
  | { status: "ready"; contacts: ContactItem[]; initial: LoanFormValues };

const reasonOf = (error: unknown): "network" | "not-found" | "other" =>
  error instanceof ApiError && error.status === 0
    ? "network"
    : error instanceof ApiError && error.status === 404
      ? "not-found"
      : "other";

const LOAD_ERROR = {
  network: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  "not-found": "この記録は見つかりません。削除された可能性があります。",
  other: "読み込めませんでした。しばらくしてから、もう一度お試しください。",
} as const;

/** The screen for registering a new loan (`loanId` null) or editing one. */
export function LoanFormScreen({
  deps,
  loanId,
  onSaved,
}: {
  deps: AppDeps;
  loanId: string | null;
  onSaved: (message: string) => void;
}) {
  const { api } = deps;
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const editing = loanId !== null;

  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const [contacts, loan] = await Promise.all([
        listContacts(api),
        loanId ? getLoan(api, loanId) : null,
      ]);
      const initial: LoanFormValues = loan
        ? {
            contactId: loan.contactId,
            direction: loan.direction,
            amount: String(loan.amountYen),
            lentOn: loan.lentOn,
            dueOn: loan.dueOn ?? "",
            memo: loan.memo ?? "",
          }
        : {
            // With no contact yet, the "new contact" input is the only way forward: open it.
            contactId: contacts.length === 0 ? NEW_CONTACT : "",
            direction: "", // no default: a wrong direction would send reminders to the wrong person
            amount: "",
            lentOn: toJstDate(deps.now()), // today in Japan, not the device's own idea of today
            dueOn: "",
            memo: "",
          };
      setState({ status: "ready", contacts, initial });
    } catch (error) {
      setState({ status: "error", reason: reasonOf(error) });
    }
  }, [api, loanId, deps]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (input: LoanInput) => {
    if (loanId) await updateLoan(api, loanId, input);
    else await createLoan(api, input);
    onSaved(editing ? "保存しました。" : "登録しました。");
  };

  return (
    <main className="page">
      <h1>{editing ? "貸し借りを編集" : "貸し借りを登録"}</h1>
      {state.status === "loading" && <p role="status">読み込み中です…</p>}
      {state.status === "error" && (
        <>
          <p role="alert" className="error">
            {LOAD_ERROR[state.reason]}
          </p>
          {state.reason !== "not-found" && (
            <button type="button" className="button" onClick={() => void load()}>
              もう一度試す
            </button>
          )}
          <a className="button button-secondary" href={href.home}>
            戻る
          </a>
        </>
      )}
      {state.status === "ready" && (
        <LoanForm
          mode={editing ? "edit" : "create"}
          contacts={state.contacts}
          initial={state.initial}
          onCreateContact={(name) => createContact(api, name)}
          onSubmit={save}
        />
      )}
    </main>
  );
}
