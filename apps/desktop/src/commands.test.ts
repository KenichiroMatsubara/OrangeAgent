import { describe, expect, it } from 'vitest';

import { askCommands, commandsIn } from './commands';

describe('commandsIn', () => {
  it('reads the commands the agent lists, without where each is kept', () => {
    const line = {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'one',
        response: {
          commands: [
            { name: 'tdd', description: 'Test-driven development. (user)', argumentHint: '' },
            { name: 'conductor', description: '指揮役モード。 (project)', argumentHint: '<やりたいこと>' },
            { name: 'review', description: 'Review a pull request (plugin:tools)' },
            { name: 'bare' },
            { name: '  ', description: 'no name' },
          ],
        },
      },
    };
    expect(commandsIn(line)).toEqual([
      { name: 'tdd', description: 'Test-driven development.' },
      { name: 'conductor', description: '指揮役モード。', hint: '<やりたいこと>' },
      { name: 'review', description: 'Review a pull request' },
      { name: 'bare' },
    ]);
  });

  it('keeps a description that only mentions a place in its words', () => {
    const line = { type: 'control_response', response: { response: { commands: [{ name: 'a', description: 'Runs for the (user) each day' }] } } };
    expect(commandsIn(line)).toEqual([{ name: 'a', description: 'Runs for the (user) each day' }]);
  });

  it('reads nothing from any other line', () => {
    expect(commandsIn({ type: 'system', subtype: 'init', slash_commands: ['tdd'] })).toBeNull();
    expect(commandsIn({ type: 'control_response', response: { subtype: 'success', response: {} } })).toBeNull();
    expect(commandsIn({ type: 'control_response', response: { subtype: 'error', error: 'no' } })).toBeNull();
  });

  it('asks as the agent expects to be asked', () => {
    expect(askCommands('one')).toEqual({ type: 'control_request', request_id: 'one', request: { subtype: 'initialize' } });
  });
});
