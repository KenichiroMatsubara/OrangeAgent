/**
 * What the person does to branches from their menus, wherever the branches are listed: bringing
 * one into the branch checked out, sending and updating one, renaming and deleting. Each asks
 * first when it changes what is hard to put back, and says how it went.
 */
import type { Branch, Commit, Marked, Origin, Status } from './git';
import { call, reason } from './host';
import { branchMoves } from './moves';
import { attempt, fail, say } from './notice';
import { askChoice, askConfirm, askText, openMenu, type MenuEntry } from './overlay';
import { pulse } from './pulse';
import { makeBranch, switchBranch } from './switch';
import { showCommit, undoable, type Undoable } from './trace';
import { addWorktree } from './worktrees';

/**
 * Does something to the branch checked out. A stop at a conflict leaves git in the middle of it,
 * which the Git panel ends. Where the branch was is kept first, so that what was done can be put
 * back for as long as the branch stays where it came to. Answers whether it was begun, though it
 * may have stopped on the way.
 */
export const bring = async (root: string, command: string, args: object, name: string, mode: Undoable['mode'] = 'keep', snapshot = false): Promise<boolean> => {
  const point = await call<Marked>('git.mark', { root, snapshot }).catch(() => null);
  let begun = true;
  const record = (after: string | null): void => {
    if (point === null || point.branch === null || after === point.head) return;
    undoable.at(root).set({ name, branch: point.branch, before: point.head, after, mode, snapshot: point.snapshot });
  };
  try {
    await call(command, { root, ...args });
    record((await call<Status>('git.status', { root })).oid);
    say(`${name}しました。`);
  } catch (error) {
    const now = await call<Status>('git.status', { root }).catch(() => null);
    begun = now !== null && now.state !== null;
    if (begun) record(null);
    fail(now?.state ? `途中で止まりました。Git のパネルで競合のファイルを選んで解決し、「続ける」か「中止」を押してください。\n\n${reason(error)}` : error);
  }
  pulse();
  return begun;
};

export const merge = async (root: string, here: string, target: string, name: string): Promise<void> => {
  const sure = await askConfirm({ title: `${name} を ${here} にマージしますか？`, body: '早送りできるときは、ブランチを進めるだけです。できないときは、マージコミットを作ります。', action: 'マージする' });
  if (sure) await bring(root, 'git.merge', { target }, 'マージ');
};

export const rebase = async (root: string, here: string, target: string, name: string): Promise<void> => {
  const sure = await askConfirm({ title: `${here} を ${name} の上へリベースしますか？`, body: `${here} にしかないコミットを、${name} の先に作り直します。作り直したコミットは、push 済みのものとは別のコミットになります。`, action: 'リベースする' });
  if (sure) await bring(root, 'git.rebase', { target }, 'リベース');
};

const run = async (work: () => Promise<unknown>, done: string): Promise<void> => {
  if (await attempt(work)) say(done);
  pulse();
};

export type Pulling = 'forward' | 'merge' | 'rebase';

/**
 * Brings in what the followed branch has. Where both sides have commits of their own, going
 * forward is not enough, and the person says which way the two are put together.
 */
export const pull = async (root: string, how: Pulling = 'forward'): Promise<void> => {
  if (how !== 'forward') {
    await bring(root, 'git.pull', { how }, how === 'merge' ? 'マージ' : 'リベース');
    return;
  }
  let parted = false;
  const asked = await attempt(async () => {
    parted = (await call<{ readonly parted: boolean }>('git.pull', { root, how })).parted;
  });
  if (asked && !parted) say('取り込みました。');
  pulse();
  if (!parted) return;
  const state = await call<Status>('git.status', { root }).catch(() => null);
  const chosen = await askChoice({
    title: `${state?.branch ?? 'いまのブランチ'} がリモートと枝分かれしています`,
    body: [
      `ここにしかないコミットが ${state?.ahead ?? 0} 個、${state?.upstream ?? 'リモート'} にしかないコミットが ${state?.behind ?? 0} 個あります。どうやって取り込みますか？`,
      'マージ：両方を合わせるコミットを1つ作ります。いまのコミットは変わりません。',
      'リベース：ここにしかないコミットを、リモートの先に作り直します。履歴は1本になりますが、作り直したコミットは別のコミットになります。',
    ].join('\n\n'),
    choices: [{ label: 'リベースする', value: 'rebase' }, { label: 'マージする', value: 'merge', kind: 'primary' }],
  });
  if (chosen !== null) await pull(root, chosen);
};

