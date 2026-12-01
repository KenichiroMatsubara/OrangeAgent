/**
 * The Account's Artifacts: small apps the agent writes, each one HTML page
 * with documents of its own.
 *
 * Everything is kept in the Account's D1. A page is one file, kept revision
 * by revision in `artifact_revisions`, the newest twenty. Its documents are
 * JSON objects in `artifact_documents`, in collections the page names; every
 * read and write here names the Artifact, so one never reaches another's.
 * The product owns that one table for every Artifact, so an Artifact needs
 * no table, no migration, and nothing outside the Account's database: the
 * same Time Travel restore brings back its page and its documents.
 *
 * A page asks for its documents through the screen that shows it, and the
 * agent through `artifact.query` and `artifact.save`; both are read by
 * `artifactData`, which refuses what is malformed in words whoever wrote the
 * request can correct.
 */

import { and, asc, desc, eq, lte, or, sql, type SQL } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import {
  ARTIFACT_COMPARISONS,
  ARTIFACT_CONDITIONS,
  ARTIFACT_DATA_BYTES,
  ARTIFACT_DOCUMENT_BYTES,
  ARTIFACT_LIST_DEFAULT,
  ARTIFACT_LIST_MOST,
  ARTIFACT_PAGE_BYTES,
  ARTIFACT_REVISIONS_KEPT,
  ARTIFACT_TITLE_LIMIT,
  ARTIFACT_WRITE_OPERATIONS,
  isArtifactCollection,
  isArtifactDocumentId,
  isArtifactField,
  isArtifactName,
  type Artifact,
  type ArtifactChange,
  type ArtifactComparison,
  type ArtifactDataRequest,
  type ArtifactDetail,
  type ArtifactDocument,
  type ArtifactGet,
  type ArtifactList,
  type ArtifactListing,
  type ArtifactValue,
  type ArtifactWrite,
  type ArtifactWritten,
} from '@mail/domain';

import { now } from './clock';
import { conflict, invalid, notFound } from './refusal';
import type { AccountDatabase } from './storage/database';
import { artifactDocuments, artifactRevisions, artifacts } from './storage/account-schema';

type ArtifactRow = typeof artifacts.$inferSelect;
type DocumentRow = typeof artifactDocuments.$inferSelect;

const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

const artifactOf = (row: ArtifactRow): Artifact => ({
  id: row.id, name: row.name, title: row.title, revision: row.revision, dataBytes: row.dataBytes, createdAt: row.createdAt, updatedAt: row.updatedAt,
});

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** A document's body as the object it was written as; a body nothing here wrote reads as an empty one. */
const dataOf = (body: string): Record<string, unknown> => {
  try {
    return record(JSON.parse(body)) ?? {};
  } catch {
    return {};
  }
};

const documentOf = (row: DocumentRow): ArtifactDocument => ({
  id: row.id, data: dataOf(row.body), version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt,
});

/** Every Artifact of the Account, the one changed last first. */
export const listArtifacts = async (db: AccountDatabase): Promise<Artifact[]> =>
  (await db.select().from(artifacts).orderBy(desc(artifacts.updatedAt), asc(artifacts.name)).all()).map(artifactOf);

const named = async (db: AccountDatabase, name: string): Promise<ArtifactRow> => {
  const row = await db.select().from(artifacts).where(eq(artifacts.name, name.trim())).get();
  if (!row) throw notFound(`No Artifact is named ${name.trim() || '(nothing)'}.`);
  return row;
};

