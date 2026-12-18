/**
 * The agent, at the right of the window: one conversation at a time, with the project's other
 * conversations a menu away. The conversation itself is the chat shared with OrangeAgent
 * (`packages/t3chat`), served by this app's own transport (`agent.ts`).
 */
import { ChevronDownIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { lazy, type ReactElement, Suspense, useEffect, useMemo, useState } from 'react';

import { closeConversation, openConversation, restAll, startConversation, type Conversation } from './agent';
import { ago } from './git';
import { fail } from './notice';
import { askConfirm, menuUnder } from './overlay';
import { keep, kept, useStore } from './store';
import { loadThreads, removeThread, threads } from './threads';
import { UNTITLED } from './timeline';
import { Empty, IconButton } from './ui';

const Surface = lazy(() => import('@mail/t3chat/surface'));

const Chat = ({ root }: { readonly root: string }): ReactElement => {
  const key = `desk:thread:${root}`;
  const all = useStore(threads, (state) => state);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [title, setTitle] = useState(UNTITLED);
  const mine = useMemo(() => (all ?? []).filter((thread) => thread.root === root), [all, root]);

  const show = (next: Conversation): void => {
    setConversation(next);
    setTitle(UNTITLED);
    keep(key, next.id);
  };
  const fresh = (): void => void startConversation(root).then(show).catch(fail);
  const switchTo = (id: string): void => void openConversation(id).then((found) => (found ? show(found) : fresh())).catch(fail);

  useEffect(() => {
    let stale = false;
    const start = async (): Promise<void> => {
      if (threads.get() === null) await loadThreads();
      // The conversation last shown here, else the project's latest.
      const here = (threads.get() ?? []).filter((thread) => thread.root === root);
      const last = here.find((thread) => thread.id === kept<string | null>(key, null)) ?? here[0];
      const before = last ? await openConversation(last.id) : null;
      const opened = before ?? (await startConversation(root));
      if (!stale) show(opened);
    };
    start().catch(fail);
    return () => {
      stale = true;
      // The project is closed: its agents end, and each conversation is kept to go on with.
      void restAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  const remove = async (id: string, name: string): Promise<void> => {
    const sure = await askConfirm({ title: `「${name}」を削除しますか？`, body: '会話の記録を削除します。エージェントが変えたファイルはそのままです。', action: '削除する', danger: true });
    if (!sure) return;
    await closeConversation(id);
    await removeThread(id);
    if (conversation?.id === id) fresh();
  };

  return (
    <>
      <div className="chat-head">
        <button
          type="button"
          className="chip chip-strong"
          style={{ flex: 1, maxWidth: 'none' }}
          title="会話を切り替える"
          onClick={(event) =>
            menuUnder(event.currentTarget, [
              { label: '新しい会話', onSelect: fresh },
              ...(mine.length > 0 ? ['separator' as const, { heading: 'このプロジェクトの会話' }] : []),
              ...mine.slice(0, 30).map((thread) => ({ label: thread.title, hint: ago(thread.updatedAt / 1000), checked: thread.id === conversation?.id, onSelect: () => switchTo(thread.id) })),
            ])
          }
        >
          <span style={{ flex: 1, textAlign: 'left' }}>{title}</span>
          <ChevronDownIcon size={13} />
        </button>
        {conversation && mine.some((thread) => thread.id === conversation.id) ? <IconButton label="この会話を削除" danger onClick={() => void remove(conversation.id, title).catch(fail)}><Trash2Icon size={13} /></IconButton> : null}
        <IconButton label="新しい会話" onClick={fresh}><PlusIcon size={15} /></IconButton>
      </div>
      <div className="chat-body">
        {conversation ? (
          <Suspense fallback={<Empty>チャットを読み込んでいます…</Empty>}>
            <Surface key={conversation.id} threadId={conversation.id} transport={conversation.transport} onOpenThread={switchTo} onTitle={setTitle} />
          </Suspense>
        ) : (
          <Empty>会話を読み込んでいます…</Empty>
        )}
      </div>
    </>
  );
};

export default Chat;
