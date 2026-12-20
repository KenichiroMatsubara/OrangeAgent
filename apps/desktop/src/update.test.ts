// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('./agent', () => ({ busyCount: async () => 0, keepAll: async () => undefined }));

const { updateLabel, whatEnds } = await import('./update');

describe('the update button', () => {
  it('names the new version and the one running, or says it is a new build of the same one', () => {
    expect(updateLabel({ running: '0.2.0', newer: '0.3.0' })).toBe('OrangeDesk 0.3.0 が入りました（いまは 0.2.0）。押すと再起動して切り替えます');
    expect(updateLabel({ running: '0.2.0', newer: '0.2.0' })).toBe('新しいビルド（0.2.0）が入りました。押すと再起動して切り替えます');
  });

  it('says what restarting ends, and nothing when nothing runs', () => {
    expect(whatEnds(0, 0)).toBeNull();
    expect(whatEnds(1, 0)).toBe('答えを書いている会話 1 件は、ここで止まります。会話はそのまま残ります。');
    expect(whatEnds(2, 3)).toBe('答えを書いている会話 2 件と動いているターミナル 3 個は、ここで止まります。会話はそのまま残ります。');
  });
});
