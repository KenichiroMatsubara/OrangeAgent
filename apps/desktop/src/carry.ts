/**
 * What an answer leaves for the answers after it (尺取), for an agent whose context the app does
 * not hold: the harness's rule (`@mail/harness`, which OrangeAgent's own engine follows on the
 * Worker) applied to Claude Code's record of a session. The agent goes on from whichever session
 * it is told to resume, so the app writes a session of its own, the same but for the answers that
 * ended since: of each, only what its level keeps. Every line kept keeps its id, so a place in
 * the session the app remembers (an answer to rewind to or continue from) is still there.
 *
 * A session is carried when the agent's process is next started, never while it runs: the
 * process holds the conversation itself, and anything it runs in the background, until then.
 *
 * Every function here is pure.
 */
import { carryKeeps, carryOpening, type CarryKept, type CarryLevel, type CarryPart } from '@mail/harness';

/** One answer that ended: the messages of the session it lies between, and the level it is carried at. */
export interface CarriedTurn {
  /** The message before the answer's first; null when the session begins with the answer. */
  readonly before: string | null;
  /** The answer's last message. */
  readonly after: string;
  readonly level: CarryLevel;
}

export interface CarriedSession {
  /** The new session's record. */
  readonly text: string;
  /** Each message left out, by its id, and the message kept before it, which stands in its place. */
  readonly gone: ReadonlyMap<string, string | null>;
}

/** Claude Code's tools that only read: a call of one is left out wherever the calls that read are. Any other tool is taken to write or act. */
const READS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'NotebookRead', 'BashOutput', 'TaskOutput', 'TodoRead', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);

/**
 * The tools whose result is kept whole wherever its call is: an edit's is a line, a subagent's is
 * already what it found in brief, and a tool search's is the tools it loaded. Every other
 * result is a report of what a call saw, a command's output among them, and is cut as one.
 */
const WHOLE: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'Skill', 'ToolSearch', 'TodoWrite', 'AskUserQuestion', 'ExitPlanMode']);

type Json = Record<string, unknown>;

const record = (value: unknown): Json | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : null);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** A result's words, cut to their opening; a picture it handed is left out, and anything else it holds (a tool it loaded) keeps the result whole. */
const opening = (content: unknown): unknown => {
  if (typeof content === 'string') return carryOpening(content);
  if (!Array.isArray(content)) return content;
  const parts = content.map(record);
  if (parts.some((part) => part === null || (part['type'] !== 'text' && part['type'] !== 'image'))) return content;
  const words = parts.flatMap((part) => (part?.['type'] === 'text' ? [text(part['text']) ?? ''] : [])).join('\n');
  const pictures = parts.filter((part) => part?.['type'] === 'image').length;
  return `${carryOpening(words)}${pictures ? `\n[OrangeAgent: this result handed ${pictures} picture${pictures > 1 ? 's' : ''}, not carried into later turns.]` : ''}`;
};

/**
 * The session `from`, as a session `to` in which each of `turns` keeps only what its level
 * keeps; null when no line of it changes, and the agent goes on from the session as it is.
 * A turn whose messages the record does not hold is left as it is.
 */
