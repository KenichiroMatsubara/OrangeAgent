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