export const artifactDetail = async (db: AccountDatabase, name: string): Promise<ArtifactDetail> => {
  const row = await named(db, name);
  const [revisions, collections] = await Promise.all([
    db.select({
      revision: artifactRevisions.revision, title: artifactRevisions.title, createdAt: artifactRevisions.createdAt,
      size: sql<number>`length(cast(${artifactRevisions.html} as blob))`,
    }).from(artifactRevisions).where(eq(artifactRevisions.artifactId, row.id)).orderBy(desc(artifactRevisions.revision)).all(),
    db.select({ collection: artifactDocuments.collection, documents: sql<number>`count(*)` })
      .from(artifactDocuments).where(eq(artifactDocuments.artifactId, row.id))
      .groupBy(artifactDocuments.collection).orderBy(asc(artifactDocuments.collection)).all(),
  ]);
  return { ...artifactOf(row), revisions, collections };
};

/** An Artifact's page as it was written: the revision shown, or an earlier one that is still kept. */
export const artifactPage = async (db: AccountDatabase, name: string, revision?: number): Promise<{ artifact: Artifact; revision: number; html: string }> => {
  const row = await named(db, name);
  const wanted = revision ?? row.revision;
  const page = await db.select({ html: artifactRevisions.html }).from(artifactRevisions)
    .where(and(eq(artifactRevisions.artifactId, row.id), eq(artifactRevisions.revision, wanted))).get();
  if (!page) throw notFound(`Revision ${wanted} of ${row.name} is not kept.`);
  return { artifact: artifactOf(row), revision: wanted, html: page.html };
};

/** A page to write, read from what was sent, or a refusal that says what to correct. */
export const artifactPageCall = (input: Record<string, unknown>): { name: string; title: string; html: string } => {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!isArtifactName(name)) throw invalid('An Artifact is named in lowercase letters, digits, and hyphens, such as visitor-log, in at most 64 characters.');
  const title = (typeof input.title === 'string' ? input.title.trim() : '') || name;
  if (title.length > ARTIFACT_TITLE_LIMIT) throw invalid(`An Artifact's title holds at most ${ARTIFACT_TITLE_LIMIT} characters.`);
  const html = typeof input.html === 'string' ? input.html : '';
  if (!html.trim()) throw invalid('An Artifact is written as html: the whole page, as one HTML file.');
  const bytes = byteLength(html);
  if (bytes > ARTIFACT_PAGE_BYTES) throw invalid(`The page holds ${bytes} bytes; an Artifact's page holds at most ${ARTIFACT_PAGE_BYTES}. Keep what it records in its documents rather than in the page.`);
  return { name, title, html };
};

/**
 * Writes an Artifact's page whole: a name not yet taken makes a new
 * Artifact, and a taken one adds a revision, which becomes the one shown.
 * Its documents are left as they are.
 */
export const writeArtifact = async (db: AccountDatabase, input: Record<string, unknown>): Promise<{ artifact: Artifact; created: boolean }> => {
  const page = artifactPageCall(input);
  const at = now();
  const existing = await db.select().from(artifacts).where(eq(artifacts.name, page.name)).get();
  if (!existing) {
    const row: ArtifactRow = { id: crypto.randomUUID(), name: page.name, title: page.title, revision: 1, dataBytes: 0, createdAt: at, updatedAt: at };
    await db.batch([
      db.insert(artifacts).values(row),
      db.insert(artifactRevisions).values({ artifactId: row.id, revision: 1, title: page.title, html: page.html, createdAt: at }),
    ]);
    return { artifact: artifactOf(row), created: true };
  }
  const revision = existing.revision + 1;
  await db.batch([
    db.update(artifacts).set({ title: page.title, revision, updatedAt: at }).where(eq(artifacts.id, existing.id)),
    db.insert(artifactRevisions).values({ artifactId: existing.id, revision, title: page.title, html: page.html, createdAt: at }),
    db.delete(artifactRevisions).where(and(eq(artifactRevisions.artifactId, existing.id), lte(artifactRevisions.revision, revision - ARTIFACT_REVISIONS_KEPT))),
  ]);
  return { artifact: artifactOf({ ...existing, title: page.title, revision, updatedAt: at }), created: false };
};

