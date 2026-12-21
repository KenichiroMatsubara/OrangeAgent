/**
 * What each conversation's agent is doing now, as the list of conversations marks it: the agent
 * itself writing an answer, subagents at work, programs running, a question waiting for the
 * person, and an answer that ended since the person last looked. A conversation tells this as it
 * reads the agent's lines (`agent.ts`); the list reads it for every conversation, the one shown
 * in the middle of the window among them.
 *
 * Subagents and programs are read from what Claude Code says of its tasks: `task_started` names
 * one as it starts, `task_notification` and `task_updated` say it ended, and
 * `background_tasks_changed` lists every one still running in the background. A command run in
 * the foreground is named only as it ends, so those are counted from the answer's own calls.
 */
import { createStore, type Store } from './store';

type Json = Readonly<Record<string, unknown>>;

const record = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const string = (value: unknown): string => (typeof value === 'string' ? value : '');

export type WorkKind = 'subagent' | 'program';

/** A task of the agent's that runs beside its answer. */
export interface Task {
  readonly id: string;
  readonly kind: WorkKind;
  /** What it is, in the agent's own words. */
  readonly label: string;
  /** The call that started it, by the id the agent gave the call; null when it names none. */
  readonly call: string | null;
  /** Whether it goes on after the call that started it was answered. */
  readonly background: boolean;
}

export type Tasks = ReadonlyMap<string, Task>;

const kindOf = (type: string): WorkKind => (type.includes('agent') ? 'subagent' : 'program');

const taskOf = (event: Json, background: boolean): Task | null => {
  const id = string(event['task_id']);
  if (!id) return null;
  return { id, kind: kindOf(string(event['task_type'])), label: string(event['description']), call: string(event['tool_use_id']) || null, background };
};

const OVER: ReadonlySet<string> = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled']);

/** The tasks running after one `system` line of the agent's; the same map when the line says nothing of them. */
export const tasksAfter = (tasks: Tasks, event: Json): Tasks => {
  const subtype = string(event['subtype']);
  if (subtype === 'task_started') {
    const task = taskOf(event, event['is_backgrounded'] === true);
    return task === null ? tasks : new Map(tasks).set(task.id, task);
  }
  const over = subtype === 'task_notification' || (subtype === 'task_updated' && OVER.has(string(record(event['patch'])['status'])));
  if (over) {
    if (!tasks.has(string(event['task_id']))) return tasks;
    const left = new Map(tasks);
    left.delete(string(event['task_id']));
    return left;
  }
  if (subtype !== 'background_tasks_changed' || !Array.isArray(event['tasks'])) return tasks;
  // The whole list of what runs in the background: one it leaves out has ended, and one it adds has started.
  const listed = new Map<string, Task>();
  for (const entry of event['tasks']) {
    const task = taskOf(record(entry), true);
    if (task !== null) listed.set(task.id, tasks.get(task.id) ?? task);
  }
  const next = new Map<string, Task>();
  for (const task of tasks.values()) if (!task.background) next.set(task.id, task);
  for (const task of listed.values()) next.set(task.id, { ...task, background: true });
  return next;
};

/** One thing at work, by the call that started it. */
export interface Work {
  readonly id: string;
  readonly kind: WorkKind;
  readonly label: string;
}

/** How an answer ended, until the person looks at the conversation. */
export type Ended = 'completed' | 'failed';

export interface Activity {
  /** The agent itself is writing an answer. */
  readonly answering: boolean;
  /** A call waits for the person to allow or refuse it. */
  readonly asking: boolean;
  /** What each subagent at work was asked. */
  readonly subagents: ReadonlyArray<string>;
  /** Each program running, as the agent names it. */
  readonly programs: ReadonlyArray<string>;
  readonly ended: Ended | null;
}

export const IDLE: Activity = { answering: false, asking: false, subagents: [], programs: [], ended: null };

interface Facts {
  /** Whether an answer is being written. */
  readonly answering: boolean;
  /** Whether a call of it waits for the person. */
  readonly asking: boolean;
  /** The answer's own calls still running that are a subagent or a program. */
  readonly calls: ReadonlyArray<Work>;
  readonly tasks: Tasks;
}

