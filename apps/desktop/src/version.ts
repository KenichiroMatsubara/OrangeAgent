/**
 * What is said of a new build of the app: the words of its button, and what restarting into it
 * ends. Apart from the button (update.tsx), so they read nothing of the app.
 */
export interface Update {
  readonly running: string;
  /** The version of the build on disk, when it is not the one running. */
  readonly newer: string | null;
}

/** What the button says it will do, naming both builds. */
export const updateLabel = (found: Update): string =>
  found.newer === found.running
    ? `新しいビルド（${found.newer}）が入りました。押すと再起動して切り替えます`
    : `OrangeDesk ${found.newer ?? ''} が入りました（いまは ${found.running}）。押すと再起動して切り替えます`;

/** What ends when the app restarts, in words, or null when nothing is running. */
export const whatEnds = (answering: number, running: number): string | null => {
  const parts = [
    answering > 0 ? `答えを書いている会話 ${answering} 件` : null,
    running > 0 ? `動いているターミナル ${running} 個` : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : `${parts.join('と')}は、ここで止まります。会話はそのまま残ります。`;
};
