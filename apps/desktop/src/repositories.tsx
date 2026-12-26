/**
 * The person's repositories, in the order and the groups they put them in. Each row says how
 * the repository stands (its branch, what is changed, how far it is from its remote) and what
 * the agents in it are doing; choosing one brings it to the front as it was left. Rows and
 * groups are dragged to where they should be.
 */
import { Field } from '@mail/t3chat/parts';
import { ChevronDownIcon, ChevronRightIcon, CloudDownloadIcon, FolderIcon, FolderPlusIcon, PlusIcon, XIcon } from 'lucide-react';
import { type DragEvent, type MouseEvent, type ReactElement, useEffect, useMemo, useState } from 'react';

import { activities, marksOf, together } from './activity';
import { closeProject, forgetProject } from './close';
import { call, native } from './host';
import { add, addGroup, changeGroup, move, moveGroup, removeGroup, rowsOf, sortGroup, type Group } from './listed';
import { attempt, fail, say } from './notice';
import { askConfirm, askText, menuUnder, openMenu, type MenuEntry } from './overlay';
import { front } from './project';
import { pulse, usePulse } from './pulse';
import { MarkList } from './sessions';
import { useStore } from './store';
import { readSummaries, standing, summaries } from './summaries';
import { threads } from './threads';
import { Empty, IconButton } from './ui';
import { arrange, basename, chooseFolder, listed, opened, openWorkspace, short } from './workspace';

/** How many pulses apart the list is read again while it is in sight. */
const EVERY = 4;
const FETCHED_AT_ONCE = 4;

/** Asks for a folder: with the system's dialog in the app, by its path elsewhere. */
const askFolder = (title: string): Promise<string | null> => (native ? chooseFolder(title) : askText({ title, placeholder: '/Users/you/folder', action: '選ぶ' }));

const openFolder = async (): Promise<void> => {
  const chosen = await askFolder('開くフォルダを選ぶ');
  if (chosen !== null) openWorkspace(chosen);
};

const clone = async (): Promise<void> => {
  const url = await askText({ title: 'リポジトリをクローンする', body: 'アドレスを入れて、次に置き場所のフォルダを選びます。', placeholder: 'https://github.com/owner/name.git', action: '次へ' });
  if (url === null) return;
  const parent = await askFolder('クローンを置くフォルダを選ぶ');
  if (parent === null) return;
  say('クローンしています。終わると開きます。');
  openWorkspace(await call<string>('repositories.clone', { url, parent }));
};

const find = async (): Promise<void> => {
  const root = await askFolder('リポジトリを探すフォルダを選ぶ');
  if (root === null) return;
  const there = new Set(listed.get().places.map((place) => place.root));
  const found = (await call<string[]>('repositories.find', { root })).filter((path) => !there.has(path));
  if (found.length === 0) return say('新しく足せるリポジトリは見つかりませんでした。');
  const sure = await askConfirm({ title: `${found.length} 個のリポジトリを一覧に足しますか？`, body: `${found.slice(0, 12).map(short).join('\n')}${found.length > 12 ? `\nほか ${found.length - 12} 個` : ''}`, action: '足す' });
  if (!sure) return;
  arrange((current) => add(current, found));
  await readSummaries();
};

const newGroup = async (root: string | null = null): Promise<void> => {
  const name = await askText({ title: '新しいグループ', placeholder: '仕事', action: '作る' });
  if (name === null) return;
  const id = crypto.randomUUID();
  arrange((current) => {
    const made = addGroup(current, id, name);
    return root === null ? made : move(made, root, id);
  });
};

/** Asks every remote what it has, a few at a time. */
const fetchAll = async (): Promise<void> => {
  const waiting = Object.values(summaries.get()).filter((summary) => summary.repository).map((summary) => summary.root);
  const failed: string[] = [];
  const work = async (): Promise<void> => {
    for (let root = waiting.shift(); root !== undefined; root = waiting.shift()) {
      const at = root;
      await call('git.fetch', { root: at }).catch(() => failed.push(basename(at)));
    }
  };
  await Promise.all(Array.from({ length: FETCHED_AT_ONCE }, work));
  await readSummaries();
  pulse();
  if (failed.length > 0) return fail(`リモートに届かなかったリポジトリがあります：${failed.join('、')}`);
  say('すべてのリモートの状態を取得しました。');
};

