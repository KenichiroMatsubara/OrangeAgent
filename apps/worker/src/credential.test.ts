import { afterEach, describe, expect, it } from 'vitest';

import { app } from './app';
import { stands } from './credential';
import { accountDatabase } from './storage/database';
import { createTestApp, type TestApp } from '../test/app';
import { seedAccountPerson } from '../test/seed';

let fixture: TestApp | undefined;

afterEach(() => {
  fixture?.close();
  fixture = undefined;
});

const ACCOUNT = '/api/organizations/organization-1';

/** A request that presents a key and holds no browser session. */
const keyed = (path: string, key: string, init: RequestInit = {}): Request =>
  new Request(`https://app.example.com${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, ...init.headers } });

const data = async <T>(response: Response): Promise<T> => ((await response.json()) as { data: T }).data;

const refusal = async (response: Response): Promise<{ status: number; code: string | undefined }> => ({
  status: response.status,
  code: ((await response.json()) as { error?: { code?: string } }).error?.code,
});

/** A key the 接続 screen issues under a name, as the signed-in person. */
const namedKey = async (app_: TestApp, name = 'cowork'): Promise<{ id: string; token: string }> =>
  data(await app.fetch(app_.jsonRequest(`${ACCOUNT}/access-tokens`, { name }), app_.environment));

/** A key a person's CLI holds: a Login Code shown to the signed-in person, exchanged once. */
const cliKey = async (app_: TestApp): Promise<string> => {
  const { code } = await data<{ code: string }>(await app.fetch(app_.jsonRequest(`${ACCOUNT}/login-codes`, {}), app_.environment));
  const exchanged = await app.fetch(new Request(`https://app.example.com/api/public/organizations/organization-1/operator-tokens`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  }), app_.environment);
  return (await data<{ token: string }>(exchanged)).token;
};

describe('a key of an Account', () => {
  it('reaches the API the screens use, as the person who issued it, with no browser session', async () => {
    fixture = createTestApp();
    const { token } = await namedKey(fixture);

    const contacts = await app.fetch(keyed(`${ACCOUNT}/contacts`, token), fixture.environment);
    const issued = await app.fetch(keyed(`${ACCOUNT}/login-codes`, token, { method: 'POST' }), fixture.environment);

    expect(contacts.status).toBe(200);
    // A Login Code is issued to the person asking, so the key was that person.
    expect(issued.status).toBe(200);
    expect(fixture.account.rows('SELECT identity_id FROM operator_tokens')).toEqual([{ identity_id: 'identity-1' }]);
  });

  it('reaches it the same way whichever kind of key it is', async () => {
    fixture = createTestApp();
    const cli = await cliKey(fixture);
    const { token } = await namedKey(fixture);

    const answers = await Promise.all([cli, token].map(async (key) =>
      app.fetch(keyed(`${ACCOUNT}/access-tokens`, key), fixture!.environment)));

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    await expect(data(answers[0]!)).resolves.toEqual(await data(answers[1]!));
  });

  it('writes as well as reads: a key issues and revokes keys as its person does on the screen', async () => {
    fixture = createTestApp();
    const cli = await cliKey(fixture);

    const issued = await data<{ id: string; token: string }>(await app.fetch(keyed(`${ACCOUNT}/access-tokens`, cli, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'second' }),
    }), fixture.environment));
    const revoked = await app.fetch(keyed(`${ACCOUNT}/access-tokens/${issued.id}`, cli, { method: 'DELETE' }), fixture.environment);
    const after = await app.fetch(keyed(`${ACCOUNT}/contacts`, issued.token), fixture.environment);

    expect(revoked.status).toBe(200);
    await expect(refusal(after)).resolves.toEqual({ status: 401, code: 'unauthenticated' });
  });

  it('records when it was last used, on whichever API it was used', async () => {
    fixture = createTestApp();
    const { token } = await namedKey(fixture);

    await app.fetch(keyed(`${ACCOUNT}/contacts`, token), fixture.environment);

    expect(fixture.account.rows<{ last_used_at: string | null }>('SELECT last_used_at FROM access_tokens')[0]?.last_used_at).toBeTruthy();
  });

  it('is refused when the Account never issued it, even from a browser that is signed in', async () => {
    fixture = createTestApp();

    const response = await app.fetch(fixture.request(`${ACCOUNT}/contacts`, { headers: { Authorization: 'Bearer not-a-key' } }), fixture.environment);

    await expect(refusal(response)).resolves.toEqual({ status: 401, code: 'unauthenticated' });
  });

  it('reaches only the Account that issued it', async () => {
    fixture = createTestApp();
    fixture.addAccount({ id: 'organization-2', bindingName: 'ORG_ORGANIZATION2' });
    const { token } = await namedKey(fixture);

    const response = await app.fetch(keyed('/api/organizations/organization-2/contacts', token), fixture.environment);

    await expect(refusal(response)).resolves.toEqual({ status: 401, code: 'unauthenticated' });
  });

  it('is refused once the person it acts as leaves the Account', async () => {
    fixture = createTestApp();
    const { token } = await namedKey(fixture);
    const cli = await cliKey(fixture);
    fixture.control.execute("UPDATE admins SET state = 'removed' WHERE identity_id = 'identity-1'");

    for (const key of [token, cli]) {
      await expect(refusal(await app.fetch(keyed(`${ACCOUNT}/contacts`, key), fixture.environment))).resolves.toEqual({ status: 403, code: 'no_access' });
    }
  });

  it('is refused while its Account is suspended, as a browser is', async () => {
    fixture = createTestApp();
    const { token } = await namedKey(fixture);
    fixture.control.execute("UPDATE organizations SET status = 'suspended' WHERE id = 'organization-1'");

    await expect(refusal(await app.fetch(keyed(`${ACCOUNT}/contacts`, token), fixture.environment))).resolves.toEqual({ status: 403, code: 'account_unavailable' });
  });

  it('acts as the person who has been in the Account longest when it was issued before keys recorded their issuer', async () => {
    fixture = createTestApp();
    seedAccountPerson(fixture.control, { identityId: 'identity-2', email: 'second@example.com' });
    fixture.control.execute("UPDATE admins SET created_at = '2026-07-26T00:00:00.000Z' WHERE identity_id = 'identity-2'");
    const { token } = await namedKey(fixture);
    fixture.account.execute('UPDATE access_tokens SET identity_id = NULL');

    await app.fetch(keyed(`${ACCOUNT}/login-codes`, token, { method: 'POST' }), fixture.environment);

    expect(fixture.account.rows('SELECT identity_id FROM operator_tokens')).toEqual([{ identity_id: 'identity-1' }]);
  });
});

