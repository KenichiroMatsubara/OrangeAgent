/**
 * The project's conversations with the agent, the latest first: the list the window is worked
 * from. Choosing one shows it in the middle; a new one starts from the button at the top.
 */
import { MessageSquarePlusIcon, Trash2Icon } from 'lucide-react';
import { type ReactElement, useMemo } from 'react';

import { closeConversation } from './agent';
import { ago } from './git';
import { fail } from './notice';
import { askConfirm } from './overlay';
import { useStore } from './store';
import { removeThread, shown, threads, wantThread } from './threads';
import { Empty, IconButton } from './ui';

export const Sessions = ({ root }: { readonly root: string }): ReactElement => {
  const all = useStore(threads, (state) => state);
  const current = useStore(shown, (state) => state);
  const mine = useMemo(() => (all ?? []).filter((thread) => thread.root === root), [all, root]);
  const remove = async (id: string, title: string): Promise<void> => {
    const sure = await askConfirm({ title: `「${title}」を削除しますか？`, body: '会話の記録を削除します。エージェントが変えたファイルはそのままです。', action: '削除する', danger: true });
    if (!sure) return;
    await closeConversation(id);
    await removeThread(id);
    if (current === id) wantThread(null);
  };
  return (
    <>
      <div className="panel-head">
        <span>会話</span>
        <IconButton label="新しい会話" onClick={() => wantThread(null)}><MessageSquarePlusIcon size={14} /></IconButton>
      </div>
      <div className="panel-body" role="listbox" aria-label="会話">
        {mine.length === 0 ? <Empty>まだ会話はありません。右の入力欄から頼みたいことを書いてください。</Empty> : null}
        {mine.map((thread) => (
          <div key={thread.id} className="row session" role="option" aria-selected={thread.id === current} tabIndex={0} title={thread.title} onClick={() => wantThread(thread.id)} onKeyDown={(event) => { if (event.key === 'Enter') wantThread(thread.id); }}>
            <span className="row-name row-fill">{thread.title}</span>
            <span className="session-time">{ago(thread.updatedAt / 1000)}</span>
            <span className="row-tools" onClick={(event) => event.stopPropagation()}>
              <IconButton label="この会話を削除" danger onClick={() => void remove(thread.id, thread.title).catch(fail)}><Trash2Icon size={13} /></IconButton>
            </span>
          </div>
        ))}
      </div>
    </>
  );
};
