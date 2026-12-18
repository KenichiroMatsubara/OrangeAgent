/**
 * The window: the bar at the top, the side panel (files, search, git, scripts), the main area
 * with its tabs, the terminals under it, and the agent at the right. Every part belongs to the
 * one project the window shows.
 */
import { BotIcon, ChevronDownIcon, FilesIcon, FolderIcon, GitBranchIcon, GlobeIcon, HistoryIcon, PanelBottomIcon, PanelLeftIcon, PlayIcon, SearchIcon, XIcon } from 'lucide-react';
import { lazy, type ReactElement, Suspense, useEffect, useState } from 'react';

import { Branches, Sync } from './branches';
import { Browser } from './browser';
import { Changes } from './changes';
import { Compare } from './compare';
import { Dock } from './dock';
import { Editor } from './editor';
import { Files } from './files';
import { Finder } from './finder';
import { NO_STATUS, readStatus, status } from './git';
import { History } from './history';
import { connected, native } from './host';
import { fail } from './notice';
import { menuUnder, setFinder } from './overlay';
import { Review } from './review';
import { startPulse, useRefresh } from './pulse';
import { Scripts } from './scripts';
import { Search } from './search';
import { keep, kept, useStore } from './store';
import { activate, closeAllTabs, closeTab, openBrowser, openChanges, openCompare, openHistory, tabs, type Tab } from './tabs';
import { closeAllTerminals, startTerminal, terminals } from './terminals';
import { Empty, IconButton, MenuHost, NoticeHost, QuestionHost, Resizer, useSize } from './ui';
import { basename, chooseFolder, closeWorkspace, forgetWorkspace, info, openWorkspace, short, startWorkspace, workspace } from './workspace';

const Chat = lazy(() => import('./chat'));

type Activity = 'files' | 'search' | 'git' | 'scripts';

interface Layout {
  readonly activity: Activity;
  readonly side: boolean;
  readonly dock: boolean;
  readonly dockFull: boolean;
  readonly grid: boolean;
  readonly chat: boolean;
}

const LAYOUT_KEY = 'desk:layout';
const FIRST_LAYOUT: Layout = { activity: 'files', side: true, dock: true, dockFull: false, grid: false, chat: true };

const tabName = (tab: Tab): string => {
  if (tab.kind === 'file') return basename(tab.path);
  if (tab.kind === 'changes') return '変更';
  if (tab.kind === 'history') return '履歴';
  if (tab.kind === 'compare') return 'ブランチ差分';
  return 'ブラウザ';
};

const TabIcon = ({ tab }: { readonly tab: Tab }): ReactElement | null => {
  if (tab.kind === 'changes') return <GitBranchIcon size={13} />;
  if (tab.kind === 'history') return <HistoryIcon size={13} />;
  if (tab.kind === 'compare') return <GitBranchIcon size={13} />;
  if (tab.kind === 'browser') return <GlobeIcon size={13} />;
  return null;
};

