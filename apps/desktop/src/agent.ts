/**
 * A conversation with the coding agent. The agent is Claude Code run without a screen of its
 * own; the core starts its process and passes its lines through (`core/src/agent.rs`). This
 * module is the rest: it reads each line into the chat's own record of the conversation, numbers
 * every change, and serves that to the chat as its transport, and it writes what the person
 * does (a message, an answer to a question, a stop) back to the agent as lines.
 *
 * What the agent's lines hold, as Claude Code writes them with `--output-format stream-json`:
 * `stream_event` carries words as they are written; `assistant` carries each finished part of a
 * message, a tool call among them; `user` carries a tool's result, or a message of the person's
 * written back when the agent reads it; `control_request` asks before a call it has no leave
 * for; `result` ends the answer.
 */
import type { ChatCapabilities, ChatCommand, ChatDecision, ChatSendOptions, ChatTransport } from '@mail/t3chat';
import { encodeFrame, foldEvent, plainText, runtimeModeOf, toldText, utc, type ChatAttachment, type ChatMode, type DomainEvent, type Projection, type TurnItem } from '@mail/t3chat/wire';
import { ids } from '@mail/t3chat/wire';

import { askCommands, commandsIn } from './commands';
import { call, listen, reason } from './host';
import { fail } from './notice';
import { pulse } from './pulse';
import { keep, kept } from './store';
import { formerMode, loadThread, saveThread, type ThreadMeta } from './threads';
import {
  abandoned, addReasoning, addText, answerTurn, emptyProjection, endTool, finishTurn, forkOf, holdTurn, itemEvent, readSteer, recordUsage, requestEvent, requestInterrupt, rewindTo,
  runEvent, startTool, startTurn, steerItem, threadEvent, threadOf, UNTITLED, type Change, type Held, type Turn, type TurnEnd,
} from './timeline';
import { callPrompt, EFFORT_CHOICES, MODEL_CHOICES, words } from './words';

/** Claude Code's permission mode for each of the chat's approval modes. */
const CLI_MODES: Readonly<Record<ChatMode, string>> = { read_only: 'plan', ask: 'manual', edits: 'acceptEdits', auto: 'auto', unrestricted: 'bypassPermissions' };
// `dontAsk`, which refuses what it would have asked about, cannot be chosen here; told of it, the chat shows the mode that asks.
const CHAT_MODES: Readonly<Record<string, ChatMode>> = { plan: 'read_only', manual: 'ask', default: 'ask', dontAsk: 'ask', acceptEdits: 'edits', auto: 'auto', bypassPermissions: 'unrestricted' };

/** How long the agent's process is kept after an answer; it is started again, in the same session, by the next message. */
const IDLE = 10 * 60 * 1000;
/** How often words being written are shown. */
const STREAM = 40;
/** The largest text file handed to the agent inside a message. */
const TEXT_LIMIT = 300 * 1024;

const ASKED = 'このモードでは、実行する前に確認します。';
const NO_QUESTIONS = 'この画面では選択式の質問に答えられません。質問は文章で書いてください。';

type Json = Readonly<Record<string, unknown>>;

const record = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const string = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** The words of a message's or a result's content: the text itself, or its text parts joined. */
const wordsOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  return list(content).map((part) => string(record(part)['text']) ?? '').filter(Boolean).join('\n');
};

interface Running {
  readonly id: number;
  readonly model: string;
  readonly effort: string | null;
  /** What the process had cost when its last answer ended; the agent counts a process's cost from its start. */
  cost: number;
}

interface Hold {
  readonly held: Held;
  readonly input: unknown;
  readonly suggestions: ReadonlyArray<unknown>;
}

