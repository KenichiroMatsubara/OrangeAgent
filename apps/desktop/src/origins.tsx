/** The remotes of the repository, under its branches: where each is, and adding, changing, renaming, and forgetting one. */
import { CloudIcon, PlusIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';

import { shownAddress } from './address';
import type { Branch, Origin } from './git';
import { call } from './host';
import { attempt, say } from './notice';
import { askChoice, askText, openMenu } from './overlay';
import { pulse, useRefresh } from './pulse';
import { IconButton } from './ui';

const add = async (root: string, origins: ReadonlyArray<Origin>): Promise<void> => {
  const url = await askText({ title: 'リモートを足す', body: 'アドレスを入れて、次に呼び名を決めます。', placeholder: 'https://github.com/owner/name.git', action: '次へ' });
  if (url === null) return;
  const name = await askText({ title: 'リモートの呼び名', value: origins.some((origin) => origin.name === 'origin') ? 'upstream' : 'origin', action: '足す' });
  if (name === null || !(await attempt(() => call('origin.add', { root, name, url })))) return;
  pulse();
  if (await attempt(() => call('git.fetch', { root }))) say(`${name} を足して、状態を取得しました。`);
  pulse();
};

const readdress = async (root: string, origin: Origin): Promise<void> => {
  const url = await askText({ title: `${origin.name} のアドレスを変える`, ...(origin.push === null ? {} : { body: `push の送り先は別に決められていて、変わりません：${shownAddress(origin.push)}` }), value: origin.url, action: '変える' });
  if (url === null || url === origin.url) return;
  if (await attempt(() => call('origin.address', { root, name: origin.name, url }))) say('アドレスを変えました。');
  pulse();
};

const rename = async (root: string, origin: Origin): Promise<void> => {
  const to = await askText({ title: `${origin.name} の呼び名を変える`, body: '追いかけているブランチの設定も、新しい呼び名に合わせて変わります。', value: origin.name, action: '変える' });
  if (to === null || to === origin.name) return;
  if (await attempt(() => call('origin.rename', { root, name: origin.name, to }))) say('呼び名を変えました。');
  pulse();
};

const remove = async (root: string, origin: Origin, branches: ReadonlyArray<Branch>): Promise<void> => {
  const theirs = branches.filter((branch) => branch.remote && branch.name.startsWith(`${origin.name}/`)).length;
  const following = branches.filter((branch) => !branch.remote && branch.upstream?.startsWith(`${origin.name}/`)).map((branch) => `・${branch.name}`);
  const sure = await askChoice({
    title: `リモート ${origin.name} を削除しますか？`,
    body: [
      `${shownAddress(origin.url)}\n\nこの Mac のリポジトリから、つなぎ先の設定と、取得してあった ${theirs} 本のリモートのブランチを消します。リモートにあるリポジトリは、そのまま残ります。`,
      ...(following.length > 0 ? [`次のブランチは、追いかける先がなくなります：\n${following.slice(0, 12).join('\n')}${following.length > 12 ? `\nほか ${following.length - 12} 本` : ''}`] : []),
    ].join('\n\n'),
    choices: [{ label: '削除する', value: 'go', kind: 'danger' }],
  });
  if (sure === null) return;
  if (await attempt(() => call('origin.remove', { root, name: origin.name }))) say(`${origin.name} を削除しました。`);
  pulse();
};

export const Origins = ({ root, branches }: { readonly root: string; readonly branches: ReadonlyArray<Branch> }): ReactElement => {
  const [origins, setOrigins] = useState<ReadonlyArray<Origin>>([]);
  useRefresh(async () => {
    const read = await call<Origin[]>('origin.list', { root });
    setOrigins((before) => (JSON.stringify(before) === JSON.stringify(read) ? before : read));
  }, [root]);
  const menu = (origin: Origin, x: number, y: number): void => openMenu({ x, y, entries: [
    { heading: origin.name },
    { label: 'アドレスをコピー', disabled: origin.url === '', onSelect: () => void navigator.clipboard.writeText(origin.url) },
    { label: 'アドレスを変える…', onSelect: () => void readdress(root, origin) },
    { label: '呼び名を変える…', onSelect: () => void rename(root, origin) },
    'separator',
    { label: '削除…', danger: true, onSelect: () => void remove(root, origin, branches) },
  ] });
  return (
    <div role="group" aria-label="リモートのつなぎ先">
      <div className="section">
        <span>リモートのつなぎ先</span>
        <span className="count">{origins.length}</span>
        <span className="row-tools"><IconButton label="リモートを足す" onClick={() => void add(root, origins)}><PlusIcon size={13} /></IconButton></span>
      </div>
      {origins.map((origin) => (
        <button key={origin.name} type="button" className="row" style={{ paddingLeft: 24 }} title={`${shownAddress(origin.url)}${origin.push === null ? '' : `\npush：${shownAddress(origin.push)}`}`} onClick={(event) => menu(origin, event.clientX, event.clientY)} onContextMenu={(event) => { event.preventDefault(); menu(origin, event.clientX, event.clientY); }}>
          <CloudIcon size={12} />
          <span className="row-name">{origin.name}</span>
          <span className="row-dim">{shownAddress(origin.url)}</span>
        </button>
      ))}
    </div>
  );
};
