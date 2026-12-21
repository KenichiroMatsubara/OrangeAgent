/**
 * The panel of remote operation (`remote.ts`): signing this computer in to an OrangeAgent
 * Account, whether it is connected, how much of this computer's Claude the Account may spend in
 * a month, and how the agent asks before it acts on a task nobody here typed. Each of these is
 * set here and nowhere else.
 */
import type { ChatMode } from '@mail/t3chat/wire';
import { type FormEvent, type ReactElement, useState } from 'react';

import { dollars, limitOf } from './budget';
import { reason } from './host';
import { fail } from './notice';
import { remote, setLimit, setMode, setName, signIn, signOut, type Remote } from './remote';
import { useStore } from './store';
import { Empty } from './ui';
import { words } from './words';

const MODES: ReadonlyArray<ChatMode> = ['read_only', 'ask', 'edits', 'auto', 'unrestricted'];

const LINKS: Readonly<Record<Remote['link'], string>> = {
  off: 'つながっていません',
  connecting: 'つないでいます…',
  connected: 'つながっています',
  refused: '断られました',
};

/** Signing in: the address and the Login Code the 接続 screen shows, typed. */
const SignIn = ({ state }: { readonly state: Remote }): ReactElement => {
  const [serverUrl, setServerUrl] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setError('');
    signIn(serverUrl, code).catch((cause: unknown) => setError(reason(cause))).finally(() => setBusy(false));
  };
  return (
    <form className="remote-form" onSubmit={submit}>
      <p className="remote-note">OrangeAgent のアカウントにつなぐと、そのアカウントのチャットや CLI から、この Mac のエージェントに仕事を頼めます。OrangeAgent の「接続」画面で「ログインコードを表示」を押し、そこに出る MCP Server の URL とコードを入れます。</p>
      <label className="remote-field">
        <span>MCP Server の URL</span>
        <input className="input" value={serverUrl} placeholder="https://…/api/public/organizations/…/mcp" spellCheck={false} onChange={(event) => setServerUrl(event.target.value)} />
      </label>
      <label className="remote-field">
        <span>ログインコード</span>
        <input className="input" value={code} placeholder="ABCD-EFGH" spellCheck={false} autoCapitalize="characters" onChange={(event) => setCode(event.target.value)} />
      </label>
      {error ? <p className="remote-trouble" role="alert">{error}</p> : null}
      {state.trouble ? <p className="remote-trouble" role="alert">{state.trouble}</p> : null}
      <button type="submit" className="button" data-kind="primary" disabled={busy || !serverUrl.trim() || !code.trim()}>{busy ? 'つないでいます…' : 'つなぐ'}</button>
    </form>
  );
};

/** The month's limit: what is spent, and a field that keeps what is typed when it is left. */
const Limit = ({ state }: { readonly state: Remote }): ReactElement => {
  const [typed, setTyped] = useState(state.budget.limitUsd === null ? '' : String(state.budget.limitUsd));
  const read = limitOf(typed);
  const keep = (): void => {
    if (read === null || read.limitUsd === state.budget.limitUsd) return;
    setLimit(read.limitUsd).catch(fail);
  };
  const { limitUsd, spentUsd } = state.budget;
  const reached = limitUsd !== null && spentUsd >= limitUsd;
  return (
    <div className="remote-block" role="group" aria-label="今月使ってよい額">
      <div className="remote-figure" data-reached={reached || undefined}>
        <strong>{dollars(spentUsd)}</strong>
        <span>{limitUsd === null ? '今月 ・ 上限なし' : `今月 ・ 上限 ${dollars(limitUsd)}`}</span>
      </div>
      {limitUsd === null ? null : <div className="remote-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, limitUsd === 0 ? 100 : (spentUsd / limitUsd) * 100)}%` }} data-reached={reached || undefined} /></div>}
      <label className="remote-field">
        <span>1か月の上限（ドル、API 換算）</span>
        <input className="input" value={typed} inputMode="decimal" placeholder="空欄で上限なし" aria-invalid={read === null} onChange={(event) => setTyped(event.target.value)} onBlur={keep} onKeyDown={(event) => { if (event.key === 'Enter') keep(); }} />
      </label>
      <p className="remote-note">
        {read === null ? '数字で入れてください。空欄にすると上限なしです。' : 'アカウントから頼まれた仕事にかかった額を、API で使ったとしたらいくらかで数えます。サブスクリプションで動かしていて請求がなくても同じです。月は日本時間で数え、上限に達すると、次の月まで新しい仕事を断ります。始めた仕事は最後まで行います。この Mac で自分が打った会話は数えません。'}
      </p>
    </div>
  );
};

const Connected = ({ state }: { readonly state: Remote }): ReactElement => {
  const [name, setTypedName] = useState(state.name);
  return (
    <>
      <div className="remote-block">
        <div className="remote-status">
          <span className="dot" data-state={state.link === 'connected' ? 'running' : state.link === 'refused' ? 'failed' : undefined} />
          <strong>{LINKS[state.link]}</strong>
          {state.working > 0 ? <span className="tag">{`作業中 ${state.working} 件`}</span> : null}
        </div>
        <p className="remote-address" title={state.serverUrl ?? ''}>{state.serverUrl}</p>
        {state.trouble ? <p className="remote-trouble" role="alert">{state.trouble}</p> : null}
        {state.link === 'connected' ? <p className="remote-note">OrangeDesk を開いているあいだ、アカウントのチャット・CLI・API から、いま開いているプロジェクトのエージェントに仕事を頼めます。頼まれた仕事は、会話の一覧に出ます。</p> : null}
      </div>
      <Limit state={state} />
      <div className="remote-block">
        <label className="remote-field">
          <span>頼まれた仕事の確認のしかた</span>
          <select className="input" value={state.mode} onChange={(event) => void setMode(event.target.value as ChatMode).catch(fail)}>
            {MODES.map((mode) => <option key={mode} value={mode}>{words.modes?.[mode]?.label ?? mode}</option>)}
          </select>
        </label>
        <p className="remote-note">{words.modes?.[state.mode]?.description ?? ''}頼んだ人はこの Mac の前にいないので、確認が出ると、ここでだれかが答えるまで仕事は止まります。</p>
        <label className="remote-field">
          <span>この Mac の呼び名</span>
          <input className="input" value={name} onChange={(event) => setTypedName(event.target.value)} onBlur={() => { if (name !== state.name) setName(name).catch(fail); }} />
        </label>
      </div>
      <div className="remote-block">
        <button type="button" className="button" data-danger onClick={() => void signOut().catch(fail)}>接続をやめる</button>
        <p className="remote-note">この Mac から鍵を消します。今月使った額の記録は残ります。</p>
      </div>
    </>
  );
};

export const Pairing = (): ReactElement => {
  const state = useStore(remote, (current) => current);
  return (
    <>
      <div className="panel-head"><span>リモート操作</span></div>
      <div className="panel-body remote">
        {!state.ready ? <Empty>読み込んでいます…</Empty> : state.serverUrl === null ? <SignIn state={state} /> : <Connected key={state.serverUrl} state={state} />}
      </div>
    </>
  );
};
