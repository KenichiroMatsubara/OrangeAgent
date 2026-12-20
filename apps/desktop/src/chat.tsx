/**
 * The agent, in the middle of the window: one conversation at a time, chosen in the list at the
 * left. The conversation itself is the chat shared with OrangeAgent (`packages/t3chat`), served
 * by this app's own transport (`agent.ts`).
 */
import { lazy, type ReactElement, Suspense, useEffect, useState } from 'react';

import { openConversation, restAll, startConversation, type Conversation } from './agent';
import { fail } from './notice';
import { keep, kept, useStore } from './store';
import { loadThreads, shown, threads, wanted, wantThread } from './threads';
import { Empty, useNarrow } from './ui';

const Surface = lazy(() => import('@mail/t3chat/surface'));

const Chat = ({ root }: { readonly root: string }): ReactElement => {
  const key = `desk:thread:${root}`;
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const asked = useStore(wanted, (state) => state);

  const show = (next: Conversation): void => {
    setConversation(next);
    shown.set(next.id);
    keep(key, next.id);
  };

  useEffect(() => {
    let stale = false;
    const start = async (): Promise<void> => {
      if (threads.get() === null) await loadThreads();
      // The conversation last shown here, else the project's latest, else a new one.
      const here = (threads.get() ?? []).filter((thread) => thread.root === root);
      const last = here.find((thread) => thread.id === kept<string | null>(key, null)) ?? here[0];
      const before = last ? await openConversation(last.id) : null;
      const opened = before ?? (await startConversation(root));
      if (!stale) show(opened);
    };
    start().catch(fail);
    return () => {
      stale = true;
      shown.set(null);
      // The project is closed: its agents end, and each conversation is kept to go on with.
      void restAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  // The list asked for another conversation, or a new one.
  useEffect(() => {
    if (asked === null) return;
    let stale = false;
    const open = async (): Promise<void> => {
      const found = asked.id === null ? null : await openConversation(asked.id);
      const next = found ?? (await startConversation(root));
      if (!stale) show(next);
    };
    open().catch(fail);
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  // The chat spaces itself by the window's width; beside open panels its own column is what is narrow.
  const [measure, narrow] = useNarrow(640);

  return (
    <div className="chat-body" ref={measure} data-narrow={narrow || undefined}>
      {conversation ? (
        <Suspense fallback={<Empty>チャットを読み込んでいます…</Empty>}>
          <Surface key={conversation.id} threadId={conversation.id} transport={conversation.transport} onOpenThread={wantThread} />
        </Suspense>
      ) : (
        <Empty>会話を読み込んでいます…</Empty>
      )}
    </div>
  );
};

export default Chat;
