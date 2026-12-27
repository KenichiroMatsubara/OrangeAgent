/**
 * What the chat lays over the screen by itself (its dialogs, menus and lists), which `overlay.ts`
 * does not know of. The browser pane is a window above the page, so where one of them reaches its
 * place, the pane has to leave.
 */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const LAID = ['dialog-popup', 'command-dialog-popup', 'menu-popup', 'popover-popup', 'select-popup', 'combobox-popup', 'autocomplete-popup']
  .map((slot) => `[data-slot="${slot}"]`)
  .join(', ');

/** Whether two boxes share any of the screen; ones that only touch do not. */
export const meets = (one: Box, other: Box): boolean =>
  one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;

/** Whether anything laid over the screen reaches an element. */
export const reached = (element: Element): boolean => {
  const box = element.getBoundingClientRect();
  return [...document.querySelectorAll(LAID)].some((laid) => meets(box, laid.getBoundingClientRect()));
};
