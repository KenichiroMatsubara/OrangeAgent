/**
 * What is laid over the screen: a menu at a point, a question in the middle (a name to type, a
 * yes or no, or a choice), and a list to find something in by typing. The browser pane is a window of its own above the page, so it is taken out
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

/** One way to go on from a question that has several. */
export interface Choice {
  readonly label: string;
  readonly value: string;
  readonly kind?: 'primary' | 'danger';
}

/** What is found by typing: a file to open, a branch to switch to, or a repository to bring to the front. */
export type Sought = 'files' | 'branches' | 'repositories';

export interface Question {
  readonly title: string;
  readonly body?: string;
  /** The text to start from when a name is asked for; left out, the question is a yes or no. */
  readonly value?: string;
  readonly placeholder?: string;
  readonly action: string;
  readonly danger?: boolean;
  /** The ways to go on, each answered by its value; left out, there is the one `action` names. */
  readonly choices?: ReadonlyArray<Choice>;
  readonly answer: (value: string | null) => void;
}

interface Overlay {
  readonly menu: Menu | null;
  readonly question: Question | null;
  /** What is being looked for by typing, if anything. */
  readonly sought: Sought | null;
}

export const overlay: Store<Overlay> = createStore<Overlay>({ menu: null, question: null, sought: null });

export const openMenu = (menu: Menu): void => overlay.set((current) => ({ ...current, menu }));
export const closeMenu = (): void => overlay.set((current) => (current.menu === null ? current : { ...current, menu: null }));

/** Opens a menu under the element a click came from. */
export const menuUnder = (element: Element, entries: ReadonlyArray<MenuEntry>, alignRight = false): void => {
  const rect = element.getBoundingClientRect();
  openMenu({ x: alignRight ? rect.right : rect.left, y: rect.bottom + 4, entries, alignRight });
};

/** Opens the list to find something in by typing; null closes it. */
export const seekFor = (sought: Sought | null): void => overlay.set((current) => ({ ...current, sought }));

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

/** Asks which way to go on; the value of the one chosen, or null when none was. */
export const askChoice = <T extends string>(question: { readonly title: string; readonly body?: string; readonly choices: ReadonlyArray<Choice & { readonly value: T }> }): Promise<T | null> =>
  new Promise((resolve) => {
    const answer = (value: string | null): void => {
      overlay.set((current) => ({ ...current, question: null }));
      resolve(question.choices.find((choice) => choice.value === value)?.value ?? null);
    };
    overlay.set((current) => ({ ...current, question: { ...question, action: '', answer } }));
  });

/** Whether anything is laid over the screen now. */
export const covered = (state: Overlay): boolean => state.menu !== null || state.question !== null || state.sought !== null;
