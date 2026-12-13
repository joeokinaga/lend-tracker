import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, requireAuth } from "../auth/middleware";
import { apiError } from "../http-error";
import { applyFriendState } from "./friendship";
import { verifyLineSignature } from "./signature";

// A webhook is a few small events. LINE documents no limit, so this is a generous cap that stops
// an anonymous caller from making the server read and hash something huge.
const MAX_WEBHOOK_BYTES = 1_000_000;

const webhookBody = z.object({ events: z.array(z.unknown()) });

// Only follow / unfollow from a person matter here. Anything else (messages, groups, ...) fails
// this schema or is filtered out below, and is ignored. `mode` is missing or "active" for events
// this bot should act on; "standby" events belong to another module channel.
const friendEvent = z.object({
  type: z.enum(["follow", "unfollow"]),
  mode: z.enum(["active", "standby"]).optional(),
  timestamp: z.number().int().nonnegative(),
  source: z.object({ type: z.literal("user"), userId: z.string().min(1) }),
});

const friendshipBody = z.object({ isFriend: z.boolean() });

export function lineRoutes() {
  const routes = new Hono<AppEnv>();

  // Called by LINE. No login: the signature is the authentication.
  routes.post("/webhook/line", async (c) => {
    const secret = c.env.LINE_CHANNEL_SECRET;
    if (!secret) {
      // A deployment mistake, not the caller's fault. No value is logged.
      console.error("line webhook: LINE_CHANNEL_SECRET is not set");
      return apiError(c, 500, "server_error", "サーバーの設定に問題があります。");
    }

    // The raw bytes, untouched: the signature is over exactly these.
    const raw = new Uint8Array(await c.req.arrayBuffer());
    if (raw.byteLength > MAX_WEBHOOK_BYTES) {
      return apiError(c, 413, "payload_too_large", "リクエストが大きすぎます。");
    }
    if (!(await verifyLineSignature(raw, c.req.header("x-line-signature"), secret))) {
      console.warn("line webhook: invalid signature");
      return apiError(c, 401, "invalid_signature", "署名が正しくありません。");
    }

    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return apiError(c, 400, "invalid_request", "リクエストの形式が正しくありません。");
    }
    const body = webhookBody.safeParse(json);
    if (!body.success) {
      return apiError(c, 400, "invalid_request", "リクエストの形式が正しくありません。");
    }

    const db = c.get("db");
    const now = c.get("now");
    for (const item of body.data.events) {
      const event = friendEvent.safeParse(item);
      if (!event.success || event.data.mode === "standby") continue;
      await applyFriendState(
        db,
        { lineUserId: event.data.source.userId },
        event.data.type === "follow",
        event.data.timestamp,
        now,
      );
    }
    // 200 also for an empty `events` (the console's "Verify" button) and for events we ignore.
    return c.body(null, 200);
  });

  // The app's own report of `liff.getFriendship()`. It covers people who followed before they
  // ever logged in (the webhook ignores users it does not know). It is the user's own record
  // only, and an older report never overrides a newer webhook.
  routes.patch("/api/me/friendship", requireAuth, async (c) => {
    const body = friendshipBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return apiError(c, 400, "invalid_request", "友だちの状態が正しくありません。", {
        isFriend: "true か false で指定してください。",
      });
    }
    const user = c.get("user");
    const now = c.get("now");
    await applyFriendState(
      c.get("db"),
      { userId: user.id },
      body.data.isFriend,
      now.getTime(),
      now,
    );

    // Answer with what is stored now, which may differ from what was sent if a newer event won.
    const stored = await c.get("db").query.users.findFirst({
      where: (u, { eq }) => eq(u.id, user.id),
      columns: { isFriend: true },
    });
    return c.json({ isFriend: stored?.isFriend ?? false });
  });

  return routes;
}
