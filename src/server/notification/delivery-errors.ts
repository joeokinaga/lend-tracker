/**
 * `last_error` values for a push that got no HTTP response (DESIGN.md §7). When LINE does answer,
 * `last_error` holds the HTTP status instead. The push may still have been delivered in both
 * cases, so a delivery that ends with one of these has an unknown result.
 * Codes only — never message bodies or user data.
 */
export const TRANSPORT_ERRORS = {
  /** No response before the request timed out. */
  timeout: "timeout",
  /** The request failed before a response arrived (connection refused, reset, DNS, ...). */
  networkError: "network_error",
} as const;
