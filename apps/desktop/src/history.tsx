/**
 * The history: commits newest first, drawn with the lanes of their branches, and the commit
 * chosen shown beside the list with its message and what it changed. Beside them, the branches:
 * choosing one goes to its newest commit in the graph. A commit and a branch each have a menu of
 * what can be done to the branch checked out from there (merge, rebase, cherry-pick, revert, reset).
 */
import { CheckIcon, GitBranchIcon } from 'lucide-react';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { removeBranch } from './branches';
import { ago, EMPTY_TREE, status, type Branch, type Commit, type Status } from './git';
import { EMPTY_GRAPH, layGraph, type Graph, type Line, type Row } from './graph';
import { call, reason } from './host';
import { branchMoves, commitMoves, lost, seek } from './moves';
import { askConfirm, askText, openMenu, type MenuEntry } from './overlay';
import { attempt, fail, say } from './notice';
import { pulse, usePulse } from './pulse';
import { RangeView } from './range';
import { keep, kept, useStore } from './store';
import { Empty, IconButton, Resizer, useNarrow, useSize } from './ui';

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
}

const follows = (branch: Branch): string => (branch.gone ? 'リモートにない' : [branch.ahead ? `↑${branch.ahead}` : '', branch.behind ? `↓${branch.behind}` : ''].join(' ').trim());

/** The branches, the local ones first. Pressing one goes to its newest commit; its menu acts on the branch checked out. */
const BranchList = ({ branches, chosen, onPick, onMenu }: BranchListProps): ReactElement => {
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
    </>
  );
};

interface Loaded {
  readonly commits: ReadonlyArray<Commit>;
  readonly graph: Graph;
  readonly more: boolean;
}

const Detail = ({ root, top, commit }: { readonly root: string; readonly top: string; readonly commit: Commit }): ReactElement => {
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
          {commit.parents.length > 1 ? <span className="tag">マージ（1つ目の親との差分）</span> : null}
        </div>
      </div>
      <RangeView root={root} top={top} from={commit.parents[0] ?? EMPTY_TREE} to={commit.hash} version={commit.hash} />
    </div>
  );
};