const sendAs = async (root: string, name: string, upstream: string | null, remote: string): Promise<void> => {
  const followed = upstream?.startsWith(`${remote}/`) ? upstream.slice(remote.length + 1) : name;
  const branch = await askText({ title: `${name} を ${remote} に送る`, body: 'リモートでのブランチの名前です。なければ新しく作ります。', value: followed, action: '次へ' });
  if (branch === null) return;
  const there = `${remote}/${branch}`;
  const how = there === upstream ? 'send' : await askChoice({
    title: `${there} に送りますか？`,
    body: upstream === null ? `${name} は、まだどこも追いかけていません。` : `${name} がいま追いかけているのは ${upstream} です。`,
    choices: [{ label: '送るだけ', value: 'send' }, { label: '送って、追いかける先にする', value: 'follow', kind: 'primary' }],
  });
  if (how !== null) await run(() => call('branch.push', { root, name, to: { remote, branch, follow: how === 'follow' } }), `${name} を ${there} に送りました。`);
};

/** Sends a branch to a remote and a name there that the person chooses. */
export const sendTo = async (root: string, name: string, upstream: string | null, x: number, y: number): Promise<void> => {
  let origins: ReadonlyArray<Origin> = [];
  if (!(await attempt(async () => { origins = await call<Origin[]>('origin.list', { root }); }))) return;
  const [only] = origins;
  if (only === undefined) return fail('リモートがありません。Git のパネルの「ブランチ」で足してください。');
  if (origins.length === 1) return sendAs(root, name, upstream, only.name);
  openMenu({ x, y, entries: [{ heading: `${name} を送るリモート` }, ...origins.map((origin) => ({ label: origin.name, checked: upstream?.startsWith(`${origin.name}/`) ?? false, onSelect: () => void sendAs(root, name, upstream, origin.name) }))] });
};

interface Refused {
  readonly name: string;
  readonly remote: boolean;
  readonly unmerged: boolean;
  readonly reason: string;
}

type Named = Pick<Branch, 'name' | 'remote'>;

const LISTED = 12;

const namesOf = (branches: ReadonlyArray<Named>): string => [...branches.slice(0, LISTED).map((branch) => `・${branch.name}`), ...(branches.length > LISTED ? [`ほか ${branches.length - LISTED} 本`] : [])].join('\n');

const erase = (root: string, branches: ReadonlyArray<Named>, force: boolean): Promise<ReadonlyArray<Refused>> =>
  branches.length === 0 ? Promise.resolve([]) : call<ReadonlyArray<Refused>>('branch.delete', { root, branches: branches.map(({ name, remote }) => ({ name, remote })), force });

