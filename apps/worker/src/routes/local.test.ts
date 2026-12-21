import type { LocalState } from '@mail/domain';
import { afterEach, describe, expect, it } from 'vitest';

import { app } from '../app';
import type { LocalEntrance, LocalOutcome } from '../local';
import { createTestApp, type TestApp } from '../../test/app';

let fixture: TestApp | undefined;

afterEach(() => {
  fixture?.close();
  fixture = undefined;
});

const ACCOUNT = '/api/organizations/organization-1';
const STATE: LocalState = { type: 'state', name: '書斎の Mac', app: 'OrangeDesk 0.5.0', budget: { month: '2026-08', limitUsd: 20, spentUsd: 3.5 } };

const data = async <T>(response: Response): Promise<T> => ((await response.json()) as { data: T }).data;

const refusal = async (response: Response): Promise<{ status: number; code: string | undefined; message: string | undefined }> => {
  const { error } = (await response.json()) as { error?: { code?: string; message?: string } };
  return { status: response.status, code: error?.code, message: error?.message };
};

/** A computer on the Account's socket, held by the key the fixture issues, which answers each task with `answer`. */
const connectComputer = async (app_: TestApp, answer: (asked: Extract<LocalEntrance, { kind: 'ask' }>) => LocalOutcome | null): Promise<Array<Extract<LocalEntrance, { kind: 'ask' }>>> => {
  const { id } = await data<{ id: string }>(await app.fetch(app_.jsonRequest(`${ACCOUNT}/access-tokens`, { name: 'desk' }), app_.environment));
  const asked: Array<Extract<LocalEntrance, { kind: 'ask' }>> = [];
  app_.environment.LOCAL_CALLS = {
    idFromName: (name: string) => ({ toString: () => name }) as DurableObjectId,
    get: () => ({
      fetch: async (_url: string, init?: RequestInit) => {
        const entrance = JSON.parse(String(init?.body)) as LocalEntrance;
        if (entrance.kind === 'present') return Response.json({ tokenId: id, identityId: 'identity-1', state: STATE });
        if (entrance.kind === 'dismiss') return new Response(null, { status: 204 });
        asked.push(entrance);
        const outcome = answer(entrance);
        return outcome ? Response.json(outcome) : new Response(null, { status: 504 });
      },
    }),
  } as unknown as DurableObjectNamespace;
  return asked;
};

describe('the member’s computer, as the API tells of it', () => {
  it('is nothing while no computer is connected, and a task is refused saying so', async () => {
    fixture = createTestApp();

    const computer = await app.fetch(fixture.request(`${ACCOUNT}/local`), fixture.environment);
    const task = await app.fetch(fixture.jsonRequest(`${ACCOUNT}/local/tasks`, { task: 'ls' }), fixture.environment);

    await expect(data(computer)).resolves.toBeNull();
    await expect(refusal(task)).resolves.toMatchObject({ status: 409, code: 'conflict', message: expect.stringContaining('つながっていません') });
  });

  it('is whose it is, what it calls itself, and what the Account may spend there this month', async () => {
    fixture = createTestApp();
    await connectComputer(fixture, () => null);

    const computer = await data(await app.fetch(fixture.request(`${ACCOUNT}/local`), fixture.environment));

    expect(computer).toEqual({ email: 'owner@example.com', name: '書斎の Mac', app: 'OrangeDesk 0.5.0', budget: STATE.budget });
  });
});

describe('a task handed straight to the member’s computer', () => {
  it('is answered with the computer’s answer, the conversation it worked in, and what it cost', async () => {
    fixture = createTestApp();
    const asked = await connectComputer(fixture, () => ({ answer: 'ビルドできました。', conversation: 'conversation-7', costUsd: 0.42 }));

    const first = await data(await app.fetch(fixture.jsonRequest(`${ACCOUNT}/local/tasks`, { task: ' ビルドして ' }), fixture.environment));
    await app.fetch(fixture.jsonRequest(`${ACCOUNT}/local/tasks`, { task: 'テストも', conversation: 'conversation-7' }), fixture.environment);

    expect(first).toEqual({ answer: 'ビルドできました。', conversation: 'conversation-7', costUsd: 0.42 });
    expect(asked).toEqual([{ kind: 'ask', task: 'ビルドして' }, { kind: 'ask', task: 'テストも', conversation: 'conversation-7' }]);
  });

  it('is refused in the computer’s own words when its owner’s limit does not allow it', async () => {
    fixture = createTestApp();
    await connectComputer(fixture, () => ({ isError: true, message: 'The Local Agent could not do it: 今月の上限 $20.00 に達しています。' }));

    const response = await app.fetch(fixture.jsonRequest(`${ACCOUNT}/local/tasks`, { task: 'ビルドして' }), fixture.environment);

    await expect(refusal(response)).resolves.toMatchObject({ status: 503, code: 'upstream', message: expect.stringContaining('今月の上限') });
  });

  it('is refused without a task, before the computer hears anything', async () => {
    fixture = createTestApp();
    const asked = await connectComputer(fixture, () => ({ answer: '' }));

    const response = await app.fetch(fixture.jsonRequest(`${ACCOUNT}/local/tasks`, { task: '  ' }), fixture.environment);

    await expect(refusal(response)).resolves.toMatchObject({ status: 400, code: 'invalid' });
    expect(asked).toEqual([]);
  });

  it('is handed by a key as by a browser, so a CLI operates the computer too', async () => {
    fixture = createTestApp();
    await connectComputer(fixture, () => ({ answer: 'done' }));
    const { token } = await data<{ token: string }>(await app.fetch(fixture.jsonRequest(`${ACCOUNT}/access-tokens`, { name: 'cli' }), fixture.environment));

    const response = await app.fetch(new Request(`https://app.example.com${ACCOUNT}/local/tasks`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ task: 'ls' }),
    }), fixture.environment);

    await expect(data(response)).resolves.toEqual({ answer: 'done', conversation: null, costUsd: null });
  });
});
