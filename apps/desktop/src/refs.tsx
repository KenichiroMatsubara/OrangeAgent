/**
 * The branches as a tree, the local ones first, and under them the changes put aside. A press
 * chooses a branch (⌘ and Shift choose several), a double press switches to it, and the menu
 * holds the rest. Shown in the Git panel and beside the history, which share what is closed and
 * how it is ordered.
 */
import { ArrowDownAZIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, FolderGit2Icon, FolderIcon, GitBranchIcon, GitBranchPlusIcon, SparklesIcon, Trash2Icon, Undo2Icon, XIcon } from 'lucide-react';
import { type MouseEvent, type ReactElement, type ReactNode, useMemo, useRef, useState } from 'react';

import { branchesMenu, branchMenu, removeBranches, stashDo, stashMenu } from './acts';
import { ago, type Branch, type Commit, type Status } from './git';
import { call } from './host';
import { say } from './notice';
import { openMenu } from './overlay';
import { useRefresh } from './pulse';
import { createStore, keep, kept, useStore, type Store } from './store';
import { makeBranch, switchBranch } from './switch';
import { choose, finished, keyOf, treeRows, type Order, type Row } from './tree';
import { IconButton } from './ui';

export interface Refs {
  readonly branches: ReadonlyArray<Branch>;
  readonly stashes: ReadonlyArray<Commit>;
}

/** The branches and what is put aside, read at every pulse while they are wanted: one made or deleted in a terminal moves no HEAD. */
export const useRefs = (root: string, wanted: boolean): Refs => {
  const [refs, setRefs] = useState<Refs>({ branches: [], stashes: [] });
  useRefresh(async () => {
    if (!wanted) return;
    const [branches, stashes] = await Promise.all([call<Branch[]>('branch.list', { root }), call<Commit[]>('git.stashes', { root })]);
    setRefs((before) => (JSON.stringify(before) === JSON.stringify({ branches, stashes }) ? before : { branches, stashes }));
  }, [root, wanted]);
  return refs;
};

const ORDER_KEY = 'desk:branches:order';
const order: Store<Order> = createStore<Order>(kept<Order>(ORDER_KEY, 'name'));

/** The folders closed in each project, kept between runs. */
const closedStores = new Map<string, Store<ReadonlySet<string>>>();
const closedOf = (root: string): Store<ReadonlySet<string>> => {
  const before = closedStores.get(root);
  if (before) return before;
  const made = createStore<ReadonlySet<string>>(new Set(kept<string[]>(`desk:branches:closed:${root}`, [])));
  closedStores.set(root, made);
  return made;
};

const follows = (branch: Branch): string => (branch.gone ? 'リモートにない' : [branch.ahead ? `↑${branch.ahead}` : '', branch.behind ? `↓${branch.behind}` : ''].join(' ').trim());

interface RefListProps {
  readonly root: string;
  readonly state: Status;
  readonly refs: Refs;
  /** The commit shown beside the list, whose branches are marked. */
  readonly shown?: string | null;
  /** Goes to a branch's newest commit, where the list is beside the history. */
  readonly onPick?: (branch: Branch) => void;
  readonly onStash: (stash: Commit) => void;
  /** What stands under the branches, out of the way while they are being looked through. */
  readonly children?: ReactNode;
}

