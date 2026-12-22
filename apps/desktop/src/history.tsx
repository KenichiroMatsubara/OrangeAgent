/**
 * The history: commits newest first, drawn with the lanes of their branches, and the commit
 * chosen shown beside the list with its message and what it changed. Beside them, the branches:
 * choosing one goes to its newest commit in the graph. A commit and a branch each have a menu of
 * what can be done to the branch checked out from there (merge, rebase, cherry-pick, revert, reset).
 */
import { GitBranchIcon, Undo2Icon, XIcon } from 'lucide-react';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { bring, merge, rebase } from './acts';
import { ago, EMPTY_TREE, status, type Changed, type Commit, type Status } from './git';
import { EMPTY_GRAPH, layGraph, type Graph, type Line, type Row } from './graph';
import { call, reason } from './host';
import { commitMoves, lost, seek } from './moves';
import { askConfirm, openMenu, type MenuEntry } from './overlay';
import { attempt, fail, say } from './notice';
import { useProject } from './project';
import { writePatch } from './patches';
import { pulse, usePulse } from './pulse';
import { RangeView } from './range';
import { RefList, useRefs } from './refs';
import { Rework } from './rework';
import { keep, kept } from './store';
import { makeBranch, switchTo } from './switch';
import { asked, showFileHistory, undoable } from './trace';
import { restoreFile } from './track';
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

interface Loaded {
  readonly commits: ReadonlyArray<Commit>;
  readonly graph: Graph;
  readonly more: boolean;
}