const repositoryMenu = (root: string, x: number, y: number): void => {
  const { groups, places } = listed.get();
  const group = places.find((place) => place.root === root)?.group ?? null;
  const into: ReadonlyArray<MenuEntry> = [
    { heading: 'グループに移す' },
    ...groups.map((one) => ({ label: one.name, checked: one.id === group, onSelect: () => arrange((current) => move(current, root, one.id)) })),
    ...(group === null ? [] : [{ label: 'グループから出す', onSelect: () => arrange((current) => move(current, root, null)) }]),
    { label: '新しいグループ…', onSelect: () => void newGroup(root) },
  ];
  openMenu({ x, y, entries: [
    { label: '開く', onSelect: () => openWorkspace(root) },
    { label: 'Finder で見る', onSelect: () => void attempt(() => call('app.reveal', { path: root })) },
    { label: 'パスをコピー', onSelect: () => void navigator.clipboard.writeText(root) },
    'separator',
    ...into,
    'separator',
    { label: 'プロジェクトを閉じる', disabled: !opened.get().includes(root), onSelect: () => void closeProject(root).catch(fail) },
    { label: '一覧から外す（フォルダは残ります）', danger: true, onSelect: () => void forgetProject(root).catch(fail) },
  ] });
};

const groupMenu = (group: Group, x: number, y: number): void => openMenu({ x, y, entries: [
  { label: '名前を変える…', onSelect: () => void askText({ title: 'グループの名前を変える', value: group.name, action: '変える' }).then((name) => (name === null ? undefined : arrange((current) => changeGroup(current, group.id, { name })))) },
  { label: '中を名前順に並べる', onSelect: () => arrange((current) => sortGroup(current, group.id)) },
  'separator',
  { label: 'グループをなくす（中身は一覧に残ります）', danger: true, onSelect: () => arrange((current) => removeGroup(current, group.id)) },
] });

/** What is being dragged: a repository by its folder, or a group by its id. */
type Dragged = { readonly kind: 'repository' | 'group'; readonly id: string };

/** Where it would land: beside a row, or inside a group. */
interface Landing {
  readonly key: string;
  readonly side: 'before' | 'after' | 'inside';
}

const Doing = ({ root }: { readonly root: string }): ReactElement | null => {
  const all = useStore(threads, (state) => state);
  const doing = useStore(activities, (state) => state);
  const marks = useMemo(() => marksOf(together((all ?? []).filter((thread) => thread.root === root).flatMap((thread) => doing[thread.id] ?? []))), [all, doing, root]);
  return <MarkList marks={marks} />;
};

