/**
 * One file's change drawn as lines: what was removed in red, what was added in green, and inside
 * a line that replaced another, the part that differs marked more strongly. Where the change can
 * still be staged or thrown away, each hunk carries its actions, and clicking changed lines
 * chooses just those lines for them.
 */
import { type ReactElement, type ReactNode, useEffect, useMemo, useState } from 'react';

import { besides, changedSpan, pairLines, type DiffLine, type FileDiff, type Hunk, type Span } from './diff';

import { useStore } from './store';
import { view } from './view';

/** The most lines drawn at once; a longer change is drawn that far with a button for the rest. */
const LINE_LIMIT = 3000;

export interface HunkAction {
  readonly label: string;
  /** The label when only some lines are chosen. */
  readonly chosenLabel: string;
  readonly danger?: boolean;
  readonly run: (hunk: Hunk, chosen: ReadonlySet<number> | null) => void;
}

interface PatchProps {
  readonly diff: FileDiff;
  readonly truncated: boolean;
  readonly actions?: ReadonlyArray<HunkAction>;
  /** Opens the file at a line of its new side. */
  readonly onOpenLine?: (line: number) => void;
}

const marked = (text: string, span: Span | null): ReactNode => {
  if (span === null || span.start >= span.end) return text;
  return (
    <>
      {text.slice(0, span.start)}
      <mark>{text.slice(span.start, span.end)}</mark>
      {text.slice(span.end)}
    </>
  );
};

interface LineProps {
  readonly line: DiffLine;
  readonly span: Span | null;
  readonly chosen: boolean;
  readonly onChoose: (() => void) | null;
  readonly onOpen: (() => void) | null;
}

const Line = ({ line, span, chosen, onChoose, onOpen }: LineProps): ReactElement => {
  if (line.kind === 'note') return <div className="diff-line" data-kind="note"><span className="diff-number" /><span className="diff-number" /><span className="diff-text">{line.text.replace(/^\\ /u, '')}</span></div>;
  const changed = line.kind !== 'context';
  return (
    <div className="diff-line" data-kind={line.kind} data-chosen={chosen || undefined}>
      <span className="diff-number" data-choosable={(changed && onChoose !== null) || undefined} onClick={changed && onChoose ? onChoose : undefined}>{line.old ?? ''}</span>
      <span className="diff-number" data-choosable={(changed && onChoose !== null) || undefined} onClick={changed && onChoose ? onChoose : undefined} onDoubleClick={onOpen ?? undefined}>{line.new ?? ''}</span>
      <span className="diff-text">{marked(line.text, span)}{line.text === '' ? ' ' : ''}</span>
    </div>
  );
};

interface HalfProps extends Omit<LineProps, 'line'> {
  /** Null where this side has no line beside the other's. */
  readonly line: DiffLine | null;
  readonly side: 'before' | 'after';
}

/** One side of a row in two columns. */
const Half = ({ line, side, span, chosen, onChoose, onOpen }: HalfProps): ReactElement => {
  if (line === null) return <div className="diff-line" data-kind="none" />;
  if (line.kind === 'note') return <div className="diff-line" data-kind="note"><span className="diff-number" /><span className="diff-text">{line.text.replace(/^\\ /u, '')}</span></div>;
  const choose = line.kind === 'context' ? null : onChoose;
  return (
    <div className="diff-line" data-kind={line.kind} data-chosen={chosen || undefined}>
      <span className="diff-number" data-choosable={choose !== null || undefined} onClick={choose ?? undefined} onDoubleClick={side === 'after' ? onOpen ?? undefined : undefined}>{(side === 'before' ? line.old : line.new) ?? ''}</span>
      <span className="diff-text">{marked(line.text, span)}{line.text === '' ? ' ' : ''}</span>
    </div>
  );
};

interface HunkProps {
  readonly hunk: Hunk;
  readonly limit: number;
  readonly split: boolean;
  readonly actions: ReadonlyArray<HunkAction>;
  readonly onOpenLine: ((line: number) => void) | null;
}

