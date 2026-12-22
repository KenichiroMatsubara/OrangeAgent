/**
 * The changes: what is changed, in two lists (staged, and not yet), and the commit. A file is
 * staged, unstaged, or thrown away from its row; choosing a row shows its change in the main
 * area, where single hunks and lines are staged.
 */
import { ArchiveIcon, FileIcon, MinusIcon, PlusIcon, Undo2Icon } from 'lucide-react';
import { type KeyboardEvent, type ReactElement, useEffect, useState } from 'react';

import { isStaged, isUnstaged, isUntracked, letterLabel, picked, wholePath, type Change, type Status } from './git';
import { putAside } from './acts';
import { undoable } from './trace';
import { call } from './host';
import { attempt, say } from './notice';
import { askConfirm, openMenu, type MenuEntry } from './overlay';
import { useProject } from './project';
import { pulse } from './pulse';
import { openChanges, openFile } from './tabs';
import { clashEntries, trackEntries } from './track';
import { Empty, IconButton } from './ui';
import { basename, dirname } from './workspace';

const STATES: Readonly<Record<string, string>> = { merge: 'マージの途中です', rebase: 'リベースの途中です', 'cherry-pick': 'チェリーピックの途中です', revert: 'リバートの途中です', am: 'パッチを当てている途中です' };
const NAMES: Readonly<Record<string, string>> = { merge: 'マージ', rebase: 'リベース', 'cherry-pick': 'チェリーピック', revert: 'リバート', am: 'パッチ適用' };

/** The message being written for each project, kept while the panel is out of sight. */
const drafts = new Map<string, string>();

interface RowProps {
  readonly change: Change;
  readonly staged: boolean;
  readonly selected: boolean;
  readonly onPick: () => void;
  readonly onOpen: () => void;
  readonly onMenu: (x: number, y: number) => void;
  readonly tools: ReactElement;
}

const Row = ({ change, staged, selected, onPick, onOpen, onMenu, tools }: RowProps): ReactElement => {
  const letter = change.conflicted ? 'U' : staged ? change.index : change.work;
  return (
    <div className="row" role="option" aria-selected={selected} tabIndex={0} style={{ paddingLeft: 12 }} title={`${change.path}（${letterLabel(letter)}）`} onClick={onPick} onDoubleClick={onOpen} onKeyDown={(event) => { if (event.key === 'Enter') onPick(); }} onContextMenu={(event) => { event.preventDefault(); onMenu(event.clientX, event.clientY); }}>
      <span className="letter" data-letter={letter}>{letter === 'U' ? '!' : letter}</span>
      <span className="row-name" data-letter={letter === 'D' ? 'D' : undefined} style={letter === 'D' ? { textDecoration: 'line-through' } : undefined}>{basename(change.path)}</span>
      <span className="row-dim">{change.orig ? `${change.orig} → ` : ''}{dirname(change.path)}</span>
      <span className="row-tools" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>{tools}</span>
    </div>
  );
};

interface ChangesProps {
  readonly root: string;
  readonly status: Status;
}

