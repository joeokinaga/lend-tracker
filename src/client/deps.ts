import { type Api, createApi } from "./api/client";
import { createLiffClient, type LiffClient } from "./auth/liff-client";

/** Everything outside the screens that they depend on. Tests pass fakes. */
export type AppDeps = {
  liff: LiffClient;
  api: Api;
  /** The current time. Passed in so tests can fix it (today's date in Japan depends on it). */
  now: () => Date;
  config: {
    /** undefined when the build was made without VITE_LIFF_ID */
    liffId: string | undefined;
    /** undefined when no add-friend link is configured; the screen then only gives instructions */
    addFriendUrl: string | undefined;
  };
};

const blankToUndefined = (value: string | undefined) => (value?.trim() ? value.trim() : undefined);

export function createDeps(): AppDeps {
  return {
    liff: createLiffClient(),
    api: createApi(),
    now: () => new Date(),
    config: {
      liffId: blankToUndefined(import.meta.env.VITE_LIFF_ID),
      addFriendUrl: blankToUndefined(import.meta.env.VITE_LINE_ADD_FRIEND_URL),
    },
  };
}
