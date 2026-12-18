/**
 * The history: commits newest first, drawn with the lanes of their branches, and the commit
 * chosen shown beside the list with its message and what it changed.
 */
import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react';

import { ago, EMPTY_TREE, status, type Commit } from './git';
import { layGraph, type Graph, type Line, type Row } from './graph';
import { call, reason } from './host';
import { askText, openMenu } from './overlay';
import { attempt } from './notice';
import { pulse, usePulse } from './pulse';
import { RangeView } from './range';
import { useStore } from './store';
import { Empty, Resizer, useNarrow, useSize } from './ui';

const PAGE = 200;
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

/** A branch or tag at a commit, as git names it, made short: `HEAD -> main` is the branch checked out. */
const Ref = ({ name }: { readonly name: string }): ReactElement => {
  if (name.startsWith('HEAD -> ')) return <span className="tag" data-tone="accent">{name.slice(8)}</span>;
  if (name.startsWith('tag: ')) return <span className="tag" data-tone="add">{name.slice(5)}</span>;
  if (name === 'HEAD') return <span className="tag" data-tone="accent">HEAD</span>;
  return <span className="tag" data-tone={name.includes('/') ? undefined : 'info'}>{name}</span>;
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
  const [listWidth, setListWidth] = useSize({ key: 'history', initial: 520, min: 300, max: 1100 });
  const [listHeight, setListHeight] = useSize({ key: 'history-height', initial: 240, min: 120, max: 700 });
  // Too narrow for the list and the commit side by side: the commit goes under the list.
  const [place, narrow] = useNarrow(980);
  const beat = usePulse();
  const loading = useRef(false);
  // The history is read again when HEAD moves, a branch is made, or something is fetched: the branch list tells.
  const head = `${state?.oid ?? ''}:${state?.branch ?? ''}:${state?.ahead ?? 0}:${state?.behind ?? 0}`;

  const load = async (skip: number, before: Loaded | null): Promise<void> => {
    if (loading.current) return;
    loading.current = true;
    try {
      const commits = await call<Commit[]>('git.log', { root, limit: PAGE, skip, all, path: null });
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
  }, [root, all, head, active]);
  // A commit made or fetched elsewhere changes no status of the working tree; look every so often while in front.
  useEffect(() => {
    if (active && beat % 5 === 0 && loaded !== null && loaded.commits.length <= PAGE) void load(0, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beat]);

  const width = useMemo(() => Math.min(260, 20 + Math.max(1, ...(loaded?.graph.rows.map((row) => row.width) ?? [1])) * LANE), [loaded]);
  if (!state?.repository) return <Empty>このフォルダは git のリポジトリではありません。</Empty>;
  if (problem !== null) return <Empty>{problem}</Empty>;
  const commit = loaded?.commits.find((entry) => entry.hash === chosen) ?? null;
  const checkout = (target: Commit): void => {
    void attempt(() => call('git.checkout', { root, name: target.hash, create: false, from: null, remote: false })).then(pulse);
  };
  const branchFrom = async (target: Commit): Promise<void> => {
    const name = await askText({ title: '新しいブランチ', body: `${target.hash.slice(0, 10)} から作って、切り替えます。`, placeholder: 'feature/name', action: '作る' });
    if (name === null) return;
    await attempt(() => call('git.checkout', { root, name, create: true, from: target.hash, remote: false }));
    pulse();
  };

  return (
    <div ref={place} className="history" data-narrow={narrow || undefined}>
      <div className="history-list" style={commit ? (narrow ? { height: listHeight, flex: 'none' } : { width: listWidth, flex: 'none' }) : { flex: 1 }}>
        <div className="history-tools">
          <label className="check"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />すべてのブランチ</label>
          <span className="count">{loaded ? `${loaded.commits.length}${loaded.more ? '+' : ''} 件` : ''}</span>
        </div>
        <div className="panel-body" role="listbox" aria-label="コミット" onScroll={(event) => {
          const element = event.currentTarget;
          if (loaded?.more && element.scrollTop + element.clientHeight > element.scrollHeight - 400) void load(loaded.commits.length, loaded);
        }}>
          {loaded?.commits.length === 0 ? <Empty>まだコミットがありません。</Empty> : null}
          {loaded?.commits.map((entry, index) => {
            const row = loaded.graph.rows[index];
            return (
              <div
                key={entry.hash}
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
                  ] });
                }}
              >
                {row ? <Lanes row={row} width={width} /> : null}
                {entry.refs.map((name) => <Ref key={name} name={name} />)}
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
