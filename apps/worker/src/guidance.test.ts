import { describe, expect, it } from 'vitest';
import { guidance } from './guidance';

describe('guidance', () => {
  it('answers and thinks in the language of the person\'s own words, never in that of OrangeAgent\'s English notes', () => {
    const told = guidance({ tools: [], skills: '' });
    expect(told).toContain('Answer in the language of the person\'s own words');
    expect(told).toContain('a note OrangeAgent adds in brackets such as [OrangeAgent: …]');
    expect(told).toContain('when the person writes in Japanese, answer in Japanese and think in Japanese.');
  });

  it('names only the tools the answer is offered', () => {
    const told = guidance({ tools: ['memory.search', 'memory.add', 'web.search', 'channel.send'], skills: '' });
    expect(told).toContain('memory.search');
    expect(told).toContain('memory.add');
    expect(told).toContain('web.search reads any page');
    expect(told).toContain('Before you call channel.send');
    for (const absent of ['mail.search', 'mail.draft', 'drive.trash', 'tasks.search', 'meet.read', 'skill.write', 'code.run', 'agent.run']) {
      expect(told).not.toContain(absent);
    }
  });

  it('tells a run with a mailbox what its Google tools reach', () => {
    const told = guidance({ tools: ['mail.search', 'mail.read', 'mail.draft', 'drive.trash', 'tasks.search', 'tasks.create', 'tasks.update'], skills: '' });
    expect(told).toContain('mail.search searches the Account\'s whole Gmail mailbox');
    expect(told).toContain('mail.draft');
    expect(told).toContain('OrangeAgent のゴミ箱');
    expect(told).toContain('look with tasks.search for a Task');
  });

  it('speaks of the person the Account belongs to', () => {
    const told = guidance({ tools: ['memory.search', 'memory.add', 'skill.write', 'agent.run', 'query_contacts'], skills: '' });
    expect(told).toContain('the person');
  });
});
