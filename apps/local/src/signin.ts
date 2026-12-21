/**
 * One sign-in with a password the agent never sees. It runs in a browser of
 * its own, launched for this sign-in alone and closed when it ends, so the
 * page the password is typed into carries none of the routes, scripts, or
 * tabs the agent may have left in its own browser, and the typed password
 * goes when that browser does. Only what the site set (cookies and
 * localStorage) is carried over to the agent's browser.
 *
 * The page must belong to the site the password was saved for, checked again
 * before each field is typed; otherwise nothing is typed. No outcome and no
 * reason holds the password.
 */

import type { Browser, BrowserContext, Locator, Page } from 'playwright';

export type Entry = { site: string; loginUrl: string; username: string };
export type SiteState = Awaited<ReturnType<BrowserContext['storageState']>>;
export type Outcome = { signedIn: true; url: string; state: SiteState } | { signedIn: false; reason: string };

const POLL_MS = 200;

const PASSWORD_FIELD = 'input[type="password"]:visible';
const USERNAME_FIELDS = [
  'input[autocomplete~="username"]:visible',
  'input[autocomplete~="email"]:visible',
  'input[type="email"]:visible',
  'input[type="tel"]:visible',
  'input[type="text"]:visible',
  'input:not([type]):visible',
];

const originOf = (page: Page): string => {
  try {
    return new URL(page.url()).origin;
  } catch {
    return '';
  }
};

/** Without the query or fragment, which may carry a one-time code. */
const shown = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '';
  }
};

const onSite = (page: Page, entry: Entry): string | null =>
  originOf(page) === entry.site ? null : `The page that opened, ${shown(page.url())}, is not on ${entry.site}, so nothing was typed.`;

const first = async (scope: Page | Locator, selectors: readonly string[]): Promise<Locator | null> => {
  for (const selector of selectors) {
    const found = scope.locator(selector).first();
    if ((await found.count()) > 0) return found;
  }
  return null;
};

/** Waits until the page has a password field to type into, or the time is up. */
const passwordField = async (page: Page, waitMs: number): Promise<Locator | null> => {
  for (let waited = 0; ; waited += POLL_MS) {
    const field = page.locator(PASSWORD_FIELD).first();
    if ((await field.count()) > 0) return field;
    if (waited >= waitMs) return null;
    await page.waitForTimeout(POLL_MS);
  }
};

/** Waits until the password field has gone, as it does once the site has let the person in. */
const passwordGone = async (page: Page, waitMs: number): Promise<boolean> => {
  for (let waited = 0; ; waited += POLL_MS) {
    await page.waitForLoadState('load').catch(() => {});
    if ((await page.locator(PASSWORD_FIELD).count().catch(() => 1)) === 0) return true;
    if (waited >= waitMs) return false;
    await page.waitForTimeout(POLL_MS);
  }
};

/** The username field: the one the site marks as such, else the first one before the password in its form. */
const usernameField = async (page: Page, password: Locator | null): Promise<Locator | null> => {
  if (password) {
    const form = password.locator('xpath=ancestor::form[1]');
    if ((await form.count()) > 0) {
      const marked = await first(form, USERNAME_FIELDS.slice(0, 3));
      if (marked) return marked;
      return await first(form, USERNAME_FIELDS.slice(3));
    }
  }
  return await first(page, USERNAME_FIELDS);
};

const submit = async (field: Locator): Promise<void> => {
  const form = field.locator('xpath=ancestor::form[1]');
  const button = (await form.count()) > 0
    ? await first(form, ['button[type="submit"]:visible', 'input[type="submit"]:visible', 'button:not([type]):visible'])
    : null;
  if (button) await button.click();
  else await field.press('Enter');
};

const attempt = async (page: Page, entry: Entry, password: string, waitMs: number): Promise<Outcome> => {
  await page.goto(entry.loginUrl, { waitUntil: 'load' });
  const away = onSite(page, entry);
  if (away) return { signedIn: false, reason: away };

  let field = await passwordField(page, Math.min(waitMs, 2_000));
  if (!field) {
    // A site that asks for the username on a page of its own first.
    const username = await usernameField(page, null);
    if (!username) return { signedIn: false, reason: `${shown(entry.loginUrl)} has no password field and no username field.` };
    await username.fill(entry.username);
    await submit(username);
    field = await passwordField(page, waitMs);
    if (!field) return { signedIn: false, reason: `${shown(page.url())} has no password field.` };
  } else {
    const username = await usernameField(page, field);
    if (username && entry.username) await username.fill(entry.username);
  }

  const moved = onSite(page, entry);
  if (moved) return { signedIn: false, reason: moved };
  await field.fill(password);
  await submit(field);

  if (!(await passwordGone(page, waitMs))) {
    return { signedIn: false, reason: `${entry.site} still asks for a password: the password may be wrong, or the site wants something only a person can give.` };
  }
  return { signedIn: true, url: shown(page.url()), state: await page.context().storageState() };
};

/** Signs in once in a browser of its own, and closes that browser whatever happens. */
export const signIn = async (input: { launch: () => Promise<Browser>; entry: Entry; password: string; waitMs: number }): Promise<Outcome> => {
  const browser = await input.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    return await attempt(page, input.entry, input.password, input.waitMs);
  } catch (error) {
    // Playwright's own message is not passed on: it may quote what was typed.
    const name = error instanceof Error ? error.name : 'Error';
    return { signedIn: false, reason: `The sign-in page did not behave as expected (${name}).` };
  } finally {
    await browser.close().catch(() => {});
  }
};

/** Puts what a sign-in left (cookies and localStorage) into the agent's browser. */
export const carry = async (context: BrowserContext, state: SiteState): Promise<void> => {
  if (state.cookies.length > 0) await context.addCookies(state.cookies);
  for (const origin of state.origins) {
    if (origin.localStorage.length === 0) continue;
    const page = await context.newPage();
    try {
      // The origin is opened without reaching the site, only to hold its localStorage.
      await page.route('**/*', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '' }));
      await page.goto(origin.origin);
      await page.evaluate((items) => {
        for (const item of items) localStorage.setItem(item.name, item.value);
      }, origin.localStorage);
    } finally {
      await page.close();
    }
  }
};