/** Shows an earlier revision again, as a new revision that holds the same page, so nothing written since is lost. */
export const restoreArtifact = async (db: AccountDatabase, name: string, revision: number): Promise<Artifact> => {
  const row = await named(db, name);
  const kept = await db.select({ title: artifactRevisions.title, html: artifactRevisions.html }).from(artifactRevisions)
    .where(and(eq(artifactRevisions.artifactId, row.id), eq(artifactRevisions.revision, revision))).get();
  if (!kept) throw notFound(`Revision ${revision} of ${row.name} is not kept.`);
  return (await writeArtifact(db, { name: row.name, title: kept.title, html: kept.html })).artifact;
};

/** Removes an Artifact with every revision of its page and every document it kept. */
export const removeArtifact = async (db: AccountDatabase, name: string): Promise<void> => {
  const row = await named(db, name);
  await db.batch([
    db.delete(artifactDocuments).where(eq(artifactDocuments.artifactId, row.id)),
    db.delete(artifactRevisions).where(eq(artifactRevisions.artifactId, row.id)),
    db.delete(artifacts).where(eq(artifacts.id, row.id)),
  ]);
};

const collectionOf = (value: unknown): string => {
  const collection = typeof value === 'string' ? value.trim() : '';
  if (!isArtifactCollection(collection)) throw invalid('collection names a collection of documents: a lowercase letter, then lowercase letters, digits, hyphens, or underscores, such as visits.');
  return collection;
};

const idOf = (value: unknown): string => {
  const id = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
  if (!isArtifactDocumentId(id)) throw invalid('id names one document: text of up to 128 characters, with no space around it.');
  return id;
};

const versionOf = (value: unknown): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw invalid('version is the version a document was read at, a whole number; 0 means the document must not exist yet.');
  return value;
};

const whole = (value: unknown, name: string, most: number): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw invalid(`${name} is a whole number.`);
  return Math.min(value, most);
};

const isValue = (value: unknown): value is ArtifactValue =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

const whereOf = (value: unknown): ArtifactList['where'] => {
  if (value === undefined || value === null) return undefined;
  const fields = record(value);
  if (!fields) throw invalid('where is an object of field: value, such as { "status": "open" }, or field: { "gte": 10 }.');
  const entries = Object.entries(fields);
  if (entries.length > ARTIFACT_CONDITIONS) throw invalid(`where names at most ${ARTIFACT_CONDITIONS} fields.`);
  return Object.fromEntries(entries.map(([field, condition]) => {
    if (!isArtifactField(field)) throw invalid(`${field} is not a field where can name: name a field of the document, such as status or owner.name.`);
    if (isValue(condition)) return [field, condition];
    const comparisons = record(condition);
    const names = comparisons ? Object.keys(comparisons) : [];
    if (!comparisons || !names.length || names.some((name) => !(ARTIFACT_COMPARISONS as readonly string[]).includes(name)) || !Object.values(comparisons).every(isValue)) {
      throw invalid(`${field} is compared with a text, a number, true, false, or null, or with { ${ARTIFACT_COMPARISONS.join(', ')} } of them.`);
    }
    return [field, comparisons as Partial<Record<ArtifactComparison, ArtifactValue>>];
  }));
};

const dataBody = (value: unknown, what: string): Record<string, unknown> => {
  const data = record(value);
  if (!data) throw invalid(`data is the document ${what}: a JSON object.`);
  return data;
};

const changeOf = (value: unknown): ArtifactChange => {
  const change = record(value);
  const op = change?.op;
  if (!change || (op !== 'set' && op !== 'update' && op !== 'delete')) throw invalid('Each change has op: set, update, or delete.');
  const collection = collectionOf(change.collection);
  const version = versionOf(change.version);
  const versioned = version === undefined ? {} : { version };
  if (op === 'delete') return { op, collection, id: idOf(change.id), ...versioned };
  if (op === 'update') return { op, collection, id: idOf(change.id), data: dataBody(change.data, 'fields to change'), ...versioned };
  return { op, collection, ...(change.id === undefined || change.id === null ? {} : { id: idOf(change.id) }), data: dataBody(change.data, 'to write'), ...versioned };
};

