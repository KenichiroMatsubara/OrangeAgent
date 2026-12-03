/**
 * What stands between OrangeAgent's socket and the Claude Code session beside
 * it: each task OrangeAgent hands over is put to Claude Code as a channel
 * event, and what Claude Code replies is sent back as that task's answer.
 *
 * It holds no socket and no MCP server of its own, only the two as they are
 * handed to it, so it is the same whether a test or the real program drives it.
 */

import type { LocalAnswer, LocalAsk } from '@mail/domain';

/** The Claude Code session, as far as a task is put to it. */
export interface Session {
  /** Delivers one channel event: its body, and the attributes its tag carries. */
  notify: (content: string, meta: Record<string, string>) => Promise<void>;
}

/** OrangeAgent's socket, as far as an answer is sent up it. */
export interface Link {
  send: (data: string) => void;
}

/** What Claude Code is told when the session opens: what the events are and how each is answered. */
export const INSTRUCTIONS = [
  'Tasks from OrangeAgent arrive as <channel source="orangeagent-local" ask_id="...">.',
  'Each one is work a member of the OrangeAgent Account asked for in OrangeAgent\'s chat. OrangeAgent\'s agent wrote the task and waits up to ten minutes for your answer; it reads nothing of this session but that answer.',
  'Do the work on this computer, then call the reply tool exactly once with the task\'s ask_id and what came of it: the result the task asked for, in the language the task is written in.',
  'When you cannot do it, or would have to ask something first, call reply with failed set and say why, rather than leaving it unanswered.',
].join(' ');

/** The one tool the session is given: answering a task. */
export const REPLY_TOOL = {
  name: 'reply',
  description: 'Answer one task OrangeAgent handed over. Call it once per task, when the work is done or cannot be done.',
  inputSchema: {
    type: 'object',
    properties: {
      ask_id: { type: 'string', description: 'The ask_id of the channel event the task arrived in.' },
      text: { type: 'string', description: 'What came of the task: its result, or why it could not be done.' },
      failed: { type: 'boolean', description: 'True when the task was not done.' },
    },
    required: ['ask_id', 'text'],
    additionalProperties: false,
  },
} as const;

/** What the reply tool tells Claude Code of one call. */
export interface Replied {
  delivered: boolean;
  note: string;
}

export interface Bridge {
  /** A socket to OrangeAgent opened; tasks waiting on an earlier one were failed there already and are forgotten. */
  attach: (link: Link) => void;
  /** The socket closed. */
  detach: (link: Link) => void;
  /** One message from OrangeAgent; anything but a task is ignored. */
  receive: (data: string) => Promise<void>;
  /** Claude Code's answer to one task. */
  reply: (input: { askId: string; text: string; failed: boolean }) => Replied;
}

const readAsk = (data: string): LocalAsk | null => {
  try {
    const message = JSON.parse(data) as Partial<LocalAsk>;
    return message.type === 'ask' && typeof message.id === 'string' && typeof message.task === 'string' ? message as LocalAsk : null;
  } catch {
    return null;
  }
};

export const createBridge = (session: Session): Bridge => {
  let current: Link | null = null;
  // The tasks handed over on the current socket that Claude Code has not answered yet.
  const open = new Set<string>();

  const answer = (message: LocalAnswer): void => {
    current?.send(JSON.stringify(message));
  };

  return {
    attach: (link) => {
      open.clear();
      current = link;
    },
    detach: (link) => {
      if (current !== link) return;
      open.clear();
      current = null;
    },
    receive: async (data) => {
      const ask = readAsk(data);
      if (!ask) return;
      open.add(ask.id);
      try {
        await session.notify(ask.task, { ask_id: ask.id });
      } catch (error) {
        open.delete(ask.id);
        answer({ type: 'answer', id: ask.id, error: `The task could not be put to Claude Code: ${error instanceof Error ? error.message : String(error)}` });
      }
    },
    reply: ({ askId, text, failed }) => {
      if (!open.has(askId)) {
        return { delivered: false, note: 'No task with this ask_id is waiting: it was answered already, or the connection to OrangeAgent dropped and OrangeAgent gave it up. Nothing was sent.' };
      }
      open.delete(askId);
      answer(failed ? { type: 'answer', id: askId, error: text } : { type: 'answer', id: askId, text });
      return { delivered: true, note: 'Sent to OrangeAgent.' };
    },
  };
};
