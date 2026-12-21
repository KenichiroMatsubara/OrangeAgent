import { describe, expect, it } from 'vitest';

import { addressesOf, answeredLine, askOf, refusedLine, retryAfter, stateLine } from './link';

describe('the addresses an Account’s MCP Server address stands for', () => {
  it('are where a Login Code is exchanged and where this computer’s socket is taken', () => {
    expect(addressesOf(' https://orange.example/api/public/organizations/org-1/mcp ')).toEqual({
      server: 'https://orange.example/api/public/organizations/org-1/mcp',
      exchange: 'https://orange.example/api/public/organizations/org-1/operator-tokens',
      socket: 'wss://orange.example/api/public/organizations/org-1/local',
    });
    expect(addressesOf('http://localhost:8787/api/public/organizations/org-1/mcp')?.socket).toBe('ws://localhost:8787/api/public/organizations/org-1/local');
  });

  it('are none for an address that is not an MCP Server’s', () => {
    expect(addressesOf('https://orange.example/')).toBeNull();
    expect(addressesOf('orange')).toBeNull();
  });
});

describe('a task as it arrives', () => {
  it('is its id, its words, and the conversation to go on with when it names one', () => {
    expect(askOf('{"type":"ask","id":"a","task":"ビルドして"}')).toEqual({ id: 'a', task: 'ビルドして', conversation: null });
    expect(askOf('{"type":"ask","id":"a","task":"続き","conversation":"c-1"}')).toEqual({ id: 'a', task: '続き', conversation: 'c-1' });
  });

  it('is nothing for anything else the socket carries', () => {
    expect(askOf('pong')).toBeNull();
    expect(askOf('{"type":"ask","id":1}')).toBeNull();
    expect(askOf('{"type":"state"}')).toBeNull();
  });
});

describe('what is answered when an answer ends', () => {
  it('is the agent’s words, the conversation it worked in, and what it cost', () => {
    expect(JSON.parse(answeredLine('a', 'c-1', { kind: 'completed', text: ' できました。 ', failure: null, costUsd: 0.42 }))).toEqual({
      type: 'answer', id: 'a', conversation: 'c-1', text: 'できました。', costUsd: 0.42,
    });
  });

  it('says so when the agent finished without words, and leaves the cost out when the agent did not say it', () => {
    const answered = JSON.parse(answeredLine('a', 'c-1', { kind: 'completed', text: '', failure: null, costUsd: null })) as Record<string, unknown>;

    expect(answered['text']).toContain('答えの文はありませんでした');
    expect(answered).not.toHaveProperty('costUsd');
  });

  it('is why there is no answer when it failed or was stopped here', () => {
    expect(JSON.parse(answeredLine('a', 'c-1', { kind: 'failed', text: '', failure: 'ログインが切れています。', costUsd: null }))).toEqual({ type: 'answer', id: 'a', error: 'ログインが切れています。' });
    expect(JSON.parse(answeredLine('a', 'c-1', { kind: 'interrupted', text: '途中', failure: null, costUsd: 0.1 }))).toMatchObject({ error: expect.stringContaining('止められました') });
    expect(JSON.parse(refusedLine('a', '上限です'))).toEqual({ type: 'answer', id: 'a', error: '上限です' });
  });
});

describe('what this computer says of itself', () => {
  it('is its name, the app, and the month’s budget', () => {
    const budget = { month: '2026-12', limitUsd: 20, spentUsd: 1.5 };

    expect(JSON.parse(stateLine({ name: '書斎の Mac', app: 'OrangeDesk 0.5.0', budget }))).toEqual({ type: 'state', name: '書斎の Mac', app: 'OrangeDesk 0.5.0', budget });
  });
});

describe('connecting again', () => {
  it('waits a second, then twice as long each time, up to a minute', () => {
    expect([1, 2, 3, 4, 7, 20].map(retryAfter)).toEqual([1000, 2000, 4000, 8000, 60_000, 60_000]);
  });
});
