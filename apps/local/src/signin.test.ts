import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { carry, signIn } from './signin.ts';

const PASSWORD = 'correct horse battery staple';
const page = (body: string): string => `<!doctype html><html><body>${body}</body></html>`;
const form = (action: string, fields: string): string => page(`<form method="post" action="${action}">${fields}<button type="submit">ログイン</button></form>`);

const body = async (request: IncomingMessage): Promise<URLSearchParams> => {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return new URLSearchParams(text);
};

/** A site on `localhost` with a few kinds of sign-in page; `127.0.0.1` on the same port is another site. */
const site = (): { server: Server; posts: Array<{ path: string; email: string | null; password: string | null }> } => {
  const posts: Array<{ path: string; email: string | null; password: string | null }> = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const html = (status: number, text: string, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
      response.end(text);
    };
    if (request.method === 'POST') {
      const fields = await body(request);
      posts.push({ path: url.pathname, email: fields.get('email'), password: fields.get('password') });
      if (url.pathname === '/step') {
        html(200, form('/login', `<input type="hidden" name="email" value="${fields.get('email') ?? ''}"><input type="password" name="password">`));
        return;
      }
      if (fields.get('password') === PASSWORD) {
        html(303, '', { location: '/home', 'set-cookie': 'sid=signed-in; Path=/; HttpOnly' });
        return;
      }
      html(200, form('/login', '<p>パスワードが違います</p><input type="email" name="email"><input type="password" name="password">'));
      return;
    }
    if (url.pathname === '/login') {
      html(200, form('/login', '<input type="text" name="q" placeholder="検索"><input type="email" name="email" autocomplete="username"><input type="password" name="password">'));
      return;
    }
    if (url.pathname === '/two-step') {
      html(200, page('<form method="post" action="/step"><input type="email" name="email"><button>次へ</button></form>'));
      return;
    }
    if (url.pathname === '/moved') {
      const port = (server.address() as AddressInfo).port;
      html(302, '', { location: `http://127.0.0.1:${port}/login` });
      return;
    }
    if (url.pathname === '/home') {
      html(200, page(`<p>${request.headers.cookie?.includes('sid=signed-in') ? 'ようこそ' : '未ログイン'}</p>
        <script>localStorage.setItem('token', 'kept')</script>`));
      return;
    }
    html(404, page('none'));
  });
  return { server, posts };
};

describe('signing in with a password the agent never sees', () => {
  const { server, posts } = site();
  let origin = '';
  let browser: Browser;
  const launch = (): Promise<Browser> => chromium.launch({ channel: 'chrome', headless: true });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, resolve));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
    browser = await launch();
  }, 60_000);
  afterAll(async () => {
    await browser.close();
    server.close();
  });

  it('types the username and the password on the saved page, presses the button, and hands back what the site set', async () => {
    posts.length = 0;
    const outcome = await signIn({ launch, entry: { site: origin, loginUrl: `${origin}/login`, username: 'me@example.com' }, password: PASSWORD, waitMs: 5_000 });

    expect(posts).toEqual([{ path: '/login', email: 'me@example.com', password: PASSWORD }]);
    expect(outcome.signedIn).toBe(true);
    if (!outcome.signedIn) return;
    expect(outcome.url).toBe(`${origin}/home`);
    expect(outcome.state.cookies.map((cookie) => cookie.name)).toEqual(['sid']);
    expect(JSON.stringify(outcome)).not.toContain(PASSWORD);

    const context = await browser.newContext();
    await carry(context, outcome.state);
    const home = await context.newPage();
    await home.goto(`${origin}/home`);
    expect(await home.textContent('p')).toBe('ようこそ');
    expect(await home.evaluate(() => localStorage.getItem('token'))).toBe('kept');
    await context.close();
  }, 30_000);

  it('types the password on the second page when the site asks for the username first', async () => {
    posts.length = 0;
    const outcome = await signIn({ launch, entry: { site: origin, loginUrl: `${origin}/two-step`, username: 'me@example.com' }, password: PASSWORD, waitMs: 5_000 });

    expect(outcome.signedIn).toBe(true);
    expect(posts.map((post) => post.path)).toEqual(['/step', '/login']);
    expect(posts[0]?.password).toBeNull();
  }, 30_000);

  it('types nothing when the page it opens belongs to another site', async () => {
    posts.length = 0;
    const outcome = await signIn({ launch, entry: { site: origin, loginUrl: `${origin}/moved`, username: 'me@example.com' }, password: PASSWORD, waitMs: 2_000 });

    expect(outcome).toEqual({ signedIn: false, reason: expect.stringContaining('127.0.0.1') });
    expect(posts).toEqual([]);
  }, 30_000);

  it('says it did not sign in when the site asks for the password again, without saying the password', async () => {
    const outcome = await signIn({ launch, entry: { site: origin, loginUrl: `${origin}/login`, username: 'me@example.com' }, password: 'wrong password', waitMs: 2_000 });

    expect(outcome.signedIn).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain('wrong password');
  }, 30_000);

  it('says so when the page has no password field', async () => {
    const outcome = await signIn({ launch, entry: { site: origin, loginUrl: `${origin}/home`, username: 'me@example.com' }, password: PASSWORD, waitMs: 1_000 });

    expect(outcome).toEqual({ signedIn: false, reason: expect.stringContaining('no password field') });
  }, 30_000);
});
