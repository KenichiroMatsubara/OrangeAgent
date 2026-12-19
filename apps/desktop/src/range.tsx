/**
 * What differs between two points of the history, or between a point and the files as they are
 * now: the files that differ in a list, and each one's change under it, one after another, as a
 * pull request is read. A file's change is read when it comes into sight.
 */
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { type ReactElement, useEffect, useMemo, useRef, useState } from 'react';

import { parseDiff } from './diff';
import { letterLabel, type Changed, type Patch } from './git';
import { call, reason } from './host';
import { PatchView } from './patch';
import { openFile } from './tabs';
import { Empty, useNarrow } from './ui';
import { basename, dirname } from './workspace';

interface RangeProps {
  readonly root: string;
  /** The top of the repository, which the files' paths are from. */
  readonly top: string;
  readonly from: string;
  /** The commit compared to; null for the files as they are now. */
  readonly to: string | null;
  /** Changes whenever the two points may hold something new, so the files are read again. */
  readonly version: string;
}

interface FileProps {
  readonly root: string;
  readonly top: string;
  readonly from: string;
  readonly to: string | null;
  readonly file: Changed;
  readonly version: string;
  readonly onPlace: (element: HTMLElement | null) => void;
}

const FileChange = ({ root, top, from, to, file, version, onPlace }: FileProps): ReactElement => {
  const element = useRef<HTMLElement | null>(null);
  const [seen, setSeen] = useState(false);
  const [open, setOpen] = useState(true);
  const [patch, setPatch] = useState<Patch | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const target = element.current;
    if (target === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: '600px 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!seen || !open) return;
    let stale = false;
    call<Patch>('git.range_diff', { root, from, to, path: file.path, orig: file.orig, untracked: file.untracked })
      .then((read) => {
        if (!stale) setPatch(read);
      })
      .catch((error: unknown) => {
        if (!stale) setProblem(reason(error));
      });
    return () => {
      stale = true;
    };
  }, [seen, open, root, from, to, file.path, file.orig, file.untracked, version]);
  const diff = useMemo(() => (patch ? parseDiff(patch.patch) : null), [patch]);
  const gone = file.status === 'D';
  return (
    <section ref={(node) => { element.current = node; onPlace(node); }} className="range-file">
      <div className="file-head">
        <button type="button" className="icon-button" aria-label={open ? 'たたむ' : '開く'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}</button>
        <span className="letter" data-letter={file.status} title={letterLabel(file.status)}>{file.status}</span>
        <span className="file-head-path" title={file.path}><bdi>{file.orig ? `${file.orig} → ` : ''}{file.path}</bdi></span>
        {file.added !== null ? <span className="plus">+{file.added}</span> : null}
        {file.removed !== null ? <span className="minus">−{file.removed}</span> : null}
        {gone ? null : <button type="button" className="button" data-size="small" onClick={() => openFile(`${top}/${file.path}`)}>ファイルを開く</button>}
      </div>
      {open ? (
        <div className="range-diff">
          {problem ? <div className="diff-message">{problem}</div> : null}
          {diff ? <PatchView diff={diff} truncated={patch?.truncated ?? false} {...(gone ? {} : { onOpenLine: (line: number) => openFile(`${top}/${file.path}`, { line }) })} /> : problem ? null : <div className="diff-message">読み込んでいます…</div>}
        </div>
      ) : null}
    </section>
  );
};

export const RangeView = ({ root, top, from, to, version }: RangeProps): ReactElement => {
  const [files, setFiles] = useState<ReadonlyArray<Changed> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const places = useRef(new Map<string, HTMLElement>());
  const [place, narrow] = useNarrow(700);
  useEffect(() => {
    let stale = false;
    call<Changed[]>('git.range_files', { root, from, to })
      .then((read) => {
        if (stale) return;
        setProblem(null);
        setFiles((current) => (JSON.stringify(current) === JSON.stringify(read) ? current : read));
      })
      .catch((error: unknown) => {
        if (!stale) setProblem(reason(error));
      });
    return () => {
      stale = true;
    };
  }, [root, from, to, version]);
  if (problem !== null) return <Empty>{problem}</Empty>;
  if (files === null) return <Empty>読み込んでいます…</Empty>;
  if (files.length === 0) return <Empty>差分はありません。</Empty>;
  const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  return (
    <div ref={place} className="range" data-narrow={narrow || undefined}>
      <div className="range-list" role="list" aria-label="変更されたファイル">
        <div className="section"><span>{files.length} 個のファイル</span><span className="plus">+{added}</span><span className="minus">−{removed}</span></div>
        {files.map((file) => (
          <button key={file.path} type="button" role="listitem" className="row" style={{ paddingLeft: 10 }} title={file.path} onClick={() => places.current.get(file.path)?.scrollIntoView({ block: 'start' })}>
            <span className="letter" data-letter={file.status}>{file.status}</span>
            <span className="row-name">{basename(file.path)}</span>
            <span className="row-dim">{dirname(file.path)}</span>
          </button>
        ))}
      </div>
      <div className="range-files">
        {files.map((file) => (
          <FileChange
            key={`${file.path}\n${from}\n${to ?? ''}`}
            root={root}
            top={top}
            from={from}
            to={to}
            file={file}
            version={version}
            onPlace={(node) => {
              if (node) places.current.set(file.path, node);
              else places.current.delete(file.path);
            }}
          />
        ))}
      </div>
    </div>
  );
};
