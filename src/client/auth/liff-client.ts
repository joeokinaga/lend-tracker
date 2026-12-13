import liff from "@line/liff";

/**
 * What the app needs from LIFF. The screens only know this interface, so tests can replace it and
 * the SDK stays in one file.
 */
export interface LiffClient {
  /** Safe to call more than once (React may run an effect twice in development). */
  init(liffId: string): Promise<void>;
  /** In the LINE app, init logs in by itself; in an ordinary browser it may not be logged in. */
  isLoggedIn(): boolean;
  /** Starts the LINE login and comes back to `redirectUri` (which must be inside the endpoint URL). */
  login(redirectUri: string): void;
  logout(): void;
  /** The ID token (valid for one hour), or null if there is none (not logged in, or no openid scope). */
  getIdToken(): string | null;
  /** True if the user is a friend of the linked official account and has not blocked it. Throws if LINE cannot tell. */
  getFriendFlag(): Promise<boolean>;
}

export function createLiffClient(): LiffClient {
  let initialised: Promise<void> | undefined;
  return {
    init(liffId) {
      initialised ??= liff.init({ liffId });
      return initialised;
    },
    isLoggedIn: () => liff.isLoggedIn(),
    login: (redirectUri) => liff.login({ redirectUri }),
    logout: () => liff.logout(),
    getIdToken: () => liff.getIDToken() ?? null,
    async getFriendFlag() {
      const { friendFlag } = await liff.getFriendship();
      return friendFlag;
    },
  };
}
