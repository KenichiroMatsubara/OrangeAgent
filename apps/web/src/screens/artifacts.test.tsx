import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Artifact } from '@mail/domain';

import { api } from '../api';
import { fakeApi } from '../fake';
import { ACCOUNT_ID } from './fixtures';
import { renderScreen } from './render';
import * as artifacts from './artifacts';

fakeApi();

const artifact = (overrides: Partial<Artifact> = {}): Artifact => ({
  id: 'artifact-1', name: 'visitor-log', title: '来客の記録', revision: 2, dataBytes: 2048, createdAt: '2026-11-20T01:00:00.000Z', updatedAt: '2026-11-21T02:30:00.000Z', ...overrides,
});

describe('Artifacts screen', () => {
  beforeEach(() => vi.resetAllMocks());

  it('lists each Artifact by its title, when it changed in Tokyo, and how much it keeps, opening on its own page', async () => {
    vi.mocked(api.artifacts).mockResolvedValue([artifact(), artifact({ id: 'artifact-2', name: 'todo', title: 'やること', dataBytes: 0 })]);
    renderScreen('artifacts', artifacts);

    const opened = await screen.findByRole('link', { name: '来客の記録を開く' });
    expect(opened.getAttribute('href')).toBe('/artifacts/visitor-log');
    expect(opened.textContent).toContain('11月21日（土）11:30 に更新');
    expect(opened.textContent).toContain('データ 2 KB');
    // The name the agent calls it by is not a word a person reads.
    expect(opened.textContent).not.toContain('visitor-log');
    expect(screen.getByRole('link', { name: 'やることを開く' }).getAttribute('href')).toBe('/artifacts/todo');
    expect(api.artifacts).toHaveBeenCalledWith(ACCOUNT_ID);
  });

  it('says how to have one made when there is none', async () => {
    vi.mocked(api.artifacts).mockResolvedValue([]);
    renderScreen('artifacts', artifacts);

    expect(await screen.findByText('アーティファクトはまだありません')).toBeTruthy();
    expect(screen.getByText(/「AI に聞く」で「来客の記録をつけるアプリを作って」のように頼むと/u)).toBeTruthy();
  });
});
