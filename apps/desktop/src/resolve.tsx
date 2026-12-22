/**
 * A file in conflict, put together place by place: at each, what this side has, what was there
 * before, and what the other side has stand beside each other, one is taken or both, and what
 * was taken can be written over by hand. The file is written once the person says so, and staged
 * when nothing is left undecided, which is how git is told the conflict is over.
 */
import { type ReactElement, useMemo, useState } from 'react';

import { joinParts, parseClashes, sidesOf, taken, withBases, type Clash, type Part, type Taking } from './clash';
import { wholePath, type Change, type Status } from './git';
import { call } from './host';
import { attempt, say } from './notice';
import { pulse, useRefresh } from './pulse';
import { openFile } from './tabs';
import { takeSide } from './track';
import { basename } from './workspace';

interface Side {
  readonly there: boolean;
  readonly text: string | null;
}

/** A file in conflict as the core reads it (`core/src/conflict.rs`). */
interface Conflict {
  readonly base: Side;
  readonly ours: Side;
  readonly theirs: Side;
  readonly work: Side;
  readonly remade: string | null;
}

type Chosen = ReadonlyMap<number, ReadonlyArray<string>>;

/** What has been chosen in a file and not written yet, kept while another file is looked at; good only for the text it was chosen in. */
const drafts = new Map<string, { readonly was: string; readonly chosen: Chosen }>();

const NOTHING: Chosen = new Map();
/** How many of the lines both sides agree on are shown beside a clash. */
const NEAR = 3;

const bare = (line: string): string => line.replace(/\r$/u, '');

const Lines = ({ lines }: { readonly lines: ReadonlyArray<string> }): ReactElement => <pre className="clash-lines">{lines.map(bare).join('\n')}</pre>;

const AgreedView = ({ lines, first, last }: { readonly lines: ReadonlyArray<string>; readonly first: boolean; readonly last: boolean }): ReactElement => {
  const [open, setOpen] = useState(false);
  const head = first ? 0 : NEAR;
  const tail = last ? 0 : NEAR;
  if (open || lines.length <= head + tail + 1) return <Lines lines={lines} />;
  return (
    <>
      {head > 0 ? <Lines lines={lines.slice(0, head)} /> : null}
      <button type="button" className="clash-more" onClick={() => setOpen(true)}>同じ {lines.length - head - tail} 行を表示</button>
      {tail > 0 ? <Lines lines={lines.slice(-tail)} /> : null}
    </>
  );
};

interface ColumnProps {
  readonly side: 'ours' | 'base' | 'theirs';
  readonly title: string;
  readonly name: string;
  readonly lines: ReadonlyArray<string> | null;
  readonly onTake: () => void;
}

const Column = ({ side, title, name, lines, onTake }: ColumnProps): ReactElement => (
  <div className="clash-side" data-side={side}>
    <header>
      <span className="clash-title" title={name}>{title}</span>
      <button type="button" className="button" data-size="small" disabled={lines === null} onClick={onTake}>これにする</button>
    </header>
    {lines === null ? <div className="clash-none">分かりません</div> : lines.length === 0 ? <div className="clash-none">（行なし）</div> : <Lines lines={lines} />}
  </div>
);

interface ClashProps {
  readonly clash: Clash;
  readonly number: number;
  readonly count: number;
  readonly names: { readonly ours: string; readonly theirs: string };
  readonly crlf: boolean;
  readonly chosen: ReadonlyArray<string> | null;
  readonly onChoose: (lines: ReadonlyArray<string> | null) => void;
}

const ClashView = ({ clash, number, count, names, crlf, chosen, onChoose }: ClashProps): ReactElement => {
  const take = (how: Taking) => (): void => onChoose(taken(clash, how));
  const typed = (text: string): void => onChoose(text === '' ? [] : text.split('\n').map((line) => (crlf ? `${line}\r` : line)));
  return (
    <section className="clash" data-done={chosen !== null || undefined} aria-label={`競合 ${number}`}>
      <header className="hunk-head">
        <span className="hunk-range">競合 {number} / {count}</span>
        <span className="hunk-words">{chosen === null ? 'どれを使うか選んでください' : '決めました'}</span>
        <button type="button" className="button" data-size="small" onClick={take('both')}>両方（こちらが先）</button>
        <button type="button" className="button" data-size="small" onClick={take('reverse')}>両方（相手が先）</button>
        {chosen === null ? null : <button type="button" className="button" data-size="small" onClick={() => onChoose(null)}>選び直す</button>}
      </header>
      <div className="clash-sides">
        <Column side="ours" title={`こちら：${names.ours}`} name={clash.oursName} lines={clash.ours} onTake={take('ours')} />
        <Column side="base" title="もとの内容" name="両方が変える前" lines={clash.base} onTake={take('base')} />
        <Column side="theirs" title={`相手：${names.theirs}`} name={clash.theirsName} lines={clash.theirs} onTake={take('theirs')} />
      </div>
      {chosen === null ? null : (
        <label className="clash-result">
          <span>この場所の結果（書き直せます。空なら、行ごと消えます）</span>
          <textarea className="input" spellCheck={false} rows={Math.min(24, Math.max(2, chosen.length + 1))} value={chosen.map(bare).join('\n')} onChange={(event) => typed(event.target.value)} />
        </label>
      )}
    </section>
  );
};

