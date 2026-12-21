import { describe, expect, it } from 'vitest';

import { addressesOf } from './config.ts';
import { UsageError, bodyOf, readWords } from './words.ts';

describe('a command line', () => {
  it('reads a string, a JSON value, and a query parameter by how each is joined to its name', () => {
    const words = readWords(['contacts', 'name=田中', 'tags:=["a","b"]', 'limit==5', 'note=a=b']);

    expect(words.plain).toEqual(['contacts']);
    expect(words.fields).toEqual({ name: '田中', tags: ['a', 'b'], note: 'a=b' });
    expect(words.query).toEqual({ limit: '5' });
  });

  it('keeps a number written with = a string, since only := says it is JSON', () => {
    expect(readWords(['due=2026', 'count:=3']).fields).toEqual({ due: '2026', count: 3 });
  });

  it('reads the options that take a value, and takes any other as a flag', () => {
    const words = readWords(['--data', '{"a":1}', '--file', 'a.pdf', '--out', 'b', '--raw', 'x']);

    expect(words).toMatchObject({ data: '{"a":1}', file: 'a.pdf', out: 'b', plain: ['x'] });
    expect([...words.flags]).toEqual(['raw']);
  });

  it('refuses a := that is not JSON and an option left without its value, saying which', () => {
    expect(() => readWords(['count:=three'])).toThrow(UsageError);
    expect(() => readWords(['--out'])).toThrow('--out needs a value.');
  });

  it('lays each field over --data, and sends nothing when there is neither', () => {
    expect(bodyOf(readWords(['b=2']), '{"a":1,"b":0}')).toEqual({ a: 1, b: '2' });
    expect(bodyOf(readWords(['a=1']), null)).toEqual({ a: '1' });
    expect(bodyOf(readWords([]), null)).toBeNull();
    expect(bodyOf(readWords([]), '[1,2]')).toEqual([1, 2]);
    expect(() => bodyOf(readWords([]), 'nope')).toThrow(UsageError);
  });
});

describe('the addresses an MCP Server address stands for', () => {
  it('are the Account’s API, its MCP Server, and where a Login Code is exchanged', () => {
    expect(addressesOf('https://orange.example/api/public/organizations/org-1/mcp')).toEqual({
      server: 'https://orange.example/api/public/organizations/org-1/mcp',
      api: 'https://orange.example/api/organizations/org-1/',
      exchange: 'https://orange.example/api/public/organizations/org-1/operator-tokens',
      origin: 'https://orange.example',
    });
  });

  it('are none for an address that is not an MCP Server’s', () => {
    expect(addressesOf('https://orange.example/')).toBeNull();
    expect(addressesOf('not a url')).toBeNull();
    expect(addressesOf('ftp://orange.example/api/public/organizations/org-1/mcp')).toBeNull();
  });
});
