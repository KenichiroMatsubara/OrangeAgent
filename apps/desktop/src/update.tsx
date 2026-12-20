/**
 * A new build of the app, noticed while this one runs. The app is updated by putting a new
 * `OrangeDesk.app` where this one was started from; the window looks at it now and then and when
 * the window comes to the front (`src-tauri/src/update.rs`). Once there is one, a button at the
 * bottom of the rail restarts the app into it. Conversations are kept; terminals and agents end,
 * as when the app is quit, so it asks first while any is running.
 */
import { ArrowUpCircleIcon } from 'lucide-react';
import { type ReactElement, useEffect } from 'react';

import { busyCount, keepAll } from './agent';
import { askWindow, native } from './host';
import { fail } from './notice';
import { askConfirm } from './overlay';
import { createStore, useStore } from './store';
import { terminals } from './terminals';

interface Update {
  readonly running: string;
  /** The version of the build on disk, when it is not the one running. */
  readonly newer: string | null;
}

/** How often the build on disk is looked at while the window stays in front. */
const EVERY = 60 * 1000;

const update = createStore<Update | null>(null);

const look = async (): Promise<void> => {
  const read = await askWindow<Update>('app_update');
  if (read !== null) update.set((current) => (current?.newer === read.newer && current?.running === read.running ? current : read));
};

/** What the button says it will do, naming both builds. */
export const updateLabel = (found: Update): string =>
  found.newer === found.running
    ? `新しいビルド（${found.newer}）が入りました。押すと再起動して切り替えます`
    : `OrangeDesk ${found.newer ?? ''} が入りました（いまは ${found.running}）。押すと再起動して切り替えます`;

/** What ends when the app restarts, in words, or null when nothing is running. */
export const whatEnds = (answering: number, running: number): string | null => {
  const parts = [
    answering > 0 ? `答えを書いている会話 ${answering} 件` : null,
    running > 0 ? `動いているターミナル ${running} 個` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : `${parts.join('と')}は、ここで止まります。会話はそのまま残ります。`;
};

const restart = async (): Promise<void> => {
  const running = terminals.get().sessions.filter((session) => session.running).length;
  const ends = whatEnds(await busyCount(), running);
  if (ends !== null) {
    const sure = await askConfirm({ title: '再起動して新しいアプリにしますか？', body: ends, action: '再起動する' });
    if (!sure) return;
  }
  await keepAll();
  await askWindow('app_relaunch');
};

/** The button at the bottom of the rail, there only while a new build waits. */
export const UpdateButton = (): ReactElement | null => {
  const found = useStore(update, (state) => state);
  useEffect(() => {
    if (!native) return;
    const now = (): void => void look().catch(() => undefined);
    now();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') now();
    }, EVERY);
    window.addEventListener('focus', now);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', now);
    };
  }, []);
  if (found === null || found.newer === null) return null;
  const label = updateLabel(found);
  return (
    <button type="button" className="rail-update" title={label} aria-label={label} onClick={() => void restart().catch(fail)}>
      <ArrowUpCircleIcon size={18} />
      <span>更新</span>
    </button>
  );
};
