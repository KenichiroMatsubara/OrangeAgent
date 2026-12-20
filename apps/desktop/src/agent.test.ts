/**
 * A conversation read from the lines Claude Code 2.1 writes, in the order it wrote them for one
 * answer that sent a command to the background, started a subagent, and ran a command in the
 * foreground; and for the answer it began by itself when the command in the background ended.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeFrame, type Projection } from '@mail/t3chat/wire';

type Line = Readonly<Record<string, unknown>>;
type Agent = typeof import('./agent');
type Activities = typeof import('./activity');

/** The core, played: it keeps what the app stores, starts no process, and hands over the handler of each event the app listens for. */
const core = () => {
  const stored = new Map<string, string>();
  const callbacks = new Map<number, (event: { payload: unknown }) => void>();
  const listeners = new Map<string, number>();
  const sent: Line[] = [];
  const answer = (command: string, args: Readonly<Record<string, unknown>>): unknown => {
    if (command === 'store.read') return stored.get(String(args['name'])) ?? null;
    if (command === 'store.write') return stored.set(String(args['name']), String(args['text']));
    if (command === 'agent.start') return { id: 1 };
    if (command === 'agent.send') return sent.push(JSON.parse(String(args['line'])) as Line) > 0;
    return null;
  };
  const internals = {
    transformCallback: (callback: (event: { payload: unknown }) => void): number => {
      callbacks.set(callbacks.size + 1, callback);
      return callbacks.size;
    },
    unregisterCallback: (): void => undefined,
    invoke: async (name: string, args: { command?: string; args?: Readonly<Record<string, unknown>>; event?: string; handler?: number }): Promise<unknown> => {
      if (name === 'plugin:event|listen') return listeners.set(String(args.event), Number(args.handler)).size;
      return answer(String(args.command), args.args ?? {});
    },
  };
  const emit = (line: Line): void => callbacks.get(listeners.get('agent:line') ?? 0)?.({ payload: { id: 1, line: JSON.stringify(line) } });
  return { internals, emit, sent, stored };
};

