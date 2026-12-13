import { Hono } from "hono";
import { z } from "zod";
import { CONTACT_NAME_MESSAGE, MAX_CONTACT_NAME_LENGTH } from "../../shared/contacts/rules";
import { type AppEnv, requireAuth } from "../auth/middleware";
import { apiError } from "../http-error";
import { issueInvite } from "../invites/repository";
import {
  type ContactRow,
  createContact,
  deleteContact,
  listContacts,
  renameContact,
} from "./repository";

// Only `name` can be sent. Anything else in the body (owner, linked user, ...) is dropped by
// Zod, so a caller cannot reassign a contact or fake a link.
const nameBody = z.object({ name: z.string().trim().min(1).max(MAX_CONTACT_NAME_LENGTH) });

const INVALID_NAME = CONTACT_NAME_MESSAGE;
const NOT_FOUND = "連絡先が見つかりません。";

// What the owner's screen needs. The linked user's ID, the consent and mute times, and anything
// about the other person stay on the server.
function present(row: ContactRow) {
  return {
    id: row.id,
    name: row.name,
    isLinked: row.linkedUserId !== null,
    createdAt: row.createdAt,
  };
}

export function contactRoutes() {
  const routes = new Hono<AppEnv>();

  // Everything under /api/contacts needs a session; the owner is always the session's user.
  routes.use("/api/contacts/*", requireAuth);

  routes.get("/api/contacts", async (c) => {
    const rows = await listContacts(c.get("db"), c.get("user").id);
    return c.json({ contacts: rows.map(present) });
  });

  routes.post("/api/contacts", async (c) => {
    const body = nameBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return apiError(c, 400, "invalid_request", INVALID_NAME);
    const row = await createContact(c.get("db"), c.get("user").id, body.data.name);
    return c.json(present(row), 201);
  });

  routes.patch("/api/contacts/:id", async (c) => {
    const body = nameBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return apiError(c, 400, "invalid_request", INVALID_NAME);
    const row = await renameContact(
      c.get("db"),
      c.get("user").id,
      c.req.param("id"),
      body.data.name,
      c.get("now"),
    );
    if (!row) return apiError(c, 404, "not_found", NOT_FOUND);
    return c.json(present(row));
  });

  // A new invitation link for this contact. The token is in this response only: the database
  // keeps just its hash, so it cannot be shown again (issue a new one instead).
  routes.post("/api/contacts/:id/invites", async (c) => {
    const result = await issueInvite(
      c.get("db"),
      c.get("user").id,
      c.req.param("id"),
      c.get("now"),
    );
    if (result.status === "not_found") return apiError(c, 404, "not_found", NOT_FOUND);
    if (result.status === "already_linked") {
      return apiError(
        c,
        409,
        "contact_already_linked",
        "この相手はすでに連携済みです。新しい招待は不要です。",
      );
    }
    return c.json({ token: result.token, expiresAt: result.expiresAt }, 201);
  });

  routes.delete("/api/contacts/:id", async (c) => {
    const result = await deleteContact(c.get("db"), c.get("user").id, c.req.param("id"));
    if (result === "not_found") return apiError(c, 404, "not_found", NOT_FOUND);
    if (result === "has_loans") {
      return apiError(
        c,
        409,
        "contact_has_loans",
        "この相手との貸し借りの記録が残っているため削除できません。先に記録を削除してください。",
      );
    }
    return c.body(null, 204);
  });

  return routes;
}
