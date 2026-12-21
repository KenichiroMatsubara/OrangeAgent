/**
 * Binds OrangeAgent's MCP Server to one Account's database: the published
 * Skills it offers as prompts, and the repeats a Suppression Window holds back.
 */

import { asc, eq } from 'drizzle-orm';

import { publishedSkill, type SkillStore } from './skills';
import { suppressionExpiry, suppressionHolds, type SuppressionWindow } from './suppression';
import { accountDatabase as drizzleAccountDatabase } from './storage/database';
import { skills, suppressions } from './storage/account-schema';
import type { McpServerPrompt } from './mcp-server';

export const suppressionPort = (input: { database: D1Database; scope: string; window: SuppressionWindow; at: Date }) => {
  const db = drizzleAccountDatabase(input.database);
  return {
    check: async (key: string): Promise<boolean> => {
      const row = await db.select({ expiresAt: suppressions.expiresAt }).from(suppressions).where(eq(suppressions.key, key)).get();
      if (!row) return false;
      if (suppressionHolds({ expiresAt: row.expiresAt, at: input.at })) return true;
      await db.delete(suppressions).where(eq(suppressions.key, key)).run();
      return false;
    },
    record: async (key: string): Promise<void> => {
      const timestamp = input.at.toISOString();
      await db.insert(suppressions).values({
        key,
        scope: input.scope,
        tool: key.split(' ')[1] ?? '',
        recordedAt: timestamp,
        expiresAt: suppressionExpiry({ window: input.window, at: input.at }),
      }).onConflictDoUpdate({
        target: suppressions.key,
        set: { recordedAt: timestamp, expiresAt: suppressionExpiry({ window: input.window, at: input.at }) },
      }).run();
    },
  };
};

/** The Account's published Skills, offered to an outside agent as MCP prompts under their own description, each opened with its files when asked for. */
export const publishedPrompts = async (store: SkillStore): Promise<McpServerPrompt[]> => {
  const rows = await store.db.select({
    id: skills.id,
    name: skills.name,
    description: skills.description,
    instructions: skills.instructions,
    revision: skills.revision,
  }).from(skills).where(eq(skills.published, true)).orderBy(asc(skills.name)).all();
  return rows.map((row) => ({
    name: row.name,
    // A Skill written before descriptions were opens with what it is for.
    description: row.description.trim() || row.instructions.split('\n')[0]?.slice(0, 120) || row.name,
    open: () => publishedSkill(store, row.id),
  }));
};