/** What is asked of an Artifact's documents, read from what a page or a tool sent, or a refusal that says what to correct. */
export const artifactDataRequest = (input: unknown): ArtifactDataRequest => {
  const request = record(input);
  const op = request?.op;
  if (!request || (op !== 'get' && op !== 'list' && op !== 'write')) throw invalid('A request has op: get, list, or write.');
  if (op === 'get') return { op, collection: collectionOf(request.collection), id: idOf(request.id) };
  if (op === 'list') {
    const where = whereOf(request.where);
    const orderBy = typeof request.orderBy === 'string' && request.orderBy.trim() ? request.orderBy.trim() : undefined;
    if (orderBy !== undefined && !isArtifactField(orderBy)) throw invalid('orderBy names a field of the document, such as date.');
    const limit = whole(request.limit, 'limit', ARTIFACT_LIST_MOST);
    const offset = whole(request.offset, 'offset', Number.MAX_SAFE_INTEGER);
    return {
      op, collection: collectionOf(request.collection),
      ...(where ? { where } : {}), ...(orderBy ? { orderBy } : {}), ...(request.descending === true ? { descending: true } : {}),
      ...(limit === undefined ? {} : { limit }), ...(offset === undefined ? {} : { offset }),
    };
  }
  if (!Array.isArray(request.changes) || !request.changes.length) throw invalid('A write has changes: one or more of { op, collection, id, data }.');
  if (request.changes.length > ARTIFACT_WRITE_OPERATIONS) throw invalid(`A write makes at most ${ARTIFACT_WRITE_OPERATIONS} changes; make the rest in another.`);
  return { op, changes: request.changes.map(changeOf) };
};

const field = (path: string): SQL => sql`json_extract(${artifactDocuments.body}, ${`$.${path}`})`;

const COMPARED: Readonly<Record<ArtifactComparison, string>> = { eq: 'IS', ne: 'IS NOT', gt: '>', gte: '>=', lt: '<', lte: '<=' };

/** A value as SQLite compares it with what json_extract answers: true and false are 1 and 0 there. */
const bound = (value: ArtifactValue): string | number | null => (typeof value === 'boolean' ? Number(value) : value);

const conditionsOf = (where: NonNullable<ArtifactList['where']>): SQL[] => Object.entries(where).flatMap(([path, condition]) => {
  const comparisons: Partial<Record<ArtifactComparison, ArtifactValue>> = isValue(condition) ? { eq: condition } : condition;
  return (Object.entries(comparisons) as Array<[ArtifactComparison, ArtifactValue]>)
    .map(([comparison, value]) => sql`${field(path)} ${sql.raw(COMPARED[comparison])} ${bound(value)}`);
});

const getDocument = async (db: AccountDatabase, artifactId: string, request: ArtifactGet): Promise<ArtifactDocument | null> => {
  const row = await db.select().from(artifactDocuments)
    .where(and(eq(artifactDocuments.artifactId, artifactId), eq(artifactDocuments.collection, request.collection), eq(artifactDocuments.id, request.id))).get();
  return row ? documentOf(row) : null;
};

const listDocuments = async (db: AccountDatabase, artifactId: string, request: ArtifactList): Promise<ArtifactListing> => {
  const limit = request.limit || ARTIFACT_LIST_DEFAULT;
  const direction = request.descending ? desc : asc;
  const reads = Boolean(request.where && Object.keys(request.where).length) || request.orderBy !== undefined;
  const rows = await db.select().from(artifactDocuments)
    .where(and(
      eq(artifactDocuments.artifactId, artifactId),
      eq(artifactDocuments.collection, request.collection),
      // A body nothing here wrote is passed over rather than failing the listing that reads into it.
      ...(reads ? [sql`json_valid(${artifactDocuments.body})`] : []),
      ...(request.where ? conditionsOf(request.where) : []),
    ))
    .orderBy(...(request.orderBy ? [direction(field(request.orderBy))] : []), direction(artifactDocuments.createdAt), direction(artifactDocuments.id))
    .limit(limit + 1).offset(request.offset ?? 0).all();
  return { documents: rows.slice(0, limit).map(documentOf), more: rows.length > limit };
};