export const carrySession = (input: { text: string; from: string; to: string; turns: ReadonlyArray<CarriedTurn> }): CarriedSession | null => {
  const raw = input.text.split('\n');
  const lines = raw.map((line): Json | null => {
    if (!line.trim()) return null;
    try {
      return record(JSON.parse(line) as unknown);
    } catch {
      return null;
    }
  });
  /** Whether a line is a message of the conversation itself; a subagent's are its own. */
  const spoken = (line: Json | null): line is Json =>
    line !== null && (line['type'] === 'user' || line['type'] === 'assistant') && line['isSidechain'] !== true && text(line['uuid']) !== null;
  const at = new Map<string, number>();
  lines.forEach((line, index) => {
    if (spoken(line)) at.set(text(line['uuid']) ?? '', index);
  });
  // The level each line is carried at; a line in no turn named is left as it is.
  const levels = new Map<number, CarryLevel>();
  for (const turn of input.turns) {
    const first = turn.before === null ? 0 : (at.get(turn.before) ?? -2) + 1;
    const last = at.get(turn.after) ?? -1;
    if (first < 0 || last < first) continue;
    for (let index = first; index <= last; index += 1) if (spoken(lines[index] ?? null)) levels.set(index, turn.level);
  }
  if (!levels.size) return null;

  // Each call's tool, and whether its call is kept, so a result is never left without its call nor a call without its result.
  const calls = new Map<string, { tool: string; kept: boolean }>();
  const gone = new Map<string, string | null>();
  const stand = (id: string | null): string | null => {
    let current = id;
    while (current !== null && gone.has(current)) current = gone.get(current) ?? null;
    return current;
  };
  let changed = false;
  const written: string[] = [];
  raw.forEach((source, index) => {
    const line = lines[index] ?? null;
    if (line === null) {
      written.push(source);
      return;
    }
    const level = levels.get(index);
    const next: Json = { ...line };
    let touched = false;
    // A message left out before this one is stood in for by the message kept before it.
    for (const key of ['parentUuid', 'logicalParentUuid', 'leafUuid', 'sourceToolAssistantUUID']) {
      const named = text(line[key]);
      if (named !== null && gone.has(named)) {
        next[key] = stand(named);
        touched = true;
      }
    }
    const message = level === undefined ? null : record(line['message']);
    const content = message?.['content'];
    if (level !== undefined && message !== null && Array.isArray(content)) {
      const keeps = (part: CarryPart): CarryKept => carryKeeps(level, part);
      const kept: unknown[] = [];
      let cut = false;
      for (const block of content) {
        const part = record(block);
        const type = part?.['type'];
        if (part === null || (line['type'] === 'user' && type !== 'tool_result')) {
          // The person's own words and pictures are always kept.
          kept.push(block);
          continue;
        }
        if (type === 'thinking' || type === 'redacted_thinking') {
          if (keeps('reasoning') === 'nothing') cut = true;
          else kept.push(block);
          continue;
        }
        if (type === 'tool_use') {
          const tool = text(part['name']) ?? '';
          const stays = keeps(READS.has(tool) ? 'read_call' : 'act_call') !== 'nothing';
          calls.set(text(part['id']) ?? '', { tool, kept: stays });
          if (stays) kept.push(block);
          else cut = true;
          continue;
        }
        if (type === 'tool_result') {
          const call = calls.get(text(part['tool_use_id']) ?? '');
          // A result whose call this record does not hold is left as it is.
          if (!call) {
            kept.push(block);
            continue;
          }
          if (!call.kept) {
            cut = true;
            continue;
          }
          const asked = keeps(WHOLE.has(call.tool) ? 'act_result' : 'read_result');
          // Its call is kept, so the result is too: at the least its opening.
          const much = asked === 'nothing' ? 'opening' : asked;
          if (much === 'whole') {
            kept.push(block);
            continue;
          }
          const short = opening(part['content']);
          if (short === part['content']) kept.push(block);
          else {
            kept.push({ ...part, content: short });
            cut = true;
          }
          continue;
        }
        kept.push(block);
      }
      if (cut) {
        touched = true;
        if (!kept.length) {
          gone.set(text(line['uuid']) ?? '', stand(text(line['parentUuid'])));
          changed = true;
          return;
        }
        next['message'] = { ...message, content: kept };
        // What the screen of Claude Code's own shows of a result is the whole of it again; the record carried holds only what is kept.
        if (line['type'] === 'user') delete next['toolUseResult'];
      }
    }
    if (touched) changed = true;
    written.push(touched ? JSON.stringify(next) : source);
  });
  if (!changed) return null;
  return { text: written.join('\n').split(input.from).join(input.to), gone };
};
