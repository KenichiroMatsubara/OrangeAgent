/**
 * The branch comparison: everything the current branch changed since it left another one (the
 * repository's main branch unless another is chosen), as a pull request would show it. The
 * changes not yet committed can be counted in.
 */
import { ChevronDownIcon } from 'lucide-react';
import { type ReactElement, useEffect, useState } from 'react';

import { status, type Based, type Branch } from './git';
import { call, reason } from './host';
import { menuUnder } from './overlay';
import { useProject } from './project';
import { usePulse } from './pulse';
import { RangeView } from './range';
import { keep, kept } from './store';
import { Empty } from './ui';

export const Compare = ({ root, active }: { readonly root: string; readonly active: boolean }): ReactElement => {
  const state = useProject(status, (current) => current);
  const [withBranch, setWithBranch] = useState<string | null>(() => kept<string | null>(`desk:compare:${root}`, null));
  const [working, setWorking] = useState<boolean>(() => kept('desk:compare:working', true));
  const [based, setBased] = useState<Based | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const beat = usePulse();
  const head = `${state?.oid ?? ''}:${state?.branch ?? ''}`;

  useEffect(() => {
    if (!active || !state?.repository) return;
    let stale = false;
    call<Based>('git.base', { root, with: withBranch })
      .then((read) => {
        if (stale) return;
        setProblem(null);
        setBased((current) => (JSON.stringify(current) === JSON.stringify(read) ? current : read));
      })
      .catch((error: unknown) => {
        if (!stale) setProblem(reason(error));
      });
    return () => {
      stale = true;
    };
  }, [root, withBranch, head, active, state?.repository]);

  const choose = async (element: Element): Promise<void> => {
    const branches = await call<Branch[]>('branch.list', { root });
    menuUnder(element, [
      { heading: '比べる相手' },
      ...branches.filter((branch) => !branch.current).slice(0, 40).map((branch) => ({
        label: branch.name,
        checked: branch.name === based?.branch,
        onSelect: () => {
          setWithBranch(branch.name);
          keep(`desk:compare:${root}`, branch.name);
        },
      })),
    ]);
  };

  if (!state?.repository) return <Empty>このフォルダは git のリポジトリではありません。</Empty>;
  if (problem !== null) return <Empty>{problem}</Empty>;
  if (based === null) return <Empty>読み込んでいます…</Empty>;
  // With the files as they are counted in, what is shown changes as they do; a few pulses apart is often enough.
  const version = working ? `${head}:${JSON.stringify(state.files)}:${Math.floor(beat / 3)}` : head;
  return (
    <div className="review">
      <div className="file-head">
        <span className="tag" data-tone="accent">{state.branch ?? 'HEAD'}</span>
        <span style={{ color: 'var(--muted)' }}>が</span>
        <button type="button" className="chip" onClick={(event) => void choose(event.currentTarget)}>
          <span>{based.branch ?? '比べる相手を選ぶ'}</span>
          <ChevronDownIcon size={13} />
        </button>
        <span style={{ color: 'var(--muted)', flex: 1 }}>から分かれたあとの変更</span>
        <label className="check" style={{ flex: 'none' }}>
          <input type="checkbox" checked={working} onChange={(event) => { setWorking(event.target.checked); keep('desk:compare:working', event.target.checked); }} />
          まだコミットしていない変更も含める
        </label>
      </div>
      {based.fork === null ? <Empty>{based.branch === null ? '比べる相手のブランチが見つかりません。上で選んでください。' : `${based.branch} と共通の祖先がありません。`}</Empty> : <RangeView root={root} top={state.top} from={based.fork} to={working ? null : 'HEAD'} version={version} />}
    </div>
  );
};