/** How many documents one statement reads by name: each takes two of the hundred values D1 lets a statement bind. */
const READ_AT_ONCE = 40;

const keyOf = (collection: string, id: string): string => `${collection}\u0000${id}`;

interface Held {
  collection: string;
  id: string;
  body: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Applies a write's changes together. Each is worked out against the
 * documents as they were read a moment before, a change seeing the ones
 * before it, so a refusal — a version that no longer holds, a document that
 * is not there to update, too much to keep — leaves every document as it was.
 */
const writeDocuments = async (db: AccountDatabase, artifact: ArtifactRow, request: ArtifactWrite): Promise<ArtifactWritten> => {
  const at = now();
  const changes = request.changes.map((change) => (change.op === 'set' && change.id === undefined ? { ...change, id: crypto.randomUUID() } : change) as ArtifactChange & { id: string });
  const names = [...new Map(changes.map((change) => [keyOf(change.collection, change.id), change])).values()];
  const before = new Map<string, Held>();
  for (let start = 0; start < names.length; start += READ_AT_ONCE) {
    const rows = await db.select().from(artifactDocuments).where(and(
      eq(artifactDocuments.artifactId, artifact.id),
      or(...names.slice(start, start + READ_AT_ONCE).map((change) => and(eq(artifactDocuments.collection, change.collection), eq(artifactDocuments.id, change.id)))),
    )).all();
    for (const row of rows) before.set(keyOf(row.collection, row.id), row);
  }
  const after = new Map<string, Held | null>(before);
  const written = changes.map((change): Held | null => {
    const key = keyOf(change.collection, change.id);
    const held = after.get(key) ?? null;
    if (change.version !== undefined && (held?.version ?? 0) !== change.version) {
      throw conflict(`${change.collection}/${change.id} is at version ${held?.version ?? 0}, not ${change.version}: it was changed since it was read. Read it again.`);
    }
    if (change.op === 'delete') {
      after.set(key, null);
      return null;
    }
    if (change.op === 'update' && !held) throw notFound(`${change.collection}/${change.id} is not there to update; write it with set.`);
    const body = JSON.stringify(change.op === 'update' && held ? { ...dataOf(held.body), ...change.data } : change.data);
    const bytes = byteLength(body);
    if (bytes > ARTIFACT_DOCUMENT_BYTES) throw invalid(`${change.collection}/${change.id} holds ${bytes} bytes; a document holds at most ${ARTIFACT_DOCUMENT_BYTES}. Split it into more documents.`);
    const next: Held = { collection: change.collection, id: change.id, body, version: (held?.version ?? 0) + 1, createdAt: held?.createdAt ?? at, updatedAt: at };
    after.set(key, next);
    return next;
  });
  const grown = [...after].reduce((total, [key, held]) => total + (held ? byteLength(held.body) : 0) - byteLength(before.get(key)?.body ?? ''), 0);
  if (grown > 0 && artifact.dataBytes + grown > ARTIFACT_DATA_BYTES) {
    throw invalid(`${artifact.name} would keep ${artifact.dataBytes + grown} bytes of documents; an Artifact keeps at most ${ARTIFACT_DATA_BYTES}. Delete documents it no longer needs.`);
  }
  const statements = [...after].flatMap(([key, held]): BatchItem<'sqlite'>[] => {
    const was = before.get(key);
    if (held === null) {
      return was ? [db.delete(artifactDocuments).where(and(eq(artifactDocuments.artifactId, artifact.id), eq(artifactDocuments.collection, was.collection), eq(artifactDocuments.id, was.id)))] : [];
    }
    if (was && was.body === held.body && was.version === held.version) return [];
    return [db.insert(artifactDocuments).values({ artifactId: artifact.id, ...held }).onConflictDoUpdate({
      target: [artifactDocuments.artifactId, artifactDocuments.collection, artifactDocuments.id],
      set: { body: held.body, version: held.version, updatedAt: held.updatedAt },
    })];
  });
  await db.batch([
    db.update(artifacts).set({ dataBytes: sql`max(0, ${artifacts.dataBytes} + ${grown})`, updatedAt: at }).where(eq(artifacts.id, artifact.id)),
    ...statements,
  ]);
  return { documents: written.map((held) => (held ? { id: held.id, data: dataOf(held.body), version: held.version, createdAt: held.createdAt, updatedAt: held.updatedAt } : null)) };
};

/** Answers one request about one Artifact's documents, and about no other's. */
export const artifactData = async (db: AccountDatabase, name: string, input: unknown): Promise<ArtifactDocument | null | ArtifactListing | ArtifactWritten> => {
  const request = artifactDataRequest(input);
  const artifact = await named(db, name);
  if (request.op === 'get') return getDocument(db, artifact.id, request);
  if (request.op === 'list') return listDocuments(db, artifact.id, request);
  return writeDocuments(db, artifact, request);
};

/**
 * `artifact.read`: with no name, every Artifact the Account has; with one,
 * its page as it is written and the collections its documents are in, which
 * is what the agent reads before it rewrites the page.
 */
export const readArtifact = async (db: AccountDatabase, input: Record<string, unknown>): Promise<unknown> => {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    return { artifacts: (await listArtifacts(db)).map((artifact) => ({ name: artifact.name, title: artifact.title, revision: artifact.revision, updatedAt: artifact.updatedAt })) };
  }
  const [detail, page] = await Promise.all([artifactDetail(db, name), artifactPage(db, name)]);
  return { name: detail.name, title: detail.title, revision: detail.revision, collections: detail.collections, dataBytes: detail.dataBytes, html: page.html };
};

