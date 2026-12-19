/**
 * The branch in the bar at the top: the one checked out, the menu that switches to another or
 * makes one, and beside it how far the branch is from the one it follows, with fetch, pull, and push.
 */
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, GitBranchIcon, RefreshCwIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';

import type { Branch, Status } from './git';
import { call } from './host';
import { attempt, fail, say } from './notice';
import { askConfirm, askText, menuUnder, type MenuEntry } from './overlay';
import { pulse } from './pulse';
import { IconButton } from './ui';

interface Props {
  readonly root: string;
  readonly status: Status;
}

const REMOTE_LIMIT = 25;

/** Deletes a branch once the person is sure, and once more when git holds back because its commits are nowhere else. */
export const removeBranch = async (root: string, branch: Branch): Promise<void> => {
  const sure = await askConfirm({ title: `ブランチ ${branch.name} を削除しますか？`, body: 'ほかのブランチに入っていないコミットがあると、削除は止まります。', action: '削除する', danger: true });
  if (!sure) return;
  const done = await attempt(() => call('git.branch_delete', { root, name: branch.name, force: false }));
  if (done) return pulse();
  const force = await askConfirm({ title: `${branch.name} を強制的に削除しますか？`, body: 'このブランチにしかないコミットは、たどれなくなります。', action: '強制的に削除する', danger: true });
  if (!force) return;
  await attempt(() => call('git.branch_delete', { root, name: branch.name, force: true }));
  pulse();
};

export const Branches = ({ root, status }: Props): ReactElement | null => {
  if (!status.repository) return null;
  const run = async (work: () => Promise<unknown>): Promise<void> => {
    await attempt(work);
    pulse();
  };
  const switchTo = (branch: Branch): Promise<void> => run(() => call('git.checkout', { root, name: branch.name, create: false, from: null, remote: branch.remote }));
  const create = async (): Promise<void> => {
    const name = await askText({ title: '新しいブランチ', body: `いまの ${status.branch ?? 'HEAD'} から作って、切り替えます。`, placeholder: 'feature/name', action: '作る' });
    if (name !== null) await run(() => call('git.checkout', { root, name, create: true, from: null, remote: false }));
  };
  const remove = (branch: Branch): Promise<void> => removeBranch(root, branch);
  const open = async (element: Element): Promise<void> => {
    const branches = await call<Branch[]>('git.branches', { root });
    const local = branches.filter((branch) => !branch.remote);
    // A remote branch a local one already follows is reached through the local one.
    const followed = new Set(local.map((branch) => branch.upstream));
    const remote = branches.filter((branch) => branch.remote && !followed.has(branch.name));
    const entries: MenuEntry[] = [
      { label: '新しいブランチ…', onSelect: () => void create() },
      'separator',
      { heading: 'ローカル' },
      ...local.map((branch) => ({ label: branch.name, checked: branch.current, hint: branch.gone ? 'リモートにない' : [branch.ahead ? `↑${branch.ahead}` : '', branch.behind ? `↓${branch.behind}` : ''].join(' ').trim(), onSelect: () => void (branch.current ? Promise.resolve() : switchTo(branch)) })),
      ...(remote.length > 0 ? [{ heading: 'リモート' }, ...remote.slice(0, REMOTE_LIMIT).map((branch) => ({ label: branch.name, onSelect: () => void switchTo(branch) }))] : []),
      'separator',
      { label: '変更を退避する（stash）', disabled: status.files.length === 0, onSelect: () => void run(() => call('git.stash', { root })) },
      { label: '退避した変更を戻す（stash pop）', onSelect: () => void run(() => call('git.stash_pop', { root })) },
      ...(local.some((branch) => !branch.current) ? ['separator' as const, { heading: 'ブランチを削除' }, ...local.filter((branch) => !branch.current).map((branch) => ({ label: branch.name, danger: true, onSelect: () => void remove(branch) }))] : []),
    ];
    menuUnder(element, entries);
  };
  return (
    <button type="button" className="chip" title="ブランチを切り替える" onClick={(event) => void open(event.currentTarget).catch(fail)}>
      <GitBranchIcon size={14} />
      <span>{status.branch ?? (status.oid ? `${status.oid.slice(0, 8)}（ブランチなし）` : 'コミットなし')}</span>
      <ChevronDownIcon size={13} />
    </button>
  );
};

export const Sync = ({ root, status }: Props): ReactElement | null => {
  const [busy, setBusy] = useState<string | null>(null);
  if (!status.repository) return null;
  const run = async (name: string, command: string, args: object, done: string): Promise<void> => {
    setBusy(name);
    if (await attempt(() => call(command, { root, ...args }))) say(done);
    setBusy(null);
    pulse();
  };
  return (
    <>
      <IconButton label="リモートの状態を取りに行く（fetch）" disabled={busy !== null} onClick={() => void run('fetch', 'git.fetch', {}, 'リモートの状態を取得しました。')}><RefreshCwIcon size={13} className={busy === 'fetch' ? 'spin' : undefined} /></IconButton>
      <button type="button" className="chip" disabled={busy !== null || status.upstream === null} title={status.upstream ? `${status.upstream} から取り込む（pull）` : '追いかけているリモートのブランチがありません'} onClick={() => void run('pull', 'git.pull', {}, '取り込みました。')}>
        <ArrowDownIcon size={13} className={busy === 'pull' ? 'spin' : undefined} />
        <span className="count">{status.behind}</span>
      </button>
      <button type="button" className="chip" disabled={busy !== null || status.branch === null} title={status.upstream ? `${status.upstream} へ送る（push）` : 'origin に新しいブランチとして送る（push -u）'} onClick={() => void run('push', 'git.push', { force: false }, '送りました。')}>
        <ArrowUpIcon size={13} className={busy === 'push' ? 'spin' : undefined} />
        <span className="count">{status.upstream ? status.ahead : '—'}</span>
      </button>
    </>
  );
};
