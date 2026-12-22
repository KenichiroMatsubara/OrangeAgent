/** What a repository holds besides its own files, under its branches: other repositories (submodules), and large files kept apart (Git LFS). Each is out of sight when there is none. */
import { BoxIcon, DownloadIcon, FileWarningIcon, PackageIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';

import { wholePath, type Status } from './git';
import { call } from './host';
import { attempt, say } from './notice';
import { askChoice, openMenu } from './overlay';
import { shownAddress } from './address';
import { pulse, useRefresh } from './pulse';
import { IconButton } from './ui';
import { basename, openWorkspace } from './workspace';

interface Submodule {
  readonly path: string;
  readonly url: string | null;
  readonly recorded: string;
  /** The commit it is at; null when it has not been fetched. */
  readonly at: string | null;
}

const standing = (one: Submodule): string => (one.at === null ? '未取得' : one.at === one.recorded ? one.at.slice(0, 8) : `${one.at.slice(0, 8)}（記録は ${one.recorded.slice(0, 8)}）`);

/** Brings one, or all, to the commit recorded. One that has moved on is left with no branch at its new place, so the person is asked. */
const update = async (root: string, all: ReadonlyArray<Submodule>, path: string | null): Promise<void> => {
  const moved = all.filter((one) => (path === null || one.path === path) && one.at !== null && one.at !== one.recorded);
  if (moved.length > 0) {
    const sure = await askChoice({
      title: 'submodule を、記録されたコミットに合わせますか？',
      body: `次の submodule は、記録と違うコミットにいます。合わせると、いまのコミットから離れます。ブランチに入っていないコミットは、たどれなくなります。\n\n${moved.map((one) => `・${one.path}：${one.at?.slice(0, 8)} → ${one.recorded.slice(0, 8)}`).join('\n')}`,
      choices: [{ label: '合わせる', value: 'go', kind: 'danger' }],
    });
    if (sure === null) return;
  }
  say('submodule を更新しています…');
  if (await attempt(() => call('submodule.update', { root, path }))) say('submodule を更新しました。');
  pulse();
};

export const Submodules = ({ root, state }: { readonly root: string; readonly state: Status }): ReactElement | null => {
  const [found, setFound] = useState<ReadonlyArray<Submodule>>([]);
  useRefresh(async () => {
    const read = await call<Submodule[]>('submodule.list', { root });
    setFound((before) => (JSON.stringify(before) === JSON.stringify(read) ? before : read));
  }, [root]);
  if (found.length === 0) return null;
  const menu = (one: Submodule, x: number, y: number): void => openMenu({ x, y, entries: [
    { heading: one.path },
    { label: 'プロジェクトとして開く', disabled: one.at === null, onSelect: () => openWorkspace(wholePath(state, one.path)) },
    { label: one.at === null ? '取得する' : '記録されたコミットに合わせる', disabled: one.at === one.recorded, onSelect: () => void update(root, found, one.path) },
    { label: 'アドレスをコピー', disabled: one.url === null, onSelect: () => void navigator.clipboard.writeText(one.url ?? '') },
  ] });
  return (
    <div role="group" aria-label="submodule">
      <div className="section">
        <span>submodule</span>
        <span className="count">{found.length}</span>
        <span className="row-tools"><IconButton label="すべての submodule を取得して、記録されたコミットに合わせる" onClick={() => void update(root, found, null)}><DownloadIcon size={13} /></IconButton></span>
      </div>
      {found.map((one) => (
        <button key={one.path} type="button" className="row" data-ignored={one.at === null || undefined} style={{ paddingLeft: 24 }} title={`${one.path}\n${one.url === null ? '' : shownAddress(one.url)}`} onClick={(event) => menu(one, event.clientX, event.clientY)} onContextMenu={(event) => { event.preventDefault(); menu(one, event.clientX, event.clientY); }}>
          <PackageIcon size={12} />
          <span className="row-name">{basename(one.path)}</span>
          <span className="row-dim">{standing(one)}</span>
        </button>
      ))}
    </div>
  );
};

interface Large {
  readonly installed: boolean;
  readonly files: ReadonlyArray<{ readonly path: string; readonly size: number | null; readonly here: boolean }>;
}

const NONE: Large = { installed: false, files: [] };
/** How many of the files that are not here are named. */
const NAMED = 50;

const sizeOf = (bytes: number | null): string => (bytes === null ? '' : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export const LargeFiles = ({ root }: { readonly root: string }): ReactElement | null => {
  const [large, setLarge] = useState<Large>(NONE);
  useRefresh(async () => {
    const read = await call<Large>('large.list', { root });
    setLarge((before) => (JSON.stringify(before) === JSON.stringify(read) ? before : read));
  }, [root]);
  if (large.files.length === 0) return null;
  // One deleted from the disk is a change like any other, not one still to be fetched.
  const away = large.files.filter((file) => !file.here && file.size !== null);
  return (
    <div role="group" aria-label="LFS">
      <div className="section"><span>LFS</span><span className="count">{large.files.length}</span></div>
      <div className="row" style={{ paddingLeft: 24 }}>
        <BoxIcon size={12} />
        <span className="row-name">{away.length === 0 ? '中身はすべてあります' : `${away.length} 個は、中身がまだありません`}</span>
      </div>
      {large.installed ? null : <div className="row" style={{ paddingLeft: 24 }} title="brew install git-lfs で入れられます"><FileWarningIcon size={12} /><span className="row-name">git-lfs が入っていません</span></div>}
      {away.slice(0, NAMED).map((file) => (
        <div key={file.path} className="row" data-ignored style={{ paddingLeft: 38 }} title={`${file.path}\nファイルの代わりに、中身のありかを書いた数行だけがあります`}>
          <span className="row-name">{basename(file.path)}</span>
          <span className="row-dim">{sizeOf(file.size)}</span>
        </div>
      ))}
      {away.length > NAMED ? <div className="row" style={{ paddingLeft: 38 }}><span className="row-dim">ほか {away.length - NAMED} 個</span></div> : null}
    </div>
  );
};
