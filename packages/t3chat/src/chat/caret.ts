/**
 * Takes the caret along when the focus leaves an editor. WebKit (the desktop app) leaves the
 * selection in the editor when a script moves the focus elsewhere, as an opened menu does, and
 * goes on typing there: the letters land in the draft, and the menu loses the keyboard to it. An
 * editor puts its own selection back when it is focused again.
 */
import { useEffect } from 'react';

const EDITOR = '[contenteditable="true"]';

const leave = (event: FocusEvent): void => {
  const selection = document.getSelection();
  const at = selection?.anchorNode ?? null;
  const editor = (at instanceof Element ? at : at?.parentElement ?? null)?.closest(EDITOR) ?? null;
  if (selection === null || editor === null) return;
  if (event.target instanceof Node && editor.contains(event.target)) return;
  selection.removeAllRanges();
};

export const useCaret = (): void => {
  useEffect(() => {
    document.addEventListener('focusin', leave);
    return () => document.removeEventListener('focusin', leave);
  }, []);
};
