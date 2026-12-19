/**
 * What OrangeAgent and a Local Agent say to each other over the one WebSocket
 * the Local Agent holds open. The Local Agent is a member's own Claude Code on
 * their own computer; the program beside it (`apps/local`) reads these as
 * types alone, so it runs without building this package.
 */

/** One piece of work OrangeAgent hands the Local Agent, in words, with everything it is to know. */
export interface LocalAsk {
  type: 'ask';
  id: string;
  task: string;
}

/** What came of one piece of work: the Local Agent's answer in words, or why it could not do it. */
export type LocalAnswer =
  | { type: 'answer'; id: string; text: string }
  | { type: 'answer'; id: string; error: string };

/** What the Local Agent sends to learn its socket is still open, and what OrangeAgent answers without waking. */
export const LOCAL_PING = 'ping';
export const LOCAL_PONG = 'pong';

/** One cookie as Playwright's storage state holds it; a cookie that ends with the browser has `expires` -1. */
export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

/**
 * The Account's saved browser sign-ins as a member's computer takes them, in
 * the shape Playwright reads as a storage state: every cookie, and each
 * origin's localStorage. The computer's own browser starts with them, so it
 * is signed in where the Account's browser is without Browser Run.
 */
export interface BrowserStorageState {
  cookies: StoredCookie[];
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}
