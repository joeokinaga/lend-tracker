import type { Api } from "../api/client";

// The calls of the counterpart's screen (docs/DESIGN.md section 6, and the server tests of T11).
// The server sends only these fields: no memo, no name the lender gave this person.

export type SharedLink = { contactId: string; lenderName: string; isMuted: boolean };
export type SharedLoan = {
  id: string;
  contactId: string;
  lenderName: string;
  amountYen: number | null;
  lentOn: string;
  dueOn: string | null;
  returnedAt: string | null;
  isOverdue: boolean;
};

export function listShared(api: Api): Promise<{ links: SharedLink[]; loans: SharedLoan[] }> {
  return api.request("GET", "/api/shared/loans");
}

const mutePath = (contactId: string) => `/api/shared/links/${encodeURIComponent(contactId)}/mute`;

/** Stops the notifications from this lender. Safe to repeat. */
export function muteLink(api: Api, contactId: string): Promise<{ isMuted: boolean }> {
  return api.request("PUT", mutePath(contactId));
}

export function unmuteLink(api: Api, contactId: string): Promise<{ isMuted: boolean }> {
  return api.request("DELETE", mutePath(contactId));
}

/** Ends the link. The lender's records stay with the lender. */
export function unlinkFrom(api: Api, contactId: string): Promise<void> {
  return api.request("DELETE", `/api/shared/links/${encodeURIComponent(contactId)}`);
}

/** 退会: deletes the account and everything in it. Cannot be undone. */
export function deleteAccount(api: Api): Promise<void> {
  return api.request("DELETE", "/api/me");
}
