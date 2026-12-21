/** Switching by typing: to another branch (⌘⇧B), or to another repository (⌘⇧O). */
import { FolderIcon, FolderGit2Icon, FolderPlusIcon, GitBranchIcon, GitBranchPlusIcon } from 'lucide-react';
import { type ReactElement, useEffect, useMemo, useState } from 'react';

import { findPaths } from './fuzzy';
import { ago, type Branch, type Status } from './git';
import { call } from './host';
import { fail } from './notice';
import { lit, Palette, type Found } from './palette';
import { useStore } from './store';
import { switchBranch, switchTo } from './switch';
import { readSummaries, standing, summaries } from './summaries';
import { keyOf } from './tree';
import { basename, chooseFolder, dirname, listed, openWorkspace, short, workspace } from './workspace';

const LIMIT = 80;

export const BranchSwitcher = ({ root, state }: { readonly root: string; readonly state: Status }): ReactElement => {
  const [branches, setBranches] = useState<ReadonlyArray<Branch> | null>(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    call<Branch[]>('branch.list', { root }).then(setBranches).catch(fail);
  }, [root]);
  const found = useMemo((): ReadonlyArray<Found> => {
    const all = branches ?? [];
    const followed = new Set(all.filter((branch) => !branch.remote).map((branch) => branch.upstream));
    // A remote branch a local one already follows is reached through the local one; the local ones come first, without the one already checked out.
    const offered = [...all.filter((branch) => !branch.remote && !branch.current), ...all.filter((branch) => branch.remote && !followed.has(branch.name))];
    const rows = findPaths(offered.map((branch) => branch.name), query, LIMIT).flatMap((entry): Found[] => {
      const branch = offered.find((one) => one.name === entry.path);
      if (!branch) return [];
      return [{
        key: keyOf(branch),
        icon: branch.worktree === null ? <GitBranchIcon size={13} /> : <FolderGit2Icon size={13} />,
        name: lit(branch.name, 0, new Set(entry.hits)),
        dim: branch.remote ? 'リモート' : branch.worktree === null ? branch.subject : '別のフォルダで開かれています',
        hint: ago(branch.time),
        choose: () => void switchBranch(root, branch),
      }];
    });
    const name = query.trim().replace(/\s+/gu, '-');
    if (name === '' || branches === null || all.some((branch) => !branch.remote && branch.name === name)) return rows;
    return [...rows, { key: 'new', icon: <GitBranchPlusIcon size={13} />, name: `「${name}」を新しく作る`, dim: `いまの ${state.branch ?? 'HEAD'} から`, choose: () => void switchTo(root, { name, from: null }) }];
  }, [branches, query, root, state.branch]);
  return <Palette label="ブランチを切り替える" placeholder="ブランチ名の一部（ない名前なら新しく作れます）" query={query} onQuery={setQuery} found={found} none={branches === null ? '読み込んでいます…' : '見つかりません。'} />;
};

/** Repositories by typing: with nothing typed, the ones gone to last come first, the one before this at the top. */
export const RepositorySwitcher = (): ReactElement => {
  const [query, setQuery] = useState('');
  const { root, recent } = useStore(workspace, (state) => state);
  const places = useStore(listed, (state) => state.places);
  const read = useStore(summaries, (state) => state);
  useEffect(() => {
    void readSummaries().catch(() => undefined);
  }, []);
  const found = useMemo((): ReadonlyArray<Found> => {
    const roots = [...new Set([...recent, ...places.map((place) => place.root)])].filter((path) => path !== root);
    const rows = findPaths(roots, query, LIMIT).map((entry): Found => {
      const hits = new Set(entry.hits);
      const name = basename(entry.path);
      return { key: entry.path, icon: <FolderIcon size={13} />, name: lit(name, entry.path.length - name.length, hits), dim: short(dirname(entry.path)), hint: standing(read[entry.path]), choose: () => openWorkspace(entry.path) };
    });
    const choose = async (): Promise<void> => {
      const chosen = await chooseFolder();
      if (chosen !== null) openWorkspace(chosen);
    };
    return [...rows, { key: 'open', icon: <FolderPlusIcon size={13} />, name: 'ほかのフォルダを開く…', choose: () => void choose().catch(fail) }];
  }, [query, root, recent, places, read]);
  return <Palette label="リポジトリを切り替える" placeholder="リポジトリ名の一部" query={query} onQuery={setQuery} found={found} none="見つかりません。" />;
};