interface Steer {
  readonly id: string;
  readonly text: string;
  /** The message as the agent was told it, which is how it writes it back. */
  readonly told: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

interface Tokens {
  readonly input: number;
  readonly cached: number;
  readonly written: number;
  readonly output: number;
}

export interface Conversation {
  readonly id: string;
  readonly transport: ChatTransport;
  /** Whether an answer is being written or waits for the person. */
  readonly busy: () => boolean;
  /** Ends the agent's process; the conversation is kept and goes on when next written to. */
  readonly rest: () => Promise<void>;
}

type AgentEvent = { readonly kind: 'line'; readonly line: string } | { readonly kind: 'exit'; readonly code: number | null; readonly stderr: string };

const byProcess = new Map<number, (event: AgentEvent) => void>();
const early = new Map<number, AgentEvent[]>();
let listening = false;

const route = (id: number, event: AgentEvent): void => {
  const handler = byProcess.get(id);
  if (!handler) {
    early.set(id, [...(early.get(id) ?? []), event]);
    return;
  }
  try {
    handler(event);
  } catch (error) {
    // A line that could not be read is said, and the lines after it are still read.
    console.error(error);
    fail(error);
  }
};

const startListening = (): void => {
  if (listening) return;
  listening = true;
  listen<{ id: number; line: string }>('agent:line', ({ id, line }) => route(id, { kind: 'line', line }));
  listen<{ id: number; code: number | null; stderr: string }>('agent:exit', ({ id, code, stderr }) => route(id, { kind: 'exit', code, stderr }));
};

const base64 = async (file: File): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
};

const MODEL_KEY = 'desk:agent:model';
/** The mode a new conversation starts in. Kept under another name before the agent's own `auto` could be chosen (`formerMode`). */
const MODE_KEY = 'desk:agent:mode2';
const FORMER_MODE_KEY = 'desk:agent:mode';
const EFFORT_KEY = 'desk:agent:effort';

/** How long an agent started only to list its commands is waited for. */
const LISTING = 30 * 1000;
const commandsKey = (root: string): string => `desk:agent:commands:${root}`;
/** The commands each project's agent listed since the app was opened. */
const listed = new Map<string, Promise<ReadonlyArray<ChatCommand>>>();

/** Keeps what a project's agent listed, for the conversations opened after and for the next time the app is. */
const learnCommands = (root: string, commands: ReadonlyArray<ChatCommand>): void => {
  listed.set(root, Promise.resolve(commands));
  keep(commandsKey(root), commands);
};

/**
 * Starts an agent in the project only to ask what commands it takes, and ends it. It is sent no
 * message, so no model answers and nothing of a conversation is kept.
 */
const listCommands = async (root: string): Promise<ReadonlyArray<ChatCommand>> => {
  startListening();
  const { id } = await call<{ id: number }>('agent.start', { cwd: root, program: null, mode: CLI_MODES.read_only, model: null, effort: null, resume: null, resume_at: null, fork: false });
  try {
    return await new Promise<ReadonlyArray<ChatCommand>>((resolve, reject) => {
      const late = window.setTimeout(() => reject(new Error('エージェントがコマンドを答えませんでした。')), LISTING);
      byProcess.set(id, (event) => {
        if (event.kind === 'exit') return reject(new Error(event.stderr || 'エージェントが終了しました。'));
        let found: ReadonlyArray<ChatCommand> | null = null;
        try {
          found = commandsIn(record(JSON.parse(event.line)));
        } catch {
          return;
        }
        if (found === null) return;
        window.clearTimeout(late);
        resolve(found);
      });
      for (const event of early.get(id) ?? []) byProcess.get(id)?.(event);
      early.delete(id);
      call<boolean>('agent.send', { id, line: JSON.stringify(askCommands(crypto.randomUUID())) }).catch(reject);
    });
  } finally {
    byProcess.delete(id);
    await call('agent.stop', { id }).catch(() => undefined);
  }
};

/**
 * The commands and Skills a project's agent takes. The agent is asked once each time the app is
 * opened; until it has answered, what it listed the last time is offered, so `/` has something
 * to offer at once.
 */
const commandsOf = (root: string): Promise<ReadonlyArray<ChatCommand>> => {
  const before = kept<ReadonlyArray<ChatCommand> | null>(commandsKey(root), null);
  const asked = listed.get(root) ?? listCommands(root).then((found) => {
    keep(commandsKey(root), found);
    return found;
  }, () => before ?? []);
  listed.set(root, asked);
  return before === null ? asked : Promise.race([asked, new Promise<ReadonlyArray<ChatCommand>>((resolve) => window.setTimeout(() => resolve(before), 0))]);
};

const capabilities: ChatCapabilities = {
  models: MODEL_CHOICES,
  efforts: Object.fromEntries(MODEL_CHOICES.map((model) => [model, { levels: EFFORT_CHOICES, default: null }])),
  drivePicker: false,
};

