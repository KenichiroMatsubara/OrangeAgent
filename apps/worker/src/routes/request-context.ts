import { and, eq, gt, inArray, isNull } from 'drizzle-orm';

import { presentedToken } from '../access-token';
import { now } from '../clock';
import { admit, personOfIdentity, type Credential } from '../credential';
import { createDatabaseAccess, DatabaseBindingUnavailableError } from '../database-access';
import { accountKeyFor } from '../keys';
import { accountUnavailable, databaseUnavailable, noAccess, unauthenticated } from '../refusal';
import type { Bindings, AccountRow, SessionRow } from '../types';
import { controlDatabase } from '../storage/database';
import { browserSessionIds } from './browser';
import { accountIdentities, identities, accounts, sessions } from '../storage/control-schema';

export interface AccountAccess {
  /**
   * The person the request acts as: the one this browser is signed in as who
   * owns the Account, or the one the presented key acts as. A key's session is
   * named by the key's id.
   */
  session: SessionRow;
  account: AccountRow;
  database: D1Database | null;
  /** The key the request presented, or null when a browser's session admitted it. */
  credential: Credential | null;
}

export interface RequestContext {
  /** Every live session the browser holds, the current one first. */
  signedIn(): Promise<SessionRow[]>;
  /** The person the browser is now, or null when it is signed in as nobody. */
  session(): Promise<SessionRow | null>;
  /** The current session, or a refusal when there is none. */
  requiredSession(): Promise<SessionRow>;
  /**
   * The Account and the session of whichever person signed in on this browser
   * owns it, whatever its state. A tab keeps working on the Account it opened
   * after another tab switches to someone else. A request that presents a key
   * of the Account in its Authorization header is the person that key acts
   * as, whatever the browser holds.
   */
  owner(accountId: string): Promise<{ session: SessionRow; account: AccountRow; credential: Credential | null }>;
  account(accountId: string): Promise<AccountAccess>;
  accountKey(accountId: string): Promise<CryptoKey>;
  activeAccountDatabase(accountId: string): Promise<D1Database | null>;
}

/** The Account D1 of an active Account, reached without a session, or null when the Account cannot be served. */
export const activeAccountDatabase = async (env: Bindings, accountId: string): Promise<D1Database | null> => {
  const account = await controlDatabase(env.CONTROL_DB).select({
    databaseId: accounts.databaseId,
    bindingName: accounts.bindingName,
  }).from(accounts).where(and(
    eq(accounts.id, accountId),
    eq(accounts.status, 'active'),
  )).get();
  if (!account) return null;
  try {
    return (await createDatabaseAccess(env).open({
      kind: 'organization',
      bindingName: account.bindingName,
      databaseId: account.databaseId,
    })).raw;
  } catch (error) {
    if (error instanceof DatabaseBindingUnavailableError) return null;
    throw error;
  }
};

export const createRequestContext = (request: Request, env: Bindings): RequestContext => {
  const databases = createDatabaseAccess(env);
  let live: Promise<SessionRow[]> | undefined;
  const signedIn = (): Promise<SessionRow[]> => {
    live ??= (async () => {
      const ids = browserSessionIds(request.headers.get('Cookie'));
      if (ids.length === 0) return [];
      const rows = await controlDatabase(env.CONTROL_DB).select({
        id: sessions.id,
        identity_id: sessions.identityId,
        email: identities.email,
        display_name: identities.displayName,
      }).from(sessions).innerJoin(identities, eq(identities.id, sessions.identityId)).where(and(
        inArray(sessions.id, ids),
        gt(sessions.expiresAt, now()),
        isNull(sessions.revokedAt),
      )).all();
      return ids.flatMap((id) => rows.filter((row) => row.id === id));
    })();
    return live;
  };
  const session = async (): Promise<SessionRow | null> => (await signedIn())[0] ?? null;
  const requiredSession = async (): Promise<SessionRow> => {
    const current = await session();
    if (!current) throw unauthenticated();
    return current;
  };
  /** The Account's database, opened once for a request, or null when this Worker holds no binding for it. */
  const opened = async (account: AccountRow): Promise<D1Database | null> => {
    try {
      return (await databases.open({ kind: 'organization', bindingName: account.binding_name, databaseId: account.database_id })).raw;
    } catch (error) {
      if (error instanceof DatabaseBindingUnavailableError) return null;
      throw error;
    }
  };
  /**
   * Who a presented key is. A key is kept in its Account's own database, so
   * the Account the route names is opened to read it: a key of another
   * Account is simply not found there.
   */
  const keyed = async (accountId: string, presented: string): Promise<{ session: SessionRow; account: AccountRow; credential: Credential }> => {
    const row = await controlDatabase(env.CONTROL_DB).select({
      id: accounts.id,
      name: accounts.name,
      status: accounts.status,
      database_id: accounts.databaseId,
      binding_name: accounts.bindingName,
    }).from(accounts).where(eq(accounts.id, accountId)).get();
    if (!row) throw unauthenticated();
    const database = await opened(row);
    if (!database) throw databaseUnavailable();
    const admission = await admit({ control: env.CONTROL_DB, accountId, database, presented, at: new Date(now()) });
    if (!admission.admitted && admission.reason === 'departed') throw noAccess('この鍵の持ち主は、このアカウントに参加していません。');
    if (!admission.admitted) throw unauthenticated();
    const person = await personOfIdentity(env.CONTROL_DB, admission.credential.identityId);
    if (!person) throw unauthenticated();
    return {
      session: { id: admission.credential.id, identity_id: person.identityId, email: person.email, display_name: person.displayName },
      account: row,
      credential: admission.credential,
    };
  };
  const owner = async (accountId: string): Promise<{ session: SessionRow; account: AccountRow; credential: Credential | null }> => {
    const presented = presentedToken(request);
    if (presented) return keyed(accountId, presented);
    const people = await signedIn();
    if (people.length === 0) throw unauthenticated();
    const access = await controlDatabase(env.CONTROL_DB).select({
      identityId: accountIdentities.identityId,
      id: accounts.id,
      name: accounts.name,
      status: accounts.status,
      database_id: accounts.databaseId,
      binding_name: accounts.bindingName,
    }).from(accountIdentities).innerJoin(accounts, eq(accounts.id, accountIdentities.accountId))
      .where(and(
        inArray(accountIdentities.identityId, people.map((person) => person.identity_id)),
        eq(accountIdentities.accountId, accountId),
        eq(accountIdentities.state, 'active'),
      ))
      .get();
    const person = access && people.find((candidate) => candidate.identity_id === access.identityId);
    if (!access || !person) throw noAccess('このアカウントへのアクセス権がありません。');
    const { id, name, status, database_id, binding_name } = access;
    return { session: person, account: { id, name, status, database_id, binding_name }, credential: null };
  };

  return {
    signedIn,
    session,
    requiredSession,
    owner,
    async account(accountId) {
      const { session: currentSession, account: access, credential } = await owner(accountId);
      if (access.status !== 'active') throw accountUnavailable('このアカウントは現在利用できません。');
      return {
        session: currentSession,
        account: access,
        database: await opened(access),
        credential,
      };
    },
    accountKey: (accountId) => accountKeyFor(env, accountId),
    activeAccountDatabase: (accountId) => activeAccountDatabase(env, accountId),
  };
};
