import { Hono } from "hono";
import { z } from "zod";
import { isLoanOverdue } from "../../shared/loans/overdue";
import { isJstDate, toJstDate } from "../../shared/notification/jst-date";
import { type AppEnv, requireAuth } from "../auth/middleware";
import { findContact } from "../contacts/repository";
import { apiError, type FieldErrors } from "../http-error";
import {
  createLoan,
  deleteLoan,
  findLoan,
  type LoanRow,
  type LoanStatus,
  type LoanValues,
  listLoans,
  setReturned,
  updateLoan,
} from "./repository";

const MAX_AMOUNT_YEN = 10_000_000;
const MAX_MEMO_LENGTH = 500;

// What a form shows next to each input (Japanese). The same text goes in `error.fields`.
const FIELD_MESSAGES = {
  contactId: "相手を選んでください。",
  direction: "貸した／借りたを選んでください。",
  amountYen: "金額は1円〜10,000,000円の整数で入力してください。",
  lentOn: "貸した日を正しい日付で入力してください。",
  dueOn: "返却期限を正しい日付で入力してください。",
  memo: `メモは${MAX_MEMO_LENGTH}文字以内で入力してください。`,
  status: "状態は open か returned を指定してください。",
} as const;
const DUE_BEFORE_LENT = "返却期限は貸した日以降にしてください。";
const LENT_AFTER_DUE = "貸した日は返却期限以前にしてください。";

const INVALID_REQUEST = "入力内容を確認してください。";
const LOAN_NOT_FOUND = "貸し借りの記録が見つかりません。";
const CONTACT_NOT_FOUND = "連絡先が見つかりません。";

const date = z.string().refine(isJstDate);

// Only these fields can be sent. Everything else (owner, returned time, kind, ...) is dropped by
// Zod, so a caller cannot reassign a loan or mark it returned through create / edit. Returning
// has its own endpoints. Only money loans exist in the MVP (DESIGN.md §4), so `kind` is not here.
const loanFields = z.object({
  contactId: z.string().min(1),
  direction: z.enum(["lent", "borrowed"]),
  amountYen: z.number().int().min(1).max(MAX_AMOUNT_YEN),
  lentOn: date,
  dueOn: date.nullable().optional(),
  memo: z.string().trim().max(MAX_MEMO_LENGTH).nullable().optional(),
});
const createBody = loanFields;
const patchBody = loanFields.partial();

/** The failing input fields as `{ field: message }`, using only our own fixed messages. */
function fieldErrors(error: z.ZodError): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && key in FIELD_MESSAGES) {
      fields[key] = FIELD_MESSAGES[key as keyof typeof FIELD_MESSAGES];
    }
  }
  return fields;
}

const emptyToNull = (memo: string | null | undefined) =>
  memo === undefined ? undefined : memo === null || memo === "" ? null : memo;

function present(row: LoanRow, today: string) {
  const { loan } = row;
  return {
    id: loan.id,
    contactId: loan.contactId,
    contactName: row.contactName,
    direction: loan.direction,
    amountYen: loan.amountYen,
    lentOn: loan.lentOn,
    dueOn: loan.dueOn,
    memo: loan.memo,
    returnedAt: loan.returnedAt,
    // Today in JST decides this, not the server's time zone (DESIGN.md §7).
    isOverdue: isLoanOverdue(loan, today),
    lastNotifiedOn: row.lastNotifiedOn,
    createdAt: loan.createdAt,
  };
}

