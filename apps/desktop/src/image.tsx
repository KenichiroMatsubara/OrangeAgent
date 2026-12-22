/** An image that changed: as it was and as it is, side by side. */
import { type ReactElement, useEffect, useState } from 'react';

import { call, reason } from './host';

/** Where a file is read from: the disk, what is staged, or a commit. */
export type From = 'work' | 'index' | { readonly commit: string };

export interface Picture {
  readonly path: string;
  readonly from: From;
}

const TYPES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' };

const typeOf = (path: string): string | null => TYPES[/\.([^./]+)$/u.exec(path)?.[1]?.toLowerCase() ?? ''] ?? null;

/** Whether a file is an image the screen can draw, by its name. */
export const isImage = (path: string): boolean => typeOf(path) !== null;

interface Held {
  readonly data: string | null;
  readonly size: number;
}

const sized = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

interface SideProps {
  readonly root: string;
  readonly title: string;
  readonly picture: Picture | null;
  readonly version: string;
}

const Side = ({ root, title, picture, version }: SideProps): ReactElement => {
  const [held, setHeld] = useState<Held | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [shape, setShape] = useState('');
  const key = JSON.stringify(picture);
  useEffect(() => {
    let stale = false;
    setProblem(null);
    if (picture === null) return setHeld(null);
    call<Held | null>('git.blob', { root, path: picture.path, from: picture.from })
      .then((read) => {
        if (!stale) setHeld(read);
      })
      .catch((error: unknown) => {
        if (!stale) setProblem(reason(error));
      });
    return () => {
      stale = true;
    };
    // The picture is named by its key: it is made anew at every drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, key, version]);
  const words = problem ?? (held === undefined ? '読み込んでいます…' : held === null ? 'ありません' : held.data === null ? '大きすぎるので表示できません' : null);
  return (
    <figure className="picture">
      <figcaption>
        <span>{title}</span>
        <span className="count">{held ? [shape, sized(held.size)].filter(Boolean).join('・') : ''}</span>
      </figcaption>
      <div className="picture-place">
        {words === null && held?.data && picture ? (
          <img alt={title} src={`data:${typeOf(picture.path) ?? 'image/png'};base64,${held.data}`} onLoad={(event) => setShape(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} onError={() => setProblem('画像として読めませんでした')} />
        ) : <span className="picture-words">{words}</span>}
      </div>
    </figure>
  );
};

interface PicturesProps {
  readonly root: string;
  /** Null for a side that has no such file. */
  readonly before: Picture | null;
  readonly after: Picture | null;
  /** Changes whenever either may have changed. */
  readonly version: string;
}

export const Pictures = ({ root, before, after, version }: PicturesProps): ReactElement => (
  <div className="pictures">
    <Side root={root} title="変更前" picture={before} version={version} />
    <Side root={root} title="変更後" picture={after} version={version} />
  </div>
);