export const RefList = ({ root, state, refs, shown = null, onPick, onStash, children }: RefListProps): ReactElement => {
  const { branches, stashes } = refs;
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const last = useRef<string | null>(null);
  const sorted = useStore(order, (current) => current);
  const closed = useStore(closedOf(root), (current) => current);
  const local = useMemo(() => treeRows(branches.filter((branch) => !branch.remote), { closed, order: sorted, query }), [branches, closed, sorted, query]);
  const remote = useMemo(() => treeRows(branches.filter((branch) => branch.remote), { closed, order: sorted, query }), [branches, closed, sorted, query]);
  const groups = [{ title: 'ローカル', key: 'local:', rows: local }, { title: 'リモート', key: 'remote:', rows: remote }];
  const picked = branches.filter((branch) => chosen.has(keyOf(branch)));

  const toggle = (key: string): void => {
    const next = new Set(closed);
    if (!next.delete(key)) next.add(key);
    closedOf(root).set(next);
    keep(`desk:branches:closed:${root}`, [...next]);
  };
  const press = (branch: Branch, event: MouseEvent): void => {
    const key = keyOf(branch);
    const how = event.shiftKey ? 'range' : event.metaKey || event.ctrlKey ? 'toggle' : 'one';
    const keys = groups.filter((group) => query !== '' || !closed.has(group.key)).flatMap((group) => group.rows).flatMap((row) => (row.kind === 'branch' ? [row.key] : []));
    setChosen(choose(chosen, keys, key, last.current, how));
    if (how !== 'range') last.current = key;
    if (how === 'one') onPick?.(branch);
  };
  const menu = (branch: Branch, event: MouseEvent): void => {
    event.preventDefault();
    if (picked.length > 1 && chosen.has(keyOf(branch))) return branchesMenu(root, picked, event.clientX, event.clientY);
    setChosen(new Set([keyOf(branch)]));
    branchMenu({ root, state, branch, branches, x: event.clientX, y: event.clientY });
  };
  const folderMenu = (row: Extract<Row, { readonly kind: 'folder' }>, event: MouseEvent): void => {
    event.preventDefault();
    openMenu({ x: event.clientX, y: event.clientY, entries: [
      { label: row.closed ? '開く' : '閉じる', onSelect: () => toggle(row.key) },
      { label: `この中の ${row.branches.length} 本を選ぶ`, onSelect: () => setChosen(new Set(row.branches.map(keyOf))) },
    ] });
  };
  const tidy = (): void => {
    const done = finished(branches);
    if (done.length === 0) return say('片付けられるブランチはありません。');
    setQuery('');
    setChosen(new Set(done.map(keyOf)));
    void removeBranches(root, done);
  };

  const rowOf = (row: Row): ReactElement => {
    // A branch stands under its folder's own icon, past the mark that opens and closes the folder.
    const indent = { paddingLeft: 6 + row.depth * 16 + (row.kind === 'folder' ? 0 : 17) };
    if (row.kind === 'folder') {
      const holds = row.closed && row.branches.some((branch) => branch.current);
      return (
        <div key={row.key} className="row" role="treeitem" aria-expanded={!row.closed} aria-level={row.depth + 1} tabIndex={0} style={indent} onClick={() => toggle(row.key)} onContextMenu={(event) => folderMenu(row, event)} onKeyDown={(event) => { if (event.key === 'Enter') toggle(row.key); }}>
          {row.closed ? <ChevronRightIcon size={13} /> : <ChevronDownIcon size={13} />}
          <FolderIcon size={13} />
          <span className="row-name row-fill">{row.name}</span>
          {holds ? <CheckIcon size={13} className="branch-here" /> : null}
          <span className="count">{row.branches.length}</span>
        </div>
      );
    }
    const { branch } = row;
    return (
      <div
        key={row.key}
        className="row"
        role="treeitem"
        aria-level={row.depth + 1}
        aria-selected={chosen.has(row.key) || (shown !== null && shown.startsWith(branch.hash))}
        data-current={branch.current || undefined}
        tabIndex={0}
        style={indent}
        title={`${branch.name}：${branch.subject}${branch.worktree === null ? '' : `\n別のフォルダ（worktree）で開かれています：${branch.worktree}`}`}
        onClick={(event) => press(branch, event)}
        onDoubleClick={() => void switchBranch(root, branch)}
        onKeyDown={(event) => { if (event.key === 'Enter') void switchBranch(root, branch); }}
        onContextMenu={(event) => menu(branch, event)}
      >
        <span className="menu-check">{branch.current ? <CheckIcon size={13} className="branch-here" /> : branch.worktree === null ? <GitBranchIcon size={12} /> : <FolderGit2Icon size={12} />}</span>
        <span className="row-name row-fill">{row.name}</span>
        <span className="count">{follows(branch)}</span>
      </div>
    );
  };

  return (
    <div className="refs">
      <div className="refs-tools">
        <input className="input" value={query} placeholder="ブランチを絞り込む" aria-label="ブランチを絞り込む" spellCheck={false} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }} />
        <IconButton label="新しいブランチ" onClick={() => void makeBranch(root, null, `いまの ${state.branch ?? 'HEAD'}`)}><GitBranchPlusIcon size={14} /></IconButton>
        <IconButton label={sorted === 'name' ? '名前順（押すと新しい順）' : '新しい順（押すと名前順）'} onClick={() => { const next = sorted === 'name' ? 'recent' : 'name'; keep(ORDER_KEY, next); order.set(next); }}>{sorted === 'name' ? <ArrowDownAZIcon size={14} /> : <ClockIcon size={14} />}</IconButton>
        <IconButton label="終わったブランチを片付ける（main などに入ったもの、リモートで消えたもの）" onClick={tidy}><SparklesIcon size={14} /></IconButton>
      </div>
      <div className="refs-body">
        {groups.filter((group) => group.rows.length > 0).map((group) => {
          const shut = query === '' && closed.has(group.key);
          return (
            <div key={group.key} role="tree" aria-label={`${group.title}のブランチ`}>
              <button type="button" className="section section-button" aria-expanded={!shut} onClick={() => toggle(group.key)}>
                {shut ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                <span>{group.title}</span>
                <span className="count">{branches.filter((branch) => branch.remote === (group.key === 'remote:')).length}</span>
              </button>
              {shut ? null : group.rows.map(rowOf)}
            </div>
          );
        })}
        {query !== '' && local.length + remote.length === 0 ? <div className="empty">当てはまるブランチはありません。</div> : null}
        {stashes.length > 0 ? (
          <div role="group" aria-label="退避した変更">
            <div className="section"><span>退避した変更</span><span className="count">{stashes.length}</span></div>
            {stashes.map((stash) => (
              <div key={stash.hash} className="row" role="option" aria-selected={shown === stash.hash} tabIndex={0} style={{ paddingLeft: 24 }} title={stash.subject} onClick={() => onStash(stash)} onKeyDown={(event) => { if (event.key === 'Enter') onStash(stash); }} onContextMenu={(event) => { event.preventDefault(); stashMenu(root, stash, event.clientX, event.clientY); }}>
                <span className="row-name row-fill">{stash.subject}</span>
                <span className="count">{ago(stash.time)}</span>
                <span className="row-tools" onClick={(event) => event.stopPropagation()}><IconButton label="取り出す（一覧から外す）" onClick={() => void stashDo(root, stash, 'pop', '退避した変更を取り出しました。')}><Undo2Icon size={13} /></IconButton></span>
              </div>
            ))}
          </div>
        ) : null}
        {query === '' ? children : null}
      </div>
      {picked.length > 1 ? (
        <div className="refs-chosen">
          <span>{picked.length} 本を選択中</span>
          <button type="button" className="button" data-size="small" onClick={() => void removeBranches(root, picked)}><Trash2Icon size={12} /> 削除…</button>
          <IconButton label="選択をやめる" onClick={() => setChosen(new Set())}><XIcon size={13} /></IconButton>
        </div>
      ) : null}
    </div>
  );
};
