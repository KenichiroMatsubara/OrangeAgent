/**
 * The history drawn as lanes. Commits come newest first; each row is given the lane its commit
 * sits in and the lines that cross the row: lanes passing through, lanes joining at the commit
 * (branches that came from it), and lines leaving it for its parents.
 */

export interface Line {
  /** The lane the line enters the row in, at the top, or the commit's own for one that starts at it. */
  readonly from: number;
  /** The lane it leaves in, at the bottom, or the commit's own for one that ends at it. */
  readonly to: number;
  readonly color: number;
}

export interface Row {
  readonly lane: number;
  readonly color: number;
  /** Lines from the row's top to its bottom, past the commit; one may change lane on the way. */
  readonly through: ReadonlyArray<Line>;
  /** Lines from the row's top to the commit. */
  readonly into: ReadonlyArray<Line>;
  /** Lines from the commit to the row's bottom. */
  readonly out: ReadonlyArray<Line>;
  /** How many lanes the row is wide. */
  readonly width: number;
}

interface Lane {
  /** The commit the lane is waiting for. */
  readonly hash: string;
  readonly color: number;
}

export interface Graph {
  readonly rows: ReadonlyArray<Row>;
  /** The lanes still open after the last row, to go on from when more commits are loaded. */
  readonly open: ReadonlyArray<Lane | null>;
  readonly colors: number;
}

interface Node {
  readonly hash: string;
  readonly parents: ReadonlyArray<string>;
}

export const EMPTY_GRAPH: Graph = { rows: [], open: [], colors: 0 };

const firstFree = (lanes: ReadonlyArray<Lane | null>): number => {
  const free = lanes.indexOf(null);
  return free < 0 ? lanes.length : free;
};

/** Lays out more commits after those already laid out. */
export const layGraph = (commits: ReadonlyArray<Node>, from: Graph = EMPTY_GRAPH): Graph => {
  const lanes: Array<Lane | null> = [...from.open];
  const rows: Row[] = [...from.rows];
  let colors = from.colors;
  for (const commit of commits) {
    const waiting = lanes.flatMap((lane, index) => (lane?.hash === commit.hash ? [index] : []));
    const lane = waiting[0] ?? firstFree(lanes);
    const color = lanes[lane]?.color ?? colors++;
    const into: Line[] = waiting.map((index) => ({ from: index, to: lane, color: lanes[index]?.color ?? color }));
    const through: Line[] = lanes.flatMap((open, index) => (open !== null && open.hash !== commit.hash ? [{ from: index, to: index, color: open.color }] : []));
    for (const index of waiting) lanes[index] = null;

    const out: Line[] = [];
    commit.parents.forEach((parent, order) => {
      const existing = lanes.findIndex((open) => open?.hash === parent);
      // The first parent is already waited for further right: that lane bends in under the commit,
      // so the line the commit is on stays where it is rather than stepping aside.
      if (order === 0 && existing > lane) {
        const bent = through.findIndex((line) => line.from === existing);
        const passing = through[bent];
        if (passing) through[bent] = { ...passing, to: lane };
        lanes[existing] = null;
        lanes[lane] = { hash: parent, color };
        out.push({ from: lane, to: lane, color });
        return;
      }
      if (existing >= 0) {
        out.push({ from: lane, to: existing, color: lanes[existing]?.color ?? color });
        return;
      }
      // The first parent carries the commit's own lane and colour on; another parent starts a lane of its own.
      const target = order === 0 ? lane : firstFree(lanes);
      const shade = order === 0 ? color : colors++;
      lanes[target] = { hash: parent, color: shade };
      out.push({ from: lane, to: target, color: shade });
    });
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
    const width = Math.max(lane + 1, lanes.length, ...into.map((line) => line.from + 1), ...through.map((line) => line.from + 1));
    rows.push({ lane, color, through, into, out, width });
  }
  return { rows, open: lanes, colors };
};
