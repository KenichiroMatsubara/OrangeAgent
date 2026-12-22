/**
 * What the person has git do with a file from its menu, wherever files are listed: leaving it
 * out of git's sight, tracking it no longer, putting it back as a commit has it, and taking one
 * side of it whole where two clash.
 */
import { sidesOf } from './clash';
import type { Change, Status } from './git';
import { call } from './host';
import { attempt, say } from './notice';
import { askChoice, openMenu, type MenuEntry } from './overlay';
import { pulse } from './pulse';
import { showFileHistory } from './trace';
import { basename, dirname } from './workspace';

export interface Tracked {
  readonly root: string;
  /** From the top of the repository. */
  readonly path: string;
  readonly dir: boolean;
  readonly tracked: boolean;
  /** Whether git leaves it out already. */
  readonly ignored: boolean;
}

type Ignored = 'file' | 'extension' | 'folder';

const extensionOf = (path: string): string | null => /[^.]\.([^.]+)$/u.exec(basename(path))?.[1] ?? null;

const ignore = async ({ root, tracked }: Tracked, path: string, kind: Ignored): Promise<void> => {
  let line = '';
  const done = await attempt(async () => {
    line = await call<string>('git.ignore', { root, path, kind });
  });
  if (done) say(tracked ? `.gitignore に ${line} を足しました。すでに追跡しているファイルには効かないので、無視するには「追跡をやめる」も必要です。` : `.gitignore に ${line} を足しました。`);
  pulse();
};

const ignoreMenu = (what: Tracked, x: number, y: number): void => {
  const extension = what.dir ? null : extensionOf(what.path);
  const folder = what.dir ? what.path : dirname(what.path);
  openMenu({ x, y, entries: [
    { heading: '.gitignore に足す' },
    ...(what.dir ? [] : [{ label: `このファイル（${basename(what.path)}）`, onSelect: () => void ignore(what, what.path, 'file') }]),
    ...(extension === null ? [] : [{ label: `この拡張子すべて（*.${extension}）`, onSelect: () => void ignore(what, what.path, 'extension') }]),
    ...(folder === '' ? [] : [{ label: `フォルダごと（${folder}/）`, onSelect: () => void ignore(what, folder, 'folder') }]),
  ] });
};

const untrack = async (what: Tracked): Promise<void> => {
  const { root, path, dir } = what;
  const how = await askChoice({
    title: `${basename(path)} の追跡をやめますか？`,
    body: `${dir ? 'フォルダの中のファイルはすべて' : 'ファイルは'}この Mac に残りますが、git では削除としてステージされます。コミットして送ると、ほかの人が取り込んだときに、その人の手元からは消えます。`,
    choices: [
      { label: 'やめる', value: 'only', kind: 'danger' },
      { label: 'やめて .gitignore に足す', value: 'both', kind: 'danger' },
    ],
  });
  if (how === null) return;
  const done = await attempt(async () => {
    await call('git.untrack', { root, path });
    if (how === 'both') await call('git.ignore', { root, path, kind: dir ? 'folder' : 'file' });
  });
  if (done) say(`${basename(path)} の追跡をやめました。`);
  pulse();
};

/** What a file's or a folder's menu offers of git. */
export const trackEntries = (what: Tracked, x: number, y: number): ReadonlyArray<MenuEntry> => [
  ...(what.dir || !what.tracked ? [] : [{ label: '履歴を見る・過去の版に戻す…', onSelect: () => showFileHistory(what.path) }]),
  ...(what.ignored ? [] : [{ label: '.gitignore に足す…', onSelect: () => ignoreMenu(what, x, y) }]),
  ...(what.tracked ? [{ label: '追跡をやめる…', danger: true, onSelect: () => void untrack(what) }] : []),
];

/** Puts a file back as a commit has it, once the person has seen what is written over. */
export const restoreFile = async (root: string, state: Status, path: string, hash: string, words: string): Promise<void> => {
  const changed = state.files.some((change) => change.path === path);
  const how = await askChoice({
    title: `${basename(path)} を${words}に戻しますか？`,
    body: `${path}\n\nいまの内容を、${words}で置き換えてステージします。コミットするまで、履歴は変わりません。${changed ? '\n\nこのファイルには、まだコミットしていない変更があります。その変更は消えて、元には戻せません。' : ''}`,
    choices: [{ label: changed ? '変更を捨てて戻す' : '戻す', value: 'go', kind: changed ? 'danger' : 'primary' }],
  });
  if (how === null) return;
  if (await attempt(() => call('git.restore', { root, hash, path }))) say(`${basename(path)} を${words}に戻しました。`);
  pulse();
};

/** Takes one side of a clash for the whole file. */
export const takeSide = async (root: string, state: Status, change: Change, side: 'ours' | 'theirs'): Promise<void> => {
  const names = sidesOf(state.state, state.branch);
  const other = side === 'ours' ? 'theirs' : 'ours';
  const how = await askChoice({
    title: `${basename(change.path)} を、ファイルごと「${names[side]}」にしますか？`,
    body: `${change.path}\n\n「${names[other]}」がこのファイルにした変更と、競合を直している途中の内容は使われません。そのままステージし、解決済みにします。`,
    choices: [{ label: `${side === 'ours' ? 'こちら側' : '相手側'}にする`, value: 'go', kind: 'danger' }],
  });
  if (how === null) return;
  if (await attempt(() => call('git.resolve', { root, path: change.path, side }))) say(`${basename(change.path)} を解決しました。`);
  pulse();
};

/** What the menu of a file in conflict offers. */
export const clashEntries = (root: string, state: Status, change: Change): ReadonlyArray<MenuEntry> => {
  const names = sidesOf(state.state, state.branch);
  return [
    { label: 'ファイルごとこちら側にする…', hint: names.ours, onSelect: () => void takeSide(root, state, change, 'ours') },
    { label: 'ファイルごと相手側にする…', hint: names.theirs, onSelect: () => void takeSide(root, state, change, 'theirs') },
  ];
};
