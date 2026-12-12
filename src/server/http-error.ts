import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** Messages per input field, for forms to show next to the field (e.g. `{ amountYen: "..." }`). */
export type FieldErrors = Record<string, string>;

/**
 * Error body shared by every API route (DESIGN.md §6): `{ error: { code, message } }`, plus
 * `fields` when specific input fields are wrong. `message` and the field messages are Japanese and
 * user-facing; never put exception text, IDs or names in them.
 */
export function apiError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  fields?: FieldErrors,
) {
  return c.json({ error: fields ? { code, message, fields } : { code, message } }, status);
}

export const unauthorized = (c: Context) =>
  apiError(c, 401, "unauthorized", "ログインが必要です。もう一度ログインしてください。");
