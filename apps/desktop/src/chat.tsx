/**
 * The agent, in the middle of the window: one conversation at a time, chosen in the list at the
 * left. The conversation itself is the chat shared with OrangeAgent (`packages/t3chat`), served
 * by this app's own transport (`agent.ts`).
 */
import { lazy, type ReactElement, Suspense, useEffect, useState } from 'react';

import { openConversation, startConversation, type Conversation } from './agent';
import { fail } from './notice';
import { useProject } from './project';
import { keep, kept } from './store';
import { loadThreads, shown, threads, wanted, wantThread, type Wanted } from './threads';
import { Empty } from './ui';

const Surface = lazy(() => import('@mail/t3chat/surface'));

/** The last asking of each project that was answered: the chat is drawn anew each time its project comes to the front, and answers none twice. */
const answered = new Map<string, Wanted>();

const Chat = ({ root }: { readonly root: string }): ReactElement => {
  const key = `desk:thread:${root}`;
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const asked = useProject(wanted, (state) => state);

  const show = (next: Conversation): void => {
    setConversation(next);
    shown.at(root).set(next.id);
    keep(key, next.id);
  };

  useEffect(() => {
    let stale = false;
    const start = async (): Promise<void> => {
      if (threads.get() === null) await loadThreads();
      // The conversation last shown here, else the project's latest, else a new one.
      const here = (threads.get() ?? []).filter((thread) => thread.root === root);
      const last = kept<string | null>(key, null);
      // One just begun and not yet written to is in no list, but is still open.
      const before = (last === null ? null : await openConversation(last)) ?? (here[0] ? await openConversation(here[0].id) : null);
      const opened = before ?? (await startConversation(root));
      if (!stale) show(opened);
    };
    start().catch(fail);
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  // The list asked for another conversation, or a new one.
  useEffect(() => {
    if (asked === null || answered.get(root) === asked) return;
    let stale = false;
    const open = async (): Promise<void> => {
      const found = asked.id === null ? null : await openConversation(asked.id);
      const next = found ?? (await startConversation(root));
      if (stale) return;
      answered.set(root, asked);
      show(next);
    };
    open().catch(fail);
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  return (
    // The chat lays itself out by its own width, not the window's (packages/t3chat/src/chat/chat.css).
    <div className="chat-body">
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
