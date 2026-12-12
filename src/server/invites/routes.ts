import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireAuth } from "../auth/middleware";
import { apiError } from "../http-error";
import { acceptInvite, inspectInvite } from "./repository";

const GONE =
  "この招待リンクは期限が切れているか、すでに使われています。貸した人に新しいリンクを送ってもらってください。";
const NOT_FOUND = "招待リンクが見つかりません。リンクが正しいか確かめてください。";

// Agreeing to receive notifications is the whole point of accepting, so it must be explicit:
// exactly `true`. "true", 1 or a missing field do not count.
const acceptBody = z.object({ consent: z.literal(true) });

export function inviteRoutes() {
  const routes = new Hono<AppEnv>();

  // Any logged-in user holding the token may open it; the token itself is the secret.
  routes.use("/api/invites/*", requireAuth);

  routes.get("/api/invites/:token", async (c) => {
    const result = await inspectInvite(
      c.get("db"),
      c.get("user").id,
      c.req.param("token"),
      c.get("now"),
    );
    if (result.status === "not_found") return apiError(c, 404, "invite_not_found", NOT_FOUND);
    if (result.status === "gone") return apiError(c, 410, "invite_gone", GONE);
    // Only who invited, when it expires, and whether it is the viewer's own link. Nothing about
    // the contact (its name, loans) or the inviter beyond the LINE display name.
    return c.json({
      inviterName: result.inviterName,
      expiresAt: result.expiresAt,
      isOwnInvite: result.isOwnInvite,
    });
  });

  routes.post("/api/invites/:token/accept", async (c) => {
    // The body is checked first: it says nothing about whether the token exists.
    const body = acceptBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return apiError(c, 400, "invalid_request", "通知を受け取ることに同意してください。", {
        consent: "通知を受け取ることに同意してください。",
      });
    }

    const result = await acceptInvite(
      c.get("db"),
      c.get("user").id,
      c.req.param("token"),
      c.get("now"),
    );
    switch (result.status) {
      case "accepted":
        return c.json({ inviterName: result.inviterName });
      case "not_found":
        return apiError(c, 404, "invite_not_found", NOT_FOUND);
      case "gone":
        return apiError(c, 410, "invite_gone", GONE);
      case "own_invite":
        return apiError(c, 403, "own_invite", "自分が発行した招待は承諾できません。");
      case "contact_already_linked":
        return apiError(
          c,
          409,
          "contact_already_linked",
          "この招待は、すでに別の人と連携されています。貸した人に確認してください。",
        );
      case "already_linked_to_inviter":
        return apiError(
          c,
          409,
          "already_linked_to_inviter",
          "あなたはすでに、この貸した人と連携済みです。",
        );
    }
  });

  return routes;
}
