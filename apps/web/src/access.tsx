import { CircleAlert, KeyRound, Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import type { AccessToken, IssuedAccessToken } from '@mail/domain';

import { api } from './api';
import { errorText, useCopied } from './parts';
import { momentLabel } from './time';
import { Button } from './ui/button';
import { Field } from './ui/field';
import { List, Row } from './ui/list';
import { Banner, Empty } from './ui/notice';
import { Note, Section, Toolbar } from './ui/page';
import { Sheet } from './ui/sheet';

/** Shows the credential exactly once, because only its hash is stored. */
export const IssuedTokenNotice = ({ issued }: { issued: IssuedAccessToken }) => {
  const { copied, copy } = useCopied();
  return <Banner tone="warn" icon={<KeyRound size={18} aria-hidden="true" />}>
    <strong>{issued.name}</strong> を発行しました。<b>この画面を離れると二度と表示されません。</b>
    <Field label="MCP Server URL">{(control) => <input {...control} readOnly value={issued.url} />}</Field>
    <Field label="Access Token">{(control) => <input {...control} readOnly value={issued.token} />}</Field>
    <Toolbar><Button variant="secondary" small onClick={() => copy(`${issued.url}\n${issued.token}`)}>{copied ? 'コピーしました' : '両方をコピー'}</Button></Toolbar>
  </Banner>;
};

/** Issues a key under a name. It acts as the person who issues it and reaches every API the Account has. */
const IssueToken = ({ accountId, reload, onClose }: { accountId: string; reload: () => Promise<void>; onClose: () => void }) => {
  const [issued, setIssued] = useState<IssuedAccessToken | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      setIssued(await api.issueAccessToken(accountId, { name: name.trim() }));
      setName('');
      await reload();
    } catch (cause) {
      setError(errorText(cause, '鍵を発行できませんでした。'));
    } finally {
      setBusy(false);
    }
  };
  return <Sheet title="鍵を発行" onClose={onClose} onSubmit={(event) => void submit(event)}>
    {issued
      ? <IssuedTokenNotice issued={issued} />
      : <Note>CLI や Claude Cowork などの外部の AI に渡す鍵です。鍵を持つ相手は、発行したあなたとして、この Account の API とツールをすべて使えます。渡す相手を選び、要らなくなったら失効してください。</Note>}
    {error && <Banner tone="danger" icon={<CircleAlert size={18} aria-hidden="true" />}>{error}</Banner>}
    {!issued && <>
      <Field label="名前">{(control) => <input {...control} value={name} onChange={(change) => setName(change.target.value)} placeholder="例: cowork" required />}</Field>
      <Button type="submit" block busy={busy}>{busy ? '発行しています…' : '発行する'}</Button>
    </>}
    {issued && <Button variant="secondary" block onClick={onClose}>閉じる</Button>}
  </Sheet>;
};

/** The keys issued under a name, and the way to issue and revoke them. */
export const AccessTokens = ({ accountId, tokens, reload }: {
  accountId: string;
  tokens: readonly AccessToken[];
  reload: () => Promise<void>;
}) => {
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState('');
  const revoke = async (id: string): Promise<void> => {
    setError('');
    setRevoking(id);
    try {
      await api.revokeAccessToken(accountId, id);
      await reload();
    } catch (cause) {
      setError(errorText(cause, '鍵を失効できませんでした。'));
    } finally {
      setRevoking('');
    }
  };
  return <Section title="鍵" lead="CLI や外部の AI が、発行した本人として、この Account の API とツールをすべて使うための鍵です。">
    {error && <Banner tone="danger" icon={<CircleAlert size={18} aria-hidden="true" />}>{error}</Banner>}
    {tokens.length === 0
      ? <Empty title="発行した鍵はありません" />
      : <List>{tokens.map((token) => <Row
        key={token.id}
        title={token.name}
        sub={token.lastUsedAt ? `最後に使われたのは${momentLabel(token.lastUsedAt)}` : 'まだ使われていません'}
        aside={<Button variant="quiet" small busy={revoking === token.id} aria-label={`${token.name} を失効`} onClick={() => void revoke(token.id)}>失効</Button>}
        wrap
      />)}</List>}
    <Toolbar><Button variant="secondary" icon={<Plus size={18} aria-hidden="true" />} onClick={() => setIssuing(true)}>鍵を発行</Button></Toolbar>
    {issuing && <IssueToken accountId={accountId} reload={reload} onClose={() => setIssuing(false)} />}
  </Section>;
};
