/**
 * The browser pane. In the app it is a webview of the system's own, laid over the place this
 * component marks: the page is some site's, kept apart from the app's own screen, and it is
 * moved whenever its place moves and taken out of sight while its tab is not in front or a menu
 * is laid over the screen. In an ordinary browser, for development, it is a frame.
 */
import { Field } from '@mail/t3chat/parts';
import { ArrowLeftIcon, ArrowRightIcon, RotateCwIcon } from 'lucide-react';
import { type FormEvent, type ReactElement, useEffect, useRef, useState } from 'react';

import { addressOf } from './address';
import { reached } from './cover';
import { callWindow, listen, native } from './host';
import { fail } from './notice';
import { covered, overlay } from './overlay';
import { useStore } from './store';
import { IconButton } from './ui';

interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * What is asked of each pane, one thing after another: a pane closed and opened again at once (as
 * a tab's content is when it is drawn twice) must be closed before it is opened.
 */
const asked = new Map<string, Promise<unknown>>();

const ask = (label: string, command: string, args: Record<string, unknown>): Promise<void> => {
  const next = (asked.get(label) ?? Promise.resolve()).catch(() => undefined).then(() => callWindow(command, { label, ...args }));
  asked.set(label, next);
  return next;
};

const boundsOf = (element: HTMLElement): Bounds => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
};

interface BrowserProps {
  readonly id: string;
  readonly url: string;
  readonly active: boolean;
}

export const Browser = ({ id, url, active }: BrowserProps): ReactElement => {
  const place = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState(url);
  const [typed, setTyped] = useState(url);
  const [loading, setLoading] = useState(false);
  const hidden = useStore(overlay, covered);
  const shown = active && !hidden;

  useEffect(() => {
    if (!native || place.current === null) return;
    ask(id, 'browser_open', { url, bounds: boundsOf(place.current) }).catch(fail);
    const stopUrl = listen<{ label: string; url: string }>('browser:url', (event) => {
      if (event.label !== id) return;
      setAddress(event.url);
      setTyped(event.url);
    });
    const stopLoad = listen<{ label: string; loading: boolean }>('browser:load', (event) => {
      if (event.label === id) setLoading(event.loading);
    });
    return () => {
      stopUrl();
      stopLoad();
      void ask(id, 'browser_close', {}).catch(() => undefined);
    };
    // The page is opened once; going elsewhere afterwards is asked of the pane itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // The pane follows its place, which moves when any panel is resized, and leaves when it should not show.
  useEffect(() => {
    if (!native) return;
    if (!shown) {
      void ask(id, 'browser_place', { bounds: null }).catch(() => undefined);
      return;
    }
    let last = '';
    const follow = (): void => {
      if (place.current === null) return;
      const bounds = reached(place.current) ? null : boundsOf(place.current);
      const key = JSON.stringify(bounds);
      if (key === last || (bounds !== null && (bounds.width < 2 || bounds.height < 2))) return;
      last = key;
      void ask(id, 'browser_place', { bounds }).catch(() => undefined);
    };
    follow();
    const timer = window.setInterval(follow, 120);
    return () => window.clearInterval(timer);
  }, [id, shown]);

  const go = (event: FormEvent): void => {
    event.preventDefault();
    const next = addressOf(typed);
    setAddress(next);
    setTyped(next);
    if (native) ask(id, 'browser_navigate', { url: next }).catch(fail);
  };
  const move = (to: 'back' | 'forward' | 'reload'): void => {
    if (native) ask(id, 'browser_go', { to }).catch(fail);
  };

  return (
    <div className="browser">
      <form className="browser-bar" onSubmit={go}>
        <IconButton label="戻る" disabled={!native} onClick={() => move('back')}><ArrowLeftIcon size={14} /></IconButton>
        <IconButton label="進む" disabled={!native} onClick={() => move('forward')}><ArrowRightIcon size={14} /></IconButton>
        <IconButton label="読み込み直す" disabled={!native} onClick={() => move('reload')}><RotateCwIcon size={13} className={loading ? 'spin' : undefined} /></IconButton>
        <Field value={typed} aria-label="アドレス" placeholder="アドレス（localhost:3000 など）" onChange={(event) => setTyped(event.target.value)} onFocus={(event) => event.target.select()} />
      </form>
      <div ref={place} className="browser-place">
        {native ? null : <iframe title="ブラウザ" src={address} />}
      </div>
    </div>
  );
};
