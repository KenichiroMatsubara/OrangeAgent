/**
 * The project's files as a tree. A folder is read when it is opened, and every open folder is
 * read again when the project changes, so a file the agent or a terminal makes appears by itself.
 */
import { ChevronDownIcon, ChevronRightIcon, FilePlusIcon, FolderPlusIcon, RefreshCwIcon } from 'lucide-react';
import { type MouseEvent, type ReactElement, useEffect, useMemo, useState } from 'react';

import { prefixOf, status, type Status } from './git';
import { call } from './host';
import { attempt } from './notice';
import { askConfirm, askText, openMenu } from './overlay';
import { useFront, useProject } from './project';
import { pulse } from './pulse';
import { keep, kept } from './store';
import { moveFile, openFile, tabs } from './tabs';
import { startTerminal } from './terminals';
import { trackEntries } from './track';
import { Empty, IconButton } from './ui';

interface Entry {
  readonly name: string;
  readonly path: string;
  readonly dir: boolean;
  readonly ignored: boolean;
}

type Listing = Readonly<Record<string, ReadonlyArray<Entry>>>;

interface Shown {
  readonly entry: Entry;
  readonly depth: number;
}

/** The entries in sight, in order: each open folder's entries follow it. */
const visible = (listing: Listing, open: ReadonlySet<string>, dir = '', depth = 0): Shown[] =>
  (listing[dir] ?? []).flatMap((entry) => [{ entry, depth }, ...(entry.dir && open.has(entry.path) ? visible(listing, open, entry.path, depth + 1) : [])]);

/**
 * Each changed file's letter by its path from the project's folder, and the folders that hold a
 * change. git names paths from the top of the repository, which may be above the project.
 */
const letters = (root: string, state: Status | null): { readonly files: ReadonlyMap<string, string>; readonly folders: ReadonlySet<string> } => {
  const files = new Map<string, string>();
  const folders = new Set<string>();
  if (!state?.repository) return { files, folders };
  const prefix = prefixOf(root, state);
  for (const change of state.files) {
    if (!change.path.startsWith(prefix)) continue;
    const path = change.path.slice(prefix.length);
    files.set(path, change.conflicted ? 'U' : change.work !== '.' ? change.work : change.index);
    const parts = path.split('/');
    for (let length = 1; length < parts.length; length += 1) folders.add(parts.slice(0, length).join('/'));
  }
  return { files, folders };
};

const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

