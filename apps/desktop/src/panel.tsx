/** The Git panel: what is changed and the commit, or the branches. */
import { Button } from '@mail/t3chat/parts';
import { FileDiffIcon, GitCompareIcon, HistoryIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';

import { Changes } from './changes';
import type { Status } from './git';
import { LargeFiles, Submodules } from './held';
import { call } from './host';
import { attempt } from './notice';
import { Origins } from './origins';
import { menuUnder } from './overlay';
import { applyPatch, writePatch } from './patches';
import { pulse } from './pulse';
import { RefList, useRefs } from './refs';
import { keep, kept } from './store';
import { openCompare, openHistory } from './tabs';
import { showCommit } from './trace';
import { Empty, IconButton } from './ui';
import { Worktrees } from './worktrees';

type Side = 'changes' | 'branches';

const KEY = 'desk:git:side';

const Branches = ({ root, state }: { readonly root: string; readonly state: Status }): ReactElement => {
  const refs = useRefs(root, true);
  return (
    <RefList root={root} state={state} refs={refs} onStash={(stash) => showCommit(stash.hash)}>
      <Worktrees root={root} />
      <Origins root={root} branches={refs.branches} />
      <Submodules root={root} state={state} />
      <LargeFiles root={root} />
    </RefList>
  );
};

export const GitPanel = ({ root, state }: { readonly root: string; readonly state: Status }): ReactElement => {
  const [side, setSide] = useState<Side>(() => kept<Side>(KEY, 'changes'));
  if (!state.repository) {
    return (
      <>
        <div className="panel-head"><span>Git</span></div>
        <Empty>
          <span>このフォルダは git のリポジトリではありません。</span>
          <Button onClick={() => void attempt(() => call('git.init', { root })).then(pulse)}>リポジトリを作る（git init）</Button>
        </Empty>
      </>
    );
  }
  const turn = (next: Side): void => {
    keep(KEY, next);
    setSide(next);
  };
  return (
    <>
      <div className="panel-head">
        <span className="sides" role="tablist" aria-label="Git">
          <Button look="quiet" size="small" role="tab" aria-selected={side === 'changes'} pressed={side === 'changes'} onClick={() => turn('changes')}>変更{state.files.length > 0 ? ` ${state.files.length}` : ''}</Button>
          <Button look="quiet" size="small" role="tab" aria-selected={side === 'branches'} pressed={side === 'branches'} onClick={() => turn('branches')}>ブランチ</Button>
        </span>
        <IconButton label="パッチ" onClick={(event) => menuUnder(event.currentTarget, [
          { label: 'コミットしていない変更をパッチに書き出す…', disabled: state.oid === null || !state.files.some((change) => change.index !== '?'), onSelect: () => void writePatch(root, null) },
          { label: 'パッチを当てる…', disabled: state.state !== null, onSelect: () => void applyPatch(root) },
        ])}><FileDiffIcon size={14} /></IconButton>
        <IconButton label="ブランチ差分" onClick={openCompare}><GitCompareIcon size={14} /></IconButton>
        <IconButton label="履歴" onClick={openHistory}><HistoryIcon size={14} /></IconButton>
      </div>
      {side === 'changes' ? <Changes root={root} status={state} /> : <Branches root={root} state={state} />}
    </>
  );
};