const sideWords = (title: string, side: Side): string => `${title}：${side.there ? (side.text === null ? 'テキストではないか、大きすぎます' : 'ファイルがあります') : 'ファイルを削除しました'}`;

interface ResolveProps {
  readonly root: string;
  readonly state: Status;
  readonly change: Change;
  readonly active: boolean;
}

export const Resolve = ({ root, state, change, active }: ResolveProps): ReactElement => {
  const key = `${root}\n${change.path}`;
  const [read, setRead] = useState<Conflict | null>(null);
  const [picked, setPicked] = useState(() => drafts.get(key) ?? null);
  const [busy, setBusy] = useState(false);
  useRefresh(async () => {
    if (!active) return;
    const next = await call<Conflict>('git.conflict', { root, path: change.path });
    setRead((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [root, change.path, active]);

  const text = read?.work.text ?? null;
  // A file both sides added had nothing in it before.
  const added = read?.base.there === false;
  const parts: ReadonlyArray<Part> = useMemo(() => (text === null ? [] : withBases(parseClashes(text), read?.remade ?? null).map((part) => (part.kind === 'clash' && part.base === null && added ? { ...part, base: [] } : part))), [text, read?.remade, added]);
  const names = sidesOf(state.state, state.branch);
  // What was chosen in the file as it was before something else wrote to it says nothing of the file now.
  const chosen = picked !== null && picked.was === text ? picked.chosen : NOTHING;
  const clashes = parts.flatMap((part, index) => (part.kind === 'clash' ? [index] : []));
  const left = clashes.filter((index) => !chosen.has(index)).length;
  const crlf = text?.includes('\r\n') ?? false;
  // Only a file each side still has in words can be put together from its lines.
  const mixable = read !== null && read.ours.text !== null && read.theirs.text !== null && text !== null;

  const choose = (index: number, lines: ReadonlyArray<string> | null): void => {
    if (text === null) return;
    const next = new Map(chosen);
    if (lines === null) next.delete(index);
    else next.set(index, lines);
    const draft = { was: text, chosen: next };
    drafts.set(key, draft);
    setPicked(draft);
  };
  const save = async (stage: boolean): Promise<void> => {
    if (text === null) return;
    setBusy(true);
    const done = await attempt(() => call('git.settle', { root, path: change.path, was: text, text: joinParts(parts, chosen), stage }));
    setBusy(false);
    if (done) {
      drafts.delete(key);
      setPicked(null);
      say(stage ? `${basename(change.path)} を解決しました。` : 'ここまでを保存しました。');
    }
    pulse();
  };

  return (
    <div className="review">
      <div className="file-head">
        <span className="letter" data-letter="U">!</span>
        <span className="file-head-path" title={change.path}><bdi>{change.path}</bdi></span>
        <span className="tag" data-tone="accent">{mixable && clashes.length > 0 ? `競合 残り ${left} / ${clashes.length}` : '競合'}</span>
        {read?.work.there ? <button type="button" className="button" data-size="small" onClick={() => openFile(wholePath(state, change.path))}>ファイルを開く</button> : null}
        {mixable && left > 0 && left < clashes.length ? <button type="button" className="button" data-size="small" disabled={busy} title="決めた場所だけを書き込みます。残りには競合の印が残ります" onClick={() => void save(false)}>ここまでを保存</button> : null}
        {mixable ? <button type="button" className="button" data-size="small" data-kind="primary" disabled={busy || left > 0} title={left > 0 ? 'まだ決めていない場所があります' : undefined} onClick={() => void save(true)}>解決済みにする</button> : null}
      </div>
      <div className="clash-whole">
        <span>ファイルごと決める：</span>
        <button type="button" className="button" data-size="small" title={names.ours} onClick={() => void takeSide(root, state, change, 'ours')}>こちら側（{names.ours}）</button>
        <button type="button" className="button" data-size="small" title={names.theirs} onClick={() => void takeSide(root, state, change, 'theirs')}>相手側（{names.theirs}）</button>
      </div>
      <div className="diff-scroll">
        {read === null ? <div className="diff-message">読み込んでいます…</div> : null}
        {read !== null && !mixable ? <div className="diff-message">{[sideWords(`こちら側（${names.ours}）`, read.ours), sideWords(`相手側（${names.theirs}）`, read.theirs), '', '場所ごとには選べません。どちらかをファイルごと選ぶか、自分で直して「変更」の一覧からステージしてください。'].join('\n')}</div> : null}
        {mixable && clashes.length === 0 ? <div className="diff-message">競合の印は残っていません。中身を確かめて「解決済みにする」を押してください。</div> : null}
        {mixable && clashes.length > 0 ? parts.map((part, index) => (part.kind === 'agreed' ? (
          <AgreedView key={index} lines={part.lines} first={index === 0} last={index === parts.length - 1} />
        ) : (
          <ClashView key={index} clash={part} number={clashes.indexOf(index) + 1} count={clashes.length} names={names} crlf={crlf} chosen={chosen.get(index) ?? null} onChoose={(lines) => choose(index, lines)} />
        ))) : null}
      </div>
    </div>
  );
};
