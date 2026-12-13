import { useEffect, useState } from "react";

// Which screen to show, from the part of the address after "#". No router library: the app has a
// handful of screens, the back button and links to a screen work, and nothing is sent to the
// server (LIFF uses the query string for its own state, so the hash is left alone).

export type Route =
  | { name: "home" }
  | { name: "loan-new" }
  | { name: "loan-edit"; loanId: string }
  | { name: "not-found" };

export const href = {
  home: "#/",
  loanNew: "#/loans/new",
  loanEdit: (loanId: string) => `#/loans/${encodeURIComponent(loanId)}/edit`,
} as const;

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, "");
  if (path === "" || path === "/") return { name: "home" };
  const parts = path.split("/"); // "/loans/new" -> ["", "loans", "new"]
  if (parts[0] !== "") return { name: "not-found" };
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
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return parseRoute(hash);
}

/** Goes to another screen (adds a history entry, so "back" returns here). */
export function navigate(target: string) {
  window.location.hash = target;
}
