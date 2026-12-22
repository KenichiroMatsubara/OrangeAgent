/** How changes are drawn everywhere they are: in one column or two, and with or without changes of nothing but white space. Both are kept between runs. */
import { Columns2Icon, PilcrowIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { createStore, keep, kept, useStore, type Store } from './store';
import { IconButton } from './ui';

interface View {
  /** The file before at the left and after at the right. */
  readonly split: boolean;
  /** Leaves out changes of nothing but white space. */
  readonly blank: boolean;
}

const KEY = 'desk:diff:view';

export const view: Store<View> = createStore<View>({ split: false, blank: false, ...kept<Partial<View>>(KEY, {}) });

const change = (next: Partial<View>): void => {
  view.set((current) => ({ ...current, ...next }));
  keep(KEY, view.get());
};

export const ViewTools = (): ReactElement => {
  const { split, blank } = useStore(view, (current) => current);
  return (
    <>
      <IconButton label={split ? '1列で表示' : '左右に並べて表示'} active={split} onClick={() => change({ split: !split })}><Columns2Icon size={14} /></IconButton>
      <IconButton label={blank ? '空白だけの変更も表示' : '空白だけの変更を無視（その間、部分ごとのステージはできません）'} active={blank} onClick={() => change({ blank: !blank })}><PilcrowIcon size={14} /></IconButton>
    </>
  );
};