/** Deletes branches once the person is sure, with the ones they follow on the remote when asked to, and once more by force those git held back. */
export const removeBranches = async (root: string, branches: ReadonlyArray<Branch>): Promise<void> => {
  const local = branches.filter((branch) => !branch.remote && !branch.current);
  const remote = branches.filter((branch) => branch.remote);
  if (local.length + remote.length === 0) return fail('いまチェックアウトしているブランチは削除できません。');
  const followed = local.filter((branch) => branch.upstream !== null && !branch.gone && branch.upstream.endsWith(`/${branch.name}`));
  const open = local.filter((branch) => !branch.merged);
  const what = local.length + remote.length === 1 ? `ブランチ ${(local[0] ?? remote[0])?.name ?? ''}` : `${local.length + remote.length} 本のブランチ`;
  const body = [
    ...(local.length > 0 ? [`この Mac から削除：\n${namesOf(local)}`] : []),
    ...(remote.length > 0 ? [`リモートから削除（ほかの人からも見えなくなります）：\n${namesOf(remote)}`] : []),
    ...(open.length > 0 ? [`main などに、まだ入っていないコミットがあります：\n${namesOf(open)}`] : []),
  ].join('\n\n');
  const how = await askChoice({
    title: `${what}を削除しますか？`,
    body,
    choices: [
      ...(followed.length > 0 ? [{ label: 'リモートのも削除する', value: 'both' as const, kind: 'danger' as const }] : []),
      { label: '削除する', value: 'only' as const, kind: 'danger' as const },
    ],
  });
  if (how === null) return;
  try {
    const refused = await erase(root, local, false);
    const held = refused.filter((branch) => branch.unmerged);
    let left = refused;
    if (held.length > 0) {
      const force = await askConfirm({ title: `${held.length === 1 ? held[0]?.name ?? '' : `${held.length} 本`} を強制的に削除しますか？`, body: `次のブランチにしかないコミットは、たどれなくなります。\n\n${namesOf(held)}`, action: '強制的に削除する', danger: true });
      if (force) left = [...refused.filter((branch) => !branch.unmerged), ...(await erase(root, held, true))];
    }
    const kept = new Set(left.map((branch) => branch.name));
    // The remote's goes only with the local one it was asked for with: one held back here keeps its copy there.
    const theirs = how === 'both' ? followed.filter((branch) => !kept.has(branch.name)).map((branch) => ({ name: branch.upstream ?? '', remote: true })) : [];
    const failed = [...left.filter((branch) => !branch.unmerged), ...(await erase(root, [...remote, ...theirs.filter((branch) => !remote.some((other) => other.name === branch.name))], false))];
    const done = local.length - left.length + remote.length + theirs.length - failed.filter((branch) => branch.remote).length;
    if (failed.length > 0) fail(failed.map((branch) => `${branch.name}：${branch.reason}`).join('\n'));
    if (done > 0) say(`${done} 本のブランチを削除しました。`);
  } catch (error) {
    fail(error);
  }
  pulse();
};

const rename = async (root: string, branch: Branch): Promise<void> => {
  const body = branch.upstream === null || branch.gone ? undefined : `リモートの ${branch.upstream} の名前は変わりません。`;
  const to = await askText({ title: `${branch.name} の名前を変える`, ...(body ? { body } : {}), value: branch.name, action: '変える' });
  if (to !== null && to !== branch.name) await run(() => call('branch.rename', { root, name: branch.name, to: to.replace(/\s+/gu, '-') }), '名前を変えました。');
};

const FOLLOWABLE = 60;

const followMenu = (root: string, branch: Branch, branches: ReadonlyArray<Branch>, x: number, y: number): void => {
  const follow = (upstream: string | null): Promise<void> => run(() => call('branch.follow', { root, name: branch.name, upstream }), upstream === null ? '追いかけるのをやめました。' : `${upstream} を追いかけます。`);
  const remotes = branches.filter((other) => other.remote);
  // The one of the same name is what is meant most often.
  const ordered = [...remotes.filter((other) => other.name.endsWith(`/${branch.name}`)), ...remotes.filter((other) => !other.name.endsWith(`/${branch.name}`))];
  openMenu({ x, y, entries: [
    { heading: `${branch.name} が追いかけるリモートのブランチ` },
    ...ordered.slice(0, FOLLOWABLE).map((other) => ({ label: other.name, checked: other.name === branch.upstream, onSelect: () => void follow(other.name) })),
    'separator',
    { label: '追いかけない', disabled: branch.upstream === null, onSelect: () => void follow(null) },
  ] });
};

interface Asked {
  readonly root: string;
  readonly state: Status;
  readonly branch: Branch;
  readonly branches: ReadonlyArray<Branch>;
  readonly x: number;
  readonly y: number;
}

