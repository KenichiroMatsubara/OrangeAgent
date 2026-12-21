/** The small parts every panel is made of. */
import { CheckIcon, XIcon } from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { dismiss, notices } from './notice';
import { closeMenu, overlay, type MenuEntry } from './overlay';
import { keep, kept, useStore } from './store';

interface IconButtonProps {
  readonly label: string;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly children: ReactNode;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

/** A button that is only an icon; its label is what a pointer resting on it and a screen reader are told. */
export const IconButton = ({ label, onClick, children, active = false, disabled = false, danger = false }: IconButtonProps): ReactElement => (
  <button type="button" className="icon-button" title={label} aria-label={label} aria-pressed={active || undefined} data-danger={danger || undefined} disabled={disabled} onClick={onClick}>
    {children}
  </button>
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

const isItem = (entry: MenuEntry): entry is Exclude<MenuEntry, 'separator' | { readonly heading: string }> => entry !== 'separator' && !('heading' in entry);

/** The menu that is open, if any, kept inside the window. */
export const MenuHost = (): ReactElement | null => {
  const menu = useStore(overlay, (state) => state.menu);
  const element = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    if (menu === null || element.current === null) return;
    const { width, height } = element.current.getBoundingClientRect();
    const left = Math.max(6, Math.min(window.innerWidth - width - 6, menu.alignRight ? menu.x - width : menu.x));
    const top = Math.max(6, Math.min(window.innerHeight - height - 6, menu.y));
    setStyle({ left, top });
  }, [menu]);
  useEffect(() => {
    if (menu === null) return;
    const close = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') closeMenu();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [menu]);
  if (menu === null) return null;
  return (
    <div className="menu-backdrop" onPointerDown={closeMenu} onContextMenu={(event) => { event.preventDefault(); closeMenu(); }}>
      <div ref={element} className="menu" role="menu" style={style} onPointerDown={(event) => event.stopPropagation()}>
        {menu.entries.map((entry, index) => {
          if (entry === 'separator') return <div key={index} className="menu-separator" />;
          if (!isItem(entry)) return <div key={index} className="menu-heading">{entry.heading}</div>;
          return (
            <button
              key={index}
              type="button"
              role="menuitem"
              className="menu-item"
              data-danger={entry.danger || undefined}
              disabled={entry.disabled}
              onClick={() => {
                closeMenu();
                entry.onSelect();
              }}
            >
              <span className="menu-check">{entry.checked ? <CheckIcon size={13} /> : null}</span>
              <span className="menu-label">{entry.label}</span>
              {entry.hint ? <span className="menu-hint">{entry.hint}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
};

/** The question being asked, if any: a name to type, a yes or no, or a choice. */
export const QuestionHost = (): ReactElement | null => {
  const question = useStore(overlay, (state) => state.question);
  const [value, setValue] = useState('');
  useEffect(() => setValue(question?.value ?? ''), [question]);
  if (question === null) return null;
  const typed = question.value !== undefined;
  const submit = (): void => question.answer(typed ? value : '');
  const keys = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') question.answer(null);
    // Among several ways to go on, Enter presses the button it is on.
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && !question.choices) submit();
  };
  return (
    <div className="dialog-backdrop" onPointerDown={() => question.answer(null)}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={question.title} onPointerDown={(event) => event.stopPropagation()} onKeyDown={keys}>
        <h2>{question.title}</h2>
        {question.body ? <p>{question.body}</p> : null}
        {typed ? <input autoFocus className="input" value={value} placeholder={question.placeholder} spellCheck={false} onChange={(event) => setValue(event.target.value)} onFocus={(event) => event.target.select()} /> : null}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => question.answer(null)}>キャンセル</button>
          {question.choices ? question.choices.map((choice, index, all) => (
            <button key={choice.value} type="button" className="button" data-kind={choice.kind} autoFocus={index === all.length - 1} onClick={() => question.answer(choice.value)}>{choice.label}</button>
          )) : (
            <button type="button" className="button" data-kind={question.danger ? 'danger' : 'primary'} autoFocus={!typed} onClick={submit}>{question.action}</button>
          )}
        </div>
      </div>
    </div>
  );
};

/** The messages shown over the screen for a few seconds. */
export const NoticeHost = (): ReactElement => {
  const shown = useStore(notices, (state) => state);
  return (
    <div className="notices" role="status" aria-live="polite">
      {shown.map((notice) => (
        <div key={notice.id} className="notice" data-kind={notice.kind}>
          <span>{notice.text}</span>
          <button type="button" className="icon-button" aria-label="閉じる" onClick={() => dismiss(notice.id)}><XIcon size={13} /></button>
        </div>
      ))}
    </div>
  );
};
