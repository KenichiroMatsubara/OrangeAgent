/**
 * Where the copied popups (menus, tooltips, questions) open. The copy keeps one such place for the
 * whole page (`chatPortalContainer`). The chat brings its own, unless the screen it is on is made
 * of the same parts (parts.tsx): then that screen's place serves both, since a popup of the
 * screen's opened inside the chat would be kept inside the chat's column, and lost with it.
 */
import { createContext, useCallback } from 'react';

import { chatPortalContainer } from '~/components/ui/portalContainer';

/** Whether the screen around is made of the copied parts, and holds the place popups open in. */
export const InParts = createContext(false);

/** The ref of the element popups open in, for as long as it is on the page. */
export const usePopups = (): ((element: HTMLDivElement | null) => (() => void) | undefined) =>
  useCallback((element: HTMLDivElement | null) => {
    if (element === null) return undefined;
    chatPortalContainer.current = element;
    return () => {
      if (chatPortalContainer.current === element) chatPortalContainer.current = null;
    };
  }, []);
