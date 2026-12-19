import { describe, expect, it } from 'vitest';

import { findPaths, scorePath } from './fuzzy';

const PATHS = ['apps/web/src/app.tsx', 'apps/worker/src/app.ts', 'packages/domain/src/approvals.ts', 'apps/web/src/screens/chat.tsx', 'README.md', 'apps/worker/src/chat-store.ts'];

describe('finding a file by a few letters', () => {
  it('puts a file whose own name holds the query before one that only has it in a folder', () => {
    expect(findPaths(PATHS, 'app', 3).map((found) => found.path)).toEqual(['apps/worker/src/app.ts', 'apps/web/src/app.tsx', 'packages/domain/src/approvals.ts']);
  });

  it('matches letters in order across folders, and says which letters matched', () => {
    const found = findPaths(PATHS, 'wsch', 2);
    expect(found[0]?.path).toBe('apps/web/src/screens/chat.tsx');
    expect(scorePath('apps/web/src/app.tsx', 'wsa')?.hits).toEqual([5, 9, 13]);
  });

  it('finds nothing when a letter is missing, and lists the first paths with no query', () => {
    expect(findPaths(PATHS, 'zzz', 5)).toEqual([]);
    expect(findPaths(PATHS, '', 2).map((found) => found.path)).toEqual(['apps/web/src/app.tsx', 'apps/worker/src/app.ts']);
  });
});