export const History = ({ root, active }: { readonly root: string; readonly active: boolean }): ReactElement => {
  const state = useStore(status, (current) => current);
  const [all, setAll] = useState(true);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [branches, setBranches] = useState<ReadonlyArray<Branch>>([]);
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
    if (loading.current) return;
    loading.current = true;
    try {
      const commits = await call<Commit[]>('git.log', { root, limit: PAGE, skip, all: everything, path: null });
      const kept = before && skip > 0 ? before : null;
      setLoaded({ commits: [...(kept?.commits ?? []), ...commits], graph: layGraph(commits, kept?.graph), more: commits.length === PAGE });
      setProblem(null);
    } catch (error) {
      setProblem(reason(error));
    } finally {
      loading.current = false;
    }
  };

  useEffect(() => {
    if (!active) return;
    void load(0, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, head, active]);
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
    return () => {
      stale = true;
    };
  }, [root, active, listed, beat]);
  useLayoutEffect(() => {
    if (aim === null) return;
    rows.current?.querySelector(`[data-hash="${aim.hash}"]`)?.scrollIntoView({ block: 'center' });
  }, [aim]);

  const width = useMemo(() => Math.min(260, 20 + Math.max(1, ...(loaded?.graph.rows.map((row) => row.width) ?? [1])) * LANE), [loaded]);
  if (!state?.repository) return <Empty>このフォルダは git のリポジトリではありません。</Empty>;
  if (problem !== null) return <Empty>{problem}</Empty>;
  const commit = loaded?.commits.find((entry) => entry.hash === chosen) ?? null;
  const checkout = (target: Commit): void => {
    void attempt(() => call('git.checkout', { root, name: target.hash, create: false, from: null, remote: false })).then(pulse);
  };
  const show = (hash: string): void => {
    setChosen(hash);
    setAim((before) => ({ hash, turn: (before?.turn ?? 0) + 1 }));
  };
  // Goes to a commit by its hash, possibly cut short: reads on until it is among the commits, and
  // turns to every branch's commits when those HEAD reaches end without it.
  const reach = async (hash: string): Promise<void> => {
    if (loading.current || loaded === null) return;
    loading.current = true;
    try {
      const pages = (everything: boolean) => (skip: number): Promise<Commit[]> => call<Commit[]>('git.log', { root, limit: SEEK, skip, all: everything, path: null });
      let from: Loaded = loaded;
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
      show(found.hash);
    } catch (error) {
      fail(error);
    } finally {
      loading.current = false;
    }
  };
  // Something done to the branch checked out. A stop at a conflict leaves git in the middle of it, which the Git panel ends.
  const bring = async (command: string, args: object, done: string): Promise<void> => {
    try {
      await call(command, { root, ...args });
      say(done);
    } catch (error) {
      const now = await call<Status>('git.status', { root }).catch(() => null);
      fail(now?.state ? `途中で止まりました。Git のパネルで競合を直してステージし、「続ける」か「中止」を押してください。\n\n${reason(error)}` : error);
    }
    pulse();
  };
  const here = state.branch ?? '';
  const merge = async (target: string, name: string): Promise<void> => {
    const sure = await askConfirm({ title: `${name} を ${here} にマージしますか？`, body: '早送りできるときは、ブランチを進めるだけです。できないときは、マージコミットを作ります。', action: 'マージする' });
    if (sure) await bring('git.merge', { target }, 'マージしました。');
  };
  const rebase = async (target: string, name: string): Promise<void> => {
    const sure = await askConfirm({ title: `${here} を ${name} の上へリベースしますか？`, body: `${here} にしかないコミットを、${name} の先に作り直します。作り直したコミットは、push 済みのものとは別のコミットになります。`, action: 'リベースする' });
    if (sure) await bring('git.rebase', { target }, 'リベースしました。');
  };
  const pick = async (target: Commit): Promise<void> => {
    const sure = await askConfirm({ title: `${target.hash.slice(0, 10)} を ${here} にチェリーピックしますか？`, body: `「${target.subject}」の変更を、新しいコミットとして ${here} に足します。`, action: 'チェリーピックする' });
    if (sure) await bring('git.cherry_pick', { hash: target.hash }, 'チェリーピックしました。');
  };
  const revert = async (target: Commit): Promise<void> => {
    const sure = await askConfirm({ title: `${target.hash.slice(0, 10)} をリバートしますか？`, body: `「${target.subject}」の変更を打ち消すコミットを、${here} に足します。`, action: 'リバートする' });
    if (sure) await bring('git.revert', { hash: target.hash }, 'リバートしました。');
  };
  const reset = async (target: Commit, mode: 'soft' | 'mixed' | 'hard'): Promise<void> => {
    const short = target.hash.slice(0, 10);
    const left = `${short} より後のコミットは、${here} からたどれなくなります。`;
    const bodies = {
      soft: `${left}その変更は、ステージした状態で残ります。`,
      mixed: `${left}その変更は、ステージしていない変更としてファイルに残ります。`,
      hard: `${left}その変更はファイルからも消えます。\n\n${lost(state)}\n\ngit が追跡していない新しいファイルは残ります。元には戻せません。`,
    };
    const sure = await askConfirm({ title: `${here} を ${short} までリセットしますか？（${mode}）`, body: bodies[mode], action: mode === 'hard' ? '捨ててリセットする' : 'リセットする', danger: mode === 'hard' });
    if (sure) await bring('git.reset', { hash: target.hash, mode }, 'リセットしました。');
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
            <BranchList branches={branches} chosen={chosen} onPick={(branch) => void reach(branch.hash)} onMenu={branchMenu} />
          </div>
          {narrow ? null : <Resizer axis="x" size={branchWidth} onSize={setBranchWidth} />}
        </>
      ) : null}
      <div className="history-list" style={commit ? (narrow ? { height: listHeight, flex: 'none' } : { width: listWidth, flex: 'none' }) : { flex: 1 }}>
        <div className="history-tools">
          <IconButton label="ブランチの一覧" active={listed} onClick={() => { keep(LISTED_KEY, !listed); setListed(!listed); }}><GitBranchIcon size={14} /></IconButton>
          <label className="check"><input type="checkbox" checked={all} onChange={(event) => { setAll(event.target.checked); void load(0, null, event.target.checked); }} />すべてのブランチ</label>
          <span className="count">{loaded ? `${loaded.commits.length}${loaded.more ? '+' : ''} 件` : ''}</span>
        </div>
        <div ref={rows} className="panel-body" role="listbox" aria-label="コミット" onScroll={(event) => {
          const element = event.currentTarget;
          if (loaded?.more && element.scrollTop + element.clientHeight > element.scrollHeight - 400) void load(loaded.commits.length, loaded);
        }}>
          {loaded?.commits.length === 0 ? <Empty>まだコミットがありません。</Empty> : null}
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
                onClick={() => setChosen(entry.hash === chosen ? null : entry.hash)}
                onKeyDown={(event) => { if (event.key === 'Enter') setChosen(entry.hash); }}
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
                {row ? <Lanes row={row} width={width} /> : null}
                {entry.refs.map((name) => <Ref key={name} name={name} onPick={() => show(entry.hash)} />)}
                <span className="row-name row-fill">{entry.subject}</span>
                <span className="history-author">{entry.author}</span>
                <span className="history-time">{ago(entry.time)}</span>
              </div>
            );
          })}
        </div>
      </div>
      {commit ? (
        <>
          {narrow ? <Resizer axis="y" size={listHeight} onSize={setListHeight} /> : <Resizer axis="x" size={listWidth} onSize={setListWidth} />}
          <Detail root={root} top={state.top} commit={commit} />
        </>
      ) : null}
    </div>
  );
};