const Detail = ({ root, state, commit, aside }: { readonly root: string; readonly state: Status; readonly commit: Commit; readonly aside: boolean }): ReactElement => {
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
  const [before] = commit.parents;
  const words = aside ? '退避したとき' : ` ${commit.hash.slice(0, 10)} `;
  const menu = (file: Changed, x: number, y: number): void => openMenu({ x, y, entries: [
    { heading: basename(file.path) },
    { label: `${aside ? '退避したとき' : 'このコミット'}の版に戻す…`, disabled: file.status === 'D', onSelect: () => void restoreFile(root, state, file.path, commit.hash, `${words}の版`) },
    { label: `${aside ? '退避する' : 'このコミットの'}前の版に戻す…`, disabled: before === undefined || file.status === 'A', onSelect: () => void restoreFile(root, state, file.orig ?? file.path, before ?? '', `${words}の前の版`) },
    'separator',
    { label: 'このファイルの履歴', onSelect: () => showFileHistory(file.path) },
    { label: 'パスをコピー', onSelect: () => void navigator.clipboard.writeText(file.path) },
  ] });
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
      <RangeView root={root} top={state.top} from={commit.parents[0] ?? EMPTY_TREE} to={commit.hash} version={commit.hash} onMenu={menu} />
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
  const state = useProject(status, (current) => current);
  const [all, setAll] = useState(true);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  // What is typed to narrow the list, and the same a moment later, which is what is asked for.
  const [query, setQuery] = useState('');
  const [sought, setSought] = useState('');
  // The one file whose commits are shown, by its path from the top of the repository.
  const [only, setOnly] = useState<string | null>(null);
  // The commit marked to compare another with, and the two being compared.
  const [marked, setMarked] = useState<Commit | null>(null);
  const [versus, setVersus] = useState<{ readonly from: Commit; readonly to: Commit } | null>(null);
  // The oldest of the last commits being arranged to be made again.
  const [rework, setRework] = useState<string | null>(null);
  const undo = useProject(undoable, (current) => current);
  const ask = useProject(asked, (current) => current);
  const answered = useRef(0);
  const go = useRef<(hash: string) => void>(() => undefined);
  // The commit asked for while the list was being read, gone to once it is.
  const waiting = useRef<string | null>(null);
  // Set when the list was just read by going to a commit, so that clearing the filter does not read it again from the top.
  const held = useRef(false);
  const again = useRef(false);
  const [listed, setListed] = useState<boolean>(() => kept(LISTED_KEY, true));
  const refs = useRefs(root, active && listed);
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
  const aside = refs.stashes.find((entry) => entry.hash === chosen) ?? null;
  const commit = aside ?? loaded?.commits.find((entry) => entry.hash === chosen) ?? null;
  const filtering = only !== null || sought !== '';
  const show = (hash: string): void => {
    setVersus(null);
    setRework(null);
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
  const canUndo = undo !== null && undo.after !== null && undo.after === state.oid && undo.branch === state.branch && state.state === null;
  const undoLast = async (): Promise<void> => {
    if (undo === null || undo.after === null) return;
    const sure = await askConfirm({ title: `${undo.name}を取り消しますか？`, body: `${undo.branch} を ${undo.before.slice(0, 10)} に戻します。${undo.snapshot ? 'そのとき消えた、コミットしていない変更も戻します。' : ''}`, action: '取り消す' });
    if (!sure) return;
    if (await attempt(() => call('git.undo', { root, branch: undo.branch, before: undo.before, after: undo.after, mode: undo.mode, snapshot: undo.snapshot }))) {
      undoable.at(root).set(null);
      say(`${undo.name}を取り消しました。`);
    }
    pulse();
  };
  const compare = (other: Commit, target: Commit): void => {
    const [from, to] = other.time <= target.time ? [other, target] : [target, other];
    setRework(null);
    setVersus({ from, to });
    setMarked(null);
  };
  const here = state.branch ?? '';
  const pick = async (target: Commit): Promise<void> => {
    const sure = await askConfirm({ title: `${target.hash.slice(0, 10)} を ${here} にチェリーピックしますか？`, body: `「${target.subject}」の変更を、新しいコミットとして ${here} に足します。`, action: 'チェリーピックする' });
    if (sure) await bring(root, 'git.cherry_pick', { hash: target.hash }, 'チェリーピック');
  };
  const revert = async (target: Commit): Promise<void> => {
    const sure = await askConfirm({ title: `${target.hash.slice(0, 10)} をリバートしますか？`, body: `「${target.subject}」の変更を打ち消すコミットを、${here} に足します。`, action: 'リバートする' });
    if (sure) await bring(root, 'git.revert', { hash: target.hash }, 'リバート');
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
    if (sure) await bring(root, 'git.reset', { hash: target.hash, mode }, 'リセット', mode === 'hard' ? 'keep' : mode, mode === 'hard');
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
      { label: 'いまのブランチにマージ', disabled: !can.merge, onSelect: () => void merge(root, here, target.hash, short) },
      { label: 'いまのブランチをここへリベース', disabled: !can.rebase, onSelect: () => void rebase(root, here, target.hash, short) },
      { label: 'チェリーピック', disabled: !can.pick, onSelect: () => void pick(target) },
      { label: 'リバート', disabled: !can.revert, onSelect: () => void revert(target) },
      { label: 'ここから先のコミットを整理…', hint: '並べ替え・まとめる・捨てる・メッセージ', disabled: can.why !== null || target.parents.length > 1, onSelect: () => { setVersus(null); setRework(target.hash); } },
      'separator',
      { label: 'いまのブランチをここまでリセット…', danger: true, disabled: !can.reset, onSelect: () => resetMenu(target, x, y) },
    ];
  };

  return (
    <div ref={place} className="history" data-narrow={narrow || undefined}>
      {listed ? (
        <>
          <div className="history-branches" style={narrow ? undefined : { width: branchWidth }}>
            <RefList root={root} state={state} refs={refs} shown={chosen} onPick={(branch) => void reach(branch.hash)} onStash={(stash) => { setVersus(null); setRework(null); setChosen(stash.hash === chosen ? null : stash.hash); }} />
          </div>
          {narrow ? null : <Resizer axis="x" size={branchWidth} onSize={setBranchWidth} />}
        </>
      ) : null}
      <div className="history-list" style={rework ?? versus ?? commit ? (narrow ? { height: listHeight, flex: 'none' } : { width: listWidth, flex: 'none' }) : { flex: 1 }}>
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
                onClick={() => { setVersus(null); setRework(null); setChosen(rework === null && entry.hash === chosen ? null : entry.hash); }}
                onKeyDown={(event) => { if (event.key === 'Enter') { setVersus(null); setRework(null); setChosen(entry.hash); } }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  openMenu({ x: event.clientX, y: event.clientY, entries: [
                    ...(only === null ? [] : [{ label: `${basename(only)} をこの版に戻す…`, onSelect: () => void restoreFile(root, state, only, entry.hash, ` ${entry.hash.slice(0, 10)} の版`) }, 'separator' as const]),
                    { label: 'ハッシュをコピー', onSelect: () => void navigator.clipboard.writeText(entry.hash) },
                    { label: 'パッチに書き出す…', disabled: entry.parents.length > 1, onSelect: () => void writePatch(root, entry) },
                    { label: 'ここから新しいブランチ…', onSelect: () => void makeBranch(root, entry.hash, entry.hash.slice(0, 10)) },
                    { label: 'このコミットをチェックアウト', onSelect: () => void switchTo(root, { name: entry.hash }) },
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
      {rework ?? versus ?? commit ? (
        <>
          {narrow ? <Resizer axis="y" size={listHeight} onSize={setListHeight} /> : <Resizer axis="x" size={listWidth} onSize={setListWidth} />}
          {rework !== null ? <Rework key={rework} root={root} state={state} from={rework} onClose={() => setRework(null)} /> : versus ? <Versus root={root} top={state.top} from={versus.from} to={versus.to} onClose={() => setVersus(null)} /> : commit ? <Detail root={root} state={state} commit={commit} aside={aside !== null} /> : null}
        </>
      ) : null}
    </div>
  );
};
