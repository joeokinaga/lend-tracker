import { Hono } from "hono";
import { isLoanOverdue } from "../../shared/loans/overdue";
import { toJstDate } from "../../shared/notification/jst-date";
import { type AppEnv, requireAuth } from "../auth/middleware";
import { apiError } from "../http-error";
import { listSharedLinks, listSharedLoans, setMuted, unlink } from "./repository";

const LINK_NOT_FOUND = "連携が見つかりません。";

// The counterpart's side of a contact (DESIGN.md §5, §6). All of it requires a login, and every
// answer is limited to the links where the logged-in user is the counterpart.
export function sharedViewRoutes() {
  const routes = new Hono<AppEnv>();

  routes.use("/api/shared/*", requireAuth);

  // Read only. The lender's memo and their name for this contact are not in the data at all
  // (see repository.ts), so they cannot show up here by accident.
  routes.get("/api/shared/loans", async (c) => {
    const db = c.get("db");
    const me = c.get("user").id;
    const today = toJstDate(c.get("now"));
    const [links, loans] = await Promise.all([listSharedLinks(db, me), listSharedLoans(db, me)]);
    return c.json({
      links: links.map((link) => ({
        contactId: link.contactId,
        lenderName: link.lenderName,
        isMuted: link.mutedAt !== null,
      })),
      loans: loans.map((loan) => ({
        id: loan.id,
        contactId: loan.contactId,
        lenderName: loan.lenderName,
        amountYen: loan.amountYen,
        lentOn: loan.lentOn,
        dueOn: loan.dueOn,
        returnedAt: loan.returnedAt,
        isOverdue: isLoanOverdue(loan, today),
      })),
    });
  });

  // Stop / resume notifications from this lender. Both are idempotent.
  routes.put("/api/shared/links/:contactId/mute", async (c) => {
    const contactId = c.req.param("contactId");
    const now = c.get("now");
    if (!(await setMuted(c.get("db"), c.get("user").id, contactId, now, now))) {
      return apiError(c, 404, "not_found", LINK_NOT_FOUND);
    }
    return c.json({ contactId, isMuted: true });
  });

  routes.delete("/api/shared/links/:contactId/mute", async (c) => {
    const contactId = c.req.param("contactId");
    if (!(await setMuted(c.get("db"), c.get("user").id, contactId, null, c.get("now")))) {
      return apiError(c, 404, "not_found", LINK_NOT_FOUND);
    }
    return c.json({ contactId, isMuted: false });
  });

  routes.delete("/api/shared/links/:contactId", async (c) => {
    const found = await unlink(
      c.get("db"),
      c.get("user").id,
      c.req.param("contactId"),
      c.get("now"),
    );
    if (!found) return apiError(c, 404, "not_found", LINK_NOT_FOUND);
    return c.body(null, 204);
  });

  return routes;
}