const assistant = (block: Line, parent: string | null = null): Line => ({ type: 'assistant', uuid: crypto.randomUUID(), parent_tool_use_id: parent, message: { id: `msg-${crypto.randomUUID()}`, content: [block] } });
const result = (id: string, content: string, parent: string | null = null): Line => ({ type: 'user', uuid: crypto.randomUUID(), parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const system = (subtype: string, rest: Line): Line => ({ type: 'system', subtype, ...rest });

const BACKGROUND = { task_id: 'b1', task_type: 'local_bash', description: 'Sleep 25 seconds, then echo done-bg' };
const SUBAGENT = { task_id: 'a1', task_type: 'local_agent', description: 'Run ls and read a.txt' };

describe('a conversation read from the agent\'s lines', () => {
  const played = core();
  let agent: Agent;
  let activity: Activities;

  beforeAll(async () => {
    Object.assign(globalThis, { window: Object.assign(globalThis, { __TAURI_INTERNALS__: played.internals, location: { search: '' } }) });
    agent = await import('./agent');
    activity = await import('./activity');
    await (await import('./threads')).loadThreads();
  });

  // A conversation sets timers (to save, to end an idle agent); none is left to fire once the window is gone.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.clearAllTimers();
  });

  afterAll(() => {
    // The tests after this one in the same worker run without a window, as they did before it.
    for (const name of ['window', '__TAURI_INTERNALS__', 'location']) Reflect.deleteProperty(globalThis, name);
  });

  /** A conversation as a screen that opens it now reads it. */
  const read = async (conversation: Awaited<ReturnType<Agent['startConversation']>>, threadId: string): Promise<Projection> => new Promise((resolve) => {
    const stop = conversation.transport.subscribe(threadId, -1, (frame) => {
      const item = decodeFrame(frame);
      if (item.kind !== 'snapshot') return;
      queueMicrotask(() => stop());
      resolve(item.projection);
    });
  });

  it('shows a subagent as a card over a conversation of its own, and marks what runs until the agent says it ended', async () => {
    const { threads } = await import('./threads');
    const conversation = await agent.startConversation('/project');
    const doing = () => activity.activities.get()[conversation.id] ?? activity.IDLE;
    await conversation.transport.send('3つのことをして');
    expect(doing()).toMatchObject({ answering: true, asking: false, subagents: [], programs: [] });

    // A command sent to the background: the call is answered at once, and the task goes on.
    played.emit(assistant({ type: 'tool_use', id: 'call-bash', name: 'Bash', input: { command: 'sleep 25; echo done-bg', description: 'Sleep 25 seconds, then echo done-bg', run_in_background: true } }));
    expect(doing().programs).toEqual(['Sleep 25 seconds, then echo done-bg']);
    played.emit(system('background_tasks_changed', { tasks: [BACKGROUND] }));
    played.emit(system('task_started', { ...BACKGROUND, tool_use_id: 'call-bash', is_backgrounded: true }));
    played.emit(result('call-bash', 'Command running in background with ID: b1.'));
    expect(doing().programs).toEqual(['Sleep 25 seconds, then echo done-bg']);

    // A subagent, sent to the background too: the call's answer says only that it started.
    played.emit(assistant({ type: 'tool_use', id: 'call-agent', name: 'Agent', input: { description: 'Run ls and read a.txt', subagent_type: 'general-purpose', prompt: 'Run `ls`, then read a.txt, and report what it says.' } }));
    played.emit(system('background_tasks_changed', { tasks: [BACKGROUND, SUBAGENT] }));
    played.emit(system('task_started', { ...SUBAGENT, tool_use_id: 'call-agent', is_backgrounded: true }));
    played.emit(result('call-agent', 'Async agent launched successfully.'));
    expect(doing()).toMatchObject({ answering: true, subagents: ['Run ls and read a.txt'], programs: ['Sleep 25 seconds, then echo done-bg'] });

    // A command in the foreground runs beside the subagent's own steps.
    played.emit(assistant({ type: 'tool_use', id: 'call-fg', name: 'Bash', input: { command: 'sleep 3; echo fg', description: 'Sleep 3 seconds, then echo fg' } }));
    expect(doing().programs).toEqual(['Sleep 3 seconds, then echo fg', 'Sleep 25 seconds, then echo done-bg']);
    played.emit(assistant({ type: 'tool_use', id: 'sub-ls', name: 'Bash', input: { command: 'ls' } }, 'call-agent'));
    played.emit(system('task_progress', { ...SUBAGENT, tool_use_id: 'call-agent', description: 'Running ls', last_tool_name: 'Bash' }));
    played.emit(result('sub-ls', 'a.txt', 'call-agent'));
    played.emit(assistant({ type: 'tool_use', id: 'sub-read', name: 'Read', input: { file_path: '/project/a.txt' } }, 'call-agent'));
    played.emit(result('sub-read', 'hello', 'call-agent'));

    const working = await read(conversation, conversation.id);
    const card = working.turnItems.find((item) => item.type === 'subagent');
    expect(card).toMatchObject({ status: 'running', title: 'Run ls and read a.txt', prompt: 'Run `ls`, then read a.txt, and report what it says.', progress: 'Running ls', result: null });
    // The call that started it is its card, not a tool call beside it.
    expect(working.turnItems.filter((item) => item.type === 'dynamic_tool').map((item) => item.toolName)).toEqual(['Bash', 'Bash']);

    played.emit(assistant({ type: 'text', text: 'a.txt は hello です。' }, 'call-agent'));
    played.emit(system('task_notification', { ...SUBAGENT, tool_use_id: 'call-agent', status: 'completed', summary: 'a.txt は hello です。' }));
    played.emit(system('background_tasks_changed', { tasks: [BACKGROUND] }));
    expect(doing().subagents).toEqual([]);

    const childId = card?.type === 'subagent' ? String(card.childThreadId) : '';
    const child = await read(conversation, childId);
    expect(child.runs.map((run) => run.status)).toEqual(['completed']);
    expect(child.turnItems.map((item) => [item.type, item.status])).toEqual([['user_message', 'completed'], ['dynamic_tool', 'completed'], ['dynamic_tool', 'completed'], ['assistant_message', 'completed']]);
    expect(child.turnItems[3]).toMatchObject({ text: 'a.txt は hello です。' });

    played.emit(result('call-fg', 'fg'));
    played.emit(assistant({ type: 'text', text: 'ok' }));
    const order = threads.get();
    played.emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.01 });

    // The answer ended, and the command in the background runs on.
    expect(doing()).toEqual({ answering: false, asking: false, subagents: [], programs: ['Sleep 25 seconds, then echo done-bg'], ended: 'completed' });
    const answered = await read(conversation, conversation.id);
    expect(answered.runs.map((run) => run.status)).toEqual(['completed']);
    expect(answered.turnItems.find((item) => item.type === 'subagent')).toMatchObject({ status: 'completed', result: 'a.txt は hello です。' });
    // What the agent did since the message moved nothing in the list.
    expect(threads.get()).toBe(order);

    // The command ends, and the agent writes of it with no message to answer.
    played.emit(system('task_notification', { ...BACKGROUND, tool_use_id: 'call-bash', status: 'completed', summary: 'Background command completed (exit code 0)' }));
    played.emit(system('background_tasks_changed', { tasks: [] }));
    expect(doing()).toEqual({ answering: false, asking: false, subagents: [], programs: [], ended: 'completed' });
    played.emit(assistant({ type: 'text', text: '裏のコマンドも終わりました。' }));
    expect(doing().answering).toBe(true);
    played.emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.02 });

    const resumed = await read(conversation, conversation.id);
    expect(resumed.runs.map((run) => run.status)).toEqual(['completed', 'completed']);
    const began = resumed.turnItems.filter((item) => item.type === 'user_message');
    expect(began.map((item) => item.createdBy)).toEqual(['user', 'system']);
    expect(resumed.turnItems.at(-1)).toMatchObject({ type: 'assistant_message', text: '裏のコマンドも終わりました。' });

    // Writing to the conversation is looking at it.
    await conversation.transport.send('ありがとう');
    expect(doing()).toMatchObject({ answering: true, ended: null });
    await conversation.rest();

    // Opened again, as after the app was closed, the subagent's own conversation is still there to read.
    await agent.closeConversation(conversation.id);
    const reopened = await agent.openConversation(conversation.id);
    if (reopened === null) throw new Error('the conversation was not kept');
    expect((await read(reopened, childId)).turnItems.map((item) => item.type)).toEqual(['user_message', 'dynamic_tool', 'dynamic_tool', 'assistant_message']);
  });

  it('marks a conversation that waits for the person, and one whose agent ended in the middle of a subagent\'s work', async () => {
    const conversation = await agent.startConversation('/project');
    const doing = () => activity.activities.get()[conversation.id] ?? activity.IDLE;
    await conversation.transport.send('ファイルを消して');
    played.emit(assistant({ type: 'tool_use', id: 'call-rm', name: 'Bash', input: { command: 'rm a.txt', description: 'Remove a.txt' } }));
    played.emit({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'call-rm', input: { command: 'rm a.txt' } } });
    // A call that waits has not started: nothing runs, and the agent is not writing.
    expect(doing()).toMatchObject({ asking: true, answering: false, programs: [] });

    await conversation.transport.respond('ask-1', 'accept');
    expect(doing()).toMatchObject({ asking: false, answering: true, programs: ['Remove a.txt'] });
    played.emit(result('call-rm', ''));
    played.emit(assistant({ type: 'tool_use', id: 'call-agent-2', name: 'Agent', input: { description: '後片付けを確かめる', prompt: '確かめて' } }));
    expect(doing().subagents).toEqual(['後片付けを確かめる']);

    await conversation.rest();
    expect(doing()).toMatchObject({ subagents: [], programs: [] });
    const left = await read(conversation, conversation.id);
    expect(left.turnItems.find((item) => item.type === 'subagent')).toMatchObject({ status: 'interrupted' });
  });
});
