import { useEffect, useState } from "react";

// Which screen to show, from the part of the address after "#". No router library: the app has a
// handful of screens, the back button and links to a screen work, and nothing is sent to the
// server (LIFF uses the query string for its own state, so the hash is left alone).

export type Route =
  | { name: "home" }
  | { name: "contacts" }
  | { name: "shared" }
  | { name: "settings" }
  | { name: "privacy" }
  | { name: "invite-accept"; token: string }
  | { name: "loan-new" }
  | { name: "loan-edit"; loanId: string }
  | { name: "not-found" };

export const href = {
  home: "#/",
  contacts: "#/contacts",
  shared: "#/shared",
  settings: "#/settings",
  privacy: "#/privacy",
  loanNew: "#/loans/new",
  loanEdit: (loanId: string) => `#/loans/${encodeURIComponent(loanId)}/edit`,
} as const;

// An invitation link opens at /invite/<token> (the LIFF URL carries that path to the app). The token
// is made of letters, digits, "-" and "_".
const INVITE_PATH = /^\/invite\/([A-Za-z0-9_-]{1,200})\/?$/;

/**
 * @param hash the part of the address after "#"
 * @param pathname the path of the address. An invitation path counts only while there is no hash:
 *   once the user goes somewhere with a "#", that wins (so links like "#/" leave the invitation).
 */
export function parseRoute(hash: string, pathname = "/"): Route {
  const path = hash.replace(/^#/, "");
  if (path === "") {
    const invite = INVITE_PATH.exec(pathname);
    if (invite?.[1]) return { name: "invite-accept", token: invite[1] };
    // Something that is meant as an invitation but is not a valid link must not look like home.
    if (/^\/invite(\/|$)/.test(pathname)) return { name: "not-found" };
  }
  if (path === "" || path === "/") return { name: "home" };
  const parts = path.split("/"); // "/loans/new" -> ["", "loans", "new"]
  if (parts[0] !== "") return { name: "not-found" };
  if (parts.length === 2 && parts[1] === "contacts") return { name: "contacts" };
  if (parts.length === 2 && parts[1] === "shared") return { name: "shared" };
  if (parts.length === 2 && parts[1] === "settings") return { name: "settings" };
  if (parts.length === 2 && parts[1] === "privacy") return { name: "privacy" };
  if (parts.length === 3 && parts[1] === "loans" && parts[2] === "new") return { name: "loan-new" };
  if (parts.length === 4 && parts[1] === "loans" && parts[3] === "edit" && parts[2]) {
    try {
      const loanId = decodeURIComponent(parts[2]);
      return loanId ? { name: "loan-edit", loanId } : { name: "not-found" };
    } catch {
      return { name: "not-found" }; // a broken %-escape in the address
    }
  }
  return { name: "not-found" };
}

export function useRoute(): Route {
  const [location, setLocation] = useState(() => ({
    hash: window.location.hash,
    pathname: window.location.pathname,
  }));
  useEffect(() => {
    const onChange = () =>
      setLocation({ hash: window.location.hash, pathname: window.location.pathname });
    window.addEventListener("hashchange", onChange);
    window.addEventListener("popstate", onChange);
    window.addEventListener(ROUTE_CHANGE, onChange);
    return () => {
      window.removeEventListener("hashchange", onChange);
      window.removeEventListener("popstate", onChange);
      window.removeEventListener(ROUTE_CHANGE, onChange);
    };
  }, []);
  return parseRoute(location.hash, location.pathname);
}

/** Goes to another screen (adds a history entry, so "back" returns here). */
export function navigate(target: string) {
  window.location.hash = target;
}

const ROUTE_CHANGE = "app:routechange";

/**
 * Leaves an invitation link for the home screen and removes the token from the address bar (it
 * would otherwise stay in the browser's history). Replaces the entry instead of adding one, so
 * "back" does not return to the used link. The query (LIFF's own state, a dev test user) is kept.
 */
export function leaveInvitePage() {
  window.history.replaceState(null, "", `/${window.location.search}${href.home}`);
  window.dispatchEvent(new Event(ROUTE_CHANGE));
}
