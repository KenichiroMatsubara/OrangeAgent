import { describe, expect, it } from 'vitest';

import { createTestD1Database } from '../apps/worker/test/d1';
import { replayable } from './dump';

describe('a production dump made replayable', () => {
  it('replays a value that holds NUL characters as the value production holds', async () => {
    const database = createTestD1Database();
    const dump = [
      'CREATE TABLE "suppressions" ("key" text PRIMARY KEY NOT NULL, "tool" text NOT NULL);',
      `INSERT INTO "suppressions" ("key","tool") VALUES('scope-1\u0000mail.send\u0000{"body":"it''s"}','mail.send');`,
      `INSERT INTO "suppressions" ("key","tool") VALUES('\u0000','none');`,
    ].join('\n');

    await expect(database.binding.exec(dump)).rejects.toThrow('unrecognized token');
    await database.binding.exec('DROP TABLE IF EXISTS "suppressions"');
    await database.binding.exec(replayable(dump));

    expect(database.rows<{ key: string; bytes: number }>('SELECT "key", length(CAST("key" AS BLOB)) AS bytes FROM "suppressions" ORDER BY "tool"')).toEqual([
      { key: 'scope-1\u0000mail.send\u0000{"body":"it\'s"}', bytes: 33 },
      { key: '\u0000', bytes: 1 },
    ]);
    database.close();
  });

  it('leaves a dump with no NUL character as it is', () => {
    const dump = "INSERT INTO \"t\" VALUES('a''b');";

    expect(replayable(dump)).toBe(dump);
  });
});
