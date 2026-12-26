/** The small parts every panel is made of. */
import { Ask, Button, type ButtonProps, Field, MenuAt, Note } from '@mail/t3chat/parts';
import { type PointerEvent, type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import { dismiss, notices } from './notice';
import { closeMenu, overlay, type Question } from './overlay';
import { keep, kept, useStore } from './store';

interface IconButtonProps extends Omit<ButtonProps, 'look' | 'size' | 'pressed' | 'hint' | 'aria-label'> {
  readonly label: string;
  /** Whether what the button turns on is on; left out, it turns nothing on. */
  readonly active?: boolean;
  readonly danger?: boolean;
}

/** A button that is only an icon; its label is what a pointer resting on it and a screen reader are told. */
export const IconButton = ({ label, active, danger = false, ...rest }: IconButtonProps): ReactElement => (
  <Button look={danger ? 'quiet-danger' : 'quiet'} size="icon" pressed={active} hint={label} aria-label={label} {...rest} />
);

/** What a panel shows when it has nothing to list. */
export const Empty = ({ children }: { readonly children: ReactNode }): ReactElement => <div className="empty">{children}</div>;

interface SizeOptions {
  readonly key: string;
  readonly initial: number;
  readonly min: number;
  readonly max: number;
}

/** A panel's size, kept between runs, and the function that changes it within its limits. */
export const useSize = ({ key, initial, min, max }: SizeOptions): readonly [number, (size: number) => void] => {
  const [size, setSize] = useState<number>(() => Math.min(max, Math.max(min, kept(`desk:size:${key}`, initial))));
  const change = (next: number): void => {
    const clamped = Math.round(Math.min(max, Math.max(min, next)));
    setSize(clamped);
    keep(`desk:size:${key}`, clamped);
  };
  return [size, change];
};

interface ResizerProps {
  /** Which way the edge is dragged: `x` for an edge between a left and a right panel. */
  readonly axis: 'x' | 'y';
  readonly size: number;
  /** Whether dragging towards the start of the axis grows the panel (a panel on the right, or at the bottom). */
  readonly reverse?: boolean;
  readonly onSize: (size: number) => void;
}

/** The edge between two panels, dragged to size the one it belongs to. */
export const Resizer = ({ axis, size, reverse = false, onSize }: ResizerProps): ReactElement => {
  const start = useRef<{ readonly at: number; readonly size: number } | null>(null);
  const position = (event: PointerEvent<HTMLDivElement>): number => (axis === 'x' ? event.clientX : event.clientY);
  return (
    <div
      className="resizer"
      data-axis={axis}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      onPointerDown={(event) => {
        // Without this the press also starts a text selection, which the drag then spreads over the chat and the editor.
        event.preventDefault();
        // The panel as it is drawn: in a narrow window it is smaller than the size kept for it, and the drag starts from what is seen.
        const panel = reverse ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
        const drawn = panel?.getBoundingClientRect();
        start.current = { at: position(event), size: drawn ? (axis === 'x' ? drawn.width : drawn.height) : size };
        event.currentTarget.setPointerCapture(event.pointerId);
        document.body.dataset['resizing'] = axis;
      }}
      onPointerMove={(event) => {
        if (start.current === null) return;
        const moved = position(event) - start.current.at;
        onSize(start.current.size + (reverse ? -moved : moved));
      }}
      onPointerUp={(event) => {
        start.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        delete document.body.dataset['resizing'];
      }}
    />
  );
};

/** Whether the element a ref names is narrower than `limit`, kept true to its size as it changes. */
export const useNarrow = (limit: number): readonly [(element: HTMLElement | null) => void, boolean] => {
  const [narrow, setNarrow] = useState(false);
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (element === null) return;
    const measure = (): void => setNarrow(element.clientWidth > 0 && element.clientWidth < limit);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, limit]);
  return [setElement, narrow];
};

/** The menu that is open, if any. */
export const MenuHost = (): ReactElement => <MenuAt menu={useStore(overlay, (state) => state.menu)} onClose={closeMenu} />;

/** One question, drawn until it has faded: `asked` is null once it is answered. */
const Asking = ({ question, asked }: { readonly question: Question; readonly asked: Question | null }): ReactElement => {
  const [value, setValue] = useState(question.value ?? '');
  const focus = useRef<HTMLElement | null>(null);
  const first = (element: HTMLElement | null): void => {
    focus.current = element;
  };
  const typed = question.value !== undefined;
  // One pressed again while it fades is already answered.
  const answer = (given: string | null): void => asked?.answer(given);
  const choices = question.choices ?? [];
  return (
    <Ask
      open={asked !== null}
      title={question.title}
      body={question.body}
      focus={focus}
      // Among several ways to go on, Enter presses the button it is on.
      onSubmit={() => { if (choices.length === 0) answer(typed ? value : ''); }}
      onClose={() => answer(null)}
      actions={(
        <>
          <Button onClick={() => answer(null)}>キャンセル</Button>
          {choices.map((choice, index) => (
            <Button key={choice.value} ref={index === choices.length - 1 ? first : undefined} look={choice.kind ?? 'outline'} onClick={() => answer(choice.value)}>{choice.label}</Button>
          ))}
          {choices.length > 0 ? null : <Button type="submit" ref={typed ? undefined : first} look={question.danger ? 'danger' : 'primary'}>{question.action}</Button>}
        </>
      )}
    >
      {typed ? <Field ref={first} aria-label={question.title} value={value} placeholder={question.placeholder} onChange={(event) => setValue(event.target.value)} onFocus={(event) => event.target.select()} /> : null}
    </Ask>
  );
};

/** The question being asked, if any: a name to type, a yes or no, or a choice. */
export const QuestionHost = (): ReactElement | null => {
  const asked = useStore(overlay, (state) => state.question);
  const [last, setLast] = useState<{ readonly question: Question; readonly number: number } | null>(null);
  if (asked !== null && asked !== last?.question) setLast({ question: asked, number: (last?.number ?? 0) + 1 });
  // Each question is its own, so one asked right after another starts empty and takes the keyboard.
  return last === null ? null : <Asking key={last.number} question={last.question} asked={asked} />;
};

/** The messages shown over the screen for a few seconds. */
export const NoticeHost = (): ReactElement => {
  const shown = useStore(notices, (state) => state);
  return (
    <div className="notices" aria-live="polite">
      {shown.map((notice) => <Note key={notice.id} kind={notice.kind} onClose={() => dismiss(notice.id)}>{notice.text}</Note>)}
    </div>
  );
};