/** The main area: its tabs, and the one in front. A tab out of sight stays as it was left. */
const Main = ({ root }: { readonly root: string }): ReactElement => {
  const open = useStore(tabs, (state) => state.open);
  const active = useStore(tabs, (state) => state.active);
  const dirty = useStore(tabs, (state) => state.dirty);
  return (
    <div className="main">
      <div className="tabs">
        <div className="tab-strip" role="tablist" aria-label="開いているもの">
          {open.map((tab) => (
            <div key={tab.id} className="tab" role="tab" aria-selected={tab.id === active} title={tab.kind === 'file' ? short(tab.path) : tabName(tab)} onPointerDown={() => activate(tab.id)} onAuxClick={(event) => { if (event.button === 1) closeTab(tab.id); }}>
              <TabIcon tab={tab} />
              <span className="tab-name">{tabName(tab)}</span>
              <button type="button" className="tab-close" data-dirty={dirty[tab.id] || undefined} aria-label={`${tabName(tab)} を閉じる`} onPointerDown={(event) => event.stopPropagation()} onClick={() => closeTab(tab.id)}><XIcon size={13} /></button>
            </div>
          ))}
        </div>
        <div className="tabs-tools">
          <IconButton label="変更" onClick={openChanges}><GitBranchIcon size={14} /></IconButton>
          <IconButton label="履歴" onClick={openHistory}><HistoryIcon size={14} /></IconButton>
          <IconButton label="ブラウザ" onClick={() => openBrowser('http://localhost:3000')}><GlobeIcon size={14} /></IconButton>
        </div>
      </div>
      {open.length === 0 ? (
        <Empty>
          <span>ファイルを開くか、変更や履歴を見てください。</span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="button" onClick={() => setFinder(true)}>ファイルを開く</button>
            <button type="button" className="button" onClick={openChanges}>変更</button>
            <button type="button" className="button" onClick={openCompare}>ブランチ差分</button>
            <button type="button" className="button" onClick={openHistory}>履歴</button>
          </span>
        </Empty>
      ) : null}
      {open.map((tab) => (
        <div key={tab.id} className="pane" hidden={tab.id !== active}>
          {tab.kind === 'file' ? <Editor id={tab.id} path={tab.path} active={tab.id === active} /> : null}
          {tab.kind === 'changes' ? <Review root={root} active={tab.id === active} /> : null}
          {tab.kind === 'history' ? <History root={root} active={tab.id === active} /> : null}
          {tab.kind === 'compare' ? <Compare root={root} active={tab.id === active} /> : null}
          {tab.kind === 'browser' ? <Browser id={tab.id} url={tab.url} active={tab.id === active} /> : null}
        </div>
      ))}
    </div>
  );
};

