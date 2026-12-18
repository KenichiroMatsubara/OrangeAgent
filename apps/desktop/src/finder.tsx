/** Opening a file by typing part of its path (⌘P). `name:120` opens it at a line. */
import { type KeyboardEvent, type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { findPaths, type Scored } from './fuzzy';
import { call } from './host';
import { fail } from './notice';
import { overlay, setFinder } from './overlay';
import { useStore } from './store';
import { openFile } from './tabs';
import { basename, dirname } from './workspace';

const LIMIT = 60;

/** A path with the letters the query matched marked. */
const lit = (text: string, offset: number, hits: ReadonlySet<number>): ReactNode =>
  text.split('').map((letter, index) => (hits.has(offset + index) ? <mark key={index}>{letter}</mark> : letter));

export const Finder = ({ root }: { readonly root: string }): ReactElement | null => {
  const open = useStore(overlay, (state) => state.finder);
  const [paths, setPaths] = useState<ReadonlyArray<string>>([]);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    call<string[]>('files.all', { root }).then(setPaths).catch(fail);
  }, [open, root]);
  const [words, line] = useMemo(() => {
    const at = /^(.*?):(\d+)$/u.exec(query.trim());
    return at ? [at[1] ?? '', Number(at[2])] as const : [query, null] as const;
  }, [query]);
  const found = useMemo(() => findPaths(paths, words, LIMIT), [paths, words]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  if (!open) return null;
  const choose = (entry: Scored | undefined): void => {
    if (!entry) return;
    setFinder(false);
    openFile(`${root}/${entry.path}`, line === null ? undefined : { line });
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') setFinder(false);
    if (event.key === 'ArrowDown') { event.preventDefault(); setIndex((current) => Math.min(found.length - 1, current + 1)); }
    if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((current) => Math.max(0, current - 1)); }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) choose(found[index]);
  };
  return (
    <div className="dialog-backdrop" onPointerDown={() => setFinder(false)}>
      <div className="finder" role="dialog" aria-label="ファイルを開く" onPointerDown={(event) => event.stopPropagation()}>
        <input autoFocus className="input" value={query} placeholder="ファイル名の一部（name:120 で行を指定）" spellCheck={false} onChange={(event) => { setQuery(event.target.value); setIndex(0); }} onKeyDown={keys} />
        <div ref={list} className="finder-list" role="listbox">
          {found.length === 0 ? <div className="diff-message">{paths.length === 0 ? '読み込んでいます…' : '見つかりません。'}</div> : null}
          {found.map((entry, position) => {
            const hits = new Set(entry.hits);
            const name = basename(entry.path);
            const folder = dirname(entry.path);
            return (
              <div key={entry.path} className="row" role="option" aria-selected={position === index} style={{ paddingLeft: 10, height: 28 }} onPointerMove={() => setIndex(position)} onClick={() => choose(entry)}>
                <span className="row-name">{lit(name, entry.path.length - name.length, hits)}</span>
                <span className="row-dim">{lit(folder, 0, hits)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
