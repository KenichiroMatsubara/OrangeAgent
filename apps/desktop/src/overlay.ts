/**
 * What is laid over the screen: a menu at a point, and a question in the middle (a name to type,
 * or a yes or no). The browser pane is a window of its own above the page, so it is taken out
 * of sight for as long as anything is laid over the screen.
 */
import { createStore, type Store } from './store';

export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** What is shown at the row's right, such as a shortcut. */
  readonly hint?: string;
  readonly checked?: boolean;
}

export type MenuEntry = MenuItem | 'separator' | { readonly heading: string };

export interface Menu {
  readonly x: number;
  readonly y: number;
  readonly entries: ReadonlyArray<MenuEntry>;
  /** Opens to the left of the point rather than the right. */
  readonly alignRight?: boolean;
}

export interface Question {
  readonly title: string;
  readonly body?: string;
  /** The text to start from when a name is asked for; left out, the question is a yes or no. */
  readonly value?: string;
  readonly placeholder?: string;
  readonly action: string;
  readonly danger?: boolean;
  readonly answer: (value: string | null) => void;
}

interface Overlay {
  readonly menu: Menu | null;
  readonly question: Question | null;
  /** Whether the finder is open. */
  readonly finder: boolean;
}

export const overlay: Store<Overlay> = createStore<Overlay>({ menu: null, question: null, finder: false });

export const openMenu = (menu: Menu): void => overlay.set((current) => ({ ...current, menu }));
export const closeMenu = (): void => overlay.set((current) => (current.menu === null ? current : { ...current, menu: null }));

/** Opens a menu under the element a click came from. */
export const menuUnder = (element: Element, entries: ReadonlyArray<MenuEntry>, alignRight = false): void => {
  const rect = element.getBoundingClientRect();
  openMenu({ x: alignRight ? rect.right : rect.left, y: rect.bottom + 4, entries, alignRight });
};

export const setFinder = (finder: boolean): void => overlay.set((current) => ({ ...current, finder }));

/** Asks for a line of text; null when the person gave none. */
export const askText = (question: Omit<Question, 'answer' | 'value'> & { readonly value?: string }): Promise<string | null> =>
  new Promise((resolve) => {
    const answer = (value: string | null): void => {
      overlay.set((current) => ({ ...current, question: null }));
      resolve(value === null || value.trim() === '' ? null : value.trim());
    };
    overlay.set((current) => ({ ...current, question: { ...question, value: question.value ?? '', answer } }));
  });

/** Asks a yes or no. */
export const askConfirm = (question: Omit<Question, 'answer' | 'value' | 'placeholder'>): Promise<boolean> =>
  new Promise((resolve) => {
    const answer = (value: string | null): void => {
      overlay.set((current) => ({ ...current, question: null }));
      resolve(value !== null);
    };
    overlay.set((current) => ({ ...current, question: { ...question, answer } }));
  });

/** Whether anything is laid over the screen now. */
export const covered = (state: Overlay): boolean => state.menu !== null || state.question !== null || state.finder;
