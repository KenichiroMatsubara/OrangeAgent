import { describe, expect, it } from 'vitest';
import { guidance } from './guidance';

describe('guidance', () => {
    const told = guidance('');
    expect(told).toContain('a note OrangeAgent adds in brackets such as [OrangeAgent: …]');
  });
});
