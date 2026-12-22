/** Changes carried as a file: a commit or the changes not committed written to one, and one put in. */
import { open, save } from '@tauri-apps/plugin-dialog';

import { bring } from './acts';
import { patchName } from './diff';
import { call, native } from './host';
import { attempt, fail, say } from './notice';
import { askChoice, askText } from './overlay';
import { pulse } from './pulse';
import { basename, info } from './workspace';

const FILTERS = [{ name: 'パッチ', extensions: ['patch', 'diff'] }];

const whole = (path: string | null): string | null => path?.replace(/^~(?=\/)/u, info.get()?.home ?? '~') ?? null;

/** Writes a commit, or the changes not committed when none is named, to a file the person names. */
export const writePatch = async (root: string, commit: { readonly hash: string; readonly subject: string } | null): Promise<void> => {
  const name = patchName(commit?.subject ?? '');
  const title = commit === null ? 'コミットしていない変更をパッチに書き出す' : `${commit.hash.slice(0, 10)} をパッチに書き出す`;
  const path = native ? await save({ title, defaultPath: name, filters: FILTERS }) : whole(await askText({ title, body: '書き出すファイルのパスです。', value: `~/${name}`, action: '書き出す' }));
  if (path === null) return;
  if (await attempt(() => call('patch.write', { root, hash: commit?.hash ?? null, path }))) say(`${basename(path)} に書き出しました。`);
};

/** Puts in a patch the person chooses, as changes or, when it was written from commits, as those commits. */
export const applyPatch = async (root: string): Promise<void> => {
  const title = 'パッチを当てる';
  const path = native ? await open({ title, multiple: false, directory: false, filters: FILTERS }) : whole(await askText({ title, body: 'パッチのファイルのパスです。', action: '次へ' }));
  if (path === null) return;
  try {
    const found = await call<{ readonly commits: boolean; readonly files: number }>('patch.look', { root, path });
    const how = await askChoice({
      title: `${basename(path)} を当てますか？`,
      body: `${found.files} 個のファイルを変えます。${found.commits ? 'コミットから書き出したパッチなので、作者とメッセージを残してコミットとして足すこともできます。' : ''}`,
      choices: [{ label: '変更として当てる', value: 'changes' as const, ...(found.commits ? {} : { kind: 'primary' as const }) }, ...(found.commits ? [{ label: 'コミットとして足す', value: 'commits' as const, kind: 'primary' as const }] : [])],
    });
    if (how === null) return;
    if (how === 'commits') {
      await bring(root, 'patch.apply', { path, commits: true }, 'パッチ適用');
      return;
    }
    await call('patch.apply', { root, path, commits: false });
    say('パッチを当てました。');
  } catch (error) {
    fail(error);
  }
  pulse();
};