describe('whether a key still stands', () => {
  it('does until it is revoked, whichever kind of key it is', async () => {
    fixture = createTestApp();
    const db = accountDatabase(fixture.account.binding);
    const { id } = await namedKey(fixture);
    await cliKey(fixture);
    const cliId = fixture.account.rows<{ id: string }>('SELECT id FROM operator_tokens')[0]?.id ?? '';
    const at = new Date('2026-08-01T00:00:00.000Z');

    await expect(stands({ db, keyId: id, at })).resolves.toBe(true);
    await expect(stands({ db, keyId: cliId, at })).resolves.toBe(true);
    fixture.account.execute('DELETE FROM access_tokens');
    fixture.account.execute('DELETE FROM operator_tokens');
    await expect(stands({ db, keyId: id, at })).resolves.toBe(false);
    await expect(stands({ db, keyId: cliId, at })).resolves.toBe(false);
  });
});

describe('what a key is told of the API', () => {
  it('is who it is: the Account, the person it acts as, and the key itself', async () => {
    fixture = createTestApp();
    const { token } = await namedKey(fixture, 'laptop');

    const caller = await data(await app.fetch(keyed(`${ACCOUNT}/caller`, token), fixture.environment));
    const browser = await data(await app.fetch(fixture.request(`${ACCOUNT}/caller`), fixture.environment));

    expect(caller).toEqual({
      account: { id: 'organization-1', name: 'Account One' },
      person: { email: 'owner@example.com', displayName: 'Owner' },
      key: { kind: 'access', name: 'laptop' },
      serverUrl: 'https://app.example.com/api/public/organizations/organization-1/mcp',
    });
    expect(browser).toMatchObject({ key: null, person: { email: 'owner@example.com' } });
  });

  it('is every route declared against the Account, each once, and none that is not', async () => {
    fixture = createTestApp();
    const { token } = await namedKey(fixture);

    const routes = await data<Array<{ method: string; path: string }>>(await app.fetch(keyed(`${ACCOUNT}/routes`, token), fixture.environment));
    const named = routes.map((route) => `${route.method} ${route.path}`);

    expect(named).toEqual(expect.arrayContaining(['GET contacts', 'POST access-tokens', 'DELETE access-tokens/:tokenId', 'GET routes', 'GET caller']));
    expect(new Set(named).size).toBe(named.length);
    expect(named.filter((name) => name.includes('*') || name.startsWith('ALL '))).toEqual([]);
    // Every one of them answers a key: none is refused as unauthenticated.
    const reads = routes.filter((route) => route.method === 'GET' && !route.path.includes(':'));
    const statuses = await Promise.all(reads.map(async (route) => (await app.fetch(keyed(`${ACCOUNT}/${route.path}`, token), fixture!.environment)).status));
    expect(reads.filter((_, index) => statuses[index] === 401).map((route) => route.path)).toEqual([]);
  });
});
