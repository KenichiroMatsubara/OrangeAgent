import { describe, expect, it } from 'vitest';

import { layGraph } from './graph';

describe('the history as lanes', () => {
  it('keeps a straight history in one lane', () => {
    const graph = layGraph([{ hash: 'c', parents: ['b'] }, { hash: 'b', parents: ['a'] }, { hash: 'a', parents: [] }]);
    expect(graph.rows.map((row) => row.lane)).toEqual([0, 0, 0]);
    expect(graph.rows[1]).toMatchObject({ into: [{ from: 0, to: 0 }], out: [{ from: 0, to: 0 }], through: [] });
    expect(graph.rows[2]?.out).toEqual([]);
    expect(graph.open).toEqual([]);
  });

  it('gives a merge\'s second parent a lane of its own, which joins back where the branch began', () => {
    // m merges f into the main line: m -> (b, f), f -> a, b -> a.
    const graph = layGraph([{ hash: 'm', parents: ['b', 'f'] }, { hash: 'f', parents: ['a'] }, { hash: 'b', parents: ['a'] }, { hash: 'a', parents: [] }]);
    expect(graph.rows.map((row) => row.lane)).toEqual([0, 1, 0, 0]);
    expect(graph.open).toEqual([]);
    expect(graph.rows[0]?.out.map((line) => line.to)).toEqual([0, 1]);
    // f sits in lane 1 while the main line passes in lane 0.
    expect(graph.rows[1]?.through.map((line) => line.from)).toEqual([0]);
    // b's parent is already waited for in lane 1: that lane bends in under b, and the main line stays in lane 0.
    expect(graph.rows[2]).toMatchObject({ through: [{ from: 1, to: 0, color: 1 }], out: [{ from: 0, to: 0, color: 0 }] });
    expect(graph.rows[3]).toMatchObject({ lane: 0, into: [{ from: 0, to: 0 }] });
  });

  it('goes on from where it stopped when more commits are loaded', () => {
    const first = layGraph([{ hash: 'c', parents: ['b'] }]);
    const whole = layGraph([{ hash: 'b', parents: [] }], first);
    expect(whole.rows).toHaveLength(2);
    expect(whole.rows[1]?.into).toEqual([{ from: 0, to: 0, color: 0 }]);
  });
});
