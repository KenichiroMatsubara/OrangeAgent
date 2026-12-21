/// <reference types="@cloudflare/vitest-plugin/types" />

import { env, exports } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { LOCAL_PING, LOCAL_PONG, type LocalAnswer, type LocalAsk, type LocalState } from '@mail/domain';

import { accountLocal, localName, presentLocal, reachLocal, serveLocal, type LocalHolder } from './local';
import { exchangeLoginCode, issueLoginCode, revokeOperatorToken } from './operator';
import { accountDatabase } from './storage/database';
import { ACCOUNT, OWNER, seedAccount } from '../test/runtime';

const calls = env.LOCAL_CALLS!;
const MEMBER = 'identity-1';
const HOLDER: LocalHolder = { tokenId: 'token-1', identityId: MEMBER };
const AT = '2026-07-25T00:00:00.000Z';

interface Computer {
  socket: WebSocket;
  /** Every message OrangeAgent sent it that is not a task. */
  heard: string[];
  closed: Promise<void>;
}

/** A computer on the socket a response opened, which answers each task with what `answer` says, or leaves it unanswered. */
const computerOn = (response: Response, answer: (ask: LocalAsk) => LocalAnswer | null): Computer => {
  const socket = response.webSocket;
  if (!socket) throw new Error(`No socket was opened: ${response.status}`);
  const heard: string[] = [];
  socket.accept();
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    if (!event.data.startsWith('{')) {
      heard.push(event.data);
      return;
    }
    const reply = answer(JSON.parse(event.data) as LocalAsk);
    if (reply) socket.send(JSON.stringify(reply));
  });
  return { socket, heard, closed: new Promise((resolve) => socket.addEventListener('close', () => resolve())) };
};

const done = (ask: LocalAsk): LocalAnswer => ({ type: 'answer', id: ask.id, text: `done: ${ask.task}` });

const connect = async (answer: (ask: LocalAsk) => LocalAnswer | null = done, holder: LocalHolder = HOLDER): Promise<Computer> =>
  computerOn(await serveLocal({ namespace: calls, accountId: ACCOUNT, holder }), answer);

const reach = (stands = true) => reachLocal({ namespace: calls, accountId: ACCOUNT, stands: async () => stands });

const object = () => calls.get(calls.idFromName(localName(ACCOUNT)));

describe('an Account\'s Local Agent object in the Workers runtime', () => {
  it('hands the computer the conversation to go on with, and hands back the one it worked in and what the work cost', async () => {
    const asked: LocalAsk[] = [];
    const computer = await connect((ask) => {
      asked.push(ask);
      return { type: 'answer', id: ask.id, text: '続けました。', conversation: 'conversation-7', costUsd: 0.42 };
    });

    const local = await reach();
    const first = await local?.ask('ビルドして');
    const second = await local?.ask('テストも流して', 'conversation-7');

    expect(first).toEqual({ answer: '続けました。', conversation: 'conversation-7', costUsd: 0.42 });
    expect(second).toEqual(first);
    expect(asked.map((ask) => ask.conversation)).toEqual([undefined, 'conversation-7']);
    computer.socket.close();
  });

  it('keeps what the computer last said of itself, read as no more than it may say, and forgets it when another computer connects', async () => {
    const STATE: LocalState = { type: 'state', name: '書斎の Mac', app: 'OrangeDesk 0.5.0', budget: { month: '2026-12', limitUsd: 20, spentUsd: 3.5 } };
    const first = await connect();
    first.socket.send(JSON.stringify(STATE));
    await reach();

    await expect(presentLocal({ namespace: calls, accountId: ACCOUNT })).resolves.toEqual({ ...HOLDER, state: STATE });

    first.socket.send(JSON.stringify({ type: 'state', name: 'x'.repeat(200), app: 'a', budget: { month: 'December', limitUsd: -1, spentUsd: 'much' } }));
    await reach();
    await expect(presentLocal({ namespace: calls, accountId: ACCOUNT })).resolves.toEqual({ ...HOLDER, state: { type: 'state', name: 'x'.repeat(80), app: 'a', budget: null } });

    const second = await connect();
    await expect(presentLocal({ namespace: calls, accountId: ACCOUNT })).resolves.toEqual({ ...HOLDER, state: null });
    second.socket.close();
  });

  it('hands a task to the computer on the socket, and the computer\'s answer back', async () => {
    const computer = await connect();

    const local = await reach();

    await expect(local?.ask('BAND の 12 月の予定を読んで')).resolves.toEqual({ answer: 'done: BAND の 12 月の予定を読んで' });
    computer.socket.close();
  });

  it('answers that the computer could not do it, in the computer\'s own words', async () => {
    const computer = await connect((ask) => ({ type: 'answer', id: ask.id, error: 'BAND アプリが入っていません。' }));

    const answered = await (await reach())?.ask('BAND を開いて');

    expect(answered).toEqual({ isError: true, message: 'The Local Agent could not do it: BAND アプリが入っていません。' });
    computer.socket.close();
  });

  it('still reaches the computer after the object hibernates with its socket, and answers its ping without waking', async () => {
    const computer = await connect();

    await evictDurableObject(object(), { webSockets: 'hibernate' });
    computer.socket.send(LOCAL_PING);

    await expect.poll(() => computer.heard).toEqual([LOCAL_PONG]);
    await expect((await reach())?.ask('ls')).resolves.toEqual({ answer: 'done: ls' });
    computer.socket.close();
  });

  it('reaches nothing with no computer connected, or once it has gone, and then keeps nothing', async () => {
    await expect(reach()).resolves.toBeNull();
    const computer = await connect();
    await expect(reach()).resolves.not.toBeNull();

    computer.socket.close();

    await expect.poll(() => reach()).toBeNull();
    expect((await runInDurableObject(object(), (_object, state) => state.storage.list())).size).toBe(0);
  });

  it('fails a task whose computer goes away before it answers, rather than leaving the answer waiting', async () => {
    const computer = await connect(() => null);
    const local = await reach();

    const asked = local?.ask('長い作業');
    await expect.poll(() => runInDurableObject(object(), (instance) => (instance as unknown as { waiting: Map<string, unknown> }).waiting.size)).toBe(1);
    computer.socket.close();

    await expect(asked).resolves.toMatchObject({ isError: true, message: expect.stringContaining('went away before it answered') });
  });

  it('lets a computer that connects again take the place of its earlier socket', async () => {
    const earlier = await connect(() => ({ type: 'answer', id: 'none', text: 'earlier' }));

    const later = await connect((ask) => ({ type: 'answer', id: ask.id, text: 'later' }));

    await earlier.closed;
    await expect((await reach())?.ask('どちらが答える')).resolves.toEqual({ answer: 'later' });
    later.socket.close();
  });

  it('lets go of a computer whose Operator Token no longer stands, and hands it nothing', async () => {
    const computer = await connect();

    await expect(reach(false)).resolves.toBeNull();

    await computer.closed;
    await expect(reach()).resolves.toBeNull();
  });
});

