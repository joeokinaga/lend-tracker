/// <reference types="vite/client" />

// Public settings baked into the page at build time. They are not secrets (a LIFF ID and a link
// that anyone can open), which is why they may start with VITE_.
interface ImportMetaEnv {
  /** LIFF ID of the LIFF app (docs/LINE_SETUP.md, step 4). */
  readonly VITE_LIFF_ID?: string;
  /** Link that opens "add friend" for the official account (https://line.me/R/ti/p/@...). */
  readonly VITE_LINE_ADD_FRIEND_URL?: string;
  /** A web page (https) to reach the operator, linked from the privacy policy. Optional. */
  readonly VITE_CONTACT_URL?: string;
}
