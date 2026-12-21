/**
 * Moving to another branch, with whatever is changed and not yet committed. Git takes such
 * changes along when nothing is in their way; when something is, the person says what becomes of
 * them: put aside on the branch being left, or brought along.
 */
import type { Branch, Commit } from './git';
import { call } from './host';
import { asideOn } from './moves';
import { attempt, fail, say } from './notice';
import { askChoice, askConfirm, askText } from './overlay';
import { front } from './project';
import { pulse } from './pulse';
import { openWorkspace } from './workspace';

/** What becomes of the changes not committed: git takes them along if it can, they are put aside, or put aside and brought back. */
type Changes = 'keep' | 'leave' | 'carry';

interface Switched {
  readonly blocked: ReadonlyArray<string>;
  readonly aside: boolean;
  readonly conflicted: boolean;
}

interface Going {
  readonly name: string;
  readonly remote?: boolean;
  /** Makes the branch, from this commit or branch, or from where HEAD is when it is null. */
  readonly from?: string | null;
}

const LISTED = 8;

const listOf = (files: ReadonlyArray<string>): string => [...files.slice(0, LISTED), ...(files.length > LISTED ? [`ほか ${files.length - LISTED} 個`] : [])].join('\n');

/** The name a branch goes by here once it is checked out: a remote's without the remote's own. */
const localName = ({ name, remote }: Going): string => (remote ? name.slice(name.indexOf('/') + 1) : name);

const checkOut = async (root: string, going: Going, changes: Changes): Promise<void> => {
  const name = localName(going);
  const done = await call<Switched>('branch.checkout', { root, name: going.name, create: going.from !== undefined, from: going.from ?? null, remote: going.remote ?? false, changes });
  if (done.blocked.length > 0) {
    const chosen = await askChoice({
      title: `変更が残っているので、${name} に切り替えられません`,
      body: `次のファイルは、切り替え先と中身が違います。\n\n${listOf(done.blocked)}`,
      choices: [{ label: '持っていく', value: 'carry' }, { label: '退避して切り替える', value: 'leave', kind: 'primary' }],
    });
    if (chosen !== null) await checkOut(root, going, chosen);
    return;
  }
  if (done.conflicted) return fail(`${name} に切り替えましたが、持ってきた変更が競合しています。Git のパネルでファイルを直してください。元の変更は「退避した変更」にも残っています。`);
  if (done.aside) return say(`変更を退避して、${name} に切り替えました。`);
  const stashes = await call<Commit[]>('git.stashes', { root }).catch(() => []);
  say(asideOn(stashes, name) ? `${name} に切り替えました。このブランチで退避した変更があります。` : `${name} に切り替えました。`);
};

/** Moves to a branch, a commit, or a new branch, asking what becomes of changes that are in the way. */
export const switchTo = async (root: string, going: Going, changes: Changes = 'keep'): Promise<boolean> => {
  const done = await attempt(() => checkOut(root, going, changes));
  pulse();
  return done;
};

/** Moves to a branch of the list. One checked out in another worktree can only be opened there. */
export const switchBranch = async (root: string, branch: Branch, changes: Changes = 'keep'): Promise<void> => {
  if (branch.current) return;
  if (branch.worktree === null) return void (await switchTo(root, { name: branch.name, remote: branch.remote }, changes));
  const sure = await askConfirm({ title: `${branch.name} は、別のフォルダ（worktree）で開かれています`, body: `${branch.worktree}\n\n同じブランチを2か所では開けません。このフォルダをプロジェクトとして開きますか？`, action: 'そのフォルダを開く' });
  if (sure && front.get() === root) openWorkspace(branch.worktree);
};

/** Asks for a name and makes a branch of it, from a commit or branch, or from where HEAD is. */
export const makeBranch = async (root: string, from: string | null, words: string): Promise<void> => {
  const name = await askText({ title: '新しいブランチ', body: `${words} から作って、切り替えます。`, placeholder: 'feature/name', action: '作る' });
  // Git takes no space in a name; one typed is meant as a break between words.
  if (name !== null) await switchTo(root, { name: name.replace(/\s+/gu, '-'), from });
};
