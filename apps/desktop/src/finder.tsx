/** Opening a file by typing part of its path (⌘P). `name:120` opens it at a line. */
import { type ReactElement, useEffect, useMemo, useState } from 'react';

import { findPaths } from './fuzzy';
import { call } from './host';
import { fail } from './notice';
import { lit, Palette, type Found } from './palette';
import { openFile } from './tabs';
import { basename, dirname } from './workspace';

const LIMIT = 60;

export const Finder = ({ root }: { readonly root: string }): ReactElement => {
  const [paths, setPaths] = useState<ReadonlyArray<string> | null>(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    call<string[]>('files.all', { root }).then(setPaths).catch(fail);
  }, [root]);
  const [words, line] = useMemo(() => {
    const at = /^(.*?):(\d+)$/u.exec(query.trim());
    return at ? [at[1] ?? '', Number(at[2])] as const : [query, null] as const;
  }, [query]);
  const found = useMemo(() => findPaths(paths ?? [], words, LIMIT).map((entry): Found => {
    const hits = new Set(entry.hits);
    const name = basename(entry.path);
    return {
      key: entry.path,
      name: lit(name, entry.path.length - name.length, hits),
      dim: lit(dirname(entry.path), 0, hits),
      choose: () => openFile(`${root}/${entry.path}`, line === null ? undefined : { line }),
    };
  }), [paths, words, line, root]);
  return <Palette label="ファイルを開く" placeholder="ファイル名の一部（name:120 で行を指定）" query={query} onQuery={setQuery} found={found} none={paths === null ? '読み込んでいます…' : '見つかりません。'} />;
};
