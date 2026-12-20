/**
 * The commands and Skills Claude Code takes when a message begins with `/` and a name. The agent
 * lists them itself, when asked as it starts (`initialize`), so the list holds exactly what it
 * would take in this project: the person's own Skills, the project's, and those of its plugins.
 */
import type { ChatCommand } from '@mail/t3chat';

type Json = Readonly<Record<string, unknown>>;

const record = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const string = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** What the agent is asked as it starts, so that it lists its commands. */
export const askCommands = (requestId: string): Json => ({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } });

// The agent ends each description with where the command is kept, which says nothing of what it does.
const KEPT_IN = /\s*\((?:user|project|local|managed|bundled|plugin(?::[^)]*)?)\)$/;

/** The commands a line of the agent's lists, or null when the line is not its answer to `askCommands`. */
export const commandsIn = (event: Json): ReadonlyArray<ChatCommand> | null => {
  if (event['type'] !== 'control_response') return null;
  const listed = record(record(event['response'])['response'])['commands'];
  if (!Array.isArray(listed)) return null;
  return listed.flatMap((entry) => {
    const command = record(entry);
    const name = string(command['name']);
    const description = string(command['description']).replace(KEPT_IN, '');
    const hint = string(command['argumentHint']);
    return name ? [{ name, ...(description ? { description } : {}), ...(hint ? { hint } : {}) }] : [];
  });
};