export function loanRoutes() {
  const routes = new Hono<AppEnv>();

  // Everything under /api/loans needs a session; the owner is always the session's user.
  routes.use("/api/loans/*", requireAuth);

  routes.get("/api/loans", async (c) => {
    const db = c.get("db");
    const ownerId = c.get("user").id;

    const statusParam = c.req.query("status");
    if (statusParam !== undefined && statusParam !== "open" && statusParam !== "returned") {
      return apiError(c, 400, "invalid_request", INVALID_REQUEST, {
        status: FIELD_MESSAGES.status,
      });
    }
    const status = statusParam as LoanStatus | undefined;

    const contactId = c.req.query("contactId") || undefined;
    if (contactId && !(await findContact(db, ownerId, contactId))) {
      return apiError(c, 404, "contact_not_found", CONTACT_NOT_FOUND);
    }

    const rows = await listLoans(db, ownerId, { status, contactId });
    const today = toJstDate(c.get("now"));
    return c.json({ loans: rows.map((row) => present(row, today)) });
  });

  routes.post("/api/loans", async (c) => {
    const db = c.get("db");
    const ownerId = c.get("user").id;

    const body = createBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return apiError(c, 400, "invalid_request", INVALID_REQUEST, fieldErrors(body.error));
    }
    const dueOn = body.data.dueOn ?? null;
    if (dueOn !== null && dueOn < body.data.lentOn) {
      return apiError(c, 400, "invalid_request", INVALID_REQUEST, { dueOn: DUE_BEFORE_LENT });
    }
    if (!(await findContact(db, ownerId, body.data.contactId))) {
      return apiError(c, 404, "contact_not_found", CONTACT_NOT_FOUND);
    }

    const id = await createLoan(db, ownerId, {
      contactId: body.data.contactId,
      direction: body.data.direction,
      amountYen: body.data.amountYen,
      lentOn: body.data.lentOn,
      dueOn,
      memo: emptyToNull(body.data.memo) ?? null,
    });
    const row = await findLoan(db, ownerId, id);
    if (!row) throw new Error("created loan not found");
    return c.json(present(row, toJstDate(c.get("now"))), 201);
  });

  routes.get("/api/loans/:id", async (c) => {
    const row = await findLoan(c.get("db"), c.get("user").id, c.req.param("id"));
    if (!row) return apiError(c, 404, "not_found", LOAN_NOT_FOUND);
    return c.json(present(row, toJstDate(c.get("now"))));
  });

  routes.patch("/api/loans/:id", async (c) => {
    const db = c.get("db");
    const ownerId = c.get("user").id;
    const id = c.req.param("id");

    const body = patchBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return apiError(c, 400, "invalid_request", INVALID_REQUEST, fieldErrors(body.error));
    }
    const sent = body.data;
    if (Object.values(sent).every((value) => value === undefined)) {
      return apiError(c, 400, "invalid_request", "変更する項目がありません。");
    }

    const current = await findLoan(db, ownerId, id);
    if (!current) return apiError(c, 404, "not_found", LOAN_NOT_FOUND);

    // The due date must not be before the lent date, judged on the values after this edit.
    const lentOn = sent.lentOn ?? current.loan.lentOn;
    const dueOn = sent.dueOn !== undefined ? sent.dueOn : current.loan.dueOn;
    if (dueOn !== null && dueOn < lentOn) {
      return apiError(
        c,
        400,
        "invalid_request",
        INVALID_REQUEST,
        sent.dueOn !== undefined ? { dueOn: DUE_BEFORE_LENT } : { lentOn: LENT_AFTER_DUE },
      );
    }
    if (
      sent.contactId !== undefined &&
      sent.contactId !== current.loan.contactId &&
      !(await findContact(db, ownerId, sent.contactId))
    ) {
      return apiError(c, 404, "contact_not_found", CONTACT_NOT_FOUND);
    }

    // Only the fields that were sent are written. Changing the due date or anything else does
    // not touch notifications: the check just before sending (T20) cancels stale items.
    const values: Partial<LoanValues> = {};
    if (sent.contactId !== undefined) values.contactId = sent.contactId;
    if (sent.direction !== undefined) values.direction = sent.direction;
    if (sent.amountYen !== undefined) values.amountYen = sent.amountYen;
    if (sent.lentOn !== undefined) values.lentOn = sent.lentOn;
    if (sent.dueOn !== undefined) values.dueOn = sent.dueOn;
    const memo = emptyToNull(sent.memo);
    if (memo !== undefined) values.memo = memo;

    await updateLoan(db, ownerId, id, values, c.get("now"));
    const row = await findLoan(db, ownerId, id);
    if (!row) return apiError(c, 404, "not_found", LOAN_NOT_FOUND);
    return c.json(present(row, toJstDate(c.get("now"))));
  });

  routes.delete("/api/loans/:id", async (c) => {
    const deleted = await deleteLoan(c.get("db"), c.get("user").id, c.req.param("id"));
    if (!deleted) return apiError(c, 404, "not_found", LOAN_NOT_FOUND);
    return c.body(null, 204);
  });

  // Marking returned / undoing it. Both are idempotent: repeating one changes nothing and still
  // answers 200 with the loan, so a double tap or a retry is harmless.
  for (const [method, returnedAt] of [
    ["post", "now"],
    ["delete", "open"],
  ] as const) {
    routes[method]("/api/loans/:id/return", async (c) => {
      const db = c.get("db");
      const ownerId = c.get("user").id;
      const id = c.req.param("id");
      const now = c.get("now");
      const found = await setReturned(db, ownerId, id, returnedAt === "now" ? now : null, now);
      const row = found ? await findLoan(db, ownerId, id) : null;
      if (!row) return apiError(c, 404, "not_found", LOAN_NOT_FOUND);
      return c.json(present(row, toJstDate(now)));
    });
  }

  return routes;
}
