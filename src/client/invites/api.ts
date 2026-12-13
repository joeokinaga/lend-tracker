import type { Api } from "../api/client";

// The calls of the invitation screens (docs/DESIGN.md section 6, and the server tests of T10).

export type IssuedInvite = { token: string; expiresAt: string };
export type InviteView = { inviterName: string; expiresAt: string; isOwnInvite: boolean };

/** The token is in this answer only: the server keeps just its hash, so it cannot be shown again. */
export function issueInvite(api: Api, contactId: string): Promise<IssuedInvite> {
  return api.request<IssuedInvite>(
    "POST",
    `/api/contacts/${encodeURIComponent(contactId)}/invites`,
  );
}

export function getInvite(api: Api, token: string): Promise<InviteView> {
  return api.request<InviteView>("GET", `/api/invites/${encodeURIComponent(token)}`);
}

export function acceptInvite(api: Api, token: string): Promise<{ inviterName: string }> {
  return api.request<{ inviterName: string }>(
    "POST",
    `/api/invites/${encodeURIComponent(token)}/accept`,
    {
      consent: true,
    },
  );
}
