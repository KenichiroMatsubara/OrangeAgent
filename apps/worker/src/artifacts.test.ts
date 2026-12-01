import { ARTIFACT_DATA_BYTES, ARTIFACT_DOCUMENT_BYTES, ARTIFACT_PAGE_BYTES, ARTIFACT_REVISIONS_KEPT, type ArtifactDocument, type ArtifactListing, type ArtifactWritten } from '@mail/domain';
import { afterEach, describe, expect, it } from 'vitest';

import { createMigratedTestD1, type TestD1Database } from '../test/d1';
import { artifactData, artifactDetail, artifactPage, listArtifacts, performArtifactWrite, artifactWriteCall, queryArtifact, readArtifact, removeArtifact, restoreArtifact, writeArtifact } from './artifacts';
import { accountDatabase, type AccountDatabase } from './storage/database';

let opened: TestD1Database | undefined;

afterEach(() => {
  opened?.close();
  opened = undefined;
});

const open = (): AccountDatabase => {
  opened = createMigratedTestD1('organization');
  return accountDatabase(opened.binding);
};

const page = (body: string): string => `<!doctype html><html><body>${body}</body></html>`;

const make = async (db: AccountDatabase, name = 'visitor-log'): Promise<void> => {
  await writeArtifact(db, { name, title: '来客の記録', html: page('v1') });
};

const write = async (db: AccountDatabase, changes: unknown[], name = 'visitor-log'): Promise<ArtifactWritten> =>
  await artifactData(db, name, { op: 'write', changes }) as ArtifactWritten;

const list = async (db: AccountDatabase, request: Record<string, unknown>, name = 'visitor-log'): Promise<ArtifactListing> =>
  await artifactData(db, name, { op: 'list', collection: 'visits', ...request }) as ArtifactListing;

