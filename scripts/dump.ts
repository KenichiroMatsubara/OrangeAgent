/**
 * Makes a `wrangler d1 export` dump one SQLite can replay.
 *
 * The export writes a text value as it is between quotes, a NUL character
 * included, and SQLite stops reading a statement at a NUL: the dump of a
 * database that holds one (a `suppressions` key separates its parts with it)
 * fails as an unrecognized token before any migration runs. A NUL is only ever
 * inside a quoted value there, so each is written as SQL that builds the same
 * value, and the replayed row is the row production holds.
 */
export const replayable = (sql: string): string => sql.replaceAll('\u0000', "'||char(0)||'");
