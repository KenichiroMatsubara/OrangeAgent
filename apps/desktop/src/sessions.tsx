/**
 * The project's conversations with the agent, the one the person last wrote to first: the list
 * the window is worked from. Choosing one shows it in the middle; a new one starts from the
 * button at the top. Each row marks what its agent is doing now (`activity.ts`): waiting for the
 * person, writing, running subagents, running programs, and an answer that ended since the
 * person last chose the conversation or wrote to it. The conversation shown is marked as the
 * others are. The order follows the person's messages alone, so agents at work do not move rows.
 */
import { BotIcon, CircleAlertIcon, CircleCheckIcon, LoaderCircleIcon, MessageCircleQuestionIcon, MessageSquarePlusIcon, SquareTerminalIcon, Trash2Icon } from 'lucide-react';
import { type ReactElement, useMemo } from 'react';

import { activities, IDLE, markSeen, marksOf, type Mark } from './activity';
import { closeConversation } from './agent';
import { ago } from './git';
import { fail } from './notice';
import { askConfirm } from './overlay';
import { useProject } from './project';
import { useStore } from './store';
import { removeThread, shown, threads, wantThread } from './threads';
import { Empty, IconButton } from './ui';

const ICONS: Readonly<Record<Mark['kind'], (size: number) => ReactElement>> = {
  asking: (size) => <MessageCircleQuestionIcon size={size} />,
  answering: (size) => <LoaderCircleIcon size={size} className="spin" />,
  subagents: (size) => <BotIcon size={size} />,
  programs: (size) => <SquareTerminalIcon size={size} />,
  completed: (size) => <CircleCheckIcon size={size} />,
  failed: (size) => <CircleAlertIcon size={size} />,
};

/** Marks of what agents are doing, each said in words to a pointer resting on it and to a screen reader. */
export const MarkList = ({ marks }: { readonly marks: ReadonlyArray<Mark> }): ReactElement | null => {
  if (marks.length === 0) return null;
  return (
    <span className="session-marks">
      {marks.map((mark) => (
        <span key={mark.kind} className="session-mark" data-kind={mark.kind} role="img" title={mark.words} aria-label={mark.words}>
          {ICONS[mark.kind](13)}
          {mark.count === null ? null : <span aria-hidden="true">{mark.count}</span>}
        </span>
      ))}
    </span>
  );
};

/** The marks of one conversation. */
const Marks = ({ id }: { readonly id: string }): ReactElement | null => {
  const activity = useStore(activities, (all) => all[id] ?? IDLE);
  return <MarkList marks={useMemo(() => marksOf(activity), [activity])} />;
};

export const Sessions = ({ root }: { readonly root: string }): ReactElement => {
  const all = useStore(threads, (state) => state);
  const current = useProject(shown, (state) => state);
  const mine = useMemo(() => (all ?? []).filter((thread) => thread.root === root), [all, root]);
  const remove = async (id: string, title: string): Promise<void> => {
    const sure = await askConfirm({ title: `「${title}」を削除しますか？`, body: '会話の記録を削除します。エージェントが変えたファイルはそのままです。', action: '削除する', danger: true });
    if (!sure) return;
    await closeConversation(id);
    await removeThread(id);
    if (current === id) wantThread(null);
  };
  // Choosing a conversation is looking at it: the mark of its ended answer goes.
  const choose = (id: string): void => {
    markSeen(id);
    wantThread(id);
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
          <div key={thread.id} className="row session" role="option" aria-selected={thread.id === current} tabIndex={0} title={thread.title} onClick={() => choose(thread.id)} onKeyDown={(event) => { if (event.key === 'Enter') choose(thread.id); }}>
            <span className="row-name row-fill">{thread.title}</span>
            <Marks id={thread.id} />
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