const create = (meta: ThreadMeta, loaded: Projection): Conversation => {
  let projection = loaded;
  let sequence = 1;
  let turn: Turn | null = null;
  let running: Running | null = null;
  let interrupting = false;
  let steers: Steer[] = [];
  const sinks = new Set<(frame: string) => void>();
  const holds = new Map<string, Hold>();
  /** The messages of the agent whose words came as they were written, so their finished parts are not written twice. */
  const streamed = new Set<string>();
  const tokens = new Map<string, Tokens>();
  const stream = new Map<string, TurnItem>();
  const urls = new Map<string, string>();
  let streamTimer: number | null = null;
  let saveTimer: number | null = null;
  let idleTimer: number | null = null;
  const now = (): number => Date.now();

  const save = (): void => {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    void saveThread(meta, projection).catch(() => undefined);
  };
  const push = (event: DomainEvent): void => {
    sequence += 1;
    projection = foldEvent(projection, event);
    const frame = encodeFrame({ kind: 'event', sequence, event });
    for (const sink of sinks) sink(frame);
    meta.updatedAt = now();
    if (saveTimer === null) saveTimer = window.setTimeout(save, 1500);
  };
  const flush = (): void => {
    if (streamTimer !== null) window.clearTimeout(streamTimer);
    streamTimer = null;
    for (const item of stream.values()) push(itemEvent(item, now()));
    stream.clear();
  };
  /** Keeps each change. Words still being written are shown every few moments rather than letter by letter. */
  const apply = (changes: ReadonlyArray<Change>): void => {
    for (const change of changes) {
      if (change.streaming) {
        stream.set(change.item.id, change.item);
        streamTimer ??= window.setTimeout(flush, STREAM);
        continue;
      }
      stream.delete(change.item.id);
      flush();
      push(itemEvent(change.item, now()));
    }
  };

  const write = async (value: unknown): Promise<void> => {
    const sent = running === null ? false : await call<boolean>('agent.send', { id: running.id, line: JSON.stringify(value) });
    if (!sent) throw new Error('エージェントが動いていません。もう一度送ってください。');
  };

  const rest = async (): Promise<void> => {
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    idleTimer = null;
    const process = running;
    if (process === null) return;
    // Let go of first, so its end is not taken for an answer's failure.
    running = null;
    byProcess.delete(process.id);
    await call('agent.stop', { id: process.id }).catch(() => undefined);
  };

  const setMode = (mode: ChatMode): void => {
    if (meta.mode === mode) return;
    meta.mode = mode;
    push(threadEvent({ ...projection.thread, runtimeMode: runtimeModeOf(mode), updatedAt: utc(now()) }, now()));
  };

  const finish = (outcome: TurnEnd): void => {
    const ended = turn;
    if (ended === null) return;
    const done = finishTurn(ended, outcome, now());
    apply(done.changes);
    flush();
    push(runEvent('run.updated', done.run, now()));
    const anchor = meta.anchors[ended.runId];
    if (anchor) anchor.after = meta.last;
    turn = null;
    interrupting = false;
    holds.clear();
    streamed.clear();
    tokens.clear();
    // The agent keeps a message it has not read and answers it next: it begins the next answer here too.
    const [next, ...later] = running === null ? [] : steers;
    steers = [];
    if (next) {
      begin(next.text, next.attachments, ended.model, ended.effort, next.id);
      const answering = turn as Turn | null;
      if (answering) {
        for (const steer of later) apply(steerItem(answering, steer.id, steer.text, steer.attachments, now()));
        steers = later;
      }
    }
    save();
    // Files may have changed under the editor and the Git panel.
    pulse();
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    idleTimer = turn === null ? window.setTimeout(() => void rest(), IDLE) : null;
  };

  /** Starts the record of an answer to a message the agent has, or is about to be, given. */
  const begin = (text: string, attachments: ReadonlyArray<ChatAttachment>, model: string, effort: string | null, itemId?: string): void => {
    const runId = crypto.randomUUID();
    const started = startTurn({ projection, runId, text, attachments, model, effort, at: now(), ...(itemId === undefined ? {} : { itemId }) });
    turn = started.turn;
    meta.anchors[runId] = { before: meta.last, after: null };
    push(runEvent('run.created', started.run, now()));
    push(itemEvent(started.user, now()));
    const said = plainText(text).trim();
    if (meta.title === UNTITLED && said) {
      meta.title = (said.split('\n')[0] ?? '').slice(0, 60);
      push(threadEvent({ ...projection.thread, title: meta.title, updatedAt: utc(now()) }, now()));
    }
  };

  const usage = (message: Json): void => {
    const id = string(message['id']);
    const used = record(message['usage']);
    if (turn === null || id === null || Object.keys(used).length === 0) return;
    tokens.set(id, { input: number(used['input_tokens']), cached: number(used['cache_read_input_tokens']), written: number(used['cache_creation_input_tokens']), output: number(used['output_tokens']) });
    const all = [...tokens.values()];
    const sum = (pick: (entry: Tokens) => number): number => all.reduce((total, entry) => total + pick(entry), 0);
    const last = tokens.get(id);
    push(runEvent('run.updated', recordUsage(turn, {
      requests: all.length,
      inputTokens: sum((entry) => entry.input + entry.cached + entry.written),
      cachedInputTokens: sum((entry) => entry.cached),
      cacheWriteTokens: sum((entry) => entry.written),
      outputTokens: sum((entry) => entry.output),
      contextTokens: last ? last.input + last.cached + last.written + last.output : 0,
      maxContextTokens: null,
      costUsd: null,
    }), now()));
  };

  const ended = (event: Json): void => {
    const answering = turn;
    if (answering === null) return;
    flush();
    const process = running;
    const total = number(event['total_cost_usd']);
    const windows = Object.values(record(event['modelUsage'])).map((model) => number(record(model)['contextWindow'])).filter((size) => size > 0);
    const before = answering.usage;
    if (before) {
      push(runEvent('run.updated', recordUsage(answering, {
        requests: before.requests ?? 1,
        inputTokens: before.inputTokens ?? 0,
        cachedInputTokens: before.cachedInputTokens ?? 0,
        cacheWriteTokens: before.cacheWriteTokens ?? 0,
        outputTokens: before.outputTokens ?? 0,
        contextTokens: before.contextTokens ?? 0,
        maxContextTokens: windows.length > 0 ? Math.max(...windows) : null,
        costUsd: process && total >= process.cost ? total - process.cost : null,
      }), now()));
    }
    if (process) process.cost = total;
    if (interrupting) return finish({ kind: 'interrupted' });
    if (event['is_error'] !== true) return finish({ kind: 'completed' });
    const errors = list(event['errors']).map((error) => string(error) ?? '').filter(Boolean).join('\n');
    finish({ kind: 'failed', message: errors || string(event['result']) || `エージェントが答えを書き終えられませんでした（${string(event['subtype']) ?? '不明'}）。` });
  };

  const asked = (event: Json): void => {
    const request = record(event['request']);
    const id = string(event['request_id']) ?? '';
    const refuse = (message: string): void => void write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'deny', message, interrupt: false } } }).catch(() => undefined);
    if (request['subtype'] !== 'can_use_tool') {
      void write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'この画面では扱えない依頼です。' } }).catch(() => undefined);
      return;
    }
    const name = string(request['tool_name']) ?? '';
    if (turn === null) return refuse('答えを書いていないので実行しません。');
    if (name === 'AskUserQuestion') return refuse(NO_QUESTIONS);
    const callId = string(request['tool_use_id']) ?? id;
    const suggestions = list(request['permission_suggestions']);
    const held: Held = { callId, requestId: id, prompt: callPrompt(name, request['input']), reason: ASKED, always: suggestions.length > 0, createdAt: now() };
    holds.set(id, { held, input: request['input'], suggestions });
    apply(startTool(turn, { id: callId, name, input: request['input'], title: words.callLabel?.(name, request['input']) ?? words.toolLabel(name) }, now()));
    const waiting = holdTurn(turn, held, now());
    apply(waiting.changes);
    push(requestEvent(meta.id, waiting.request, now()));
    push(runEvent('run.updated', waiting.run, now()));
  };

  const onLine = (line: string): void => {
    let event: Json;
    try {
      event = record(JSON.parse(line));
    } catch {
      return;
    }
    const type = string(event['type']);
    // What a subagent does is its own conversation; this one shows the call that started it and what it answered.
    const nested = event['parent_tool_use_id'] != null;
    if (type === 'system') {
      const mode = CHAT_MODES[string(event['permissionMode']) ?? ''];
      if (mode) setMode(mode);
      if (event['subtype'] !== 'init') return;
      meta.session = string(event['session_id']) ?? meta.session;
      meta.resumeAt = null;
      meta.fork = false;
      const model = string(event['model']);
      if (turn && model) turn.model = model;
      return;
    }
    if (type === 'control_request') return asked(event);
    if (type === 'control_response') {
      // Asked as it started, the agent lists the commands it takes now, a Skill added since the app was opened among them.
      const found = commandsIn(event);
      if (found !== null) learnCommands(meta.root, found);
      return;
    }
    if (type === 'result') return ended(event);
    if (type === 'stream_event') {
      if (turn === null || nested) return;
      const inner = record(event['event']);
      if (inner['type'] === 'message_start') {
        const id = string(record(inner['message'])['id']);
        if (id) streamed.add(id);
      }
      if (inner['type'] !== 'content_block_delta') return;
      const delta = record(inner['delta']);
      if (delta['type'] === 'text_delta') apply(addText(turn, string(delta['text']) ?? '', now()));
      if (delta['type'] === 'thinking_delta') apply(addReasoning(turn, string(delta['thinking']) ?? '', now()));
      return;
    }
    // Only the agent's and the person's messages are places in the session to go on from; other lines carry ids of their own.
    if (type !== 'assistant' && type !== 'user') return;
    const uuid = string(event['uuid']);
    const message = record(event['message']);
    if (type === 'user' && event['isReplay'] === true) {
      // A message of the person's, written back as the agent reads it.
      if (uuid && !nested) meta.last = uuid;
      const read = wordsOf(message['content']);
      const index = steers.findIndex((steer) => read.endsWith(steer.told));
      const [steer] = index < 0 ? [] : steers.splice(index, 1);
      if (steer && turn) apply(readSteer(turn, steer.id, now()));
      return;
    }
    if (uuid && !nested) meta.last = uuid;
    if (turn === null || nested) return;
    if (type === 'assistant') {
      const whole = !streamed.has(string(message['id']) ?? '');
      for (const part of list(message['content'])) {
        const block = record(part);
        if (block['type'] === 'text' && whole) apply(addText(turn, string(block['text']) ?? '', now()));
        if (block['type'] === 'thinking' && whole) apply(addReasoning(turn, string(block['thinking']) ?? '', now()));
        if (block['type'] !== 'tool_use') continue;
        const name = string(block['name']) ?? '';
        apply(startTool(turn, { id: string(block['id']) ?? crypto.randomUUID(), name, input: block['input'], title: words.callLabel?.(name, block['input']) ?? words.toolLabel(name) }, now()));
      }
      usage(message);
      return;
    }
    for (const part of list(message['content'])) {
      const block = record(part);
      // A call cut short by a stop says nothing of its own: it ends as stopped, with the answer.
      if (block['type'] !== 'tool_result' || interrupting) continue;
      apply(endTool(turn, string(block['tool_use_id']) ?? '', wordsOf(block['content']), block['is_error'] === true, now()));
    }
  };

  const onAgent = (event: AgentEvent): void => {
    if (event.kind === 'line') return onLine(event.line);
    running = null;
    if (turn === null) return;
    if (interrupting) return finish({ kind: 'interrupted' });
    finish({ kind: 'failed', message: event.stderr || `エージェントが途中で終了しました${event.code === null ? '' : `（${event.code}）`}。` });
  };

  /** The agent's process for the model and effort asked for, started, or started again in the same session, when it is not running so. */
  const ensure = async (model: string, effort: string | null): Promise<void> => {
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    idleTimer = null;
    if (running && (running.model !== model || running.effort !== effort)) await rest();
    if (running) return;
    startListening();
    const { id } = await call<{ id: number }>('agent.start', {
      cwd: meta.root, program: null, mode: CLI_MODES[meta.mode], model: model === 'default' ? null : model, effort, resume: meta.session, resume_at: meta.resumeAt, fork: meta.fork,
    });
    running = { id, model, effort, cost: 0 };
    byProcess.set(id, onAgent);
    void write(askCommands(crypto.randomUUID())).catch(() => undefined);
    for (const event of early.get(id) ?? []) onAgent(event);
    early.delete(id);
  };

  /** A message as the agent takes it: its files first (a picture as it is, a text file as its words), then what the person wrote. */
  const contentOf = async (text: string, files: ReadonlyArray<File>): Promise<{ readonly content: unknown[]; readonly attachments: ChatAttachment[] }> => {
    const content: unknown[] = [];
    const attachments: ChatAttachment[] = [];
    for (const file of files) {
      const id = crypto.randomUUID();
      if (file.type.startsWith('image/')) {
        content.push({ type: 'image', source: { type: 'base64', media_type: file.type, data: await base64(file) } });
        attachments.push({ type: 'image', id: ids.attachment(id), name: file.name, mimeType: file.type, sizeBytes: file.size });
        urls.set(id, URL.createObjectURL(file));
        continue;
      }
      const words = file.size <= TEXT_LIMIT ? await file.text() : null;
      if (words === null || words.includes('\0')) throw new Error(`${file.name} は渡せません。画像と、${TEXT_LIMIT / 1024} KB までのテキストのファイルを渡せます。`);
      content.push({ type: 'text', text: `添付されたファイル ${file.name}:\n\n${words}` });
      attachments.push({ type: 'file', id: ids.attachment(id), name: file.name, mimeType: file.type || 'text/plain', sizeBytes: Math.max(1, file.size) });
    }
    content.push({ type: 'text', text });
    return { content, attachments };
  };

  // Each conversation keeps its own model, so choosing one in another conversation neither changes this one nor ends its agent.
  const chosenModel = (): string => meta.model ?? kept<string>(MODEL_KEY, 'default');
  const chosenEffort = (): string | null => (meta.effort === undefined ? kept<string | null>(EFFORT_KEY, null) : meta.effort);
  /** Keeps a model or a level for this conversation, and for the conversations started after it. */
  const choose = (model: string, effort: string | null): void => {
    meta.model = model;
    meta.effort = effort;
    keep(MODEL_KEY, model);
    keep(EFFORT_KEY, effort);
    save();
  };

  const send = async (text: string, options: ChatSendOptions = {}): Promise<void> => {
    // The record keeps a quote as the person placed it; the agent is told the words it quotes.
    const told = toldText(text);
    const { content, attachments } = await contentOf(told, options.files ?? []);
    const line = { type: 'user', message: { role: 'user', content } };
    if (turn !== null) {
      // Handed to the answer being written: the agent reads it at its next step.
      const id = `${turn.runId}:steer:${crypto.randomUUID()}`;
      await write(line);
      apply(steerItem(turn, id, text, attachments, now()));
      steers.push({ id, text, told, attachments });
      return;
    }
    const model = options.model ?? chosenModel();
    const effort = options.effort ?? chosenEffort();
    meta.model = model;
    meta.effort = effort;
    await ensure(model, effort);
    begin(text, attachments, model, effort);
    try {
      await write(line);
    } catch (error) {
      finish({ kind: 'failed', message: reason(error) });
    }
  };

  const respond = async (requestId: string, decision: ChatDecision, feedback?: string): Promise<void> => {
    const hold = holds.get(requestId);
    if (!hold || turn === null) throw new Error('この確認はもう終わっています。');
    const allowed = decision === 'accept' || decision === 'acceptAlways' || decision === 'acceptForSession';
    const response = allowed
      ? { behavior: 'allow', updatedInput: hold.input, ...(decision === 'accept' || hold.suggestions.length === 0 ? {} : { updatedPermissions: hold.suggestions }) }
      : { behavior: 'deny', message: feedback?.trim() || 'ユーザーが拒否しました。', interrupt: false };
    await write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    holds.delete(requestId);
    const answered = answerTurn(turn, hold.held, decision, feedback?.trim() || null, now());
    apply(answered.changes);
    push(requestEvent(meta.id, answered.request, now()));
    push(runEvent('run.updated', answered.run, now()));
  };

  const interrupt = async (): Promise<void> => {
    if (turn === null) return;
    interrupting = true;
    apply(requestInterrupt(turn, now()));
    const stopping = turn.runId;
    await write({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } }).catch(() => undefined);
    // An agent that does not stop when asked is ended; the conversation goes on in the same session.
    window.setTimeout(() => {
      if (turn?.runId !== stopping) return;
      void rest().then(() => finish({ kind: 'interrupted' }));
    }, 8000);
  };

  const transport: ChatTransport = {
    subscribe: (_threadId, afterSequence, onFrame) => {
      sinks.add(onFrame);
      queueMicrotask(() => {
        if (!sinks.has(onFrame)) return;
        flush();
        if (afterSequence !== sequence) onFrame(encodeFrame({ kind: 'snapshot', snapshotSequence: sequence, projection }));
        onFrame(encodeFrame({ kind: 'synchronized' }));
      });
      return () => {
        sinks.delete(onFrame);
      };
    },
    respond,
    modes: async () => ['read_only', 'ask', 'edits', 'auto', 'unrestricted'],
    setMode: async (mode) => {
      setMode(mode);
      // A new conversation starts in the mode last chosen.
      keep(MODE_KEY, mode);
      if (running) await write({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'set_permission_mode', mode: CLI_MODES[mode] } });
    },
    send,
    // The agent itself keeps a message sent while it works and reads it at its next step, so nothing waits in a queue here.
    changeQueue: async () => undefined,
    interrupt,
    rewind: async (messageId, text, options = {}) => {
      if (turn !== null) throw new Error('答えを書いている間は編集し直せません。止めてからもう一度どうぞ。');
      const found = rewindTo(projection, messageId, now());
      const anchor = found ? meta.anchors[found.run.id] : undefined;
      if (!found || !anchor) throw new Error('このメッセージからはやり直せません。');
      await rest();
      for (const run of found.rolledBack) push(runEvent('run.updated', run, now()));
      // The agent goes on from the message before this one, in a session of its own; with none before it, it starts anew.
      meta.session = anchor.before === null ? null : meta.session;
      meta.resumeAt = anchor.before;
      meta.fork = anchor.before !== null;
      meta.last = anchor.before;
      await send(text, { ...(options.model ? { model: options.model } : {}), ...(options.effort ? { effort: options.effort } : {}), ...(options.files ? { files: options.files } : {}) });
    },
    fork: async (runId) => {
      const id = crypto.randomUUID();
      const events = forkOf(projection, runId, id, now());
      const anchor = meta.anchors[runId];
      if (events === null || !anchor?.after || meta.session === null) throw new Error('この答えからは、新しい会話で続けられません。');
      const copy: ThreadMeta = { id, root: meta.root, title: `${meta.title}（続き）`, createdAt: now(), updatedAt: now(), session: meta.session, resumeAt: anchor.after, fork: true, mode: meta.mode, model: chosenModel(), effort: chosenEffort(), anchors: { ...meta.anchors }, last: anchor.after };
      const start = emptyProjection(threadOf({ id, title: copy.title, createdAt: copy.createdAt, updatedAt: copy.updatedAt, mode: copy.mode }));
      await saveThread(copy, events.reduce(foldEvent, start));
      return id;
    },
    quotes: true,
    commands: () => commandsOf(meta.root),
    capabilities: async () => capabilities,
    chosenModel,
    chooseModel: (model) => choose(model, chosenEffort()),
    chosenEffort,
    chooseEffort: (effort) => choose(chosenModel(), effort),
    attachmentUrls: urls,
  };

  // Answers the app was closed in the middle of are no longer being written.
  for (const event of abandoned(projection, now())) push(event);

  return { id: meta.id, transport, busy: () => turn !== null, rest };
};

