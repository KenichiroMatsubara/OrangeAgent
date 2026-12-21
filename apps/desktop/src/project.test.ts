import { beforeEach, describe, expect, it } from 'vitest';

import { createProjectStore, front } from './project';

describe('what each project has its own of', () => {
  beforeEach(() => front.set('/a'));

  it('reads and changes the project in front, and leaves the others as they are', () => {
    const count = createProjectStore(0);
    count.set(3);
    front.set('/b');
    expect(count.get()).toBe(0);
    count.set((current) => current + 1);
    expect([count.at('/a').get(), count.at('/b').get()]).toEqual([3, 1]);
  });

  it('changes a project out of sight by its folder, telling only what shows it', () => {
    const word = createProjectStore('');
    const heard: string[] = [];
    word.at('/a').subscribe(() => heard.push('a'));
    word.at('/b').subscribe(() => heard.push('b'));
    word.at('/b').set('read');
    expect([word.get(), word.at('/b').get(), heard]).toEqual(['', 'read', ['b']]);
  });

  it('starts anew once a project is dropped, for whatever still shows it as well', () => {
    const word = createProjectStore('first');
    const own = word.at('/a');
    own.set('later');
    word.drop('/a');
    expect([own.get(), word.at('/a') === own]).toEqual(['first', true]);
  });
});
