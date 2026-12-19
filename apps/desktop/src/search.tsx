/**
 * Searching the whole project's text. Results come as the query is typed, grouped by file;
 * choosing one opens the file with the match selected.
 */
import { CaseSensitiveIcon, ChevronDownIcon, ChevronRightIcon, RegexIcon, WholeWordIcon } from 'lucide-react';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import { call, reason } from './host';
import { openFile } from './tabs';
import { Empty, IconButton } from './ui';
import { basename, dirname } from './workspace';

interface Match {
  readonly line: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly column: number;
}

interface Found {
  readonly path: string;
  readonly matches: ReadonlyArray<Match>;
}

interface Results {
  readonly files: ReadonlyArray<Found>;
  readonly count: number;
  readonly truncated: boolean;
  readonly replaced: boolean;
}

interface Asked {
  readonly query: string;
  readonly regex: boolean;
  readonly case: boolean;
  readonly word: boolean;
  readonly globs: string;
}

const LIMIT = 2000;
const NOTHING: Asked = { query: '', regex: false, case: false, word: false, globs: '' };

/** What was last asked in each project, kept while the panel is out of sight. */
const asked = new Map<string, Asked>();
const answered = new Map<string, Results>();

export const Search = ({ root }: { readonly root: string }): ReactElement => {
  const [ask, setAsk] = useState<Asked>(() => asked.get(root) ?? NOTHING);
  const [results, setResults] = useState<Results | null>(() => answered.get(root) ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const first = useRef(true);

  useEffect(() => {
    asked.set(root, ask);
    // What was shown when the panel was last open is still right; search again only once something is typed.
    if (first.current) {
      first.current = false;
      if (results !== null) return;
    }
    if (ask.query === '') {
      setResults(null);
      setProblem(null);
      return;
    }
    let stale = false;
    const timer = window.setTimeout(() => {
      setBusy(true);
      call<Results>('search.run', { root, query: ask.query, regex: ask.regex, case: ask.case, word: ask.word, globs: ask.globs.split(',').map((glob) => glob.trim()).filter(Boolean), limit: LIMIT })
        .then((found) => {
          if (stale || found.replaced) return;
          setProblem(null);
          setResults(found);
          answered.set(root, found);
        })
        .catch((error: unknown) => {
          if (!stale) setProblem(reason(error));
        })
        .finally(() => {
          if (!stale) setBusy(false);
        });
    }, 220);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, ask]);

  const toggle = (path: string): void =>
    setClosed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <>
      <div className="panel-head"><span>検索</span>{busy ? <span className="count">検索中…</span> : results ? <span className="count">{results.count}{results.truncated ? '+' : ''} 件 / {results.files.length} ファイル</span> : null}</div>
      <div className="search-box">
        <div className="search-query">
          <input autoFocus className="input" value={ask.query} placeholder="プロジェクト全体を検索" spellCheck={false} onChange={(event) => setAsk({ ...ask, query: event.target.value })} />
          <IconButton label="大文字と小文字を区別" active={ask.case} onClick={() => setAsk({ ...ask, case: !ask.case })}><CaseSensitiveIcon size={15} /></IconButton>
          <IconButton label="単語単位で検索" active={ask.word} onClick={() => setAsk({ ...ask, word: !ask.word })}><WholeWordIcon size={15} /></IconButton>
          <IconButton label="正規表現" active={ask.regex} onClick={() => setAsk({ ...ask, regex: !ask.regex })}><RegexIcon size={15} /></IconButton>
        </div>
        <input className="input" value={ask.globs} placeholder="絞り込み（src/**, *.ts, !*.test.ts）" spellCheck={false} onChange={(event) => setAsk({ ...ask, globs: event.target.value })} />
      </div>
      <div className="panel-body" role="tree" aria-label="検索結果">
        {problem ? <Empty>{problem}</Empty> : null}
        {!problem && results && results.files.length === 0 ? <Empty>見つかりませんでした。</Empty> : null}
        {!problem && results?.truncated ? <div className="banner"><span>結果が多いので、最初の {LIMIT} 件だけを表示しています。</span></div> : null}
        {!problem && results?.files.map((file) => (
          <div key={file.path} role="group">
            <button type="button" className="row" style={{ paddingLeft: 6 }} aria-expanded={!closed.has(file.path)} title={file.path} onClick={() => toggle(file.path)}>
              {closed.has(file.path) ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />}
              <span className="row-name" style={{ fontWeight: 600 }}>{basename(file.path)}</span>
              <span className="row-dim">{dirname(file.path)}</span>
              <span className="count">{file.matches.length}</span>
            </button>
            {closed.has(file.path) ? null : file.matches.map((match, index) => (
              <button key={index} type="button" className="row search-match" role="treeitem" onClick={() => openFile(`${root}/${file.path}`, { line: match.line, start: match.column, end: match.column + (match.end - match.start) })}>
                <span className="search-line">{match.line}</span>
                <span className="search-text">{match.text.slice(0, match.start).trimStart()}<mark>{match.text.slice(match.start, match.end)}</mark>{match.text.slice(match.end)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  );
};