export const Files = ({ root }: { readonly root: string }): ReactElement => {
  const openKey = `desk:tree:${root}`;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(kept<string[]>(openKey, [])));
  const [listing, setListing] = useState<Listing>({});
  const [again, setAgain] = useState(0);
  const state = useProject(status, (current) => current);
  const inFront = useFront();
  const active = useProject(tabs, (current) => current.active);
  const marks = useMemo(() => letters(root, state), [root, state]);

  useEffect(() => {
    let stale = false;
    const load = async (): Promise<void> => {
      const dirs = ['', ...open];
      const read = await Promise.all(dirs.map(async (dir) => [dir, await call<Entry[]>('files.list', { root, dir }).catch(() => null)] as const));
      if (stale) return;
      const next: Record<string, ReadonlyArray<Entry>> = {};
      for (const [dir, entries] of read) if (entries !== null) next[dir] = entries;
      setListing((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    void load();
    return () => {
      stale = true;
    };
    // Read again when the project's status changes, which is when files came, went, or changed.
  }, [root, open, state, again]);

  useEffect(() => {
    if (!inFront) return;
    const refresh = (): void => setAgain((count) => count + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [inFront]);

  const toggle = (path: string): void => {
    const next = new Set(open);
    if (!next.delete(path)) next.add(path);
    setOpen(next);
    keep(openKey, [...next]);
  };
  const changed = (): void => {
    setAgain((count) => count + 1);
    pulse();
  };
  const whole = (path: string): string => (path === '' ? root : `${root}/${path}`);

  const create = async (dir: string, folder: boolean): Promise<void> => {
    const name = await askText({ title: folder ? '新しいフォルダ' : '新しいファイル', ...(dir === '' ? {} : { body: `${dir}/ の中に作ります。` }), placeholder: folder ? 'フォルダ名' : 'ファイル名（a/b.ts のように書くとフォルダも作ります）', action: '作る' });
    if (name === null) return;
    const path = dir === '' ? name : `${dir}/${name}`;
    if (!(await attempt(() => call('files.create', { path: whole(path), dir: folder })))) return;
    if (dir !== '' && !open.has(dir)) toggle(dir);
    changed();
    if (!folder) openFile(whole(path));
  };
  const rename = async (entry: Entry): Promise<void> => {
    const name = await askText({ title: '名前を変える', value: entry.name, action: '変える' });
    if (name === null || name === entry.name) return;
    const parent = parentOf(entry.path);
    const to = parent === '' ? name : `${parent}/${name}`;
    if (!(await attempt(() => call('files.rename', { from: whole(entry.path), to: whole(to) })))) return;
    moveFile(whole(entry.path), whole(to));
    changed();
  };
  const remove = async (entry: Entry): Promise<void> => {
    const sure = await askConfirm({ title: `${entry.name} を削除しますか？`, body: entry.dir ? 'フォルダの中身もすべて削除します。元には戻せません。' : '元には戻せません。', action: '削除する', danger: true });
    if (!sure || !(await attempt(() => call('files.remove', { path: whole(entry.path) })))) return;
    moveFile(whole(entry.path), null);
    changed();
  };
  const menu = (event: MouseEvent, entry: Entry | null): void => {
    event.preventDefault();
    const dir = entry === null ? '' : entry.dir ? entry.path : parentOf(entry.path);
    const letter = entry === null ? undefined : marks.files.get(entry.path);
    const tracking = entry === null || !state?.repository ? [] : trackEntries({ root, path: `${prefixOf(root, state)}${entry.path}`, dir: entry.dir, tracked: !entry.ignored && letter !== '?' && letter !== 'U', ignored: entry.ignored }, event.clientX, event.clientY);
    openMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        { label: '新しいファイル…', onSelect: () => void create(dir, false) },
        { label: '新しいフォルダ…', onSelect: () => void create(dir, true) },
        'separator',
        { label: 'ここでターミナルを開く', onSelect: () => startTerminal({ root, cwd: whole(dir) }) },
        { label: 'パスをコピー', onSelect: () => void navigator.clipboard.writeText(whole(entry?.path ?? '')) },
        ...(tracking.length === 0 ? [] : ['separator' as const, ...tracking]),
        ...(entry === null ? [] : ['separator' as const, { label: '名前を変える…', onSelect: () => void rename(entry) }, { label: '削除…', danger: true, onSelect: () => void remove(entry) }]),
      ],
    });
  };

  const rows = visible(listing, open);
  return (
    <>
      <div className="panel-head">
        <span>ファイル</span>
        <IconButton label="新しいファイル" onClick={() => void create('', false)}><FilePlusIcon size={14} /></IconButton>
        <IconButton label="新しいフォルダ" onClick={() => void create('', true)}><FolderPlusIcon size={14} /></IconButton>
        <IconButton label="読み込み直す" onClick={changed}><RefreshCwIcon size={13} /></IconButton>
      </div>
      <div className="panel-body" role="tree" aria-label="ファイル" onContextMenu={(event) => menu(event, null)}>
        {listing[''] !== undefined && rows.length === 0 ? <Empty>このフォルダは空です。</Empty> : null}
        {rows.map(({ entry, depth }) => {
          const letter = entry.dir ? (marks.folders.has(entry.path) ? '•' : null) : marks.files.get(entry.path) ?? null;
          return (
            <button
              key={entry.path}
              type="button"
              role="treeitem"
              className="row"
              aria-expanded={entry.dir ? open.has(entry.path) : undefined}
              aria-selected={!entry.dir && active === `file:${whole(entry.path)}`}
              data-ignored={entry.ignored || undefined}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => (entry.dir ? toggle(entry.path) : openFile(whole(entry.path)))}
              onContextMenu={(event) => { event.stopPropagation(); menu(event, entry); }}
            >
              {entry.dir ? (open.has(entry.path) ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />) : <span style={{ width: 14, flex: 'none' }} />}
              <span className="row-name row-fill" data-letter={letter === '•' ? 'M' : letter ?? undefined}>{entry.name}</span>
              {letter ? <span className="letter" data-letter={letter === '•' ? 'M' : letter}>{letter === 'U' ? '!' : letter}</span> : null}
            </button>
          );
        })}
      </div>
    </>
  );
};