const HunkView = ({ hunk, limit, split, actions, onOpenLine }: HunkProps): ReactElement => {
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => setChosen(new Set()), [hunk]);
  const pairs = useMemo(() => pairLines(hunk), [hunk]);
  const spans = useMemo(() => {
    const found = new Map<number, Span>();
    for (const [index, other] of pairs) {
      const line = hunk.lines[index];
      const partner = hunk.lines[other];
      if (!line || !partner || line.kind !== 'remove') continue;
      const span = changedSpan(line.text, partner.text);
      if (span === null) continue;
      found.set(index, span.before);
      found.set(other, span.after);
    }
    return found;
  }, [hunk, pairs]);
  const toggle = (index: number): void =>
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  const lineAt = (index: number): LineProps | null => {
    const line = hunk.lines[index];
    if (!line) return null;
    return { line, span: spans.get(index) ?? null, chosen: chosen.has(index), onChoose: actions.length > 0 ? () => toggle(index) : null, onOpen: onOpenLine && line.new !== null ? () => onOpenLine(line.new ?? 1) : null };
  };
  const half = (index: number | null, side: 'before' | 'after'): ReactElement => {
    const props = index === null ? null : lineAt(index);
    return props === null ? <Half line={null} side={side} span={null} chosen={false} onChoose={null} onOpen={null} /> : <Half {...props} side={side} />;
  };
  const words = hunk.header.replace(/^@@[^@]*@@ ?/u, '');
  return (
    <section className="hunk">
      <header className="hunk-head">
        <span className="hunk-range">{hunk.header.match(/^@@[^@]*@@/u)?.[0] ?? ''}</span>
        <span className="hunk-words">{words}</span>
        {actions.map((action) => (
          <button key={action.label} type="button" className="button" data-size="small" data-kind={action.danger ? undefined : undefined} data-danger={action.danger || undefined} onClick={() => action.run(hunk, chosen.size > 0 ? chosen : null)}>
            {chosen.size > 0 ? action.chosenLabel : action.label}
          </button>
        ))}
      </header>
      {split ? besides(hunk).filter((row) => Math.min(row.before ?? limit, row.after ?? limit) < limit).map((row, index) => (
        <div key={index} className="diff-pair">
          {half(row.before, 'before')}
          {half(row.after, 'after')}
        </div>
      )) : hunk.lines.slice(0, limit).map((_, index) => {
        const props = lineAt(index);
        return props === null ? null : <Line key={index} {...props} />;
      })}
    </section>
  );
};

export const PatchView = ({ diff, truncated, actions = [], onOpenLine }: PatchProps): ReactElement => {
  const [all, setAll] = useState(false);
  const { split, blank } = useStore(view, (current) => current);
  const total = diff.hunks.reduce((count, hunk) => count + hunk.lines.length, 0);
  let room = all ? Number.POSITIVE_INFINITY : LINE_LIMIT;
  if (diff.binary) return <div className="diff-message">テキストではないファイルなので、差分は表示できません。</div>;
  if (diff.hunks.length === 0 && blank) return <div className="diff-message">空白のほかに、中身の変更はありません。</div>;
  if (diff.hunks.length === 0) return <div className="diff-message">中身の変更はありません（名前や権限だけが変わっています）。</div>;
  return (
    <div className="diff" data-split={split || undefined}>
      {diff.hunks.map((hunk, index) => {
        const limit = Math.max(0, Math.min(hunk.lines.length, room));
        room -= limit;
        if (limit === 0) return null;
        return <HunkView key={`${index}:${hunk.header}`} hunk={hunk} limit={limit} split={split} actions={actions} onOpenLine={onOpenLine ?? null} />;
      })}
      {!all && total > LINE_LIMIT ? <button type="button" className="button diff-more" onClick={() => setAll(true)}>残りの {total - LINE_LIMIT} 行を表示</button> : null}
      {truncated ? <div className="diff-message">差分が大きすぎるので、途中までを表示しています。</div> : null}
    </div>
  );
};
