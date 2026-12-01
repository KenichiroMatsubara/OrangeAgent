import { afterEach, describe, expect, it } from 'vitest';

import { app } from './app';
import { createTestApp, type TestApp } from '../test/app';
import { seedContact, seedAccountContact, seedScheduledEvent } from '../test/seed';

let fixture: TestApp | undefined;

afterEach(() => {
  fixture?.close();
  fixture = undefined;
});

const CREATED_AT = '2026-07-25T00:00:00.000Z';

/** A person who signed in with Google but has not yet used a portal invitation. */
const signInAsContact = (test: TestApp): void => {
  seedAccountContact(test.control, {
    email: 'hanako@example.com',
  });
};

const contactRequest = (path: string, init: RequestInit = {}): Request => new Request(
  `https://app.example.com${path}`,
);

const contactJsonRequest = (path: string, body: unknown, method = 'POST'): Request =>
  contactRequest(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const invitation = async (test: TestApp, contactId: string): Promise<string> => {
  const issued = await app.fetch(test.jsonRequest(
    {},
  ), test.environment);
  const body = await issued.json() as { data: { portalUrl: string } };
  return body.data.portalUrl.split('/').at(-1) ?? '';
};

const seedTask = (test: TestApp, input: { id: string; title: string; contactId: string | null; name: string }): void => {
  test.account.execute(
    `INSERT OR IGNORE INTO source_messages (id, gmail_message_id, gmail_history_id, sender, subject, received_at, state)
     VALUES ('source-1', 'gmail-1', 'history-1', 'sender@example.com', '年次行事', '2026-08-01', 'processed')`,
  );
  test.account.execute(
    `INSERT INTO tasks (id, organization_id, source_message_id, source_message_subject, title, deadline,
     VALUES (?, 'organization-1', 'source-1', '年次行事', ?, '2026-08-20', ?, ?, '振込する', 0, ?, ?)`,
    input.id,
    input.title,
    input.contactId,
    input.name,
    CREATED_AT,
    CREATED_AT,
  );
};

describe('Contact Portal entry', () => {
  it('refuses a portal invitation for a Contact with no linked LINE Destination', async () => {
    fixture = createTestApp();

    const issued = await app.fetch(fixture.jsonRequest(
      {},
    ), fixture.environment);

    expect(issued.status).toBe(409);
  });

  it('binds the signed-in Google account on first entry and refuses the used invitation', async () => {
    fixture = createTestApp();
    signInAsContact(fixture);


    expect(first.status).toBe(201);
    expect(second.status).toBe(410);
    expect(fixture.account.row<{ google_subject: string }>(
  });

  it('refuses an invitation the Google account of another Contact already used', async () => {
    fixture = createTestApp();
    signInAsContact(fixture);
    await app.fetch(contactJsonRequest(
      {},
    ), fixture.environment);

    const second = await app.fetch(contactJsonRequest(
      {},
    ), fixture.environment);

    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toMatchObject({ error: { code: 'conflict' } });
  });

  it('turns away a signed-in account that was never brought in through an invitation', async () => {
    fixture = createTestApp();
    signInAsContact(fixture);

    const portal = await app.fetch(contactRequest('/api/portal'), fixture.environment);

    expect(portal.status).toBe(403);
  });

  it('requires a session before an invitation can bind anyone', async () => {
    fixture = createTestApp();

    const anonymous = await app.fetch(new Request(
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    ), fixture.environment);

    expect(anonymous.status).toBe(401);
  });
});

describe('Contact Portal', () => {
  const enterPortal = async (test: TestApp): Promise<void> => {
    signInAsContact(test);
    await app.fetch(contactJsonRequest(
      {},
    ), test.environment);
  };

  it('carries attendance registration and leaves Tasks to their own links', async () => {
    fixture = createTestApp();
    await enterPortal(fixture);
    seedScheduledEvent(fixture.account, {
      id: 'event-1',
      title: '年次総会',
      startsAt: '2026-08-10T10:00:00.000Z',
      endsAt: '2026-08-10T12:00:00.000Z',
      attendanceDeadline: '2026-08-08T00:00:00.000Z',
    });
    fixture.account.execute(
      CREATED_AT,
    );

    const portal = await app.fetch(contactRequest('/api/portal'), fixture.environment);

    expect(portal.status).toBe(200);
    const body = await portal.json() as { data: Record<string, unknown> };
    expect(body).toMatchObject({
      data: {
        account: { accountId: 'organization-1', name: 'Account One' },
        events: [{ eventId: 'event-1', title: '年次総会', status: 'unanswered', open: true }],
      },
    });
    expect(body.data).not.toHaveProperty('tasks');
  });

  it('registers attendance with a comment until the Registration Deadline, then locks it', async () => {
    fixture = createTestApp();
    await enterPortal(fixture);
    seedScheduledEvent(fixture.account, {
      id: 'event-open',
      endsAt: '2026-08-10T12:00:00.000Z',
      attendanceDeadline: '2026-08-08T00:00:00.000Z',
    });
    seedScheduledEvent(fixture.account, {
      id: 'event-closed',
      endsAt: '2026-08-10T12:00:00.000Z',
      attendanceDeadline: '2026-07-30T00:00:00.000Z',
    });
    for (const eventId of ['event-open', 'event-closed']) {
      fixture.account.execute(
        eventId,
        'unanswered',
        '',
        CREATED_AT,
      );
    }

    const answered = await app.fetch(contactJsonRequest(
      '/api/portal/events/event-open/attendance',
      { status: 'attending', comment: '参加します' },
      'PUT',
    ), fixture.environment);
    const locked = await app.fetch(contactJsonRequest(
      '/api/portal/events/event-closed/attendance',
      { status: 'attending' },
      'PUT',
    ), fixture.environment);

    expect(answered.status).toBe(200);
    expect(locked.status).toBe(409);
    expect(fixture.account.row<{ status: string; comment: string }>(
      "SELECT status, comment FROM attendance WHERE event_id = 'event-open'",
    )).toEqual({ status: 'attending', comment: '参加します' });
  });

  it('refuses attendance for an event this Contact is not an Eligible Recipient of', async () => {
    fixture = createTestApp();
    await enterPortal(fixture);
    seedScheduledEvent(fixture.account, {
      id: 'event-other',
      endsAt: '2026-08-10T12:00:00.000Z',
      attendanceDeadline: '2026-08-08T00:00:00.000Z',
    });

    const response = await app.fetch(contactJsonRequest(
      '/api/portal/events/event-other/attendance',
      { status: 'attending' },
      'PUT',
    ), fixture.environment);

    expect(response.status).toBe(409);
  });

  it('no longer completes a Task, which is finished from its own link', async () => {
    fixture = createTestApp();
    await enterPortal(fixture);

    const mine = await app.fetch(contactJsonRequest('/api/portal/tasks/task-mine', { completed: true }, 'PATCH'), fixture.environment);

    expect(mine.ok).toBe(false);
    expect(fixture.account.rows('SELECT status FROM tasks')).toEqual([{ status: 'open' }]);
  });

});
