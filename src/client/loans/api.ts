import type { LoanInput } from "../../shared/loans/rules";
import type { Api } from "../api/client";

// The calls the loan form makes. Shapes follow docs/DESIGN.md section 6 and the server tests.

export type ContactItem = { id: string; name: string; isLinked: boolean; createdAt: string };

export type LoanItem = {
  id: string;
  contactId: string;
  contactName: string;
  direction: "lent" | "borrowed";
  amountYen: number;
  lentOn: string;
  dueOn: string | null;
  memo: string | null;
  returnedAt: string | null;
  isOverdue: boolean;
  lastNotifiedOn: string | null;
  createdAt: string;
};

export async function listContacts(api: Api): Promise<ContactItem[]> {
  return (await api.request<{ contacts: ContactItem[] }>("GET", "/api/contacts")).contacts;
}

export function createContact(api: Api, name: string): Promise<ContactItem> {
  return api.request<ContactItem>("POST", "/api/contacts", { name });
}

export function getLoan(api: Api, id: string): Promise<LoanItem> {
  return api.request<LoanItem>("GET", `/api/loans/${encodeURIComponent(id)}`);
}

export function createLoan(api: Api, input: LoanInput): Promise<LoanItem> {
  return api.request<LoanItem>("POST", "/api/loans", input);
}

export function updateLoan(api: Api, id: string, input: LoanInput): Promise<LoanItem> {
  return api.request<LoanItem>("PATCH", `/api/loans/${encodeURIComponent(id)}`, input);
}
