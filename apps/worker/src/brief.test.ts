import { describe, expect, it } from 'vitest';
import { brief } from './brief';

/** The twelve tools an Operator Token holds on an Account with no mailbox and no browser. */
const OUTSIDE = [
  'query_scheduled_events', 'query_contacts', 'query_attendance', 'activate_skill', 'read_skill_resource', 'web_search',
  'memory_search', 'channel_send', 'reminder_schedule', 'skill_write', 'skill_delete_file', 'memory_add',
];

const person = { name: '松原', email: 'someone@example.com' };

describe('brief', () => {
  it('names exactly the tools the key is offered, by the names the client calls them by', () => {
    const told = brief({ tools: OUTSIDE, person, key: null, memories: [], skills: [] });
    expect(told).toContain(`This server offers exactly these tools: ${OUTSIDE.join(', ')}.`);
    expect(told).toContain('memory_search');
    expect(told).toContain('memory_add');
    expect(told).toContain('Before you call channel_send or reminder_schedule, show');
    for (const absent of ['mail.', 'mail_', 'drive', 'calendar', 'tasks.', 'meet', 'code.run', 'agent.run', 'skill.save_file', 'memory.add']) {
      expect(told).not.toContain(absent);
    }
  });

  it('says whose Account it is and carries their standing preferences', () => {
    const told = brief({ tools: OUTSIDE, person, key: null, memories: ['返事は短く'], skills: [{ name: 'office-files', description: 'Office ファイルを作る' }] });
    expect(told).toContain('松原 (someone@example.com)');
    expect(told).toContain('- 返事は短く');
    expect(told).toContain('- office-files: Office ファイルを作る');
  });

  it('leaves how the client thinks and when it asks to the client', () => {
    const told = brief({ tools: OUTSIDE, person, key: null, memories: [], skills: [] });
    expect(told).not.toContain('think in');
    expect(told).not.toContain('without asking');
    expect(told).not.toMatch(/\bmembers?\b/iu);
  });

  it('tells a key without Memory nothing of it', () => {
    const told = brief({ tools: ['web_search'], person: null, key: '集計エージェント', memories: [], skills: [] });
    expect(told).toContain('集計エージェント');
    expect(told).not.toContain('Memory holds');
    expect(told).not.toContain('memory_add');
  });

  it('stays short enough for a client to take whole', () => {
    const told = brief({ tools: OUTSIDE, person, key: null, memories: Array.from({ length: 20 }, (_, index) => `好み${index}`), skills: [] });
    expect(told.length).toBeLessThan(4000);
  });
});
