import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * Error body shared by every API route (DESIGN.md §6): `{ error: { code, message } }`.
 * `message` is Japanese and user-facing; never put exception text, IDs or names in it.
 */
export function apiError(c: Context, status: ContentfulStatusCode, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

export const unauthorized = (c: Context) =>
  apiError(c, 401, "unauthorized", "ログインが必要です。もう一度ログインしてください。");
