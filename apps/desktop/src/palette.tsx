/** A list laid over the screen to find one thing in by typing: the arrows move, Enter chooses, Escape closes. */
import { type KeyboardEvent, type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react';

import { seekFor } from './overlay';

export interface Found {
  readonly key: string;
  readonly icon?: ReactNode;
  readonly name: ReactNode;
  /** What is shown dimmed after the name. */
  readonly dim?: ReactNode;
  /** What is shown at the row's right. */
  readonly hint?: ReactNode;
  readonly choose: () => void;
}

interface PaletteProps {
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly found: ReadonlyArray<Found>;
  /** What is said when nothing is found. */
  readonly none: string;
}

/** Text with the letters a query matched marked; `offset` is where the text begins in what was matched. */
export const lit = (text: string, offset: number, hits: ReadonlySet<number>): ReactNode =>
  text.split('').map((letter, index) => (hits.has(offset + index) ? <mark key={index}>{letter}</mark> : letter));

export const Palette = ({ label, placeholder, query, onQuery, found, none }: PaletteProps): ReactElement => {
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const at = Math.min(index, Math.max(0, found.length - 1));
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  const choose = (entry: Found | undefined): void => {
    if (!entry) return;
    seekFor(null);
    entry.choose();
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') seekFor(null);
    if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(Math.min(found.length - 1, at + 1)); }
    if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, at - 1)); }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) choose(found[at]);
  };
  return (
    <div className="dialog-backdrop" onPointerDown={() => seekFor(null)}>
      <div className="finder" role="dialog" aria-label={label} onPointerDown={(event) => event.stopPropagation()}>
        <input autoFocus className="input" value={query} placeholder={placeholder} spellCheck={false} onChange={(event) => { onQuery(event.target.value); setIndex(0); }} onKeyDown={keys} />
        <div ref={list} className="finder-list" role="listbox">
          {found.length === 0 ? <div className="diff-message">{none}</div> : null}
          {found.map((entry, position) => (
            <div key={entry.key} className="row" role="option" aria-selected={position === at} onPointerMove={() => setIndex(position)} onClick={() => choose(entry)}>
              {entry.icon}
              <span className="row-name">{entry.name}</span>
              <span className="row-dim">{entry.dim}</span>
              {entry.hint ? <span className="count">{entry.hint}</span> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
