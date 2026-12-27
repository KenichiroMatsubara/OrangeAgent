/**
 * The terminals, under the main area. One is shown at a time, or all of them side by side: with
 * several agents and servers running, each terminal's dot says whether it is still running and
 * whether it has written since it was last looked at.
 */
import { Button } from '@mail/t3chat/parts';
import { Columns2Icon, Maximize2Icon, Minimize2Icon, PlusIcon, RotateCwIcon, XIcon } from 'lucide-react';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import { useStore } from './store';
import { closeTerminal, fitTerminal, focusTerminal, restartTerminal, screenOf, showTerminal, startTerminal, terminals, type Session } from './terminals';
import { Empty, IconButton } from './ui';

const dotState = (session: Session): string => {
  if (!session.running) return session.code === null || session.code === 0 ? 'ended' : 'failed';
  return session.unread ? 'unread' : 'running';
};

const dotLabel = (session: Session): string => {
  if (!session.running) return session.code === null || session.code === 0 ? '終了しました' : `失敗して終了しました（${session.code}）`;
  return session.unread ? '新しい出力があります' : '実行中';
};

/** The place one terminal's screen is put while it is shown, kept the size of that place. */
const TerminalPlace = ({ id, focused }: { readonly id: number; readonly focused: boolean }): ReactElement => {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = place.current;
    const screen = screenOf(id);
    if (element === null || screen === null) return;
    element.append(screen);
    fitTerminal(id);
    const observer = new ResizeObserver(() => fitTerminal(id));
    observer.observe(element);
    return () => observer.disconnect();
  }, [id]);
  useEffect(() => {
    if (focused) focusTerminal(id);
  }, [id, focused]);
  return <div ref={place} className="terminal-place" onPointerDown={() => showTerminal(id)} />;
};

interface DockProps {
  readonly root: string;
  readonly full: boolean;
  readonly grid: boolean;
  readonly onFull: () => void;
  readonly onGrid: () => void;
  readonly onHide: () => void;
}

export const Dock = ({ root, full, grid, onFull, onGrid, onHide }: DockProps): ReactElement => {
  const all = useStore(terminals, (state) => state.sessions);
  const active = useStore(terminals, (state) => state.active[root] ?? null);
  const sessions = useMemo(() => all.filter((session) => session.root === root), [all, root]);
  const shown = sessions.find((session) => session.id === active) ?? null;
  const columns = Math.ceil(Math.sqrt(sessions.length));
  return (
    <>
      <div className="tabs">
        <div className="tab-strip" role="tablist" aria-label="ターミナル">
          {sessions.map((session) => (
            <div key={session.id} className="tab" role="tab" aria-selected={session.id === active} onPointerDown={() => showTerminal(session.id)} onAuxClick={(event) => { if (event.button === 1) closeTerminal(session.id); }}>
              <span className="dot" data-state={dotState(session)} title={dotLabel(session)} />
              <span className="tab-name">{session.title}</span>
              <Button look="quiet" size="icon-small" className="tab-close" aria-label={`${session.title} を閉じる`} onPointerDown={(event) => event.stopPropagation()} onClick={() => closeTerminal(session.id)}><XIcon size={13} /></Button>
            </div>
          ))}
        </div>
        <div className="tabs-tools">
          <IconButton label="新しいターミナル" onClick={() => startTerminal({ root, cwd: root })}><PlusIcon size={15} /></IconButton>
          {shown && !shown.running && shown.command ? <IconButton label="もう一度実行" onClick={() => restartTerminal(shown.id)}><RotateCwIcon size={14} /></IconButton> : null}
          <IconButton label="すべて並べて表示" active={grid} disabled={sessions.length < 2} onClick={onGrid}><Columns2Icon size={15} /></IconButton>
          <IconButton label={full ? '元の大きさに戻す' : '広げる'} onClick={onFull}>{full ? <Minimize2Icon size={14} /> : <Maximize2Icon size={14} />}</IconButton>
          <IconButton label="ターミナルを隠す" onClick={onHide}><XIcon size={15} /></IconButton>
        </div>
      </div>
      <div className="pane">
        {sessions.length === 0 ? (
          <Empty>
            <span>ターミナルはまだありません。</span>
            <Button onClick={() => startTerminal({ root, cwd: root })}>ターミナルを開く</Button>
          </Empty>
        ) : null}
        {grid && sessions.length > 1 ? (
          <div className="terminal-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {sessions.map((session) => (
              <div key={session.id} className="terminal-cell" data-active={session.id === active || undefined}>
                <div className="terminal-cell-head" onPointerDown={() => showTerminal(session.id)}>
                  <span className="dot" data-state={dotState(session)} title={dotLabel(session)} />
                  <span>{session.title}</span>
                  <IconButton label={`${session.title} を閉じる`} onClick={() => closeTerminal(session.id)}><XIcon size={12} /></IconButton>
                </div>
                <div className="terminal-cell-body"><TerminalPlace id={session.id} focused={session.id === active} /></div>
              </div>
            ))}
          </div>
        ) : null}
        {(!grid || sessions.length < 2) && shown ? <TerminalPlace key={shown.id} id={shown.id} focused /> : null}
      </div>
    </>
  );
};
