/** The worktrees of the repository, under its branches: the folders that each have a branch of it open, opened as projects, made, and removed. */
import { CheckIcon, FolderGit2Icon, PlusIcon, SparklesIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';

import { closeProject } from './close';
import type { Worktree } from './git';
import { call } from './host';
import { attempt, fail, say } from './notice';
import { askChoice, askText, openMenu } from './overlay';
import { front } from './project';
import { pulse, useRefresh } from './pulse';
import type { Summary } from './summaries';
import { IconButton } from './ui';
import { basename, dirname, forgetWorkspace, info, listed, openWorkspace, short } from './workspace';

/** Where a worktree of a branch is offered to be put: beside the repository's own folder, named after both. */
export const placeFor = (main: string, branch: string): string => `${dirname(main)}/${basename(main)}-${branch.replace(/[^\p{L}\p{N}._-]+/gu, '-')}`;

/** Makes a worktree of a branch and opens it; asks which branch when none is named. */
export const addWorktree = async (root: string, branch: string | null = null): Promise<void> => {
  const name = branch ?? (await askText({ title: '新しい worktree', body: '別のフォルダに、ブランチをもう1つ開きます。ブランチの名前を入れてください。ない名前なら、いまのコミットから新しく作ります。', placeholder: 'feature/name', action: '次へ' }));
  if (name === null) return;
  try {
    const main = (await call<Worktree[]>('worktree.list', { root })).find((one) => one.main)?.path ?? root;
    const named = name.replace(/\s+/gu, '-');
    const typed = await askText({ title: `${named} を開くフォルダ`, body: '新しく作るフォルダのパスです。', value: placeFor(main, named), action: '作って開く' });
    if (typed === null) return;
    const path = await call<string>('worktree.add', { root, branch: named, path: typed.replace(/^~(?=\/)/u, info.get()?.home ?? '~') });
    say(`${named} を ${short(path)} に開きました。`);
    pulse();
    if (front.get() === root) openWorkspace(path);
  } catch (error) {
    fail(error);
    pulse();
  }
};

const remove = async (root: string, worktree: Worktree): Promise<void> => {
  const { path, branch } = worktree;
  const [summary] = await call<Summary[]>('repositories.read', { roots: [path] }).catch(() => []);
  // Not being able to tell is not the same as there being nothing to lose: git is then left to refuse.
  const changed = summary?.changed ?? 0;
  const sure = await askChoice({
    title: `worktree ${basename(path)} を削除しますか？`,
    body: [
      `${path}\n\nフォルダを中身ごと消します。git が無視しているファイル（node_modules や .env など）も消えます。元には戻せません。`,
      ...(changed > 0 ? [`コミットしていない変更が ${changed} 個あり、一緒に消えます。`] : []),
      branch === null ? 'ブランチのない状態です。どのブランチにも入っていないコミットは、たどれなくなります。' : `ブランチ ${branch} と、そのコミットは残ります。`,
    ].join('\n\n'),
    choices: [{ label: changed > 0 ? '変更も捨てて削除する' : '削除する', value: 'go', kind: 'danger' }],
  });
  // Its terminals and agents work in the folder, so the project is closed first; the person may still keep it.
  if (sure === null || !(await closeProject(path))) return;
  if (await attempt(() => call('worktree.remove', { root, path, force: changed > 0 }))) {
    if (listed.get().places.some((place) => place.root === path)) forgetWorkspace(path);
    say(`${basename(path)} を削除しました。`);
  }
  pulse();
};

const prune = async (root: string, lost: ReadonlyArray<Worktree>): Promise<void> => {
  const sure = await askChoice({
    title: `フォルダがなくなった worktree を片付けますか？`,
    body: `次の worktree は、フォルダが見つかりません。git に残っている記録だけを消します。外付けのディスクなどに置いているものは、つないでから確かめてください。\n\n${lost.map((one) => `・${one.path}`).join('\n')}`,
    choices: [{ label: '記録を消す', value: 'go', kind: 'danger' }],
  });
  if (sure === null) return;
  if (await attempt(() => call('worktree.prune', { root }))) say('片付けました。');
  pulse();
};

const nameOf = (worktree: Worktree): string => (worktree.bare ? '（作業フォルダなし）' : worktree.branch ?? `${worktree.hash.slice(0, 8)}（ブランチなし）`);

export const Worktrees = ({ root }: { readonly root: string }): ReactElement => {
  const [worktrees, setWorktrees] = useState<ReadonlyArray<Worktree>>([]);
  useRefresh(async () => {
    const read = await call<Worktree[]>('worktree.list', { root });
    setWorktrees((before) => (JSON.stringify(before) === JSON.stringify(read) ? before : read));
  }, [root]);
  // One kept from being removed is not cleared away by git either, though its folder is out of sight.
  const lost = worktrees.filter((one) => one.lost !== null && one.locked === null);
  const open = (worktree: Worktree): void => {
    if (worktree.current || worktree.bare) return;
    if (worktree.lost !== null) return fail(`${short(worktree.path)} が見つかりません。`);
    openWorkspace(worktree.path);
  };
  const menu = (worktree: Worktree, x: number, y: number): void => {
    const why = worktree.main ? 'リポジトリの元のフォルダなので、削除できません' : worktree.current ? 'いま開いているので、削除できません' : worktree.locked !== null ? `ロックされています${worktree.locked === '' ? '' : `：${worktree.locked}`}` : null;
    openMenu({ x, y, entries: [
      { label: 'プロジェクトとして開く', disabled: worktree.current || worktree.bare || worktree.lost !== null, onSelect: () => open(worktree) },
      { label: 'Finder で見る', disabled: worktree.lost !== null, onSelect: () => void attempt(() => call('app.reveal', { path: worktree.path })) },
      { label: 'パスをコピー', onSelect: () => void navigator.clipboard.writeText(worktree.path) },
      'separator',
      ...(why === null ? [] : [{ heading: why }]),
      { label: '削除…', danger: true, disabled: why !== null || worktree.lost !== null, onSelect: () => void remove(root, worktree).catch(fail) },
    ] });
  };
  return (
    <div role="group" aria-label="worktree">
      <div className="section">
        <span>worktree</span>
        <span className="count">{worktrees.length}</span>
        <span className="row-tools">
          {lost.length > 0 ? <IconButton label="フォルダがなくなった worktree を片付ける" onClick={() => void prune(root, lost)}><SparklesIcon size={13} /></IconButton> : null}
          <IconButton label="新しい worktree" onClick={() => void addWorktree(root)}><PlusIcon size={13} /></IconButton>
        </span>
      </div>
      {worktrees.map((worktree) => (
        <div key={worktree.path} className="row" role="button" tabIndex={0} data-current={worktree.current || undefined} data-ignored={worktree.lost !== null || undefined} style={{ paddingLeft: 23 }} title={`${worktree.path}${worktree.lost === null ? '' : '\nフォルダが見つかりません'}\nダブルクリックで開く`} onDoubleClick={() => open(worktree)} onKeyDown={(event) => { if (event.key === 'Enter') open(worktree); }} onContextMenu={(event) => { event.preventDefault(); menu(worktree, event.clientX, event.clientY); }}>
          <span className="menu-check">{worktree.current ? <CheckIcon size={13} className="branch-here" /> : <FolderGit2Icon size={12} />}</span>
          <span className="row-name">{nameOf(worktree)}</span>
          <span className="row-dim">{basename(worktree.path)}</span>
        </div>
      ))}
    </div>
  );
};
