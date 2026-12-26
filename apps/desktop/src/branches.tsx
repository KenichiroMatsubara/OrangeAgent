/**
 * The branch in the bar at the top: the one checked out, which opens the list to switch to another
 * or make one (`switcher.tsx`), and beside it how far the branch is from the one it follows, with fetch, pull, and push.
 */
import { Button } from '@mail/t3chat/parts';
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, GitBranchIcon, RefreshCwIcon } from 'lucide-react';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import { pull, sendTo, type Pulling } from './acts';
import type { Status } from './git';
import { call } from './host';
import { attempt, say } from './notice';
import { openMenu, seekFor } from './overlay';
import { useFront } from './project';
import { pulse } from './pulse';
import { keep, kept } from './store';
import { IconButton } from './ui';

interface Props {
  readonly root: string;
  readonly status: Status;
}

/** How often the remote is asked what it has, unasked, while the window is in front. */
const FETCH_EVERY = 5 * 60_000;
const FETCH_KEY = 'desk:fetch:auto';

export const Branches = ({ status }: { readonly status: Status }): ReactElement | null => {
  if (!status.repository) return null;
  return (
    <Button look="quiet" className="chip" hint="ブランチを切り替える（⌘⇧B）" onClick={() => seekFor('branches')}>
      <GitBranchIcon size={14} />
      <span>{status.branch ?? (status.oid ? `${status.oid.slice(0, 8)}（ブランチなし）` : 'コミットなし')}</span>
      <ChevronDownIcon size={13} />
    </Button>
  );
};

export const Sync = ({ root, status }: Props): ReactElement | null => {
  const [busy, setBusy] = useState<string | null>(null);
  const [auto, setAuto] = useState<boolean>(() => kept(FETCH_KEY, true));
  const now = useRef({ busy, state: status.state });
  now.current = { busy, state: status.state };
  const inFront = useFront();
  const follows = inFront && status.repository && status.upstream !== null;
  // So that what is behind is known without asking: quietly, since a remote that cannot be reached says so when it is asked by hand.
  useEffect(() => {
    if (!auto || !follows) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || !document.hasFocus() || now.current.busy !== null || now.current.state !== null) return;
      void call('git.fetch', { root }).then(pulse).catch(() => undefined);
    }, FETCH_EVERY);
    return () => window.clearInterval(timer);
  }, [root, auto, follows]);
  if (!status.repository) return null;
  const run = async (name: string, command: string, args: object, done: string): Promise<void> => {
    setBusy(name);
    if (await attempt(() => call(command, { root, ...args }))) say(done);
    setBusy(null);
    pulse();
  };
  const pulling = async (how: Pulling): Promise<void> => {
    setBusy('pull');
    await pull(root, how);
    setBusy(null);
  };
  const pullMenu = (x: number, y: number): void => openMenu({ x, y, entries: [
    { heading: `${status.upstream ?? ''} から取り込む` },
    { label: '取り込む（枝分かれしていたら聞く）', onSelect: () => void pulling('forward') },
    { label: 'マージして取り込む', onSelect: () => void pulling('merge') },
    { label: 'リベースして取り込む', onSelect: () => void pulling('rebase') },
  ] });
  const { branch } = status;
  return (
    <>
      <span
        style={{ display: 'contents' }}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu({ x: event.clientX, y: event.clientY, entries: [{ label: '5分ごとに自動で取りに行く', checked: auto, onSelect: () => { keep(FETCH_KEY, !auto); setAuto(!auto); } }] });
        }}
      >
        <IconButton label={`リモートの状態を取りに行く（fetch）。${auto ? '前面にある間は5分ごとに自動でも取りに行きます' : '自動では取りに行きません'}（右クリックで切り替え）`} disabled={busy !== null} onClick={() => void run('fetch', 'git.fetch', {}, 'リモートの状態を取得しました。')}><RefreshCwIcon size={13} className={busy === 'fetch' ? 'spin' : undefined} /></IconButton>
      </span>
      <Button look="quiet" className="chip" disabled={busy !== null || status.upstream === null} hint={status.upstream ? `${status.upstream} から取り込む（pull）。右クリックで取り込み方を選べます` : '追いかけているリモートのブランチがありません'} onClick={() => void pulling('forward')} onContextMenu={(event) => { event.preventDefault(); if (busy === null && status.upstream !== null) pullMenu(event.clientX, event.clientY); }}>
        <ArrowDownIcon size={13} className={busy === 'pull' ? 'spin' : undefined} />
        <span className="count">{status.behind}</span>
      </Button>
      <Button look="quiet" className="chip" disabled={busy !== null || status.branch === null} hint={status.upstream ? `${status.upstream} へ送る（push）。右クリックで送り先を選べます` : 'リモートに新しいブランチとして送る（push -u）。右クリックで送り先を選べます'} onClick={() => void run('push', 'git.push', { force: false }, '送りました。')} onContextMenu={(event) => { event.preventDefault(); if (busy === null && branch !== null) void sendTo(root, branch, status.upstream, event.clientX, event.clientY); }}>
        <ArrowUpIcon size={13} className={busy === 'push' ? 'spin' : undefined} />
        <span className="count">{status.upstream ? status.ahead : '—'}</span>
      </Button>
    </>
  );
};
