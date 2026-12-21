/**
 * The window. The agent's conversation is the middle of it and what it is worked from; at the
 * left are the conversations, the files, the search, git, and the scripts; at the right, opened
 * when wanted, what is looked at beside the conversation: the changes, a file, a page, and the
 * terminals. Every part belongs to the one project the window shows.
 */
import { ChevronDownIcon, FilesIcon, FolderIcon, GitBranchIcon, GlobeIcon, HistoryIcon, MessagesSquareIcon, PanelBottomIcon, PanelLeftIcon, PanelRightIcon, PlayIcon, RadioTowerIcon, SearchIcon, XIcon } from 'lucide-react';
import { lazy, type ReactElement, Suspense, useEffect, useRef, useState } from 'react';

import { activities } from './activity';
import { Branches, Sync } from './branches';
import { Browser } from './browser';
import { Changes } from './changes';
import { Compare } from './compare';
import { Dock } from './dock';
import { Files } from './files';
import { Finder } from './finder';
import { NO_STATUS, readStatus, status } from './git';
import { History } from './history';
import { connected, listen, native } from './host';
import { type Command, commandOf, isCommand } from './keys';
import { fail } from './notice';
import { menuUnder, setFinder } from './overlay';
import { remote, startRemote } from './remote';
import { Review } from './review';
import { startPulse, useRefresh } from './pulse';
import { Scripts } from './scripts';
import { Search } from './search';
import { Sessions } from './sessions';
import { keep, kept, useStore } from './store';
import { activate, closeAllTabs, closeTab, openBrowser, openChanges, openCompare, openHistory, tabs, type Tab } from './tabs';
import { closeAllTerminals, startTerminal, terminals } from './terminals';
import { wantThread } from './threads';
import { Empty, IconButton, MenuHost, NoticeHost, QuestionHost, Resizer, useSize } from './ui';
import { UpdateButton } from './update';
import { basename, chooseFolder, closeWorkspace, forgetWorkspace, info, openWorkspace, short, startWorkspace, workspace } from './workspace';

const Chat = lazy(() => import('./chat'));
// The editor is beside the point until a file is opened, so it is read only then.
const Editor = lazy(() => import('./editor').then((module) => ({ default: module.Editor })));
// Remote operation is set up once and then left alone, so its panel is read only when opened.
const Pairing = lazy(() => import('./pairing').then((module) => ({ default: module.Pairing })));

type Activity = 'chats' | 'files' | 'search' | 'git' | 'scripts' | 'remote';

interface Layout {
  readonly activity: Activity;
  readonly side: boolean;
  /** Whether the pane at the right, of what is looked at beside the conversation, is in sight. */
  readonly tools: boolean;
  readonly dock: boolean;
  readonly dockFull: boolean;
  readonly grid: boolean;
}

const LAYOUT_KEY = 'desk:window';
const FIRST_LAYOUT: Layout = { activity: 'chats', side: true, tools: false, dock: false, dockFull: false, grid: false };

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