/** What a conversation is doing, from what its agent said. A task and the call that started it are one thing. */
export const activityOf = ({ answering, asking, calls, tasks }: Facts): Omit<Activity, 'ended'> => {
  const works = new Map<string, Work>();
  for (const call of calls) works.set(call.id, call);
  for (const task of tasks.values()) {
    const id = task.call ?? task.id;
    if (!works.has(id)) works.set(id, { id, kind: task.kind, label: task.label });
  }
  const labels = (kind: WorkKind): string[] => [...works.values()].filter((work) => work.kind === kind).map((work) => work.label);
  // An answer waiting for the person is not being written.
  return { answering: answering && !asking, asking, subagents: labels('subagent'), programs: labels('program') };
};

/** Every conversation that is doing something or has something to show, by its id. */
export const activities: Store<Readonly<Record<string, Activity>>> = createStore<Readonly<Record<string, Activity>>>({});

const same = (left: Activity, right: Activity): boolean => JSON.stringify(left) === JSON.stringify(right);

const put = (id: string, next: Activity): void => activities.set((all) => {
  const before = all[id] ?? IDLE;
  if (same(before, next)) return all;
  const { [id]: _dropped, ...rest } = all;
  return same(next, IDLE) ? rest : { ...rest, [id]: next };
});

/** A conversation says what it is doing now. How its last answer ended stays as it was. */
export const report = (id: string, doing: Omit<Activity, 'ended'>): void => put(id, { ...doing, ended: (activities.get()[id] ?? IDLE).ended });

/** An answer ended; the list says so until the person looks. */
export const markEnded = (id: string, ended: Ended): void => put(id, { ...(activities.get()[id] ?? IDLE), ended });

/** The person looked at the conversation, or wrote to it. */
export const markSeen = (id: string): void => put(id, { ...(activities.get()[id] ?? IDLE), ended: null });

/** A conversation removed has nothing to show. */
export const forget = (id: string): void => put(id, IDLE);

/** What several conversations are doing, as one: a project's, for a list of projects. */
export const together = (all: ReadonlyArray<Activity>): Activity => ({
  answering: all.some((activity) => activity.answering),
  asking: all.some((activity) => activity.asking),
  subagents: all.flatMap((activity) => activity.subagents),
  programs: all.flatMap((activity) => activity.programs),
  ended: all.some((activity) => activity.ended === 'failed') ? 'failed' : all.some((activity) => activity.ended === 'completed') ? 'completed' : null,
});

/** One mark of the list, in the order they are shown: what needs the person first. */
export interface Mark {
  readonly kind: 'asking' | 'answering' | 'subagents' | 'programs' | 'completed' | 'failed';
  /** The mark in words, for a pointer resting on it and for a screen reader. */
  readonly words: string;
  /** How many, for the marks that count. */
  readonly count: number | null;
}

const listed = (labels: ReadonlyArray<string>): string => labels.filter(Boolean).map((label) => `\n・${label}`).join('');

export const marksOf = (activity: Activity): Mark[] => [
  ...(activity.asking ? [{ kind: 'asking' as const, words: '確認を待っています', count: null }] : []),
  ...(activity.answering ? [{ kind: 'answering' as const, words: 'エージェントが作業しています', count: null }] : []),
  ...(activity.subagents.length > 0 ? [{ kind: 'subagents' as const, words: `サブエージェントが ${activity.subagents.length} 件動いています${listed(activity.subagents)}`, count: activity.subagents.length }] : []),
  ...(activity.programs.length > 0 ? [{ kind: 'programs' as const, words: `プログラムが ${activity.programs.length} 件動いています${listed(activity.programs)}`, count: activity.programs.length }] : []),
  ...(activity.ended === 'completed' ? [{ kind: 'completed' as const, words: '答えが完了しました', count: null }] : []),
  ...(activity.ended === 'failed' ? [{ kind: 'failed' as const, words: '答えが失敗で終わりました', count: null }] : []),
];
