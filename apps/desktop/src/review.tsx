/**
 * The change of one file, as chosen in the Git panel: what is staged of it, or what is not yet.
 * Each hunk, and any lines clicked in it, can be staged, unstaged, or thrown away from here.
 */
import { type ReactElement, useMemo, useState } from 'react';

import { countLines, hunkPatch, parseDiff, type FileDiff, type Hunk } from './diff';
import { isStaged, isUnstaged, isUntracked, picked, status, wholePath, type Change, type Patch, type Picked, type Status } from './git';
import { call } from './host';
import { isImage, Pictures, type Picture } from './image';
import { attempt } from './notice';
import { askConfirm } from './overlay';
import { PatchView, type HunkAction } from './patch';
import { useProject } from './project';
import { pulse, useRefresh } from './pulse';
import { Resolve } from './resolve';
import { useStore } from './store';
import { openFile } from './tabs';
import { Empty } from './ui';
import { view, ViewTools } from './view';

interface Shown {
  readonly change: Change;
  readonly staged: boolean;
}

/** The change to show: the one chosen while it still stands, else the first there is. */
const shownOf = (state: Status, pick: Picked | null): Shown | null => {
  const chosen = pick === null ? undefined : state.files.find((change) => change.path === pick.path);
  if (chosen && pick !== null) {
    if (pick.staged && isStaged(chosen)) return { change: chosen, staged: true };
    if (!pick.staged && (isUnstaged(chosen) || chosen.conflicted)) return { change: chosen, staged: false };
    return { change: chosen, staged: isStaged(chosen) };
  }
  const first = state.files.find((change) => isUnstaged(change) || change.conflicted) ?? state.files[0];
  return first ? { change: first, staged: !isUnstaged(first) && !first.conflicted } : null;
};

interface Loaded {
  readonly key: string;
  readonly patch: Patch;
}

export const Review = ({ root, active }: { readonly root: string; readonly active: boolean }): ReactElement => {
  const state = useProject(status, (current) => current);
  const pick = useProject(picked, (current) => current);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const shown = state?.repository ? shownOf(state, pick) : null;
  const blank = useStore(view, (current) => current.blank);
  const key = shown ? `${shown.change.path}\n${shown.staged}\n${blank}` : '';

  useRefresh(async () => {
    if (!active || shown === null || shown.change.conflicted) return;
    const patch = await call<Patch>('git.diff', { root, path: shown.change.path, orig: shown.change.orig, staged: shown.staged, untracked: isUntracked(shown.change), blank });
    setLoaded((current) => (current?.key === key && current.patch.patch === patch.patch ? current : { key, patch }));
  }, [root, key, active]);

  const diff: FileDiff | null = useMemo(() => (loaded && loaded.key === key ? parseDiff(loaded.patch.patch) : null), [loaded, key]);
  if (!state?.repository) return <Empty>このフォルダは git のリポジトリではありません。</Empty>;
  if (shown === null) return <Empty>変更はありません。</Empty>;
  const { change, staged } = shown;
  if (change.conflicted) return <Resolve key={change.path} root={root} state={state} change={change} active={active} />;
  const letter = staged ? change.index : change.work;
  const counts = diff ? countLines(diff) : null;

  const apply = async (hunk: Hunk, chosen: ReadonlySet<number> | null, cached: boolean, reverse: boolean): Promise<void> => {
    const patch = diff ? hunkPatch(diff, hunk, chosen, reverse) : null;
    if (patch === null) return;
    await attempt(() => call('git.apply', { root, patch, cached, reverse }));
    pulse();
  };
  const discard = async (hunk: Hunk, chosen: ReadonlySet<number> | null): Promise<void> => {
    const sure = await askConfirm({ title: chosen ? '選んだ行の変更を破棄しますか？' : 'この部分の変更を破棄しますか？', body: 'ファイルから変更を取り除きます。元には戻せません。', action: '破棄する', danger: true });
    if (sure) await apply(hunk, chosen, false, true);
  };
  const whole = async (command: 'git.stage' | 'git.unstage'): Promise<void> => {
    await attempt(() => call(command, { root, paths: [change.path] }));
    pulse();
  };
  // Part of a change can be staged only where the file is there on both sides; a new or deleted file goes whole.
  // A change shown without its white space is not the change there is, so no part of it can be staged.
  const partial = letter === 'M' && !blank;
  const actions: ReadonlyArray<HunkAction> = !partial
    ? []
    : staged
      ? [{ label: 'ステージから外す', chosenLabel: '選んだ行を外す', run: (hunk, chosen) => void apply(hunk, chosen, true, true) }]
      : [
          { label: '破棄', chosenLabel: '選んだ行を破棄', danger: true, run: (hunk, chosen) => void discard(hunk, chosen) },
          { label: 'ステージ', chosenLabel: '選んだ行をステージ', run: (hunk, chosen) => void apply(hunk, chosen, true, false) },
        ];

  const was = change.orig ?? change.path;
  const before: Picture | null = letter === 'A' || letter === '?' ? null : { path: was, from: staged ? { commit: 'HEAD' } : 'index' };
  const after: Picture | null = letter === 'D' ? null : { path: change.path, from: staged ? 'index' : 'work' };

  return (
    <div className="review">
      <div className="file-head">
        <span className="letter" data-letter={letter}>{letter}</span>
        <span className="file-head-path" title={change.path}><bdi>{change.orig ? `${change.orig} → ` : ''}{change.path}</bdi></span>
        {counts ? <><span className="plus">+{counts.added}</span><span className="minus">−{counts.removed}</span></> : null}
        <span className="tag" data-tone={staged ? 'add' : 'accent'}>{staged ? 'ステージ済み' : 'まだステージしていない変更'}</span>
        <ViewTools />
        {isStaged(change) && isUnstaged(change) ? (
          <button type="button" className="button" data-size="small" onClick={() => picked.set({ path: change.path, staged: !staged })}>{staged ? 'ステージしていない側を見る' : 'ステージ済みの側を見る'}</button>
        ) : null}
        {letter === 'D' ? null : <button type="button" className="button" data-size="small" onClick={() => openFile(wholePath(state, change.path))}>ファイルを開く</button>}
        <button type="button" className="button" data-size="small" onClick={() => void whole(staged ? 'git.unstage' : 'git.stage')}>{staged ? 'ファイルごと外す' : 'ファイルごとステージ'}</button>
      </div>
      <div className="diff-scroll">
        {diff && isImage(change.path) ? <Pictures root={root} before={before} after={after} version={loaded?.patch.patch ?? ''} /> : null}
        {diff && !(diff.binary && isImage(change.path)) ? <PatchView diff={diff} truncated={loaded?.patch.truncated ?? false} actions={actions} onOpenLine={(line) => openFile(wholePath(state, change.path), { line })} /> : null}
      </div>
    </div>
  );
};