const open = new Map<string, Promise<Conversation | null>>();

/** A conversation kept before, by its id; null when none is kept under it. */
export const openConversation = (id: string): Promise<Conversation | null> => {
  const before = open.get(id);
  if (before) return before;
  const loading = loadThread(id).then((kept) => (kept === null ? null : create(kept.meta, kept.projection)));
  open.set(id, loading);
  return loading;
};

/** A new conversation in a project, kept at once so it is there to come back to. */
export const startConversation = async (root: string): Promise<Conversation> => {
  const id = crypto.randomUUID();
  const at = Date.now();
  const mode = kept<ChatMode | null>(MODE_KEY, null) ?? formerMode(kept<ChatMode>(FORMER_MODE_KEY, 'ask'));
  const meta: ThreadMeta = {
    id, root, title: UNTITLED, createdAt: at, updatedAt: at, session: null, resumeAt: null, fork: false, mode,
    model: kept<string>(MODEL_KEY, 'default'), effort: kept<string | null>(EFFORT_KEY, null), anchors: {}, last: null,
  };
  const conversation = create(meta, emptyProjection(threadOf({ id, title: meta.title, createdAt: at, updatedAt: at, mode })));
  open.set(id, Promise.resolve(conversation));
  return conversation;
};

/** Ends the agent of a conversation that is being removed, and forgets it. */
export const closeConversation = async (id: string): Promise<void> => {
  const conversation = await open.get(id);
  open.delete(id);
  await conversation?.rest();
};

/** Ends every agent's process, when the project is closed. Each conversation is kept. */
export const restAll = async (): Promise<void> => {
  for (const conversation of await Promise.all(open.values())) await conversation?.rest();
};
