/**
 * An answer's files, gathered under its last words (OrangeAgent's own file). The Worker shows a
 * file the moment the answer writes it, on the words being written then, or on a message of its
 * own when none are (apps/worker/src/timeline.ts, attachFile). An answer that wrote a file and
 * then went on to more calls left the file between them, above words that named it but did not
 * carry it. Once the answer has written words after a file, the file moves under the last of
 * them; a message left with neither words nor files is dropped.
 */
import type { TimelineEntry } from '~/session-logic';
import type { ChatAttachment } from '~/types';

type MessageEntry = Extract<TimelineEntry, { readonly kind: 'message' }>;

const isAnswer = (entry: TimelineEntry): entry is MessageEntry =>
  entry.kind === 'message' && entry.message.role === 'assistant' && entry.message.runId !== null;

/** The index of each run's last answer message. */
const lastAnswers = (entries: ReadonlyArray<TimelineEntry>): ReadonlyMap<string, number> => {
  const last = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (isAnswer(entry) && entry.message.runId !== null) last.set(entry.message.runId, index);
  });
  return last;
};

export const gatherAnswerFiles = (entries: ReadonlyArray<TimelineEntry>): ReadonlyArray<TimelineEntry> => {
  const last = lastAnswers(entries);
  const moved = new Map<string, ChatAttachment[]>();
  entries.forEach((entry, index) => {
    if (!isAnswer(entry) || entry.message.runId === null) return;
    const files = entry.message.attachments ?? [];
    if (files.length === 0 || last.get(entry.message.runId) === index) return;
    moved.set(entry.message.runId, [...moved.get(entry.message.runId) ?? [], ...files]);
  });
  if (moved.size === 0) return entries;
  return entries.flatMap((entry, index): TimelineEntry[] => {
    if (!isAnswer(entry) || entry.message.runId === null) return [entry];
    const earlier = moved.get(entry.message.runId);
    if (earlier === undefined) return [entry];
    if (last.get(entry.message.runId) !== index) {
      if ((entry.message.attachments?.length ?? 0) === 0) return [entry];
      const left: MessageEntry = { ...entry, message: { ...entry.message, attachments: [] } };
      return entry.message.text.trim() === '' && !entry.message.streaming ? [] : [left];
    }
    const seen = new Set<string>();
    const files = [...earlier, ...entry.message.attachments ?? []].filter((file) => {
      if (seen.has(file.id)) return false;
      seen.add(file.id);
      return true;
    });
    return [{ ...entry, message: { ...entry.message, attachments: files } }];
  });
};

/** The type an Artifact is shown in a conversation under, as a card that opens it. */
export const ARTIFACT_CARD_TYPE = 'application/vnd.orangeagent.artifact';

const ARTIFACT_PREFIX = 'artifact:';

/** The Artifact a card names, or null for any other file: its name is carried in the card's id. */
export const cardArtifact = (file: { readonly id: string; readonly name: string; readonly mimeType: string }): { readonly name: string; readonly title: string } | null =>
  file.mimeType === ARTIFACT_CARD_TYPE && file.id.startsWith(ARTIFACT_PREFIX) ? { name: file.id.slice(ARTIFACT_PREFIX.length), title: file.name } : null;

/** The Artifact a finished `artifact.write` call wrote, and the answer that wrote it, read from the call's own arguments. */
const writtenArtifact = (entry: TimelineEntry): { readonly runId: string; readonly name: string; readonly title: string } | null => {
  if (entry.kind !== 'work' || entry.entry.toolLifecycleStatus !== 'completed' || !entry.entry.runId) return null;
  const item = entry.entry.structuredPayload;
  if (item?.type !== 'dynamic_tool' || item.toolName !== 'artifact.write') return null;
  const input = item.input !== null && typeof item.input === 'object' ? item.input as { readonly name?: unknown; readonly title?: unknown } : null;
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name) return null;
  const title = typeof input?.title === 'string' && input.title.trim() ? input.title.trim() : name;
  return { runId: entry.entry.runId, name, title };
};

/**
 * An Artifact an answer wrote, offered under the answer's last words as a card that opens it, as
 * a file the answer wrote is. Nothing is kept for it in the conversation: the card is read from
 * the `artifact.write` call the answer made, once for each Artifact however often it was rewritten.
 */
export const gatherArtifacts = (entries: ReadonlyArray<TimelineEntry>): ReadonlyArray<TimelineEntry> => {
  const written = new Map<string, Map<string, string>>();
  for (const entry of entries) {
    const artifact = writtenArtifact(entry);
    if (artifact === null) continue;
    const ofRun = written.get(artifact.runId) ?? new Map<string, string>();
    ofRun.set(artifact.name, artifact.title);
    written.set(artifact.runId, ofRun);
  }
  if (written.size === 0) return entries;
  const last = lastAnswers(entries);
  return entries.map((entry, index): TimelineEntry => {
    if (!isAnswer(entry) || entry.message.runId === null || last.get(entry.message.runId) !== index) return entry;
    const ofRun = written.get(entry.message.runId);
    if (ofRun === undefined) return entry;
    const cards: ChatAttachment[] = [...ofRun].map(([name, title]) => ({ type: 'file', id: `${ARTIFACT_PREFIX}${name}`, name: title, mimeType: ARTIFACT_CARD_TYPE, sizeBytes: 1 }));
    return { ...entry, message: { ...entry.message, attachments: [...entry.message.attachments ?? [], ...cards] } };
  });
};