describe('an Artifact’s page', () => {
  it('is made under a new name and rewritten under a taken one, keeping its documents', async () => {
    const db = open();
    const made = await writeArtifact(db, { name: 'visitor-log', title: '来客の記録', html: page('v1') });
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { who: '田中' } }]);
    const rewritten = await writeArtifact(db, { name: 'visitor-log', title: '来客簿', html: page('v2') });

    expect(made).toMatchObject({ created: true, artifact: { name: 'visitor-log', revision: 1 } });
    expect(rewritten).toMatchObject({ created: false, artifact: { title: '来客簿', revision: 2 } });
    expect((await artifactPage(db, 'visitor-log')).html).toBe(page('v2'));
    expect((await artifactPage(db, 'visitor-log', 1)).html).toBe(page('v1'));
    expect(await artifactData(db, 'visitor-log', { op: 'get', collection: 'visits', id: 'a' })).toMatchObject({ data: { who: '田中' } });
    expect(await listArtifacts(db)).toHaveLength(1);
  });

  it('keeps only its newest revisions', async () => {
    const db = open();
    for (let index = 1; index <= ARTIFACT_REVISIONS_KEPT + 2; index += 1) await writeArtifact(db, { name: 'notes', title: 'メモ', html: page(`v${index}`) });

    const detail = await artifactDetail(db, 'notes');

    expect(detail.revision).toBe(ARTIFACT_REVISIONS_KEPT + 2);
    expect(detail.revisions.map((revision) => revision.revision)).toEqual(Array.from({ length: ARTIFACT_REVISIONS_KEPT }, (_, index) => ARTIFACT_REVISIONS_KEPT + 2 - index));
    await expect(artifactPage(db, 'notes', 1)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('brings an earlier revision back as a new one', async () => {
    const db = open();
    await make(db);
    await writeArtifact(db, { name: 'visitor-log', title: '来客簿', html: page('v2') });

    const restored = await restoreArtifact(db, 'visitor-log', 1);

    expect(restored).toMatchObject({ revision: 3, title: '来客の記録' });
    expect((await artifactPage(db, 'visitor-log')).html).toBe(page('v1'));
    expect((await artifactPage(db, 'visitor-log', 2)).html).toBe(page('v2'));
  });

  it('refuses a name that is not lowercase letters, digits, and hyphens, an empty page, and one too large', async () => {
    const db = open();

    await expect(writeArtifact(db, { name: 'Visitor Log', title: 't', html: page('x') })).rejects.toMatchObject({ code: 'invalid' });
    await expect(writeArtifact(db, { name: 'log', title: 't', html: '  ' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(writeArtifact(db, { name: 'log', title: 't', html: 'x'.repeat(ARTIFACT_PAGE_BYTES + 1) })).rejects.toMatchObject({ code: 'invalid' });
    expect(await listArtifacts(db)).toEqual([]);
  });

  it('is removed with its revisions and its documents', async () => {
    const db = open();
    await make(db);
    await write(db, [{ op: 'set', collection: 'visits', data: { who: '田中' } }]);

    await removeArtifact(db, 'visitor-log');

    expect(await listArtifacts(db)).toEqual([]);
    expect(opened?.rows('SELECT 1 FROM artifact_revisions')).toEqual([]);
    expect(opened?.rows('SELECT 1 FROM artifact_documents')).toEqual([]);
    await expect(artifactDetail(db, 'visitor-log')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('an Artifact’s documents', () => {
  it('are written, merged, and removed, each write counting the document’s version', async () => {
    const db = open();
    await make(db);

    const [added] = (await write(db, [{ op: 'set', collection: 'visits', data: { who: '田中', count: 1 } }])).documents;
    const [updated] = (await write(db, [{ op: 'update', collection: 'visits', id: added?.id, data: { count: 2 } }])).documents;
    const removed = await write(db, [{ op: 'delete', collection: 'visits', id: added?.id }]);

    expect(added).toMatchObject({ version: 1, data: { who: '田中', count: 1 } });
    expect(added?.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(updated).toMatchObject({ id: added?.id, version: 2, data: { who: '田中', count: 2 }, createdAt: added?.createdAt });
    expect(removed.documents).toEqual([null]);
    expect(await artifactData(db, 'visitor-log', { op: 'get', collection: 'visits', id: added?.id })).toBeNull();
  });

  it('are listed oldest first, filtered by their fields, ordered by one, a page at a time', async () => {
    const db = open();
    await make(db);
    await write(db, [
      { op: 'set', collection: 'visits', id: 'a', data: { who: '田中', count: 3, done: true, owner: { name: '佐藤' } } },
      { op: 'set', collection: 'visits', id: 'b', data: { who: '鈴木', count: 10, done: false } },
      { op: 'set', collection: 'visits', id: 'c', data: { who: '高橋', count: 7, done: true, note: null } },
      { op: 'set', collection: 'others', id: 'z', data: { who: '他' } },
    ]);
    const ids = (listing: ArtifactListing): string[] => listing.documents.map((document) => document.id);

    expect(ids(await list(db, {}))).toEqual(['a', 'b', 'c']);
    expect(ids(await list(db, { where: { who: '鈴木' } }))).toEqual(['b']);
    expect(ids(await list(db, { where: { done: true } }))).toEqual(['a', 'c']);
    expect(ids(await list(db, { where: { count: { gte: 7 } } }))).toEqual(['b', 'c']);
    expect(ids(await list(db, { where: { count: { gt: 3, lt: 10 } } }))).toEqual(['c']);
    expect(ids(await list(db, { where: { who: { ne: '田中' } } }))).toEqual(['b', 'c']);
    expect(ids(await list(db, { where: { 'owner.name': '佐藤' } }))).toEqual(['a']);
    expect(ids(await list(db, { where: { missing: null } }))).toEqual(['a', 'b', 'c']);
    expect(ids(await list(db, { orderBy: 'count', descending: true }))).toEqual(['b', 'c', 'a']);
    expect(await list(db, { limit: 2 })).toMatchObject({ more: true, documents: [{ id: 'a' }, { id: 'b' }] });
    expect(await list(db, { limit: 2, offset: 2 })).toMatchObject({ more: false, documents: [{ id: 'c' }] });
  });

  it('belong to their Artifact alone', async () => {
    const db = open();
    await make(db, 'one');
    await make(db, 'two');
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { of: 'one' } }], 'one');
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { of: 'two' } }], 'two');

    expect((await list(db, {}, 'one')).documents).toMatchObject([{ data: { of: 'one' } }]);
    expect((await list(db, {}, 'two')).documents).toMatchObject([{ data: { of: 'two' } }]);
    await removeArtifact(db, 'one');
    expect((await list(db, {}, 'two')).documents).toHaveLength(1);
  });

  it('are left as they were when one change of a write is refused', async () => {
    const db = open();
    await make(db);
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { count: 1 } }]);

    await expect(write(db, [
      { op: 'set', collection: 'visits', id: 'b', data: { count: 2 } },
      { op: 'update', collection: 'visits', id: 'nobody', data: { count: 3 } },
    ])).rejects.toMatchObject({ code: 'not_found' });

    expect((await list(db, {})).documents.map((document) => document.id)).toEqual(['a']);
  });

  it('are changed by a write that names a version only while they still have it', async () => {
    const db = open();
    await make(db);
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { count: 1 } }]);
    await write(db, [{ op: 'update', collection: 'visits', id: 'a', data: { count: 2 } }]);

    await expect(write(db, [{ op: 'update', collection: 'visits', id: 'a', data: { count: 9 }, version: 1 }])).rejects.toMatchObject({ code: 'conflict' });
    await expect(write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { count: 9 }, version: 0 }])).rejects.toMatchObject({ code: 'conflict' });
    const [current] = (await write(db, [{ op: 'update', collection: 'visits', id: 'a', data: { count: 3 }, version: 2 }])).documents;

    expect(current).toMatchObject({ version: 3, data: { count: 3 } });
  });

  it('see the changes before them in the same write', async () => {
    const db = open();
    await make(db);

    const written = await write(db, [
      { op: 'set', collection: 'visits', id: 'a', data: { count: 1 } },
      { op: 'update', collection: 'visits', id: 'a', data: { who: '田中' } },
    ]);

    expect(written.documents[1]).toMatchObject({ version: 2, data: { count: 1, who: '田中' } });
    expect((await artifactData(db, 'visitor-log', { op: 'get', collection: 'visits', id: 'a' }) as ArtifactDocument).version).toBe(2);
  });

  it('are counted in bytes as they are written, and refused past what one document or one Artifact keeps', async () => {
    const db = open();
    await make(db);
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { text: 'あいう' } }]);
    const kept = (): number => opened?.row<{ data_bytes: number }>("SELECT data_bytes FROM artifacts WHERE name = 'visitor-log'")?.data_bytes ?? -1;
    const size = new TextEncoder().encode(JSON.stringify({ text: 'あいう' })).byteLength;

    expect(kept()).toBe(size);
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { text: 'あ' } }, { op: 'set', collection: 'visits', id: 'b', data: {} }]);
    expect(kept()).toBe(new TextEncoder().encode(JSON.stringify({ text: 'あ' })).byteLength + 2);
    await write(db, [{ op: 'delete', collection: 'visits', id: 'a' }, { op: 'delete', collection: 'visits', id: 'b' }]);
    expect(kept()).toBe(0);

    await expect(write(db, [{ op: 'set', collection: 'visits', id: 'big', data: { text: 'x'.repeat(ARTIFACT_DOCUMENT_BYTES) } }])).rejects.toMatchObject({ code: 'invalid' });
    opened?.execute("UPDATE artifacts SET data_bytes = ? WHERE name = 'visitor-log'", ARTIFACT_DATA_BYTES - 5);
    await expect(write(db, [{ op: 'set', collection: 'visits', id: 'c', data: { text: 'more than five bytes' } }])).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuse a request that is malformed, in words that say what to correct', async () => {
    const db = open();
    await make(db);
    const refused = (request: unknown): Promise<unknown> => artifactData(db, 'visitor-log', request);

    await expect(refused({ op: 'drop' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(refused({ op: 'list', collection: 'Visits' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(refused({ op: 'list', collection: 'visits', where: { "a') OR 1=1 --": 1 } })).rejects.toMatchObject({ code: 'invalid' });
    await expect(refused({ op: 'list', collection: 'visits', where: { count: { like: '%' } } })).rejects.toMatchObject({ code: 'invalid' });
    await expect(refused({ op: 'list', collection: 'visits', orderBy: 'count; DROP TABLE artifacts' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(refused({ op: 'write', changes: [] })).rejects.toMatchObject({ code: 'invalid' });
    await expect(refused({ op: 'write', changes: [{ op: 'set', collection: 'visits', data: [1, 2] }] })).rejects.toMatchObject({ code: 'invalid' });
    await expect(artifactData(db, 'nobody', { op: 'list', collection: 'visits' })).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('the Artifact tools', () => {
  it('list the Artifacts, and read one with its page and its collections', async () => {
    const db = open();
    await make(db);
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: {} }, { op: 'set', collection: 'visits', id: 'b', data: {} }]);

    expect(await readArtifact(db, {})).toMatchObject({ artifacts: [{ name: 'visitor-log', title: '来客の記録', revision: 1 }] });
    expect(await readArtifact(db, { name: 'visitor-log' })).toMatchObject({ html: page('v1'), collections: [{ collection: 'visits', documents: 2 }] });
  });

  it('query one document by its id, or a collection', async () => {
    const db = open();
    await make(db);
    await write(db, [{ op: 'set', collection: 'visits', id: 'a', data: { who: '田中' } }]);

    expect(await queryArtifact(db, { name: 'visitor-log', collection: 'visits', id: 'a' })).toMatchObject({ document: { id: 'a', data: { who: '田中' } } });
    expect(await queryArtifact(db, { name: 'visitor-log', collection: 'visits', where: { who: '田中' } })).toMatchObject({ documents: [{ id: 'a' }], more: false });
  });

  it('read a write’s arguments once, and perform it as read', async () => {
    const db = open();
    const page1 = artifactWriteCall('artifact.write', { name: ' visitor-log ', title: '', html: page('v1') });
    const made = await performArtifactWrite(db, 'artifact.write', page1);
    const save = artifactWriteCall('artifact.save', { name: 'visitor-log', changes: [{ op: 'set', collection: 'visits', id: 7, data: { who: '田中' } }] });
    const saved = await performArtifactWrite(db, 'artifact.save', save);

    expect(page1).toEqual({ name: 'visitor-log', title: 'visitor-log', html: page('v1') });
    expect(made).toMatchObject({ created: true, written: { name: 'visitor-log', revision: 1 } });
    expect(save).toEqual({ name: 'visitor-log', changes: [{ op: 'set', collection: 'visits', id: '7', data: { who: '田中' } }] });
    expect(saved).toMatchObject({ documents: [{ id: '7', version: 1 }] });
    expect(() => artifactWriteCall('artifact.save', { name: 'visitor-log', changes: 'all' })).toThrow();
  });
});