/** One project: read again at every pulse, and closed with everything it started. */
const Project = ({ root }: { readonly root: string }): ReactElement => {
  const [layout, setLayout] = useState<Layout>(() => ({ ...FIRST_LAYOUT, ...kept<Partial<Layout>>(LAYOUT_KEY, {}) }));
  const [sideWidth, setSideWidth] = useSize({ key: 'side', initial: 270, min: 180, max: 560 });
  const [dockHeight, setDockHeight] = useSize({ key: 'dock', initial: 260, min: 100, max: 900 });
  const [chatWidth, setChatWidth] = useSize({ key: 'chat', initial: 440, min: 320, max: 900 });
  const state = useStore(status, (current) => current) ?? NO_STATUS;
  const recent = useStore(workspace, (current) => current.recent);
  const platform = useStore(info, (current) => current?.platform ?? '');
  const changed = state.files.length;

  const change = (next: Partial<Layout>): void =>
    setLayout((current) => {
      const made = { ...current, ...next };
      keep(LAYOUT_KEY, made);
      return made;
    });
  const show = (activity: Activity): void => change(layout.side && layout.activity === activity ? { side: false } : { side: true, activity });

  useRefresh(() => readStatus(root), [root]);
  useEffect(() => {
    startPulse();
    return () => {
      closeAllTerminals();
      closeAllTabs();
      status.set(null);
    };
  }, [root]);

  useEffect(() => {
    const keys = (event: KeyboardEvent): void => {
      const command = event.metaKey || event.ctrlKey;
      if (!command) return;
      const key = event.key.toLowerCase();
      const act = (work: () => void): void => {
        event.preventDefault();
        work();
      };
      if (key === 'p' && !event.shiftKey) return act(() => setFinder(true));
      if (key === 'f' && event.shiftKey) return act(() => change({ side: true, activity: 'search' }));
      if (key === 'e' && event.shiftKey) return act(() => change({ side: true, activity: 'files' }));
      if (key === 'g' && event.shiftKey) return act(() => change({ side: true, activity: 'git' }));
      if (key === 'b' && !event.shiftKey) return act(() => change({ side: !layout.side }));
      if (key === 'j' && !event.shiftKey) return act(() => change({ dock: !layout.dock }));
      if (key === 'l' && !event.shiftKey) return act(() => change({ chat: !layout.chat }));
      if (key === 't' && !event.shiftKey && event.metaKey) return act(() => { change({ dock: true }); startTerminal({ cwd: root }); });
      if (key === 'w' && !event.shiftKey && event.metaKey) return act(() => { const front = tabs.get().active; if (front !== null) closeTab(front); });
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  });

  const choose = async (): Promise<void> => {
    const chosen = await chooseFolder();
    if (chosen !== null) openWorkspace(chosen);
  };

  return (
    <div className="app" data-platform={platform} data-native={native || undefined}>
      <header className="topbar" data-tauri-drag-region>
        <IconButton label="サイドバー（⌘B）" active={layout.side} onClick={() => change({ side: !layout.side })}><PanelLeftIcon size={15} /></IconButton>
        <button
          type="button"
          className="chip chip-strong"
          title={short(root)}
          onClick={(event) =>
            menuUnder(event.currentTarget, [
              { heading: '最近開いたプロジェクト' },
              ...recent.filter((path) => path !== root).map((path) => ({ label: short(path), onSelect: () => openWorkspace(path) })),
              'separator',
              ...(native ? [{ label: 'フォルダを開く…', onSelect: () => void choose().catch(fail) }] : []),
              { label: 'プロジェクトを閉じる', onSelect: closeWorkspace },
            ])
          }
        >
          <FolderIcon size={14} />
          <span>{basename(root)}</span>
          <ChevronDownIcon size={13} />
        </button>
        <Branches root={root} status={state} />
        <Sync root={root} status={state} />
        <div className="topbar-space" data-tauri-drag-region />
        <button type="button" className="finder-button" onClick={() => setFinder(true)}>
          <SearchIcon size={13} />
          <span>ファイルを開く</span>
          <kbd>⌘P</kbd>
        </button>
        <div className="topbar-space" data-tauri-drag-region />
        <IconButton label="ターミナル（⌘J）" active={layout.dock} onClick={() => change({ dock: !layout.dock })}><PanelBottomIcon size={15} /></IconButton>
        <IconButton label="エージェント（⌘L）" active={layout.chat} onClick={() => change({ chat: !layout.chat })}><BotIcon size={15} /></IconButton>
      </header>
      <div className="body">
        <nav className="rail" aria-label="パネル">
          <button type="button" className="rail-button" title="ファイル（⌘⇧E）" aria-label="ファイル" aria-pressed={layout.side && layout.activity === 'files'} onClick={() => show('files')}><FilesIcon size={18} /></button>
          <button type="button" className="rail-button" title="検索（⌘⇧F）" aria-label="検索" aria-pressed={layout.side && layout.activity === 'search'} onClick={() => show('search')}><SearchIcon size={18} /></button>
          <button type="button" className="rail-button" title="Git（⌘⇧G）" aria-label="Git" aria-pressed={layout.side && layout.activity === 'git'} onClick={() => show('git')}>
            <GitBranchIcon size={18} />
            {changed > 0 ? <span className="rail-badge">{changed > 99 ? '99+' : changed}</span> : null}
          </button>
          <button type="button" className="rail-button" title="スクリプト" aria-label="スクリプト" aria-pressed={layout.side && layout.activity === 'scripts'} onClick={() => show('scripts')}><PlayIcon size={18} /></button>
        </nav>
        {layout.side ? (
          <>
            <aside className="side" style={{ width: sideWidth }}>
              {layout.activity === 'files' ? <Files root={root} /> : null}
              {layout.activity === 'search' ? <Search root={root} /> : null}
              {layout.activity === 'git' ? <Changes root={root} status={state} /> : null}
              {layout.activity === 'scripts' ? <Scripts root={root} onRun={() => change({ dock: true })} /> : null}
            </aside>
            <Resizer axis="x" size={sideWidth} onSize={setSideWidth} />
          </>
        ) : null}
        <div className="center">
          {layout.dock && layout.dockFull ? null : <Main root={root} />}
          {layout.dock ? (
            <>
              {layout.dockFull ? null : <Resizer axis="y" size={dockHeight} reverse onSize={setDockHeight} />}
              <section className="dock" data-full={layout.dockFull || undefined} style={layout.dockFull ? undefined : { height: dockHeight }} aria-label="ターミナル">
                <Dock root={root} full={layout.dockFull} grid={layout.grid} onFull={() => change({ dockFull: !layout.dockFull })} onGrid={() => change({ grid: !layout.grid })} onHide={() => change({ dock: false, dockFull: false })} />
              </section>
            </>
          ) : null}
        </div>
        {layout.chat ? (
          <>
            <Resizer axis="x" size={chatWidth} reverse onSize={setChatWidth} />
            <aside className="aside" style={{ width: chatWidth }} aria-label="エージェント">
              <Suspense fallback={<Empty>エージェントを読み込んでいます…</Empty>}>
                <Chat root={root} />
              </Suspense>
            </aside>
          </>
        ) : null}
      </div>
      <Finder root={root} />
    </div>
  );
};

/** The screen before a project is opened: the folders opened before, and a way to open another. */
const Welcome = (): ReactElement => {
  const recent = useStore(workspace, (state) => state.recent);
  const [path, setPath] = useState('');
  const choose = async (): Promise<void> => {
    const chosen = await chooseFolder();
    if (chosen !== null) openWorkspace(chosen);
  };
  return (
    <div className="welcome">
      <div className="welcome-card">
        <h1>OrangeDesk</h1>
        <p>プロジェクトのフォルダを開いてください。ターミナル、Git、エディタ、エージェントがそのフォルダで動きます。</p>
        <form className="welcome-open" onSubmit={(event) => { event.preventDefault(); if (path.trim()) openWorkspace(path.trim()); }}>
          {native ? <button type="button" className="button" data-kind="primary" onClick={() => void choose().catch(fail)}>フォルダを開く…</button> : null}
          <input className="input" value={path} placeholder="フォルダのパス（/Users/you/project）" spellCheck={false} onChange={(event) => setPath(event.target.value)} />
          <button type="submit" className="button" disabled={!path.trim()}>開く</button>
        </form>
        {recent.length > 0 ? (
          <div className="welcome-list">
            {recent.map((folder) => (
              <div key={folder} className="row" role="button" tabIndex={0} onClick={() => openWorkspace(folder)} onKeyDown={(event) => { if (event.key === 'Enter') openWorkspace(folder); }}>
                <FolderIcon size={14} />
                <span className="row-name" style={{ fontWeight: 600 }}>{basename(folder)}</span>
                <span className="row-dim">{short(folder)}</span>
                <span className="row-tools"><IconButton label="一覧から消す" onClick={(event) => { event.stopPropagation(); forgetWorkspace(folder); }}><XIcon size={13} /></IconButton></span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export const App = (): ReactElement => {
  const root = useStore(workspace, (state) => state.root);
  const [ready, setReady] = useState(false);
  const terminalCount = useStore(terminals, (state) => state.sessions.length);
  useEffect(() => {
    if (!connected) return;
    startWorkspace().catch(fail).finally(() => setReady(true));
  }, []);
  useEffect(() => {
    document.title = root === null ? 'OrangeDesk' : `${basename(root)} — OrangeDesk`;
  }, [root, terminalCount]);
  if (!connected) {
    return (
      <Empty>
        <strong>コアにつながっていません。</strong>
        <span>アプリとして起動するか（npm run app）、開発用ホストを起動して（npm run serve）、表示されたアドレスを ?host= に付けて開いてください。</span>
      </Empty>
    );
  }
  return (
    <>
      {ready ? (root === null ? <div className="app" data-platform="" style={{ gridTemplateRows: 'minmax(0, 1fr)' }}><Welcome /></div> : <Project key={root} root={root} />) : null}
      <MenuHost />
      <QuestionHost />
      <NoticeHost />
    </>
  );
};
