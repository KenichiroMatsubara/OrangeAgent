/**
 * A conversation with the agent in the chat's own terms: an answer is a Run, and in it an ordered
 * list of items, each with a status of its own (the person's message, the agent's thinking, its
 * words, one item per tool call with what it was asked and answered, a question to the person
 * before a call, and how it ended). OrangeAgent's Worker builds the same shapes for its own
 * engine (`apps/worker/src/timeline.ts`); these are the agent's.
 *
 * Every function here only builds values: the caller turns each change into an event and keeps it.
 */
import { ids, runtimeModeOf, utc, type ChatAttachment, type ChatMode, type DomainEvent, type Projection, type Run, type RunUsage, type RuntimeRequest, type Thread, type TurnItem } from '@mail/t3chat/wire';

type Item<T extends TurnItem['type']> = Extract<TurnItem, { readonly type: T }>;
type AssistantItem = Item<'assistant_message'>;
type ReasoningItem = Item<'reasoning'>;
type ToolItem = Item<'dynamic_tool'>;
export type SubagentItem = Item<'subagent'>;
type UserItem = Item<'user_message'>;
type EventOf<T extends DomainEvent['type']> = Extract<DomainEvent, { readonly type: T }>;

/** The provider every record names. */
const PROVIDER = 'claude-code';
const EFFORT_OPTION = 'effort';
/** How much of a call's arguments or answer an item keeps for the screen. */
const SHOWN_CHARACTERS = 16_000;
const FAILURE_CHARACTERS = 4_096;

export const UNTITLED = '新しい会話';
const UNFINISHED = '回答が終わる前にこのツールは終わりませんでした。';
const DECLINED = '拒否したので実行しませんでした。';
const STOPPING = '停止を依頼しました。';
const STOPPED = '回答を停止しました。';

export interface ThreadFacts {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly mode: ChatMode;
}

