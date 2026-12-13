// A small typed wrapper around fetch for this app's own API (same origin, so the session cookie
// is sent automatically). It never puts request or response bodies into errors or logs.

/** `status` 0 means the request never got an answer (offline, DNS, ...). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /**
   * Which input fields the server found wrong, as `{ field: text }`. Only string values are kept,
   * and the screen shows only text it already knows (src/shared/loans/rules.ts), never this text
   * as it is. Empty when the answer had none.
   */
  readonly fields: Readonly<Record<string, string>>;
  constructor(status: number, code: string, fields: Record<string, string> = {}) {
    // Fixed text only: no body, no message from the server.
    super(`api error ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function stringFields(value: unknown): Record<string, string> {
  const fields: Record<string, string> = {};
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const [key, text] of Object.entries(value)) {
      if (typeof text === "string") fields[key] = text;
    }
  }
  return fields;
}

export type Api = {
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
};

export function createApi(fetchFn: typeof fetch = (...args) => fetch(...args)): Api {
  return {
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      let response: Response;
      try {
        response = await fetchFn(path, {
          method,
          credentials: "same-origin",
          ...(body === undefined
            ? {}
            : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
        });
      } catch {
        throw new ApiError(0, "network");
      }

      if (!response.ok) {
        let code = "unknown";
        let fields: Record<string, string> = {};
        try {
          const parsed = (await response.json()) as {
            error?: { code?: unknown; fields?: unknown };
          };
          if (typeof parsed.error?.code === "string") code = parsed.error.code;
          fields = stringFields(parsed.error?.fields);
        } catch {
          // not JSON (a proxy's error page, for example): keep "unknown"
        }
        throw new ApiError(response.status, code, fields);
      }
      if (response.status === 204) return undefined as T;
      try {
        return (await response.json()) as T;
      } catch {
        throw new ApiError(response.status, "invalid_response");
      }
    },
  };
}