export const Changes = ({ root, status }: ChangesProps): ReactElement => {
  const [message, setMessage] = useState<string>(() => drafts.get(root) ?? '');
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const pick = useProject(picked, (state) => state);
  useEffect(() => {
    drafts.set(root, message);
  }, [root, message]);

  const conflicts = status.files.filter((change) => change.conflicted);
  const staged = status.files.filter(isStaged);
  const unstaged = status.files.filter(isUnstaged);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    const done = await attempt(work);
    setBusy(false);
    pulse();
    return done;
  };
  const stage = (paths: ReadonlyArray<string>): Promise<boolean> => run(() => call('git.stage', { root, paths }));
  const unstage = (paths: ReadonlyArray<string>): Promise<boolean> => run(() => call('git.unstage', { root, paths }));
  const discard = async (changes: ReadonlyArray<Change>): Promise<void> => {
    const [first] = changes;
    if (!first) return;
    const what = changes.length === 1 ? basename(first.path) : `${changes.length} 個のファイル`;
    const sure = await askConfirm({ title: `${what} の変更を破棄しますか？`, body: 'まだステージしていない変更を捨てます。git が追跡していない新しいファイルは削除します。元には戻せません。', action: '破棄する', danger: true });
    if (!sure) return;
    await run(() => call('git.discard', { root, tracked: changes.filter((change) => !isUntracked(change)).map((change) => change.path), untracked: changes.filter(isUntracked).map((change) => change.path) }));
  };
  const show = (change: Change, side: boolean): void => {
    picked.set({ path: change.path, staged: side });
    openChanges();
  };
  /** A file's menu: what its row's buttons do, and what git is told of the file itself. */
  const menu = (change: Change, side: 'clash' | 'staged' | 'changed') => (x: number, y: number): void => {
    const own: ReadonlyArray<MenuEntry> =
      side === 'clash'
        ? [...clashEntries(root, status, change), { label: '直したのでステージ', onSelect: () => void stage([change.path]) }]
        : side === 'staged'
          ? [{ label: 'ステージから外す', onSelect: () => void unstage([change.path]) }]
          : [{ label: 'ステージ', onSelect: () => void stage([change.path]) }, { label: '変更を破棄…', danger: true, onSelect: () => void discard([change]) }];
    const letter = side === 'staged' ? change.index : change.work;
    openMenu({ x, y, entries: [
      { label: 'ファイルを開く', disabled: letter === 'D', onSelect: () => openFile(wholePath(status, change.path)) },
      { label: 'パスをコピー', onSelect: () => void navigator.clipboard.writeText(wholePath(status, change.path)) },
      'separator',
      ...own,
      'separator',
      // One deleted is tracked no longer once that is committed; one in conflict is settled first.
      ...trackEntries({ root, path: change.path, dir: false, tracked: !isUntracked(change), ignored: false }, x, y).filter((entry) => typeof entry === 'string' || !('danger' in entry) || (side !== 'clash' && letter !== 'D')),
    ] });
  };
  const commit = async (): Promise<void> => {
    // With nothing staged, everything changed is committed, as `git commit -a` with new files would.
    if (staged.length === 0 && !amend && !(await stage(unstaged.map((change) => change.path)))) return;
    if (!(await run(() => call('git.commit', { root, message, amend })))) return;
    setMessage('');
    setAmend(false);
    say(amend ? '直前のコミットを修正しました。' : 'コミットしました。');
  };
  // What git is in the middle of is ended here: gone on with once nothing conflicts, or put back to where it began.
  const proceed = async (state: Status['state']): Promise<void> => {
    if (state === null) return;
    if (!(await run(() => call('git.continue', { root })))) return;
    say(`${NAMES[state]}を終えました。`);
    // What the history began and a conflict stopped can be put back from where it has now come to.
    const begun = undoable.at(root).get();
    if (begun === null || begun.after !== null) return;
    const now = await call<Status>('git.status', { root }).catch(() => null);
    undoable.at(root).set(now?.oid ? { ...begun, after: now.oid } : null);
  };
  const abort = async (state: Status['state']): Promise<void> => {
    if (state === null) return;
    const sure = await askConfirm({ title: `${NAMES[state]}を中止しますか？`, body: '始める前の状態に戻します。途中で直した内容は消えます。', action: '中止する', danger: true });
    if (!sure || !(await run(() => call('git.abort', { root })))) return;
    say(`${NAMES[state]}を中止しました。`);
    if (undoable.at(root).get()?.after === null) undoable.at(root).set(null);
  };
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && canCommit) void commit();
  };
  const canCommit = !busy && conflicts.length === 0 && (amend || ((staged.length > 0 || unstaged.length > 0) && message.trim() !== ''));
  const selected = (change: Change, side: boolean): boolean => pick?.path === change.path && pick.staged === side;

  return (
    <>
      <div className="commit">
        <textarea className="input" rows={3} value={message} placeholder={amend ? 'メッセージ（空なら直前のものをそのまま使います）' : 'コミットメッセージ'} spellCheck={false} onChange={(event) => setMessage(event.target.value)} onKeyDown={keys} />
        <div className="commit-actions">
          <label className="check"><input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} />直前を修正（amend）</label>
          <button type="button" className="button" data-kind="primary" disabled={!canCommit} title="⌘Enter" onClick={() => void commit()}>
            {amend ? '修正してコミット' : staged.length === 0 && unstaged.length > 0 ? 'すべてコミット' : 'コミット'}
          </button>
        </div>
      </div>
      {status.state ? (
        <div className="banner" data-ends>
          <span>{STATES[status.state]}。{conflicts.length > 0 ? '競合のファイルを選んで解決すると、続けられます。' : '続けるか、中止します。'}</span>
          <button type="button" className="button" data-size="small" data-kind="primary" disabled={busy || conflicts.length > 0} title={conflicts.length > 0 ? '競合が残っています' : undefined} onClick={() => void proceed(status.state)}>続ける</button>
          <button type="button" className="button" data-size="small" disabled={busy} onClick={() => void abort(status.state)}>中止</button>
        </div>
      ) : null}
      <div className="panel-body" role="listbox" aria-label="変更">
        {status.files.length === 0 ? <Empty>変更はありません。</Empty> : null}
        {conflicts.length > 0 ? (
          <>
            <div className="section"><span>競合</span><span className="count">{conflicts.length}</span></div>
            {conflicts.map((change) => (
              <Row key={change.path} change={change} staged={false} selected={selected(change, false)} onPick={() => show(change, false)} onOpen={() => openFile(wholePath(status, change.path))} onMenu={menu(change, 'clash')} tools={<IconButton label="直したのでステージ" onClick={() => void stage([change.path])}><PlusIcon size={14} /></IconButton>} />
            ))}
          </>
        ) : null}
        {staged.length > 0 ? (
          <>
            <div className="section">
              <span>ステージ済み</span>
              <span className="count">{staged.length}</span>
              <span className="row-tools"><IconButton label="すべてステージから外す" onClick={() => void unstage(staged.map((change) => change.path))}><MinusIcon size={14} /></IconButton></span>
            </div>
            {staged.map((change) => (
              <Row
                key={change.path}
                change={change}
                staged
                selected={selected(change, true)}
                onMenu={menu(change, 'staged')}
                onPick={() => show(change, true)}
                onOpen={() => openFile(wholePath(status, change.path))}
                tools={
                  <>
                    <IconButton label="ファイルを開く" onClick={() => openFile(wholePath(status, change.path))}><FileIcon size={13} /></IconButton>
                    <IconButton label="ステージから外す" onClick={() => void unstage([change.path])}><MinusIcon size={14} /></IconButton>
                  </>
                }
              />
            ))}
          </>
        ) : null}
        {unstaged.length > 0 ? (
          <>
            <div className="section">
              <span>変更</span>
              <span className="count">{unstaged.length}</span>
              <span className="row-tools">
                <IconButton label="すべての変更を退避する（stash）" onClick={() => void putAside(root)}><ArchiveIcon size={13} /></IconButton>
                <IconButton label="すべての変更を破棄" danger onClick={() => void discard(unstaged)}><Undo2Icon size={13} /></IconButton>
                <IconButton label="すべてステージ" onClick={() => void stage(unstaged.map((change) => change.path))}><PlusIcon size={14} /></IconButton>
              </span>
            </div>
            {unstaged.map((change) => (
              <Row
                key={change.path}
                change={change}
                staged={false}
                selected={selected(change, false)}
                onMenu={menu(change, 'changed')}
                onPick={() => show(change, false)}
                onOpen={() => openFile(wholePath(status, change.path))}
                tools={
                  <>
                    <IconButton label="ファイルを開く" onClick={() => openFile(wholePath(status, change.path))}><FileIcon size={13} /></IconButton>
                    <IconButton label="変更を破棄" danger onClick={() => void discard([change])}><Undo2Icon size={13} /></IconButton>
                    <IconButton label="ステージ" onClick={() => void stage([change.path])}><PlusIcon size={14} /></IconButton>
                  </>
                }
              />
            ))}
          </>
        ) : null}
      </div>
    </>
  );
};
