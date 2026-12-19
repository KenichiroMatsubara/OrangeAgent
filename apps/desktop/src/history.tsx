/**
 * The history: commits newest first, drawn with the lanes of their branches, and the commit
 * chosen shown beside the list with its message and what it changed. Beside them, the branches:
 * choosing one goes to its newest commit in the graph. A commit and a branch each have a menu of
 * what can be done to the branch checked out from there (merge, rebase, cherry-pick, revert, reset).
 */
import { CheckIcon, GitBranchIcon, Undo2Icon, XIcon } from 'lucide-react';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { removeBranch } from './branches';
import { ago, EMPTY_TREE, status, type Branch, type Commit, type Marked, type Status } from './git';
import { EMPTY_GRAPH, layGraph, type Graph, type Line, type Row } from './graph';
import { call, reason } from './host';
import { branchMoves, commitMoves, lost, seek } from './moves';
import { askConfirm, askText, openMenu, type MenuEntry } from './overlay';
import { attempt, fail, say } from './notice';
import { pulse, usePulse } from './pulse';
import { RangeView } from './range';
import { keep, kept, useStore } from './store';
import { asked, undoable, type Undoable } from './trace';
import { Empty, IconButton, Resizer, useNarrow, useSize } from './ui';
import { basename } from './workspace';

const PAGE = 200;
/** How many commits are read at a time while looking for a branch's newest one, and how far the search goes. */
const SEEK = 1000;
const FAR = 50_000;
const LISTED_KEY = 'desk:history:branches';
const ROW = 26;
const LANE = 14;
const COLORS = ['#f08a24', '#539bf5', '#57ab5a', '#b083f0', '#e5534b', '#39c5cf', '#c69026', '#e275ad'];

const colorOf = (index: number): string => COLORS[index % COLORS.length] ?? '#888';
const x = (lane: number): number => 10 + lane * LANE;

/** A line of the graph inside one row: straight when it stays in its lane, a curve when it changes. */
const path = (line: Line, fromY: number, toY: number): string => {
  const [x1, x2] = [x(line.from), x(line.to)];
  if (x1 === x2) return `M${x1} ${fromY}V${toY}`;
  const middle = (fromY + toY) / 2;
  return `M${x1} ${fromY}C${x1} ${middle} ${x2} ${middle} ${x2} ${toY}`;
};

const Lanes = ({ row, width }: { readonly row: Row; readonly width: number }): ReactElement => (
  <svg className="graph" width={width} height={ROW} aria-hidden="true">
    {row.through.map((line, index) => <path key={`t${index}`} d={path(line, 0, ROW)} stroke={colorOf(line.color)} />)}
    {row.into.map((line, index) => <path key={`i${index}`} d={path(line, 0, ROW / 2)} stroke={colorOf(line.color)} />)}
    {row.out.map((line, index) => <path key={`o${index}`} d={path(line, ROW / 2, ROW)} stroke={colorOf(line.color)} />)}
    <circle cx={x(row.lane)} cy={ROW / 2} r={4} fill={colorOf(row.color)} />
  </svg>
);

/** A branch or tag at a commit, as git names it, made short: `HEAD -> main` is the branch checked out. A branch's goes to the commit when pressed, as the branch does in the list. */
const Ref = ({ name, onPick }: { readonly name: string; readonly onPick: () => void }): ReactElement => {
  if (name.startsWith('tag: ')) return <span className="tag" data-tone="add">{name.slice(5)}</span>;
  if (name === 'HEAD') return <span className="tag" data-tone="accent">HEAD</span>;
  const head = name.startsWith('HEAD -> ');
  const branch = head ? name.slice(8) : name;
  return <button type="button" className="tag" data-tone={head ? 'accent' : name.includes('/') ? undefined : 'info'} title={`${branch} の先頭を表示`} onClick={(event) => { event.stopPropagation(); onPick(); }}>{branch}</button>;
};

interface BranchListProps {
  readonly branches: ReadonlyArray<Branch>;
  /** The commit shown, whose branches are marked. */
  readonly chosen: string | null;
  readonly onPick: (branch: Branch) => void;
  readonly onMenu: (branch: Branch, x: number, y: number) => void;
  /** The changes put aside, each as the commit git keeps it in. */
  readonly stashes: ReadonlyArray<Commit>;
  readonly onStash: (stash: Commit) => void;
  readonly onStashMenu: (stash: Commit, x: number, y: number) => void;
}