describe('where a member\'s computer connects as the Local Agent', () => {
  const url = `http://localhost:8787/api/public/organizations/${ACCOUNT}/local`;
  const upgrade = (token?: string) => exports.default.fetch(url, { headers: { Upgrade: 'websocket', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });

  /** The seeded Account with its owner an active member holding one Operator Token. */
  const seedMember = async () => {
    const database = await seedAccount();
    await env.CONTROL_DB.batch([
      env.CONTROL_DB.prepare('INSERT INTO identities (id, google_subject, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(MEMBER, 'google-1', 'owner@example.com', OWNER.name, AT, AT),
      env.CONTROL_DB.prepare("INSERT INTO admins (organization_id, identity_id, state, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
        .bind(ACCOUNT, MEMBER, AT, AT),
    ]);
    const db = accountDatabase(database);
    const { code } = await issueLoginCode({ db, identityId: MEMBER, at: new Date() });
    const granted = (await exchangeLoginCode({ db, presented: code, at: new Date() }))!;
    return { db, token: granted.token, tokenId: granted.id };
  };

  it('admits the member\'s Operator Token, and an answer then holds that computer until the Token is revoked', async () => {
    const { db, token, tokenId } = await seedMember();
    const held = () => accountLocal({ env, accountId: ACCOUNT, db, at: new Date() });
    await expect(held()).resolves.toBeNull();

    const opened = await upgrade(token);
    expect(opened.status).toBe(101);
    const computer = computerOn(opened, done);

    await expect((await held())?.ask('pwd')).resolves.toEqual({ answer: 'done: pwd' });

    await revokeOperatorToken({ db, tokenId });
    await expect(held()).resolves.toBeNull();
    await computer.closed;
  });

  it('admits nobody without an Operator Token of the Account, and nothing that is not a WebSocket', async () => {
    const { token } = await seedMember();

    expect((await upgrade()).status).toBe(401);
    expect((await upgrade('not-a-token')).status).toBe(401);
    expect((await exports.default.fetch(url, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(426);
  });

  it('admits no member who has left the Account', async () => {
    const { token } = await seedMember();
    await env.CONTROL_DB.prepare("UPDATE admins SET state = 'removed' WHERE identity_id = ?").bind(MEMBER).run();

    expect((await upgrade(token)).status).toBe(403);
  });
});