/** The menu of one branch of a list. */
export const branchMenu = ({ root, state, branch, branches, x, y }: Asked): void => {
  const can = branchMoves(state, branch);
  const here = state.branch ?? '';
  const update = (): Promise<void> => (branch.current ? pull(root) : run(() => call('branch.update', { root, name: branch.name }), `${branch.name} を最新にしました。`));
  const own: ReadonlyArray<MenuEntry> = branch.remote ? [] : [
    'separator',
    { label: branch.current ? 'リモートから取り込む（pull）' : '切り替えずに最新にする', hint: branch.behind > 0 ? `↓${branch.behind}` : '', disabled: branch.upstream === null || branch.gone || (branch.worktree !== null), onSelect: () => void update() },
    { label: branch.upstream === null ? 'リモートに送る（push）' : '送る（push）', hint: branch.ahead > 0 ? `↑${branch.ahead}` : '', onSelect: () => void run(() => call('branch.push', { root, name: branch.name }), `${branch.name} を送りました。`) },
    { label: '送り先を選んで送る…', onSelect: () => void sendTo(root, branch.name, branch.gone ? null : branch.upstream, x, y) },
    { label: '追いかけるブランチを選ぶ…', disabled: !branches.some((other) => other.remote), onSelect: () => followMenu(root, branch, branches, x, y) },
    { label: '名前を変える…', onSelect: () => void rename(root, branch) },
  ];
  openMenu({ x, y, entries: [
    { label: branch.worktree === null ? '切り替える' : 'worktree のフォルダを開く…', disabled: !can.checkout, onSelect: () => void switchBranch(root, branch) },
    ...(branch.worktree === null && state.files.length > 0 ? [{ label: '変更を退避して切り替える', disabled: !can.checkout, onSelect: () => void switchBranch(root, branch, 'leave') }] : []),
    ...(branch.current || branch.worktree !== null ? [] : [{ label: '別のフォルダ（worktree）で開く…', onSelect: () => void addWorktree(root, branch.name) }]),
    { label: 'ここから新しいブランチ…', onSelect: () => void makeBranch(root, branch.name, branch.name) },
    { label: '履歴で見る', onSelect: () => showCommit(branch.hash) },
    { label: '名前をコピー', onSelect: () => void navigator.clipboard.writeText(branch.name) },
    'separator',
    { heading: can.why ?? `いまのブランチ：${here}` },
    { label: 'いまのブランチにマージ', disabled: !can.merge, onSelect: () => void merge(root, here, branch.name, branch.name) },
    { label: 'いまのブランチをここへリベース', disabled: !can.rebase, onSelect: () => void rebase(root, here, branch.name, branch.name) },
    ...own,
    'separator',
    { label: branch.remote ? 'リモートから削除…' : '削除…', danger: true, disabled: !can.remove, onSelect: () => void removeBranches(root, [branch]) },
  ] });
};

/** The menu of several branches chosen together. */
export const branchesMenu = (root: string, branches: ReadonlyArray<Branch>, x: number, y: number): void => openMenu({ x, y, entries: [
  { heading: `${branches.length} 本を選択中` },
  { label: '名前をコピー', onSelect: () => void navigator.clipboard.writeText(branches.map((branch) => branch.name).join('\n')) },
  { label: 'まとめて削除…', danger: true, onSelect: () => void removeBranches(root, branches) },
] });

/** Puts every change not committed aside, new files with them. */
export const putAside = (root: string): Promise<void> => run(() => call('git.stash', { root }), '変更を退避しました。');

export const stashDo = (root: string, stash: Commit, action: 'apply' | 'pop' | 'drop', done: string): Promise<void> => run(() => call('git.stash_at', { root, hash: stash.hash, action }), done);

export const stashMenu = (root: string, stash: Commit, x: number, y: number): void => openMenu({ x, y, entries: [
  { label: '適用する（一覧に残す）', onSelect: () => void stashDo(root, stash, 'apply', '退避した変更を適用しました。') },
  { label: '取り出す（一覧から外す）', onSelect: () => void stashDo(root, stash, 'pop', '退避した変更を取り出しました。') },
  'separator',
  { label: '捨てる…', danger: true, onSelect: () => void askConfirm({ title: 'この退避した変更を捨てますか？', body: `${stash.subject}\n\n元には戻せません。`, action: '捨てる', danger: true }).then((sure) => (sure ? stashDo(root, stash, 'drop', '退避した変更を捨てました。') : undefined)) },
] });