const follows = (branch: Branch): string => (branch.gone ? 'リモートにない' : [branch.ahead ? `↑${branch.ahead}` : '', branch.behind ? `↓${branch.behind}` : ''].join(' ').trim());

/** The branches, the local ones first. Pressing one goes to its newest commit; its menu acts on the branch checked out. */
const BranchList = ({ branches, chosen, onPick, onMenu, stashes, onStash, onStashMenu }: BranchListProps): ReactElement => {
  const groups = [{ title: 'ローカル', list: branches.filter((branch) => !branch.remote) }, { title: 'リモート', list: branches.filter((branch) => branch.remote) }];
  return (
    <>
      {groups.filter((group) => group.list.length > 0).map((group) => (
        <div key={group.title} role="group" aria-label={group.title}>
          <div className="section"><span>{group.title}</span><span className="count">{group.list.length}</span></div>
          {group.list.map((branch) => (
            <div
              key={branch.name}
              className="row"
              role="option"
              aria-selected={chosen !== null && chosen.startsWith(branch.hash)}
              tabIndex={0}
              title={`${branch.name}：${branch.subject}`}
              onClick={() => onPick(branch)}
              onKeyDown={(event) => { if (event.key === 'Enter') onPick(branch); }}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenu(branch, event.clientX, event.clientY);
              }}
            >
              <span className="menu-check">{branch.current ? <CheckIcon size={13} /> : null}</span>
              <span className="row-name row-fill">{branch.name}</span>
              <span className="count">{follows(branch)}</span>
            </div>
          ))}
        </div>
      ))}
      {stashes.length > 0 ? (
        <div role="group" aria-label="退避した変更">
          <div className="section"><span>退避した変更</span><span className="count">{stashes.length}</span></div>
          {stashes.map((stash) => (
            <div
              key={stash.hash}
              className="row"
              role="option"
              aria-selected={chosen === stash.hash}
              tabIndex={0}
              title={stash.subject}
              onClick={() => onStash(stash)}
              onKeyDown={(event) => { if (event.key === 'Enter') onStash(stash); }}
              onContextMenu={(event) => {
                event.preventDefault();
                onStashMenu(stash, event.clientX, event.clientY);
              }}
            >
              <span className="menu-check" />
              <span className="row-name row-fill">{stash.subject}</span>
              <span className="count">{ago(stash.time)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
};

interface Loaded {
  readonly commits: ReadonlyArray<Commit>;
  readonly graph: Graph;
  readonly more: boolean;
}

const Detail = ({ root, top, commit, aside }: { readonly root: string; readonly top: string; readonly commit: Commit; readonly aside: boolean }): ReactElement => {
  const [message, setMessage] = useState(commit.subject);
  useEffect(() => {
    let stale = false;
    setMessage(commit.subject);
    call<string>('git.message', { root, hash: commit.hash })
      .then((read) => {
        if (!stale) setMessage(read);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [root, commit.hash, commit.subject]);
  return (
    <div className="commit-detail">
      <div className="commit-detail-head">
        <pre className="commit-message">{message}</pre>
        <div className="commit-meta">
          <span>{commit.author}</span>
          <span>{new Date(commit.time * 1000).toLocaleString('ja-JP')}</span>
          <button type="button" className="hash" title="クリックでコピー" onClick={() => void navigator.clipboard.writeText(commit.hash)}>{commit.hash.slice(0, 10)}</button>
          {aside ? <span className="tag">退避した変更（git が追跡していないファイルは出ません）</span> : commit.parents.length > 1 ? <span className="tag">マージ（1つ目の親との差分）</span> : null}
        </div>
      </div>
      <RangeView root={root} top={top} from={commit.parents[0] ?? EMPTY_TREE} to={commit.hash} version={commit.hash} />
    </div>
  );
};

/** What differs between two commits chosen to be compared, the older first. */
const Versus = ({ root, top, from, to, onClose }: { readonly root: string; readonly top: string; readonly from: Commit; readonly to: Commit; readonly onClose: () => void }): ReactElement => (
  <div className="commit-detail">
    <div className="commit-detail-head">
      <div className="commit-meta">
        <span className="hash">{from.hash.slice(0, 10)}</span>
        <span>{from.subject}</span>
        <span>→</span>
        <span className="hash">{to.hash.slice(0, 10)}</span>
        <span>{to.subject}</span>
        <span style={{ flex: 1 }} />
        <IconButton label="比較を閉じる" onClick={onClose}><XIcon size={14} /></IconButton>
      </div>
    </div>
    <RangeView root={root} top={top} from={from.hash} to={to.hash} version={`${from.hash}:${to.hash}`} />
  </div>
);

/** A word that is all of a commit's hash, or the start of it. */
const HASH = /^[0-9a-f]{7,40}$/u;

export const History = ({ root, active }: { readonly root: string; readonly active: boolean }): ReactElement => {
  const state = useStore(status, (current) => current);
  const [all, setAll] = useState(true);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [branches, setBranches] = useState<ReadonlyArray<Branch>>([]);
  const [stashes, setStashes] = useState<ReadonlyArray<Commit>>([]);
  // What is typed to narrow the list, and the same a moment later, which is what is asked for.
  const [query, setQuery] = useState('');
  const [sought, setSought] = useState('');
  // The one file whose commits are shown, by its path from the top of the repository.
  const [only, setOnly] = useState<string | null>(null);
  // The commit marked to compare another with, and the two being compared.
  const [marked, setMarked] = useState<Commit | null>(null);
  const [versus, setVersus] = useState<{ readonly from: Commit; readonly to: Commit } | null>(null);
  const undo = useStore(undoable, (current) => current);
  const ask = useStore(asked, (current) => current);
  const answered = useRef(0);
  const go = useRef<(hash: string) => void>(() => undefined);
  // The commit asked for while the list was being read, gone to once it is.
  const waiting = useRef<string | null>(null);
  // Set when the list was just read by going to a commit, so that clearing the filter does not read it again from the top.
  const held = useRef(false);
  const again = useRef(false);
  const [listed, setListed] = useState<boolean>(() => kept(LISTED_KEY, true));
  // The commit to bring into sight, and a count that makes going to the same one twice two goings.
  const [aim, setAim] = useState<{ readonly hash: string; readonly turn: number } | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [branchWidth, setBranchWidth] = useSize({ key: 'history-branches', initial: 200, min: 120, max: 420 });
  const [listWidth, setListWidth] = useSize({ key: 'history', initial: 520, min: 300, max: 1100 });
  const [listHeight, setListHeight] = useSize({ key: 'history-height', initial: 240, min: 120, max: 700 });
  // Too narrow for the list and the commit side by side: the commit goes under the list.
  const [place, narrow] = useNarrow(980);
  const beat = usePulse();
  const loading = useRef(false);
  // The history is read again when HEAD moves, a branch is made, or something is fetched: the branch list tells.
  const head = `${state?.oid ?? ''}:${state?.branch ?? ''}:${state?.ahead ?? 0}:${state?.behind ?? 0}`;

  const load = async (skip: number, before: Loaded | null, everything: boolean = all): Promise<void> => {
    if (loading.current) {
      // What is asked for changed while the list was being read: it is read once more when that ends.
      if (skip === 0) again.current = true;
      return;
    }
    loading.current = true;
    try {
      const commits = await call<Commit[]>('git.log', { root, limit: PAGE, skip, all: everything, path: only, search: sought === '' ? null : sought });
      const kept = before && skip > 0 ? before : null;
      setLoaded({ commits: [...(kept?.commits ?? []), ...commits], graph: layGraph(commits, kept?.graph), more: commits.length === PAGE });
      setProblem(null);
    } catch (error) {
      setProblem(reason(error));
    } finally {
      loading.current = false;
      if (again.current) {
        again.current = false;
        void latest.current(0, null);
      }
    }
  };
  const latest = useRef(load);
  latest.current = load;

  useEffect(() => {
    const timer = window.setTimeout(() => setSought(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!active) return;
    if (held.current) {
      held.current = false;
      return;
    }
    void load(0, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, head, active, only, sought]);
  // A commit made or fetched elsewhere changes no status of the working tree; look every so often while in front.
  useEffect(() => {
    if (active && beat % 5 === 0 && loaded !== null && loaded.commits.length <= PAGE) void load(0, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beat]);
  // The branches are read at every pulse while in front: one made or deleted in a terminal moves no HEAD.
  useEffect(() => {
    if (!active || !listed) return;
    let stale = false;
    call<Branch[]>('git.branches', { root })
      .then((read) => {
        if (!stale) setBranches((before) => (JSON.stringify(before) === JSON.stringify(read) ? before : read));
      })
      .catch(() => undefined);
    call<Commit[]>('git.stashes', { root })
      .then((read) => {
        if (!stale) setStashes((before) => (JSON.stringify(before) === JSON.stringify(read) ? before : read));
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [root, active, listed, beat]);
  useEffect(() => {
    if (waiting.current === null || loading.current || loaded === null) return;
    const hash = waiting.current;
    waiting.current = null;
    go.current(hash);
  }, [loaded]);
  // Asked from elsewhere (the editor): one file's commits, or a commit to go to once the list is read.
  useEffect(() => {
    if (!active || loaded === null || ask.turn === answered.current) return;
    answered.current = ask.turn;
    if (ask.path !== null) {
      setOnly(ask.path);
      setQuery('');
      setSought('');
    }
    if (ask.hash !== null) go.current(ask.hash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask.turn, active, loaded === null]);
  useLayoutEffect(() => {
    if (aim === null) return;
    rows.current?.querySelector(`[data-hash="${aim.hash}"]`)?.scrollIntoView({ block: 'center' });
  }, [aim]);

  const width = useMemo(() => Math.min(260, 20 + Math.max(1, ...(loaded?.graph.rows.map((row) => row.width) ?? [1])) * LANE), [loaded]);
  if (!state?.repository) return <Empty>このフォルダは git のリポジトリではありません。</Empty>;
  if (problem !== null) return <Empty>{problem}</Empty>;
  const aside = stashes.find((entry) => entry.hash === chosen) ?? null;
  const commit = aside ?? loaded?.commits.find((entry) => entry.hash === chosen) ?? null;
  const filtering = only !== null || sought !== '';
  const checkout = (target: Commit): void => {
    void attempt(() => call('git.checkout', { root, name: target.hash, create: false, from: null, remote: false })).then(pulse);
  };
  const show = (hash: string): void => {
    setVersus(null);
    setChosen(hash);
    setAim((before) => ({ hash, turn: (before?.turn ?? 0) + 1 }));
  };
  // Goes to a commit by its hash, possibly cut short: reads on until it is among the commits, and
  // turns to every branch's commits when those HEAD reaches end without it.
  const reach = async (hash: string): Promise<void> => {
    if (loading.current || loaded === null) {
      waiting.current = hash;
      return;
    }
    loading.current = true;
    try {
      const pages = (everything: boolean) => (skip: number): Promise<Commit[]> => call<Commit[]>('git.log', { root, limit: SEEK, skip, all: everything, path: null, search: null });
      // A list narrowed to some commits is no place to look for one: the whole history is read instead.
      let from: Loaded = filtering ? { commits: [], graph: EMPTY_GRAPH, more: true } : loaded;
      let sought = await seek(hash, from.commits, from.more, pages(all), SEEK, FAR);
      const widened = sought.index < 0 && !all;
      if (widened) {
        from = { commits: [], graph: EMPTY_GRAPH, more: true };
        sought = await seek(hash, from.commits, from.more, pages(true), SEEK, FAR);
      }
      const found = sought.commits[sought.index];
      if (!found) return fail(`${hash} が履歴に見つかりませんでした。`);
      setLoaded({ commits: sought.commits, graph: layGraph(sought.commits.slice(from.commits.length), from.graph), more: sought.more });
      if (widened) setAll(true);
      if (filtering) {
        held.current = true;
        setOnly(null);
        setQuery('');
        setSought('');
      }
      show(found.hash);
    } catch (error) {
      fail(error);
    } finally {
      loading.current = false;
    }
  };
  go.current = (hash) => void reach(hash);
  // Something done to the branch checked out. A stop at a conflict leaves git in the middle of it, which the Git panel ends.
  // Where the branch was is kept first, so that what was done can be put back for as long as the branch stays where it came to.
  const bring = async (command: string, args: object, name: string, mode: Undoable['mode'] = 'keep', snapshot = false): Promise<void> => {
    const point = await call<Marked>('git.mark', { root, snapshot }).catch(() => null);
    const record = (after: string | null): void => {
      if (point === null || point.branch === null || after === point.head) return;
      undoable.set({ root, name, branch: point.branch, before: point.head, after, mode, snapshot: point.snapshot });
    };
    try {
      await call(command, { root, ...args });
      record((await call<Status>('git.status', { root })).oid);
      say(`${name}しました。`);
    } catch (error) {
      const now = await call<Status>('git.status', { root }).catch(() => null);
      if (now?.state) record(null);
      fail(now?.state ? `途中で止まりました。Git のパネルで競合を直してステージし、「続ける」か「中止」を押してください。\n\n${reason(error)}` : error);
    }
    pulse();
  };
  const canUndo = undo !== null && undo.root === root && undo.after !== null && undo.after === state.oid && undo.branch === state.branch && state.state === null;
  const undoLast = async (): Promise<void> => {
    if (undo === null || undo.after === null) return;
    const sure = await askConfirm({ title: `${undo.name}を取り消しますか？`, body: `${undo.branch} を ${undo.before.slice(0, 10)} に戻します。${undo.snapshot ? 'そのとき消えた、コミットしていない変更も戻します。' : ''}`, action: '取り消す' });
    if (!sure) return;
    if (await attempt(() => call('git.undo', { root, branch: undo.branch, before: undo.before, after: undo.after, mode: undo.mode, snapshot: undo.snapshot }))) {
      undoable.set(null);
      say(`${undo.name}を取り消しました。`);
    }
    pulse();
  };
  const stashDo = async (stash: Commit, action: 'apply' | 'pop' | 'drop', done: string): Promise<void> => {
    if (await attempt(() => call('git.stash_at', { root, hash: stash.hash, action }))) say(done);
    pulse();
  };
  const stashMenu = (stash: Commit, x: number, y: number): void => openMenu({ x, y, entries: [
    { label: '適用する（一覧に残す）', onSelect: () => void stashDo(stash, 'apply', '退避した変更を適用しました。') },
    { label: '取り出す（一覧から外す）', onSelect: () => void stashDo(stash, 'pop', '退避した変更を取り出しました。') },
    'separator',
    { label: '捨てる…', danger: true, onSelect: () => void askConfirm({ title: 'この退避した変更を捨てますか？', body: `${stash.subject}\n\n元には戻せません。`, action: '捨てる', danger: true }).then((sure) => (sure ? stashDo(stash, 'drop', '退避した変更を捨てました。') : undefined)) },
  ] });
  const compare = (other: Commit, target: Commit): void => {
    const [from, to] = other.time <= target.time ? [other, target] : [target, other];
    setVersus({ from, to });
    setMarked(null);
  };
  const here = state.branch ?? '';
  const merge = async (target: string, name: string): Promise<void> => {
    const sure = await askConfirm({ title: `${name} を ${here} にマージしますか？`, body: '早送りできるときは、ブランチを進めるだけです。できないときは、マージコミットを作ります。', action: 'マージする' });
    if (sure) await bring('git.merge', { target }, 'マージ');
  };
  const rebase = async (target: string, name: string): Promise<void> => {
    const sure = await askConfirm({ title: `${here} を ${name} の上へリベースしますか？`, body: `${here} にしかないコミットを、${name} の先に作り直します。作り直したコミットは、push 済みのものとは別のコミットになります。`, action: 'リベースする' });
    if (sure) await bring('git.rebase', { target }, 'リベース');
  };
  const pick = async (target: Commit): Promise<void> => {
    const sure = await askConfirm({ title: `${target.hash.slice(0, 10)} を ${here} にチェリーピックしますか？`, body: `「${target.subject}」の変更を、新しいコミットとして ${here} に足します。`, action: 'チェリーピックする' });
    if (sure) await bring('git.cherry_pick', { hash: target.hash }, 'チェリーピック');
  };
  const revert = async (target: Commit): Promise<void> => {
    const sure = await askConfirm({ title: `${target.hash.slice(0, 10)} をリバートしますか？`, body: `「${target.subject}」の変更を打ち消すコミットを、${here} に足します。`, action: 'リバートする' });
    if (sure) await bring('git.revert', { hash: target.hash }, 'リバート');
  };
  const reset = async (target: Commit, mode: 'soft' | 'mixed' | 'hard'): Promise<void> => {
    const short = target.hash.slice(0, 10);
    const left = `${short} より後のコミットは、${here} からたどれなくなります。`;
    const bodies = {
      soft: `${left}その変更は、ステージした状態で残ります。`,
      mixed: `${left}その変更は、ステージしていない変更としてファイルに残ります。`,
      hard: `${left}その変更はファイルからも消えます。\n\n${lost(state)}\n\ngit が追跡していない新しいファイルは残ります。ブランチを次に動かすまでは、履歴の「リセットを取り消す」で戻せます。`,
    };
    const sure = await askConfirm({ title: `${here} を ${short} までリセットしますか？（${mode}）`, body: bodies[mode], action: mode === 'hard' ? '捨ててリセットする' : 'リセットする', danger: mode === 'hard' });
    if (sure) await bring('git.reset', { hash: target.hash, mode }, 'リセット', mode === 'hard' ? 'keep' : mode, mode === 'hard');
  };
  const resetMenu = (target: Commit, x: number, y: number): void => openMenu({ x, y, entries: [
    { heading: `${here} を ${target.hash.slice(0, 10)} までリセット` },
    { label: 'コミットだけ戻す（soft）', hint: '変更はステージに残る', onSelect: () => void reset(target, 'soft') },
    { label: 'ステージも戻す（mixed）', hint: '変更はファイルに残る', onSelect: () => void reset(target, 'mixed') },
    { label: '変更もすべて捨てる（hard）…', danger: true, onSelect: () => void reset(target, 'hard') },
  ] });
  /** What a commit's menu offers to do to the branch checked out. */
  const commitEntries = (target: Commit, x: number, y: number): ReadonlyArray<MenuEntry> => {
    const can = commitMoves(state, target.hash);
    const short = target.hash.slice(0, 10);
    return [
      marked?.hash === target.hash ? { label: '比べる印を外す', onSelect: () => setMarked(null) } : { label: '比べる相手として印を付ける', onSelect: () => setMarked(target) },
      ...(marked !== null && marked.hash !== target.hash ? [{ label: `印を付けた ${marked.hash.slice(0, 10)} と比べる`, onSelect: () => compare(marked, target) }] : []),
      'separator',
      { heading: can.why ?? `いまのブランチ：${here}` },
      { label: 'いまのブランチにマージ', disabled: !can.merge, onSelect: () => void merge(target.hash, short) },
      { label: 'いまのブランチをここへリベース', disabled: !can.rebase, onSelect: () => void rebase(target.hash, short) },
      { label: 'チェリーピック', disabled: !can.pick, onSelect: () => void pick(target) },
      { label: 'リバート', disabled: !can.revert, onSelect: () => void revert(target) },
      'separator',
      { label: 'いまのブランチをここまでリセット…', danger: true, disabled: !can.reset, onSelect: () => resetMenu(target, x, y) },
    ];
  };
  const branchMenu = (branch: Branch, x: number, y: number): void => {
    const can = branchMoves(state, branch);
    openMenu({ x, y, entries: [
      { label: 'チェックアウト', disabled: !can.checkout, onSelect: () => void attempt(() => call('git.checkout', { root, name: branch.name, create: false, from: null, remote: branch.remote })).then(pulse) },
      'separator',
      { heading: can.why ?? `いまのブランチ：${here}` },
      { label: 'いまのブランチにマージ', disabled: !can.merge, onSelect: () => void merge(branch.name, branch.name) },
      { label: 'いまのブランチをここへリベース', disabled: !can.rebase, onSelect: () => void rebase(branch.name, branch.name) },
      'separator',
      { label: '削除', danger: true, disabled: !can.remove, onSelect: () => void removeBranch(root, branch) },
    ] });
  };
  const branchFrom = async (target: Commit): Promise<void> => {
    const name = await askText({ title: '新しいブランチ', body: `${target.hash.slice(0, 10)} から作って、切り替えます。`, placeholder: 'feature/name', action: '作る' });
    if (name === null) return;
    await attempt(() => call('git.checkout', { root, name, create: true, from: target.hash, remote: false }));
    pulse();
  };

  return (
    <div ref={place} className="history" data-narrow={narrow || undefined}>
      {listed ? (
        <>
          <div className="history-branches" role="listbox" aria-label="ブランチ" style={narrow ? undefined : { width: branchWidth }}>
            <BranchList branches={branches} chosen={chosen} onPick={(branch) => void reach(branch.hash)} onMenu={branchMenu} stashes={stashes} onStash={(stash) => { setVersus(null); setChosen(stash.hash === chosen ? null : stash.hash); }} onStashMenu={stashMenu} />
          </div>
          {narrow ? null : <Resizer axis="x" size={branchWidth} onSize={setBranchWidth} />}
        </>
      ) : null}
      <div className="history-list" style={versus ?? commit ? (narrow ? { height: listHeight, flex: 'none' } : { width: listWidth, flex: 'none' }) : { flex: 1 }}>
        <div className="history-tools">
          <IconButton label="ブランチの一覧" active={listed} onClick={() => { keep(LISTED_KEY, !listed); setListed(!listed); }}><GitBranchIcon size={14} /></IconButton>
          <label className="check"><input type="checkbox" checked={all} onChange={(event) => { setAll(event.target.checked); void load(0, null, event.target.checked); }} />すべてのブランチ</label>
          <input
            className="input history-search"
            value={query}
            placeholder="メッセージ・作者で絞り込む"
            aria-label="コミットを絞り込む"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // A hash is gone to rather than looked for in the messages.
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && HASH.test(query.trim())) void reach(query.trim());
              if (event.key === 'Escape') setQuery('');
            }}
          />
          {only !== null ? (
            <span className="tag" data-tone="info" title={`${only} を変えたコミットだけを出しています`}>
              {basename(only)}
              <button type="button" className="tag-close" aria-label="ファイルでの絞り込みをやめる" onClick={() => setOnly(null)}><XIcon size={11} /></button>
            </span>
          ) : null}
          {canUndo && undo ? <button type="button" className="chip" title={`${undo.branch} を ${undo.before.slice(0, 10)} に戻します`} onClick={() => void undoLast()}><Undo2Icon size={13} /><span>{undo.name}を取り消す</span></button> : null}
          <span className="count">{loaded ? `${loaded.commits.length}${loaded.more ? '+' : ''} 件` : ''}</span>
        </div>
        <div ref={rows} className="panel-body" role="listbox" aria-label="コミット" onScroll={(event) => {
          const element = event.currentTarget;
          if (loaded?.more && element.scrollTop + element.clientHeight > element.scrollHeight - 400) void load(loaded.commits.length, loaded);
        }}>
          {loaded?.commits.length === 0 ? <Empty>{filtering ? '当てはまるコミットはありません。' : 'まだコミットがありません。'}</Empty> : null}
          {loaded?.commits.map((entry, index) => {
            const row = loaded.graph.rows[index];
            return (
              <div
                key={entry.hash}
                data-hash={entry.hash}
                className="row history-row"
                role="option"
                aria-selected={entry.hash === chosen}
                tabIndex={0}
                onClick={() => { setVersus(null); setChosen(entry.hash === chosen ? null : entry.hash); }}
                onKeyDown={(event) => { if (event.key === 'Enter') { setVersus(null); setChosen(entry.hash); } }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  openMenu({ x: event.clientX, y: event.clientY, entries: [
                    { label: 'ハッシュをコピー', onSelect: () => void navigator.clipboard.writeText(entry.hash) },
                    { label: 'ここから新しいブランチ…', onSelect: () => void branchFrom(entry) },
                    { label: 'このコミットをチェックアウト', onSelect: () => checkout(entry) },
                    ...commitEntries(entry, event.clientX, event.clientY),
                  ] });
                }}
              >
                {row && !filtering ? <Lanes row={row} width={width} /> : null}
                {marked?.hash === entry.hash ? <span className="tag" data-tone="add">比べる印</span> : null}
                {entry.refs.map((name) => <Ref key={name} name={name} onPick={() => show(entry.hash)} />)}
                <span className="row-name row-fill">{entry.subject}</span>
                <span className="history-author">{entry.author}</span>
                <span className="history-time">{ago(entry.time)}</span>
              </div>
            );
          })}
        </div>
      </div>
      {versus ?? commit ? (
        <>
          {narrow ? <Resizer axis="y" size={listHeight} onSize={setListHeight} /> : <Resizer axis="x" size={listWidth} onSize={setListWidth} />}
          {versus ? <Versus root={root} top={state.top} from={versus.from} to={versus.to} onClose={() => setVersus(null)} /> : commit ? <Detail root={root} top={state.top} commit={commit} aside={aside !== null} /> : null}
        </>
      ) : null}
    </div>
  );
};
