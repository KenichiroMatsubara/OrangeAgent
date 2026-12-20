/**
 * The one door every key of an Account comes in by.
 *
 * An Account has two kinds of key: an Operator Token, which a person's own CLI
 * or app holds, and an Access Token, which the 接続 screen issues under a name.
 * Both act as a person of the Account and reach every API the Account has,
 * whichever route is called: the API the screens use, the MCP Server, and the
 * socket a computer holds open. Nothing past this door asks which kind of key
 * it was in order to decide what the caller may do.
 *
 * A key is only ever as good as the person it acts as: that is checked on
 * every call, and the person who is removed takes their keys with them.
 */

import { and, asc, eq } from 'drizzle-orm';

import { accessTokenHash } from './access-token';
import { authenticateOperatorToken, operatorTokenStands } from './operator';
import { accessTokens, operatorTokens } from './storage/account-schema';
import { accountIdentities, identities } from './storage/control-schema';
import { accountDatabase, controlDatabase, type AccountDatabase } from './storage/database';

export interface Credential {
  kind: 'operator' | 'access';
  /** The key's own id, which its calls are recorded and its browser is kept under. */
  id: string;
  /** What the 接続 screen calls it: an Access Token's name, or the app an Operator Token was approved for. */
  name: string | null;
  /** The person of the Account the key acts as. */
  identityId: string;
}

export type Admission =
  | { admitted: true; credential: Credential }
  /** `unrecognised`: no such key, or it has expired. `departed`: the person it acts as is no longer in the Account. */
  | { admitted: false; reason: 'unrecognised' | 'departed' };

const activeIdentity = async (control: D1Database, accountId: string, identityId: string): Promise<boolean> => {
  const row = await controlDatabase(control).select({ state: accountIdentities.state }).from(accountIdentities).where(and(
    eq(accountIdentities.accountId, accountId),
    eq(accountIdentities.identityId, identityId),
    eq(accountIdentities.state, 'active'),
  )).get();
  return Boolean(row);
};

/** The person who has been in the Account longest, whom a key issued before keys recorded their issuer acts as. */
const firstPerson = async (control: D1Database, accountId: string): Promise<string | null> => {
  const row = await controlDatabase(control).select({ identityId: accountIdentities.identityId }).from(accountIdentities).where(and(
    eq(accountIdentities.accountId, accountId),
    eq(accountIdentities.state, 'active'),
  )).orderBy(asc(accountIdentities.createdAt), asc(accountIdentities.identityId)).get();
  return row?.identityId ?? null;
};

/**
 * Admits the presented key to the Account, or says why not, and records that
 * it was used. Every entrance that takes a key asks here and nowhere else.
 */
export const admit = async (input: {
  control: D1Database;
  accountId: string;
  database: D1Database;
  presented: string;
  at: Date;
}): Promise<Admission> => {
  const db = accountDatabase(input.database);
  const timestamp = input.at.toISOString();
  const access = await db.select({ id: accessTokens.id, name: accessTokens.name, identityId: accessTokens.identityId })
    .from(accessTokens).where(eq(accessTokens.tokenHash, await accessTokenHash(input.presented))).get();
  if (access) {
    const identityId = access.identityId ?? await firstPerson(input.control, input.accountId);
    if (!identityId || !await activeIdentity(input.control, input.accountId, identityId)) return { admitted: false, reason: 'departed' };
    await db.update(accessTokens).set({ lastUsedAt: timestamp, updatedAt: timestamp }).where(eq(accessTokens.id, access.id)).run();
    return { admitted: true, credential: { kind: 'access', id: access.id, name: access.name, identityId } };
  }
  const operator = await authenticateOperatorToken({ db, presented: input.presented, at: input.at });
  if (!operator) return { admitted: false, reason: 'unrecognised' };
  if (!await activeIdentity(input.control, input.accountId, operator.identityId)) return { admitted: false, reason: 'departed' };
  const held = await db.update(operatorTokens).set({ lastUsedAt: timestamp, updatedAt: timestamp }).where(eq(operatorTokens.id, operator.id))
    .returning({ clientName: operatorTokens.clientName }).get();
  return { admitted: true, credential: { kind: 'operator', id: operator.id, name: held?.clientName ?? null, identityId: operator.identityId } };
};

/** The person a key acts as, as their sign-in names them. */
export const personOfIdentity = async (control: D1Database, identityId: string): Promise<{ identityId: string; email: string; displayName: string } | null> => {
  const row = await controlDatabase(control).select({ email: identities.email, displayName: identities.displayName })
    .from(identities).where(eq(identities.id, identityId)).get();
  return row ? { identityId, email: row.email, displayName: row.displayName } : null;
};

/**
 * Whether a key still stands: it was not revoked and, for one that expires,
 * its time is not behind it. A computer connected as the Local Agent presented
 * its key once, when it connected, so this is asked before each task is handed it.
 */
export const stands = async (input: { db: AccountDatabase; keyId: string; at: Date }): Promise<boolean> => {
  if (await operatorTokenStands({ db: input.db, tokenId: input.keyId, at: input.at })) return true;
  return Boolean(await input.db.select({ id: accessTokens.id }).from(accessTokens).where(eq(accessTokens.id, input.keyId)).get());
};
