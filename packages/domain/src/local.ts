/**
 * What OrangeAgent and a Local Agent say to each other over the one WebSocket
 * the Local Agent holds open. The Local Agent is a member's own Claude Code on
 * their own computer; the programs beside it (`apps/desktop`, `apps/local`)
 * read these as types alone, so they run without building this package.
 */

/** One piece of work OrangeAgent hands the Local Agent, in words, with everything it is to know. */
export interface LocalAsk {
  type: 'ask';
  id: string;
  task: string;
  /** A conversation the computer named in an earlier answer, to go on with; absent to begin a new one. */
  conversation?: string;
}

/** What came of one piece of work: the Local Agent's answer in words, or why it could not do it. */
export type LocalAnswer =
  | {
    type: 'answer'; id: string; text: string;
    /** The conversation the work was done in, which a later task may go on with. */
    conversation?: string;
    /** What the work cost, as the API would have charged for it. */
    costUsd?: number;
  }
  | { type: 'answer'; id: string; error: string };

/**
 * How much of the computer's own Claude the Account may spend in a month, as
 * the computer's owner set it there, and how much it has spent. The amounts
 * are what the API would have charged: the computer may run on a subscription
 * that charges nothing per task, and this is how its use is counted all the same.
 */
export interface LocalBudget {
  /** The month the amounts are of, in Asia/Tokyo, as `2026-12`. */
  month: string;
  /** The most the Account may spend in the month; null when the owner set no limit. */
  limitUsd: number | null;
  spentUsd: number;
}

/** What a computer says of itself when it connects and whenever it changes. A computer that says nothing is only known to be connected. */
export interface LocalState {
  type: 'state';
  /** What the computer is called, as its owner knows it. */
  name: string;
  /** The program that connected it, with its version, such as `OrangeDesk 0.5.0`. */
  app: string;
  budget: LocalBudget | null;
}

/** The computer connected as the Account's Local Agent, as a screen or a CLI is told of it. */
export interface LocalComputer {
  /** The member whose key connected it. */
  email: string;
  /** Null for a computer that has not said what it is. */
  name: string | null;
  app: string | null;
  budget: LocalBudget | null;
}

/** What came of a task handed straight to the computer, with no model of OrangeAgent's between. */
export interface LocalTaskResult {
  answer: string;
  conversation: string | null;
  costUsd: number | null;
}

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
