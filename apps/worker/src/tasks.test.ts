import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FORMER_TASK_LIST_NAME, TASK_LIST_NAME, createTask, searchTasks, taskWriteCall, updateTask } from './tasks';
import { createMigratedTestD1, type TestD1Database } from '../test/d1';
import { memoryGoogle, type MemoryGoogle } from '../test/providers';
import { TemporaryFailure } from './temporary';

let database: TestD1Database;
let google: MemoryGoogle;

const session = () => ({ google, accessToken: 'token' });

beforeEach(() => {
  database = createMigratedTestD1('organization');
  google = memoryGoogle();
});

afterEach(() => database.close());

describe('the list OrangeAgent writes Tasks in', () => {
  it('renames the list still called FlareChat and keeps putting Tasks in it, rather than making another', async () => {
    google.tasks.lists.push({ id: 'list-former', title: FORMER_TASK_LIST_NAME });

    await createTask(session(), { title: '名簿を整える' });

    expect(google.tasks.lists.find(({ id }) => id === 'list-former')?.title).toBe(TASK_LIST_NAME);
    expect(google.tasks.lists.filter(({ title }) => title === TASK_LIST_NAME)).toHaveLength(1);
    expect(google.tasks.held.map(({ listId }) => listId)).toEqual(['list-former']);
  });
});

describe('Tasks in Google Tasks', () => {
  it('reads a write the one way, refusing what Google Tasks cannot hold and a reopening', () => {
    expect(taskWriteCall('tasks.create', { title: ' 振り込む ', due: null })).toEqual({ title: '振り込む', notes: '', due: null });
    expect(() => taskWriteCall('tasks.create', { title: '振り込む' })).toThrow('requires due');
    expect(() => taskWriteCall('tasks.create', { title: '振り込む', due: '2026-08-20T17:00:00+09:00' })).toThrow('YYYY-MM-DD');
    expect(() => taskWriteCall('tasks.create', { title: '', due: null })).toThrow('requires a title');
    expect(() => taskWriteCall('tasks.update', { listId: 'list-1', taskId: 'task-1', status: 'open' })).toThrow('Only a person reopens a Task');
    expect(() => taskWriteCall('tasks.update', { listId: 'list-1', taskId: 'task-1' })).toThrow('at least one');
    expect(() => taskWriteCall('tasks.update', { taskId: 'task-1', status: 'completed' })).toThrow('listId');
    expect(taskWriteCall('tasks.update', { listId: 'list-1', taskId: 'task-1', due: null, notes: ' 担当: 山田 ' }))
      .toEqual({ listId: 'list-1', taskId: 'task-1', due: null, notes: '担当: 山田' });
  });

  it('finds a Task by its due day or a phrase of its notes, in whichever list it is', async () => {
    const created = await createTask(session(), taskWriteCall('tasks.create', { title: '振り込む', due: '2026-08-20', notes: '担当: 山田 太郎' })) as { task: { id: string; listId: string } };
    await createTask(session(), taskWriteCall('tasks.create', { title: '牛乳を買う', due: null, listId: 'list-default' }));
    const at = Date.parse('2026-08-01T00:00:00.000Z');

    await expect(searchTasks(session(), { from: '2026-08-20', to: '2026-08-20' }, at)).resolves.toMatchObject({ tasks: [{ id: created.task.id, due: '2026-08-20', status: 'open' }] });
    await expect(searchTasks(session(), { from: '2026-08-21' }, at)).resolves.toMatchObject({ tasks: [] });
    await expect(searchTasks(session(), { text: '山田' }, at)).resolves.toMatchObject({ tasks: [{ title: '振り込む', notes: '担当: 山田 太郎' }] });
    await expect(searchTasks(session(), {}, at)).resolves.toMatchObject({
      lists: [{ id: 'list-default', name: 'マイタスク' }, { id: created.task.listId, name: TASK_LIST_NAME }],
      tasks: [{ title: '振り込む' }, { title: '牛乳を買う', listId: 'list-default', due: null }],
    });
    await expect(searchTasks(session(), { listId: 'nowhere' }, at)).resolves.toMatchObject({ isError: true });
    await expect(searchTasks(session(), { from: 'tomorrow' }, at)).resolves.toMatchObject({ isError: true });
  });

  it('changes only what a change names, clears a due day, and answers a Task that is not there', async () => {
    const { task } = await createTask(session(), taskWriteCall('tasks.create', { title: '振り込む', due: '2026-08-20', notes: '担当: 山田 太郎' })) as { task: { id: string; listId: string } };

    await expect(updateTask(session(), taskWriteCall('tasks.update', { listId: task.listId, taskId: task.id, due: null, status: 'completed' })))
      .resolves.toMatchObject({ updated: true, task: { title: '振り込む', notes: '担当: 山田 太郎', due: null, status: 'completed' } });
    await expect(updateTask(session(), taskWriteCall('tasks.update', { listId: task.listId, taskId: 'gone', title: '別の題名' })))
      .resolves.toMatchObject({ isError: true, message: expect.stringContaining('tasks.search') });
  });
});
