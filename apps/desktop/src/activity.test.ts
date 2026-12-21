import { beforeEach, describe, expect, it } from 'vitest';

import { activities, activityOf, forget, markEnded, markSeen, marksOf, report, tasksAfter, together, IDLE, type Tasks } from './activity';

const NONE: Tasks = new Map();

/** The lines Claude Code 2.1 wrote for a command sent to the background, a subagent, and a command run in the foreground. */
const BASH_STARTED = { type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'call-bash', description: 'Sleep 25 seconds', is_backgrounded: true, task_type: 'local_bash' };
const AGENT_STARTED = { type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 'call-agent', description: 'Run ls and read a.txt', subagent_type: 'general-purpose', is_backgrounded: true, task_type: 'local_agent' };
const FOREGROUND_STARTED = { type: 'system', subtype: 'task_started', task_id: 'f1', tool_use_id: 'call-fg', description: 'Sleep 3 seconds', is_backgrounded: false, task_type: 'local_bash' };

const after = (lines: ReadonlyArray<Readonly<Record<string, unknown>>>): Tasks => lines.reduce(tasksAfter, NONE);
const doing = (tasks: Tasks, calls: Parameters<typeof activityOf>[0]['calls'] = []) => activityOf({ answering: false, asking: false, calls, tasks });

describe('the tasks an agent says are running', () => {
  it('counts a command sent to the background as a program and a subagent as a subagent, each until the agent says it ended', () => {
    const running = after([BASH_STARTED, AGENT_STARTED]);
    expect(doing(running)).toMatchObject({ programs: ['Sleep 25 seconds'], subagents: ['Run ls and read a.txt'] });

    const agentOver = tasksAfter(running, { type: 'system', subtype: 'task_notification', task_id: 'a1', tool_use_id: 'call-agent', status: 'completed', summary: 'hello' });
    expect(doing(agentOver)).toMatchObject({ programs: ['Sleep 25 seconds'], subagents: [] });

    const allOver = tasksAfter(agentOver, { type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'completed' } });
    expect(doing(allOver)).toMatchObject({ programs: [], subagents: [] });
  });

  it('takes the list of what runs in the background as the whole of it: one left out has ended, one added has started', () => {
    const listed = tasksAfter(after([BASH_STARTED, AGENT_STARTED, FOREGROUND_STARTED]), {
      type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Sleep 25 seconds' }, { task_id: 'b2', task_type: 'local_bash', description: 'npm run dev' }],
    });
    // The subagent left out is gone; the command in the foreground is not the list's to end.
    expect([...listed.keys()].sort()).toEqual(['b1', 'b2', 'f1']);
    expect(listed.get('b1')?.call).toBe('call-bash');
  });

  it('leaves the tasks as they are for a line that says nothing of them', () => {
    const running = after([BASH_STARTED]);
    expect(tasksAfter(running, { type: 'system', subtype: 'status', status: 'requesting' })).toBe(running);
    expect(tasksAfter(running, { type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { description: 'still going' } })).toBe(running);
  });

  it('counts a task and the call that started it once, named as the call is', () => {
    const activity = doing(after([AGENT_STARTED]), [{ id: 'call-agent', kind: 'subagent', label: 'a.txt を調べる' }, { id: 'call-other', kind: 'program', label: 'npm test' }]);
    expect(activity).toMatchObject({ subagents: ['a.txt を調べる'], programs: ['npm test'] });
  });
});

describe('what a conversation is doing', () => {
  it('is not writing while a call of its answer waits for the person', () => {
    expect(activityOf({ answering: true, asking: true, calls: [], tasks: NONE })).toMatchObject({ answering: false, asking: true });
    expect(activityOf({ answering: true, asking: false, calls: [], tasks: NONE })).toMatchObject({ answering: true, asking: false });
  });

  it('marks what needs the person first, then what runs, then how the answer ended', () => {
    const marks = marksOf({ answering: true, asking: true, subagents: ['調べる', 'まとめる'], programs: ['npm run dev'], ended: 'completed' });
    expect(marks.map((mark) => mark.kind)).toEqual(['asking', 'answering', 'subagents', 'programs', 'completed']);
    expect(marks.find((mark) => mark.kind === 'subagents')).toMatchObject({ count: 2, words: 'サブエージェントが 2 件動いています\n・調べる\n・まとめる' });
    expect(marksOf(IDLE)).toEqual([]);
    expect(marksOf({ ...IDLE, ended: 'failed' }).map((mark) => mark.kind)).toEqual(['failed']);
  });
});

describe('the marks the list keeps', () => {
  beforeEach(() => {
    for (const id of Object.keys(activities.get())) forget(id);
  });

  it('keeps how an answer ended while the conversation goes on to other work, until the person looks', () => {
    report('t1', { answering: true, asking: false, subagents: [], programs: [] });
    markEnded('t1', 'completed');
    report('t1', { answering: false, asking: false, subagents: [], programs: ['npm run dev'] });
    expect(activities.get()['t1']).toEqual({ answering: false, asking: false, subagents: [], programs: ['npm run dev'], ended: 'completed' });

    markSeen('t1');
    expect(activities.get()['t1']?.ended).toBeNull();
  });

  it('keeps nothing for a conversation with nothing to show, and changes nothing when told the same again', () => {
    report('t1', { answering: true, asking: false, subagents: [], programs: [] });
    const before = activities.get();
    report('t1', { answering: true, asking: false, subagents: [], programs: [] });
    expect(activities.get()).toBe(before);

    report('t1', { answering: false, asking: false, subagents: [], programs: [] });
    expect(activities.get()).toEqual({});
  });
});

describe('what several conversations are doing, as one', () => {
  it('asks when any asks, counts what runs in all of them, and tells of a failure before a success', () => {
    const one = { ...IDLE, answering: true, programs: ['Build'], ended: 'completed' as const };
    const two = { ...IDLE, asking: true, programs: ['Test'], ended: 'failed' as const };
    expect(together([one, two])).toEqual({ answering: true, asking: true, subagents: [], programs: ['Build', 'Test'], ended: 'failed' });
    expect(together([])).toEqual(IDLE);
  });
});
