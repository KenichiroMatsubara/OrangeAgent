/**
 * The scripts of the project's `package.json` files, each run with a click in a terminal of its
 * own, with the package manager the project uses. A script that is running shows so, and a
 * click on it goes to its terminal.
 */
import { Badge } from '@mail/t3chat/parts';
import { PlayIcon, SquareIcon, TerminalIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';

import { call } from './host';
import { useRefresh } from './pulse';
import { useStore } from './store';
import { closeTerminal, showTerminal, startTerminal, terminals } from './terminals';
import { Empty, IconButton } from './ui';

interface Script {
  readonly name: string;
  readonly command: string;
}

interface Package {
  readonly name: string;
  readonly dir: string;
  readonly scripts: ReadonlyArray<Script>;
}

interface Listed {
  readonly manager: string;
  readonly packages: ReadonlyArray<Package>;
}

interface ScriptsProps {
  readonly root: string;
  /** Called when a script starts, so its terminal can be brought into sight. */
  readonly onRun: () => void;
}

export const Scripts = ({ root, onRun }: ScriptsProps): ReactElement => {
  const [listed, setListed] = useState<Listed | null>(null);
  const sessions = useStore(terminals, (state) => state.sessions);
  useRefresh(async () => {
    const read = await call<Listed>('scripts.list', { root });
    setListed((current) => (JSON.stringify(current) === JSON.stringify(read) ? current : read));
  }, [root]);
  if (listed === null) return <><div className="panel-head"><span>スクリプト</span></div><Empty>読み込んでいます…</Empty></>;
  const folder = (dir: string): string => (dir === '' ? root : `${root}/${dir}`);
  const lineOf = (script: Script): string => `${listed.manager} run ${script.name}`;
  const running = (pack: Package, script: Script): number | null =>
    sessions.find((session) => session.running && session.command === lineOf(script) && session.cwd === folder(pack.dir))?.id ?? null;
  const run = (pack: Package, script: Script): void => {
    onRun();
    const already = running(pack, script);
    if (already !== null) return showTerminal(already);
    startTerminal({ root, cwd: folder(pack.dir), command: lineOf(script), title: pack.dir === '' ? script.name : `${script.name}（${pack.name}）` });
  };
  const some = listed.packages.some((pack) => pack.scripts.length > 0);
  return (
    <>
      <div className="panel-head"><span>スクリプト</span><Badge>{listed.manager}</Badge></div>
      <div className="panel-body">
        {listed.packages.length === 0 ? <Empty>このプロジェクトに package.json はありません。</Empty> : null}
        {listed.packages.length > 0 && !some ? <Empty>package.json にスクリプトがありません。</Empty> : null}
        {listed.packages.filter((pack) => pack.scripts.length > 0).map((pack) => (
          <div key={pack.dir} role="group" aria-label={pack.name}>
            <div className="section"><span className="section-name">{pack.name}</span><span className="section-place" title={pack.dir}>{pack.dir}</span></div>
            {pack.scripts.map((script) => {
              const id = running(pack, script);
              return (
                <div key={script.name} className="row script" role="button" tabIndex={0} title={script.command} onClick={() => run(pack, script)} onKeyDown={(event) => { if (event.key === 'Enter') run(pack, script); }}>
                  {id === null ? <PlayIcon size={13} /> : <span className="dot" data-state="running" />}
                  <span className="row-name">{script.name}</span>
                  <span className="row-dim">{script.command}</span>
                  {id === null ? null : (
                    <span className="row-tools" style={{ display: 'flex' }} onClick={(event) => event.stopPropagation()}>
                      <IconButton label="ターミナルを見る" onClick={() => { onRun(); showTerminal(id); }}><TerminalIcon size={13} /></IconButton>
                      <IconButton label="止める" danger onClick={() => closeTerminal(id)}><SquareIcon size={12} /></IconButton>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
};
