/** The list laid over the screen to find one thing in by typing, as each of the screens that offers one fills it. */
import { type FoundRow, Seek } from '@mail/t3chat/parts';
import type { ReactElement, ReactNode } from 'react';

import { seekFor } from './overlay';

export type Found = FoundRow;

interface PaletteProps {
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly found: ReadonlyArray<Found>;
  /** What is said when nothing is found. */
  readonly none: string;
}

/** Text with the letters a query matched marked; `offset` is where the text begins in what was matched. */
export const lit = (text: string, offset: number, hits: ReadonlySet<number>): ReactNode =>
  text.split('').map((letter, index) => (hits.has(offset + index) ? <mark key={index}>{letter}</mark> : letter));

export const Palette = (props: PaletteProps): ReactElement => <Seek {...props} onClose={() => seekFor(null)} />;