export const threadOf = (facts: ThreadFacts): Thread => ({
  id: ids.thread(facts.id),
  projectId: ids.project(PROVIDER),
  title: facts.title.trim() || UNTITLED,
  providerInstanceId: ids.provider(PROVIDER),
  modelSelection: { instanceId: ids.provider(PROVIDER), model: PROVIDER },
  runtimeMode: runtimeModeOf(facts.mode),
  interactionMode: 'default',
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: ids.thread(facts.id), parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: 'user',
  creationSource: 'web',
  createdAt: utc(facts.createdAt),
  updatedAt: utc(facts.updatedAt),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

export const emptyProjection = (thread: Thread): Projection => ({
  thread,
  runs: [],
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: thread.updatedAt,
});

const envelope = (threadId: string, at: number): Pick<DomainEvent, 'id' | 'threadId' | 'occurredAt'> => ({ id: ids.event(crypto.randomUUID()), threadId: ids.thread(threadId), occurredAt: utc(at) });

export const itemEvent = (item: TurnItem, at: number): EventOf<'turn-item.updated'> => ({ ...envelope(item.threadId, at), type: 'turn-item.updated', payload: item });
export const runEvent = (type: 'run.created' | 'run.updated', run: Run, at: number): EventOf<'run.created' | 'run.updated'> => ({ ...envelope(run.threadId, at), type, payload: run });
export const requestEvent = (threadId: string, request: RuntimeRequest, at: number): EventOf<'runtime-request.updated'> => ({ ...envelope(threadId, at), type: 'runtime-request.updated', payload: request });
export const threadEvent = (thread: Thread, at: number): DomainEvent => {
  const event: DomainEvent = { ...envelope(thread.id, at), type: 'thread.metadata-updated', payload: thread };
  return event;
};

/** One answer being written: its open items and its tool calls, by the id the agent gave each call. */
export interface Turn {
  readonly threadId: string;
  readonly runId: string;
  readonly userMessageId: string;
  readonly runOrdinal: number;
  /** The model answering, as chosen; the agent's own name for it once the agent says it. */
  model: string;
  readonly effort: string | null;
  readonly startedAt: number;
  /** The ordinal the next item takes, counted across the conversation so items keep their order. */
  ordinal: number;
  text: AssistantItem | null;
  reasoning: ReasoningItem | null;
  interrupt: Item<'run_interrupt_request'> | null;
  readonly tools: Map<string, ToolItem>;
  readonly items: Map<string, TurnItem>;
  /** The calls the person declined, which end as cancelled rather than failed. */
  readonly declined: Set<string>;
  usage: RunUsage | null;
}

/** One item as it changed. A change of streamed words may be dropped for a later one of the same item. */
export interface Change {
  readonly item: TurnItem;
  readonly streaming: boolean;
}

const runOf = (turn: Turn, status: Run['status'], completedAt: number | null): Run => ({
  id: ids.run(turn.runId),
  threadId: ids.thread(turn.threadId),
  ordinal: turn.runOrdinal,
  providerInstanceId: ids.provider(PROVIDER),
  modelSelection: { instanceId: ids.provider(PROVIDER), model: turn.model || PROVIDER, ...(turn.effort ? { options: [{ id: EFFORT_OPTION, value: turn.effort }] } : {}) },
  providerThreadId: null,
  userMessageId: ids.message(turn.userMessageId),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: utc(turn.startedAt),
  startedAt: utc(turn.startedAt),
  completedAt: completedAt === null ? null : utc(completedAt),
  checkpointId: null,
  contextHandoffId: null,
  ...(turn.usage ? { usage: turn.usage } : {}),
});

const base = (turn: Turn, id: string, at: number, status: TurnItem['status']) => {
  const ordinal = turn.ordinal;
  turn.ordinal += 1;
  return {
    id: ids.item(id),
    threadId: ids.thread(turn.threadId),
    runId: ids.run(turn.runId),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status,
    title: null,
    startedAt: utc(at),
    completedAt: status === 'running' ? null : utc(at),
    updatedAt: utc(at),
  };
};

const changed = <T extends TurnItem>(turn: Turn, item: T, streaming: boolean): Change => {
  turn.items.set(item.id, item);
  return { item, streaming };
};

const nextOrdinal = (projection: Projection): number => projection.turnItems.reduce((highest, item) => Math.max(highest, item.ordinal + 1), 0);
const nextRunOrdinal = (projection: Projection): number => projection.runs.reduce((highest, run) => Math.max(highest, run.ordinal + 1), 1);

/** The id of the item that shows the message an answer began with. */
export const userItemId = (runId: string): string => `${runId}:user`;

interface UserInput {
  readonly turn: Turn;
  readonly id: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly intent: UserItem['inputIntent'];
  readonly status: TurnItem['status'];
  readonly at: number;
  /** Who wrote it: the person, or the app for an answer the agent began by itself. */
  readonly by?: UserItem['createdBy'];
}

const userItem = ({ turn, id, text, attachments, intent, status, at, by }: UserInput): UserItem => ({
  ...base(turn, id, at, status),
  completedAt: status === 'pending' ? null : utc(at),
  type: 'user_message',
  messageId: ids.message(id),
  text,
  attachments: [...attachments],
  inputIntent: intent,
  createdBy: by ?? 'user',
  creationSource: by === 'system' ? 'provider' : 'web',
});

interface StartInput {
  readonly projection: Projection;
  readonly runId: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly model: string;
  readonly effort: string | null;
  readonly at: number;
  /** The item of a message handed to the answer before, which the agent only reads now: it moves to begin this answer. */
  readonly itemId?: string;
  /** Left out, the person's. `system` for an answer the agent began by itself, which `text` says in the app's words. */
  readonly by?: UserItem['createdBy'];
}

/** Starts one answer: the person's message as a finished item, and its Run as running. */
export const startTurn = ({ projection, runId, text, attachments, model, effort, at, itemId, by }: StartInput): { readonly turn: Turn; readonly run: Run; readonly user: TurnItem } => {
  const turn: Turn = {
    threadId: projection.thread.id,
    runId,
    userMessageId: itemId ?? userItemId(runId),
    runOrdinal: nextRunOrdinal(projection),
    model,
    effort,
    startedAt: at,
    ordinal: nextOrdinal(projection),
    text: null,
    reasoning: null,
    interrupt: null,
    tools: new Map(),
    items: new Map(),
    declined: new Set(),
    usage: null,
  };
  const user = userItem({ turn, id: itemId ?? userItemId(runId), text, attachments, intent: 'turn_start', status: 'completed', at, ...(by === undefined ? {} : { by }) });
  turn.items.set(user.id, user);
  return { turn, run: runOf(turn, 'running', null), user };
};

/** A message handed to the answer while it is written: shown where it was sent, waiting to be read. */
export const steerItem = (turn: Turn, id: string, text: string, attachments: ReadonlyArray<ChatAttachment>, at: number): Change[] =>
  [changed(turn, userItem({ turn, id, text, attachments, intent: 'steer', status: 'pending', at }), false)];

const closeText = (turn: Turn, at: number, status: TurnItem['status'] = 'completed'): Change[] => {
  const open = turn.text;
  if (!open) return [];
  turn.text = null;
  return [changed(turn, { ...open, status, streaming: false, completedAt: utc(at), updatedAt: utc(at) }, false)];
};

const closeReasoning = (turn: Turn, at: number, status: TurnItem['status'] = 'completed'): Change[] => {
  const open = turn.reasoning;
  if (!open) return [];
  turn.reasoning = null;
  return [changed(turn, { ...open, status, streaming: false, completedAt: utc(at), updatedAt: utc(at) }, false)];
};

/** The agent read a message handed to it: it shows as read, and what the agent writes next follows it. */
export const readSteer = (turn: Turn, id: string, at: number): Change[] => {
  const item = turn.items.get(ids.item(id));
  if (item?.type !== 'user_message' || item.status !== 'pending') return [];
  return [...closeReasoning(turn, at), ...closeText(turn, at), changed(turn, { ...item, status: 'completed', completedAt: utc(at), updatedAt: utc(at) }, false)];
};

export const addText = (turn: Turn, words: string, at: number): Change[] => {
  const closed = closeReasoning(turn, at);
  const id = `${turn.runId}:text:${turn.ordinal}`;
  const open: AssistantItem = turn.text ?? { ...base(turn, id, at, 'running'), type: 'assistant_message', messageId: ids.message(id), text: '', streaming: true };
  const item: AssistantItem = { ...open, text: `${open.text}${words}`, updatedAt: utc(at) };
  turn.text = item;
  return [...closed, changed(turn, item, true)];
};

export const addReasoning = (turn: Turn, words: string, at: number): Change[] => {
  const closed = closeText(turn, at);
  const open: ReasoningItem = turn.reasoning ?? { ...base(turn, `${turn.runId}:reasoning:${turn.ordinal}`, at, 'running'), type: 'reasoning', text: '', streaming: true };
  const item: ReasoningItem = { ...open, text: `${open.text}${words}`, updatedAt: utc(at) };
  turn.reasoning = item;
  return [...closed, changed(turn, item, true)];
};

/** A value as the screen keeps it, cut when it is long. */
const shown = (value: unknown): unknown => {
  if (value === undefined) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? 'null';
  if (text.length <= SHOWN_CHARACTERS) return value;
  return `${text.slice(0, SHOWN_CHARACTERS)}…（残り ${text.length - SHOWN_CHARACTERS} 文字は画面に表示しません）`;
};

interface Call {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  /** The call in words, as the product names it. */
  readonly title: string;
}

export const startTool = (turn: Turn, call: Call, at: number): Change[] => {
  if (turn.tools.has(call.id)) return [];
  const closed = [...closeReasoning(turn, at), ...closeText(turn, at)];
  const item: ToolItem = { ...base(turn, `${turn.runId}:tool:${call.id}`, at, 'running'), title: call.title, type: 'dynamic_tool', toolName: call.name, input: shown(call.input) };
  turn.tools.set(call.id, item);
  return [...closed, changed(turn, item, false)];
};

export const endTool = (turn: Turn, callId: string, output: unknown, failed: boolean, at: number): Change[] => {
  const started = turn.tools.get(callId);
  if (!started) return [];
  const declined = failed && turn.declined.has(callId);
  const status: TurnItem['status'] = declined ? 'cancelled' : failed ? 'failed' : 'completed';
  const item: ToolItem = { ...started, status, output: declined ? DECLINED : shown(output), completedAt: utc(at), updatedAt: utc(at) };
  turn.tools.set(callId, item);
  return [changed(turn, item, false)];
};

/**
 * A call that starts a subagent, shown as the subagent's card rather than as a tool call: what it
 * was asked, how far it is, and what it answered, over a conversation of its own (`childThreadId`)
 * holding every step it took. It is not one of the answer's own calls, so the answer ending does
 * not end it: a subagent sent to the background works on after the answer that started it.
 */
export const startSubagent = (turn: Turn, call: Call & { readonly prompt: string }, childThreadId: string, at: number): { readonly changes: Change[]; readonly item: SubagentItem } => {
  const closed = [...closeReasoning(turn, at), ...closeText(turn, at)];
  const item: SubagentItem = {
    ...base(turn, `${turn.runId}:tool:${call.id}`, at, 'running'),
    title: call.title,
    type: 'subagent',
    subagentId: ids.node(call.id),
    origin: 'provider_native',
    driver: ids.driver(PROVIDER),
    providerInstanceId: ids.provider(PROVIDER),
    childThreadId: ids.thread(childThreadId),
    prompt: call.prompt,
    result: null,
  };
  return { changes: [...closed, { item, streaming: false }], item };
};

/** The subagent's card saying what it is doing now. */
export const progressSubagent = (item: SubagentItem, progress: string, at: number): SubagentItem => ({ ...item, progress, updatedAt: utc(at) });

/** The subagent's card once it ended, with what it answered. */
export const endSubagent = (item: SubagentItem, status: 'completed' | 'failed' | 'interrupted', result: string | null, at: number): SubagentItem =>
  ({ ...item, status, result: result === null ? null : String(shown(result)), completedAt: utc(at), updatedAt: utc(at) });

export const noticeOf = (turn: Turn, message: string, at: number): Change[] =>
  [changed(turn, { ...base(turn, `${turn.runId}:notice:${turn.ordinal}`, at, 'completed'), type: 'system_notice', message, level: 'warning' }, false)];

/** What the agent's requests consumed so far, and how much the conversation now holds. */
export interface Used {
  readonly requests: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly contextTokens: number;
  readonly maxContextTokens: number | null;
  readonly costUsd: number | null;
}

export const recordUsage = (turn: Turn, used: Used): Run => {
  const before = turn.usage;
  turn.usage = {
    ...(used.costUsd === null ? {} : { costUsd: used.costUsd, costBilled: false }),
    requests: used.requests,
    inputTokens: used.inputTokens,
    cachedInputTokens: used.cachedInputTokens,
    cacheWriteTokens: used.cacheWriteTokens,
    outputTokens: used.outputTokens,
    firstInputTokens: before?.firstInputTokens ?? used.inputTokens,
    firstCachedInputTokens: before?.firstCachedInputTokens ?? used.cachedInputTokens,
    contextTokens: used.contextTokens,
    maxContextTokens: used.maxContextTokens ?? before?.maxContextTokens ?? null,
  };
  return runOf(turn, 'running', null);
};

export const requestInterrupt = (turn: Turn, at: number): Change[] => {
  if (turn.interrupt) return [];
  const item: Item<'run_interrupt_request'> = { ...base(turn, `${turn.runId}:interrupt`, at, 'running'), type: 'run_interrupt_request', message: STOPPING };
  turn.interrupt = item;
  return [changed(turn, item, false)];
};

export type TurnEnd = { readonly kind: 'completed' } | { readonly kind: 'interrupted' } | { readonly kind: 'failed'; readonly message: string };

/**
 * Ends an answer: every open item is closed, a call still running fails, a failure is said in an
 * error item, a stop in the interrupt's result, and the Run takes the status the answer ended with.
 */
export const finishTurn = (turn: Turn, outcome: TurnEnd, at: number): { readonly changes: Change[]; readonly run: Run } => {
  const closing: TurnItem['status'] = outcome.kind === 'interrupted' ? 'interrupted' : 'completed';
  const changes: Change[] = [...closeReasoning(turn, at, closing), ...closeText(turn, at, closing)];
  for (const [key, tool] of turn.tools) {
    if (tool.status !== 'running' && tool.status !== 'waiting') continue;
    const item: ToolItem = outcome.kind === 'interrupted' ? { ...tool, status: 'interrupted', completedAt: utc(at), updatedAt: utc(at) } : { ...tool, status: 'failed', output: UNFINISHED, completedAt: utc(at), updatedAt: utc(at) };
    turn.tools.set(key, item);
    changes.push(changed(turn, item, false));
  }
  for (const item of turn.items.values()) {
    // A question left unanswered ends with the answer. A message never read stays as it is: the caller moves it to the answer the agent reads it in.
    if (item.type === 'approval_request' && item.status === 'waiting') changes.push(changed(turn, { ...item, status: 'cancelled', completedAt: utc(at), updatedAt: utc(at) }, false));
  }
  if (outcome.kind === 'failed') {
    const message = outcome.message.trim().slice(0, FAILURE_CHARACTERS) || '答えを書き終える前にエージェントが止まりました。';
    changes.push(changed(turn, { ...base(turn, `${turn.runId}:error`, at, 'failed'), type: 'error', failure: { class: 'provider_error', message, code: null, retryable: null } }, false));
  }
  if (outcome.kind === 'interrupted') {
    if (turn.interrupt) changes.push(changed(turn, { ...turn.interrupt, status: 'completed', completedAt: utc(at), updatedAt: utc(at) }, false));
    changes.push(changed(turn, { ...base(turn, `${turn.runId}:stopped`, at, 'completed'), type: 'run_interrupt_result', message: STOPPED }, false));
  }
  const status: Run['status'] = outcome.kind === 'completed' ? 'completed' : outcome.kind === 'interrupted' ? 'interrupted' : 'failed';
  return { changes, run: runOf(turn, status, at) };
};

const approvalItemId = (runId: string, requestId: string): string => `${runId}:approval:${requestId}`;

type Decision = 'accept' | 'acceptForSession' | 'acceptAlways' | 'decline' | 'cancel';

interface Answered {
  readonly at: number;
  readonly decision: Decision;
  readonly feedback: string | null;
}

const requestOf = (turn: Turn, requestId: string, createdAt: number, answer: Answered | null): RuntimeRequest => ({
  id: ids.request(requestId),
  nodeId: ids.node(turn.runId),
  providerTurnId: null,
  nativeRequestRef: null,
  kind: 'permission',
  status: answer ? 'resolved' : 'pending',
  responseCapability: { type: 'live', providerSessionId: ids.session(PROVIDER), supportsFeedback: true },
  createdAt: utc(createdAt),
  resolvedAt: answer ? utc(answer.at) : null,
  ...(answer ? { decision: answer.decision, ...(answer.feedback ? { feedback: answer.feedback } : {}) } : {}),
});

export interface Held {
  /** The call's id, as the agent named it. */
  readonly callId: string;
  readonly requestId: string;
  /** The call as the person reads it. */
  readonly prompt: string;
  readonly reason: string;
  /** Whether the agent offers to stop asking about calls like this one. */
  readonly always: boolean;
  readonly createdAt: number;
}

/** Holds an answer for the person: the call waits, an item below it asks, and the Run waits. */
export const holdTurn = (turn: Turn, held: Held, at: number): { readonly changes: Change[]; readonly request: RuntimeRequest; readonly run: Run } => {
  const changes: Change[] = [...closeReasoning(turn, at), ...closeText(turn, at)];
  const tool = turn.tools.get(held.callId);
  const waiting: ToolItem | null = tool ? { ...tool, status: 'waiting', updatedAt: utc(at) } : null;
  if (waiting) {
    turn.tools.set(held.callId, waiting);
    changes.push(changed(turn, waiting, false));
  }
  const approval: Item<'approval_request'> = {
    ...base(turn, approvalItemId(turn.runId, held.requestId), at, 'waiting'),
    completedAt: null,
    parentItemId: waiting?.id ?? null,
    type: 'approval_request',
    requestId: ids.request(held.requestId),
    requestKind: 'permission',
    prompt: held.prompt,
    reason: held.reason,
    options: [
      { decision: 'accept', label: '今回だけ許可' },
      ...(held.always ? [{ decision: 'acceptAlways' as const, label: '今後も許可' }] : []),
      { decision: 'decline', label: '拒否' },
    ],
  };
  changes.push(changed(turn, approval, false));
  return { changes, request: requestOf(turn, held.requestId, held.createdAt, null), run: runOf(turn, 'waiting', null) };
};

/** The person answered a held call: the request is resolved, the item asking is done, and the Run runs again. */
export const answerTurn = (turn: Turn, held: Held, decision: Decision, feedback: string | null, at: number): { readonly changes: Change[]; readonly request: RuntimeRequest; readonly run: Run } => {
  const changes: Change[] = [];
  const approval = turn.items.get(ids.item(approvalItemId(turn.runId, held.requestId)));
  if (approval) changes.push(changed(turn, { ...approval, status: 'completed', completedAt: utc(at), updatedAt: utc(at) }, false));
  const refused = decision === 'decline' || decision === 'cancel';
  if (refused) turn.declined.add(held.callId);
  const tool = turn.tools.get(held.callId);
  if (tool && !refused) {
    const running: ToolItem = { ...tool, status: 'running', updatedAt: utc(at) };
    turn.tools.set(held.callId, running);
    changes.push(changed(turn, running, false));
  }
  return { changes, request: requestOf(turn, held.requestId, held.createdAt, { at, decision, feedback }), run: runOf(turn, 'running', null) };
};

const ENDED: ReadonlySet<Run['status']> = new Set(['completed', 'failed', 'interrupted']);
const UNENDED: ReadonlySet<Run['status']> = new Set(['preparing', 'starting', 'running', 'waiting']);

const OPEN_ITEM: ReadonlySet<TurnItem['status']> = new Set(['running', 'waiting', 'pending']);

/** Closes the questions nobody answered: once the answer that asked them has ended, nothing hears the person's word on them. */
export const unanswered = (projection: Projection, at: number): DomainEvent[] =>
  projection.runtimeRequests
    .filter((request) => request.status === 'pending')
    .map((request) => requestEvent(projection.thread.id, { ...request, status: 'cancelled', resolvedAt: utc(at) }, at));

/**
 * What ends the answers a conversation still records as being written, which nothing writes once
 * the app was closed: each open item of theirs, and the Run, end as interrupted. So does a
 * subagent left working under an answer that had ended, and a question still waiting is closed.
 */
export const abandoned = (projection: Projection, at: number): DomainEvent[] =>
  projection.runs.filter((run) => UNENDED.has(run.status)).flatMap((run): DomainEvent[] => [
    ...projection.turnItems
      .filter((item) => item.runId === run.id && OPEN_ITEM.has(item.status))
      .map((item) => itemEvent({ ...item, status: item.type === 'user_message' ? 'completed' : 'interrupted', completedAt: utc(at), updatedAt: utc(at) } as TurnItem, at)),
    runEvent('run.updated', { ...run, status: 'interrupted', completedAt: utc(at) }, at),
  ]).concat(projection.turnItems
    // A subagent outlives the answer that started it, so one may be left working under an answer that ended.
    .filter((item) => item.type === 'subagent' && OPEN_ITEM.has(item.status) && !projection.runs.some((run) => run.id === item.runId && UNENDED.has(run.status)))
    .map((item) => itemEvent({ ...item, status: 'interrupted', completedAt: utc(at), updatedAt: utc(at) } as TurnItem, at)))
    .concat(unanswered(projection, at));

/**
 * Rewinding to an earlier message: the answer it began and every answer after it are rolled
 * back, which hides their items and loses nothing. Null when the message began no answer that ended.
 */
export const rewindTo = (projection: Projection, messageId: string, at: number): { readonly run: Run; readonly rolledBack: Run[] } | null => {
  const item = projection.turnItems.find((candidate) => candidate.type === 'user_message' && (candidate.messageId === messageId || candidate.id === messageId));
  if (item?.type !== 'user_message' || item.runId === null || item.inputIntent !== 'turn_start') return null;
  const run = projection.runs.find((candidate) => candidate.id === item.runId);
  if (!run || !ENDED.has(run.status)) return null;
  const rolledBack = projection.runs
    .filter((candidate) => ENDED.has(candidate.status) && candidate.ordinal >= run.ordinal)
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .map((candidate): Run => ({ ...candidate, status: 'rolled_back', completedAt: candidate.completedAt ?? utc(at) }));
  return { run, rolledBack };
};

/** The events of a new conversation holding this one up to and including the answer `runId` ended with; null when it names none that ended. */
export const forkOf = (projection: Projection, runId: string, threadId: string, at: number): DomainEvent[] | null => {
  const target = projection.runs.find((run) => run.id === runId);
  if (!target || !ENDED.has(target.status)) return null;
  const thread = ids.thread(threadId);
  const events: DomainEvent[] = [];
  for (const run of projection.runs.filter((candidate) => ENDED.has(candidate.status) && candidate.ordinal <= target.ordinal).toSorted((left, right) => left.ordinal - right.ordinal)) {
    const items = projection.turnItems.filter((item) => item.runId === run.id).toSorted((left, right) => left.ordinal - right.ordinal);
    events.push(...items.map((item) => itemEvent({ ...item, threadId: thread }, at)));
    events.push(...projection.runtimeRequests.filter((request) => request.nodeId === ids.node(run.id)).map((request) => requestEvent(threadId, request, at)));
    events.push(runEvent('run.created', { ...run, threadId: thread }, at));
  }
  return events;
};
