/**
 * The last commits of the branch, arranged and then made again: put in another order, one put
 * together with the one under it, one left out, a message rewritten. Newest at the top, as the
 * history beside it is. Nothing happens to the branch until the person says so.
 */
import { ArrowDownIcon, ArrowUpIcon, CombineIcon, PencilIcon, Trash2Icon, Undo2Icon, XIcon } from 'lucide-react';
import { type ReactElement, useEffect, useState } from 'react';

import { bring } from './acts';
import { ago, type Status } from './git';
import { call, reason } from './host';
import { askChoice } from './overlay';
import { asked, changed, headOf, mark, messageOf, rename, sentAgain, shift, stepsOf, wrong, type Made, type Step } from './plan';
import { Empty, IconButton } from './ui';

interface Plan {
  readonly head: string;
  readonly base: string | null;
  readonly commits: ReadonlyArray<Made>;
}

const subject = (message: string): string => message.split('\n')[0] ?? '';

interface RowProps {
  readonly steps: ReadonlyArray<Step>;
  readonly index: number;
  readonly onChange: (steps: ReadonlyArray<Step>) => void;
}

const StepRow = ({ steps, index, onChange }: RowProps): ReactElement | null => {
  const [writing, setWriting] = useState(false);
  const step = steps[index];
  if (!step) return null;
  const kept = step.how === 'keep';
  const message = kept ? messageOf(steps, index) : step.message;
  const turn = (how: Step['how']): void => onChange(mark(steps, index, step.how === how ? 'keep' : how));
  return (
    <div className="step" role="listitem" data-how={step.how} aria-label={subject(step.message)}>
      <div className="step-head">
        <span className="hash">{step.hash.slice(0, 8)}</span>
        <span className="step-subject" title={message}>{subject(message)}</span>
        {step.how === 'fold' ? <span className="tag" data-tone="info">下のコミットにまとめる</span> : step.how === 'drop' ? <span className="tag" data-tone="remove">捨てる</span> : message !== step.message ? <span className="tag" data-tone="accent">メッセージを変更</span> : null}
        {step.sent ? <span className="tag" title="リモートのブランチに、もうあるコミットです">push 済み</span> : null}
        <span className="history-time">{ago(step.time)}</span>
        <IconButton label="上へ（新しいほうへ）" disabled={index === steps.length - 1} onClick={() => onChange(shift(steps, index, 1))}><ArrowUpIcon size={13} /></IconButton>
        <IconButton label="下へ（古いほうへ）" disabled={index === 0} onClick={() => onChange(shift(steps, index, -1))}><ArrowDownIcon size={13} /></IconButton>
        <IconButton label="メッセージを直す" disabled={!kept} active={kept && writing} onClick={() => setWriting(!writing)}><PencilIcon size={13} /></IconButton>
        <IconButton label={step.how === 'fold' ? 'まとめるのをやめる' : '下のコミットにまとめる'} active={step.how === 'fold'} disabled={step.how !== 'fold' && headOf(steps, index) < 0} onClick={() => turn('fold')}><CombineIcon size={13} /></IconButton>
        <IconButton label={step.how === 'drop' ? '捨てるのをやめる' : 'このコミットを捨てる'} danger={step.how !== 'drop'} onClick={() => turn('drop')}>{step.how === 'drop' ? <Undo2Icon size={13} /> : <Trash2Icon size={13} />}</IconButton>
      </div>
      {kept && writing ? <textarea className="input" aria-label="コミットメッセージ" spellCheck={false} rows={Math.min(14, Math.max(3, message.split('\n').length + 1))} value={message} onChange={(event) => onChange(rename(steps, index, event.target.value))} /> : null}
    </div>
  );
};

interface ReworkProps {
  readonly root: string;
  readonly state: Status;
  /** The oldest commit to be made again. */
  readonly from: string;
  readonly onClose: () => void;
}

export const Rework = ({ root, state, from, onClose }: ReworkProps): ReactElement => {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [steps, setSteps] = useState<ReadonlyArray<Step>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let stale = false;
    setPlan(null);
    setProblem(null);
    call<Plan>('rework.read', { root, hash: from })
      .then((read) => {
        if (stale) return;
        setPlan(read);
        setSteps(stepsOf(read.commits));
      })
      .catch((error: unknown) => {
        if (!stale) setProblem(reason(error));
      });
    return () => {
      stale = true;
    };
  }, [root, from]);

  const commits = plan?.commits ?? [];
  // Git makes no commit again over changes to files it tracks.
  const dirty = state.files.some((change) => change.index !== '?');
  const moved = plan !== null && plan.head !== state.oid;
  const why =
    plan === null ? null
    : moved ? 'ブランチが動きました。閉じて、もう一度選んでください。'
    : state.state !== null ? '途中の操作を先に終えてください。'
    : dirty ? 'コミットしていない変更があります。先にコミットするか、退避（stash）してください。'
    : wrong(steps);
  const ready = plan !== null && why === null && changed(steps, commits);
  const run = async (): Promise<void> => {
    if (plan === null) return;
    const dropped = steps.filter((step) => step.how === 'drop');
    const sent = sentAgain(steps, commits);
    const sure = await askChoice({
      title: `${state.branch ?? 'いまのブランチ'} のコミットを作り直しますか？`,
      body: [
        '変えたコミットと、それより新しいコミットは、別のコミットになります。ブランチを次に動かすまでは、履歴の「コミット整理を取り消す」で戻せます。',
        ...(dropped.length > 0 ? [`次のコミットは捨てます。その変更はファイルからも消えます：\n${dropped.map((step) => `・${subject(step.message)}`).join('\n')}`] : []),
        ...(sent > 0 ? [`作り直すコミットのうち ${sent} 個は push 済みです。リモートのブランチと枝分かれし、そのままでは push できなくなります。`] : []),
      ].join('\n\n'),
      choices: [{ label: dropped.length > 0 ? '捨てて作り直す' : '作り直す', value: 'go', kind: dropped.length > 0 || sent > 0 ? 'danger' : 'primary' }],
    });
    if (sure === null) return;
    setBusy(true);
    const begun = await bring(root, 'rework.run', { from, head: plan.head, steps: asked(steps) }, 'コミット整理');
    setBusy(false);
    if (begun) onClose();
  };
  return (
    <div className="commit-detail">
      <div className="commit-detail-head">
        <div className="commit-meta">
          <span>{state.branch ?? 'いまのブランチ'} のコミットを整理</span>
          <span className="count">{plan === null ? '' : `${commits.length} 個`}</span>
          <span style={{ flex: 1 }} />
          <button type="button" className="button" data-size="small" disabled={plan === null || !changed(steps, commits)} onClick={() => setSteps(stepsOf(commits))}>元に戻す</button>
          <button type="button" className="button" data-size="small" data-kind="primary" disabled={!ready || busy} onClick={() => void run()}>作り直す…</button>
          <IconButton label="整理をやめる" onClick={onClose}><XIcon size={14} /></IconButton>
        </div>
      </div>
      {why === null ? null : <div className="banner"><span>{why}</span></div>}
      {problem === null ? null : <Empty>{problem}</Empty>}
      <div className="panel-body" role="list" aria-label="整理するコミット">
        {steps.map((step, index) => <StepRow key={step.hash} steps={steps} index={index} onChange={setSteps} />).reverse()}
      </div>
    </div>
  );
};