/** What is looked at beside the conversation: its tabs, and the one in front. A tab out of sight stays as it was left. */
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
          <span>会話の横に、変更・ファイル・履歴・ページを開けます。</span>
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
          {tab.kind === 'file' ? <Suspense fallback={null}><Editor id={tab.id} path={tab.path} active={tab.id === active} /></Suspense> : null}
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
  const [dockHeight, setDockHeight] = useSize({ key: 'dock', initial: 280, min: 100, max: 900 });
  const [toolsWidth, setToolsWidth] = useSize({ key: 'tools', initial: 640, min: 340, max: 1600 });
  const state = useStore(status, (current) => current) ?? NO_STATUS;
  const recent = useStore(workspace, (current) => current.recent);
  const platform = useStore(info, (current) => current?.platform ?? '');
  const asks = useStore(tabs, (current) => current.asks);
  const sessions = useStore(terminals, (current) => current.sessions.length);
  const changed = state.files.length;
  // The conversations whose agent waits for the person, counted on the button that opens their list.
  const waiting = useStore(activities, (all) => Object.values(all).filter((activity) => activity.asking).length);
  const link = useStore(remote, (current) => current.link);
  const remoteWork = useStore(remote, (current) => current.working);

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

  // Whatever is opened beside the conversation brings its pane into sight: a file, the changes, a page, a terminal.
  const firstAsks = useRef(asks);
  useEffect(() => {
    if (asks !== firstAsks.current) change({ tools: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks]);
  const firstSessions = useRef(sessions);
  useEffect(() => {
    if (sessions > firstSessions.current) change({ tools: true, dock: true });
    firstSessions.current = sessions;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);

  const run = (command: Command): void => {
    if (command === 'finder') return setFinder(true);
    if (command === 'search') return change({ side: true, activity: 'search' });
    if (command === 'files') return change({ side: true, activity: 'files' });
    if (command === 'git') return change({ side: true, activity: 'git' });
    if (command === 'side') return change({ side: !layout.side });
    if (command === 'dock') return change(layout.tools ? { dock: !layout.dock } : { tools: true, dock: true });
    if (command === 'tools') return change({ tools: !layout.tools });
    if (command === 'thread') return wantThread(null);
    if (command === 'terminal') return void startTerminal({ cwd: root });
    const front = tabs.get().active;
    if (front !== null) closeTab(front);
  };
  useEffect(() => {
    const keys = (event: KeyboardEvent): void => {
      const command = commandOf(event, platform === 'macos');
      if (command === null) return;
      event.preventDefault();
      run(command);
    };
    window.addEventListener('keydown', keys, true);
    // On a Mac the menu bar takes these keys before the screen hears them, and says which command was asked for.
    const stopMenu = listen<string>('menu', (name) => {
      if (isCommand(name)) run(name);
    });
    return () => {
      window.removeEventListener('keydown', keys, true);
      stopMenu();
    };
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
        <IconButton label="ターミナル（⌘J）" active={layout.tools && layout.dock} onClick={() => change(layout.tools ? { dock: !layout.dock } : { tools: true, dock: true })}><PanelBottomIcon size={15} /></IconButton>
        <IconButton label="変更・ファイル・ブラウザ（⌘L）" active={layout.tools} onClick={() => change({ tools: !layout.tools })}><PanelRightIcon size={15} /></IconButton>
      </header>
      <div className="body">
        <nav className="rail" aria-label="パネル">
          <button type="button" className="rail-button" title={waiting > 0 ? `会話（確認待ち ${waiting} 件）` : '会話'} aria-label="会話" aria-pressed={layout.side && layout.activity === 'chats'} onClick={() => show('chats')}>
            <MessagesSquareIcon size={18} />
            {waiting > 0 ? <span className="rail-badge">{waiting}</span> : null}
          </button>
          <button type="button" className="rail-button" title="ファイル（⌘⇧E）" aria-label="ファイル" aria-pressed={layout.side && layout.activity === 'files'} onClick={() => show('files')}><FilesIcon size={18} /></button>
          <button type="button" className="rail-button" title="検索（⌘⇧F）" aria-label="検索" aria-pressed={layout.side && layout.activity === 'search'} onClick={() => show('search')}><SearchIcon size={18} /></button>
          <button type="button" className="rail-button" title="Git（⌘⇧G）" aria-label="Git" aria-pressed={layout.side && layout.activity === 'git'} onClick={() => show('git')}>
            <GitBranchIcon size={18} />
            {changed > 0 ? <span className="rail-badge">{changed > 99 ? '99+' : changed}</span> : null}
          </button>
          <button type="button" className="rail-button" title="スクリプト" aria-label="スクリプト" aria-pressed={layout.side && layout.activity === 'scripts'} onClick={() => show('scripts')}><PlayIcon size={18} /></button>
          <button type="button" className="rail-button" title={link === 'connected' ? (remoteWork > 0 ? `リモート操作（作業中 ${remoteWork} 件）` : 'リモート操作（つながっています）') : link === 'refused' ? 'リモート操作（断られました）' : 'リモート操作'} aria-label="リモート操作" aria-pressed={layout.side && layout.activity === 'remote'} onClick={() => show('remote')}>
            <RadioTowerIcon size={18} />
            {link === 'connected' ? <span className="rail-dot" data-state={remoteWork > 0 ? 'working' : 'on'} /> : link === 'refused' ? <span className="rail-dot" data-state="refused" /> : null}
          </button>
          <UpdateButton />
        </nav>
        {layout.side ? (
          <>
            <aside className="side" style={{ width: sideWidth }}>
              {layout.activity === 'chats' ? <Sessions root={root} /> : null}
              {layout.activity === 'files' ? <Files root={root} /> : null}
              {layout.activity === 'search' ? <Search root={root} /> : null}
              {layout.activity === 'git' ? <Changes root={root} status={state} /> : null}
              {layout.activity === 'scripts' ? <Scripts root={root} onRun={() => change({ tools: true, dock: true })} /> : null}
              {layout.activity === 'remote' ? <Suspense fallback={null}><Pairing /></Suspense> : null}
            </aside>
            <Resizer axis="x" size={sideWidth} onSize={setSideWidth} />
          </>
        ) : null}
        <main className="center" aria-label="エージェント">
          <Suspense fallback={<Empty>エージェントを読み込んでいます…</Empty>}>
            <Chat root={root} />
          </Suspense>
        </main>
        {layout.tools ? (
          <>
            <Resizer axis="x" size={toolsWidth} reverse onSize={setToolsWidth} />
            <aside className="tools" style={{ width: toolsWidth }} aria-label="変更・ファイル・ターミナル・ブラウザ">
              {layout.dock && layout.dockFull ? null : <Main root={root} />}
              {layout.dock ? (
                <>
                  {layout.dockFull ? null : <Resizer axis="y" size={dockHeight} reverse onSize={setDockHeight} />}
                  <section className="dock" data-full={layout.dockFull || undefined} style={layout.dockFull ? undefined : { height: dockHeight }} aria-label="ターミナル">
                    <Dock root={root} full={layout.dockFull} grid={layout.grid} onFull={() => change({ dockFull: !layout.dockFull })} onGrid={() => change({ grid: !layout.grid })} onHide={() => change({ dock: false, dockFull: false })} />
                  </section>
                </>
              ) : null}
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
      {/* The window has no title bar of its own on a Mac: with no project's bar above, this is what it is dragged by. */}
      <div className="welcome-bar" data-tauri-drag-region />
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
    // Remote operation starts once the machine is known, and never holds the screen back.
    startWorkspace().then(() => void startRemote().catch(fail)).catch(fail).finally(() => setReady(true));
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