/** `artifact.query`: one document by its id, or a collection's documents, filtered and ordered as asked. */
export const queryArtifact = async (db: AccountDatabase, input: Record<string, unknown>): Promise<unknown> => {
  const { name, ...rest } = input;
  const read = rest.id === undefined || rest.id === null ? { ...rest, op: 'list' } : { collection: rest.collection, id: rest.id, op: 'get' };
  const answer = await artifactData(db, typeof name === 'string' ? name : '', read);
  return read.op === 'get' ? { document: answer } : answer;
};

export type ArtifactWriteName = 'artifact.write' | 'artifact.save';

/** Reads one write's arguments, as it is performed now or planned and performed later, refusing what is malformed. */
export const artifactWriteCall = (tool: ArtifactWriteName, input: Record<string, unknown>): Record<string, unknown> => {
  if (tool === 'artifact.write') return { ...artifactPageCall(input) };
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!isArtifactName(name)) throw invalid('artifact.save requires name, the Artifact whose documents it changes.');
  const write = artifactDataRequest({ op: 'write', changes: input.changes });
  return { name, changes: write.op === 'write' ? write.changes : [] };
};

export const performArtifactWrite = async (db: AccountDatabase, tool: ArtifactWriteName, call: Record<string, unknown>): Promise<unknown> => {
  if (tool === 'artifact.write') {
    const { artifact, created } = await writeArtifact(db, call);
    return {
      written: { name: artifact.name, title: artifact.title, revision: artifact.revision },
      created,
      note: 'It is on the アーティファクト screen, and in a conversation it is offered below your answer as a card that opens it. Say what you made; do not write a link to it.',
    };
  }
  return artifactData(db, String(call.name), { op: 'write', changes: call.changes });
};
