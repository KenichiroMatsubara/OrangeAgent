import { describe, expect, it } from 'vitest';

import { createBridge, type Link } from './bridge.ts';

/** A session that records each event put to it, and a socket that records each answer sent up it. */
const wired = (notify: (content: string, meta: Record<string, string>) => Promise<void> = async () => {}) => {
  const events: Array<{ content: string; meta: Record<string, string> }> = [];
  const sent: unknown[] = [];
  const link: Link = { send: (data) => sent.push(JSON.parse(data)) };
  const bridge = createBridge({
    notify: async (content, meta) => {
      events.push({ content, meta });
      await notify(content, meta);
    },
  });
  bridge.attach(link);
  return { bridge, link, events, sent };
};

const ask = (id: string, task: string): string => JSON.stringify({ type: 'ask', id, task });

describe('the bridge between OrangeAgent\'s socket and the Claude Code session', () => {
  it('puts a task to the session as a channel event that names it, and sends the session\'s reply back as its answer', async () => {
    const { bridge, events, sent } = wired();

    await bridge.receive(ask('ask-1', 'BAND の予定を読んで'));
    const replied = bridge.reply({ askId: 'ask-1', text: '3 件ありました。', failed: false });

    expect(events).toEqual([{ content: 'BAND の予定を読んで', meta: { ask_id: 'ask-1' } }]);
    expect(replied.delivered).toBe(true);
    expect(sent).toEqual([{ type: 'answer', id: 'ask-1', text: '3 件ありました。' }]);
  });

  it('sends a reply marked failed as why the task was not done', async () => {
    const { bridge, sent } = wired();

    await bridge.receive(ask('ask-1', 'BAND を開いて'));
    bridge.reply({ askId: 'ask-1', text: 'アプリが入っていません。', failed: true });

    expect(sent).toEqual([{ type: 'answer', id: 'ask-1', error: 'アプリが入っていません。' }]);
  });

  it('sends nothing for a task answered already or one never handed over, and says so', async () => {
    const { bridge, sent } = wired();
    await bridge.receive(ask('ask-1', 'ls'));
    bridge.reply({ askId: 'ask-1', text: 'a', failed: false });

    expect(bridge.reply({ askId: 'ask-1', text: 'b', failed: false }).delivered).toBe(false);
    expect(bridge.reply({ askId: 'ask-9', text: 'c', failed: false }).delivered).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('forgets the tasks of a socket that closed, since OrangeAgent gave them up when it did', async () => {
    const { bridge, link, sent } = wired();
    await bridge.receive(ask('ask-1', 'ls'));

    bridge.detach(link);
    const later: unknown[] = [];
    bridge.attach({ send: (data) => later.push(data) });

    expect(bridge.reply({ askId: 'ask-1', text: 'a', failed: false }).delivered).toBe(false);
    expect([sent, later]).toEqual([[], []]);
  });

  it('answers at once that a task could not be put to the session, rather than leaving OrangeAgent waiting', async () => {
    const { bridge, sent } = wired(async () => {
      throw new Error('Not connected');
    });

    await bridge.receive(ask('ask-1', 'ls'));

    expect(sent).toEqual([{ type: 'answer', id: 'ask-1', error: 'The task could not be put to Claude Code: Not connected' }]);
  });

  it('ignores what is not a task', async () => {
    const { bridge, events } = wired();

    await bridge.receive('pong');
    await bridge.receive(JSON.stringify({ type: 'ask', id: 'ask-1' }));

    expect(events).toEqual([]);
  });
});