export const Repositories = (): ReactElement => {
  const list = useStore(listed, (state) => state);
  const read = useStore(summaries, (state) => state);
  const open = useStore(opened, (state) => state);
  const here = useStore(front, (state) => state);
  const [query, setQuery] = useState('');
  const [fetching, setFetching] = useState(false);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  const turn = Math.floor(usePulse() / EVERY);
  useEffect(() => {
    void readSummaries().catch(() => undefined);
  }, [turn, list.places.length]);
  const rows = useMemo(() => rowsOf(list, query), [list, query]);

  const over = (event: DragEvent, key: string, kind: Dragged['kind']): void => {
    if (dragged === null || (dragged.kind === 'group' && kind === 'repository')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const side = dragged.kind === 'repository' && kind === 'group' ? 'inside' : event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setLanding((current) => (current?.key === key && current.side === side ? current : { key, side }));
  };
  const done = (): void => {
    setDragged(null);
    setLanding(null);
  };
  /** The one after `id` among its fellows, which is what landing after it is landing before. */
  const next = (ids: ReadonlyArray<string>, id: string): string | null => ids[ids.indexOf(id) + 1] ?? null;
  const onRepository = (root: string, group: string | null): void => {
    if (dragged?.kind !== 'repository' || landing === null) return done();
    const fellows = list.places.filter((place) => place.group === group && place.root !== dragged.id).map((place) => place.root);
    if (dragged.id !== root) arrange((current) => move(current, dragged.id, group, landing.side === 'before' ? root : next(fellows, root)));
    done();
  };
  const onGroup = (id: string): void => {
    if (dragged === null || landing === null) return done();
    const fellows = list.groups.filter((group) => group.id !== dragged.id).map((group) => group.id);
    if (dragged.kind === 'repository') arrange((current) => move(current, dragged.id, id));
    else if (dragged.id !== id) arrange((current) => moveGroup(current, dragged.id, landing.side === 'before' ? id : next(fellows, id)));
    done();
  };
  const drag = (what: Dragged) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', what.id);
      setDragged(what);
    },
    onDragEnd: done,
  });
  const menu = (event: MouseEvent): void => menuUnder(event.currentTarget, [
    { label: 'フォルダを開く…', onSelect: () => void openFolder().catch(fail) },
    { label: 'クローンする…', onSelect: () => void clone().catch(fail) },
    { label: 'フォルダの中から探して足す…', onSelect: () => void find().catch(fail) },
    'separator',
    { label: '新しいグループ…', onSelect: () => void newGroup() },
  ]);

  return (
    <>
      <div className="panel-head">
        <span>リポジトリ</span>
        <IconButton label="すべてのリモートの状態を取りに行く（fetch）" disabled={fetching} onClick={() => { setFetching(true); void fetchAll().catch(fail).finally(() => setFetching(false)); }}><CloudDownloadIcon size={14} className={fetching ? 'pulse' : undefined} /></IconButton>
        <IconButton label="新しいグループ" onClick={() => void newGroup()}><FolderPlusIcon size={14} /></IconButton>
        <IconButton label="リポジトリを足す" onClick={menu}><PlusIcon size={15} /></IconButton>
      </div>
      <div className="refs-tools">
        <Field value={query} placeholder="リポジトリを絞り込む" aria-label="リポジトリを絞り込む" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }} />
      </div>
      <div className="panel-body repositories" role="tree" aria-label="リポジトリ" onDragOver={(event) => { if (dragged !== null) { event.preventDefault(); setLanding(null); } }} onDrop={() => { if (dragged?.kind === 'repository') arrange((current) => move(current, dragged.id, null)); done(); }}>
        {rows.length === 0 ? <Empty>{query === '' ? 'まだリポジトリがありません。＋ から足してください。' : '見つかりません。'}</Empty> : null}
        {rows.map((row) => {
          if (row.kind === 'group') {
            const { group } = row;
            const toggle = (): void => arrange((current) => changeGroup(current, group.id, { closed: !group.closed }));
            return (
              <div key={group.id} className="row repository-group" role="treeitem" aria-expanded={!group.closed} aria-level={1} tabIndex={0} data-landing={landing?.key === group.id ? landing.side : undefined} {...drag({ kind: 'group', id: group.id })} onDragOver={(event) => over(event, group.id, 'group')} onDrop={(event) => { event.stopPropagation(); onGroup(group.id); }} onClick={toggle} onKeyDown={(event) => { if (event.key === 'Enter') toggle(); }} onContextMenu={(event) => { event.preventDefault(); groupMenu(group, event.clientX, event.clientY); }}>
                {group.closed ? <ChevronRightIcon size={13} /> : <ChevronDownIcon size={13} />}
                <span className="row-name row-fill">{group.name}</span>
                <span className="count">{row.count}</span>
              </div>
            );
          }
          const { root, group } = row;
          const summary = read[root];
          const missing = summary?.exists === false;
          return (
            <div key={root} className="row repository" role="treeitem" aria-level={group === null ? 1 : 2} aria-selected={root === here} tabIndex={0} title={short(root)} data-ignored={missing || undefined} data-landing={landing?.key === root ? landing.side : undefined} style={{ paddingLeft: group === null ? 10 : 24 }} {...drag({ kind: 'repository', id: root })} onDragOver={(event) => over(event, root, 'repository')} onDrop={(event) => { event.stopPropagation(); onRepository(root, group); }} onClick={() => (missing ? fail(`${short(root)} が見つかりません。`) : openWorkspace(root))} onKeyDown={(event) => { if (event.key === 'Enter' && !missing) openWorkspace(root); }} onContextMenu={(event) => { event.preventDefault(); repositoryMenu(root, event.clientX, event.clientY); }}>
              <span className="repository-icon"><FolderIcon size={14} />{open.includes(root) ? <span className="repository-open" role="img" aria-label="開いています" /> : null}</span>
              <span className="repository-words">
                <span className="repository-name">{basename(root)}</span>
                <span className="repository-branch">{summary?.repository ? summary.branch ?? 'ブランチなし' : short(root)}</span>
              </span>
              <Doing root={root} />
              <span className="count">{standing(summary)}</span>
              {open.includes(root) ? <span className="row-tools" onClick={(event) => event.stopPropagation()}><IconButton label="プロジェクトを閉じる" onClick={() => void closeProject(root).catch(fail)}><XIcon size={13} /></IconButton></span> : null}
            </div>
          );
        })}
      </div>
    </>
  );
};
