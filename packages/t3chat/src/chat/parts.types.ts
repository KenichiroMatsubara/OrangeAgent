// What `@mail/t3chat/parts` exports, declared apart from the copied code (see surface.types.ts).
import type { ChangeEventHandler, ComponentPropsWithRef, FocusEventHandler, KeyboardEventHandler, ReactElement, ReactNode, RefObject } from 'react';

/** How much a button asks to be pressed: `quiet` is drawn only when pointed at. */
export type ButtonLook = 'outline' | 'primary' | 'danger' | 'danger-outline' | 'quiet' | 'quiet-danger';

/** A button's height: 28px, 24px, and for one that is only an icon 32px, 24px, or 20px. */
export type ButtonSize = 'normal' | 'small' | 'icon-large' | 'icon' | 'icon-small';

export interface ButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'title'> {
  readonly look?: ButtonLook;
  readonly size?: ButtonSize;
  /** Whether what the button turns on is on; left out, it turns nothing on. */
  readonly pressed?: boolean | undefined;
  /** What a pointer resting on the button, or the keyboard on it, is told. It is told of a disabled button too: why it cannot be pressed. */
  readonly hint?: string | undefined;
  /** The side of the button its hint is shown at; left out, above it. */
  readonly hintSide?: 'top' | 'right' | 'bottom' | 'left';
}

export interface FieldProps extends Omit<ComponentPropsWithRef<'input'>, 'size' | 'type'> {
  readonly type?: 'text' | 'search';
}

export interface AreaProps {
  readonly value: string;
  readonly rows?: number;
  readonly placeholder?: string;
  readonly className?: string;
  /** Code, or a message whose columns matter, is set in the fixed-width type. */
  readonly mono?: boolean;
  readonly 'aria-label'?: string;
  readonly onChange: ChangeEventHandler<HTMLTextAreaElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  readonly onBlur?: FocusEventHandler<HTMLTextAreaElement>;
}

export interface CheckProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly className?: string;
  readonly children: ReactNode;
}

export interface PickProps {
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
  readonly 'aria-label'?: string;
}

export type BadgeTone = 'plain' | 'accent' | 'info' | 'add' | 'remove';

export interface BadgeProps {
  readonly tone?: BadgeTone;
  readonly title?: string;
  readonly className?: string;
  /** Pressed, it does this; left out, the badge is only read. */
  readonly onPress?: () => void;
  readonly children: ReactNode;
}

export interface MenuRow {
  readonly label: string;
  readonly onSelect: () => void;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** What is shown at the row's right, such as a shortcut. */
  readonly hint?: string;
  readonly checked?: boolean;
}

export type MenuEntry = MenuRow | 'separator' | { readonly heading: string };

/** A menu opened at a point of the window rather than under a button of its own. */
export interface PointMenu {
  readonly x: number;
  readonly y: number;
  readonly entries: ReadonlyArray<MenuEntry>;
  /** Opens to the left of the point rather than the right. */
  readonly alignRight?: boolean;
}

export interface MenuProps {
  readonly menu: PointMenu | null;
  /** The menu was left, or a row of it chosen; it is told before the row does what it does. */
  readonly onClose: () => void;
}

export interface AskProps {
  readonly open: boolean;
  readonly title: string;
  readonly body?: string | undefined;
  /** What is asked for, under the words: a field to type in. */
  readonly children?: ReactNode;
  readonly actions: ReactNode;
  /** What takes the keyboard when the question opens. */
  readonly focus: RefObject<HTMLElement | null>;
  /** Enter in the field answers the question. */
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}

export interface FoundRow {
  readonly key: string;
  readonly icon?: ReactNode;
  readonly name: ReactNode;
  /** What is shown dimmed after the name. */
  readonly dim?: ReactNode;
  /** What is shown at the row's right. */
  readonly hint?: ReactNode;
  readonly choose: () => void;
}

export interface SeekProps {
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly found: ReadonlyArray<FoundRow>;
  /** What is said when nothing is found. */
  readonly none: string;
  readonly onClose: () => void;
}

export interface NoteProps {
  readonly kind: 'error' | 'done';
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export interface PartsFrameProps {
  readonly className?: string;
  readonly children: ReactNode;
}

/** What a screen made of these parts is inside: their styles, their colours, and the place their popups open in. One to a page. */
export declare const PartsFrame: (props: PartsFrameProps) => ReactElement;
export declare const Button: (props: ButtonProps) => ReactElement;
export declare const Field: (props: FieldProps) => ReactElement;
export declare const Area: (props: AreaProps) => ReactElement;
export declare const Check: (props: CheckProps) => ReactElement;
export declare const Pick: (props: PickProps) => ReactElement;
export declare const Badge: (props: BadgeProps) => ReactElement;
export declare const Key: (props: { readonly children: ReactNode }) => ReactElement;
export declare const MenuAt: (props: MenuProps) => ReactElement | null;
export declare const Ask: (props: AskProps) => ReactElement;
/** A list laid over the screen to find one thing in by typing: the arrows move, Enter chooses, Escape closes. */
export declare const Seek: (props: SeekProps) => ReactElement;
/** A short message over the screen, with a way to put it away. */
export declare const Note: (props: NoteProps) => ReactElement;
