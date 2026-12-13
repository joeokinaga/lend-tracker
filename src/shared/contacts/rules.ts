// Rules for a contact's name, shared by the server (which enforces them) and the form (which
// checks them first so the user sees the problem before sending).

export const MAX_CONTACT_NAME_LENGTH = 50;
export const CONTACT_NAME_MESSAGE = `呼び名は1〜${MAX_CONTACT_NAME_LENGTH}文字で入力してください。`;

/** The message to show, or null if the name is acceptable. Surrounding spaces are ignored. */
export function validateContactName(raw: string): string | null {
  const length = raw.trim().length;
  return length >= 1 && length <= MAX_CONTACT_NAME_LENGTH ? null : CONTACT_NAME_MESSAGE;
}
