import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement, useRef, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { chatPortalContainer } from '~/components/ui/portalContainer';

import { Area, Ask, Badge, Button, Check, Field, MenuAt, Note, PartsFrame, Pick, Seek } from './parts.tsx';
import type { FoundRow, PointMenu } from './parts.types.ts';

beforeAll(() => {
  window.matchMedia = (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  });
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the caret', () => {
  it('leaves an editor with the focus, and stays while the focus is inside it', () => {
    render(<PartsFrame><div contentEditable="true" suppressContentEditableWarning data-testid="draft">下書き<a href="#top">リンク</a></div><button type="button">外</button></PartsFrame>);
    const draft = screen.getByTestId('draft');
    // The event alone, as WebKit has it: jsdom's own focus would move the selection along.
    document.getSelection()?.collapse(draft.firstChild, 2);
    fireEvent.focusIn(screen.getByRole('link', { name: 'リンク' }));
    expect(document.getSelection()?.anchorNode).toBe(draft.firstChild);
    fireEvent.focusIn(screen.getByRole('button', { name: '外' }));
    expect(document.getSelection()?.rangeCount).toBe(0);
  });
});

describe('a button', () => {
  it('does nothing while disabled, and still says why', async () => {
    const press = vi.fn();
    render(<PartsFrame><Button disabled hint="競合が残っています" onClick={press}>続ける</Button></PartsFrame>);
    const button = screen.getByRole('button', { name: '続ける' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(press).not.toHaveBeenCalled();
    act(() => button.focus());
    await waitFor(() => expect(screen.getByText('競合が残っています')).toBeTruthy());
  });

  it('does not send its form while disabled with a hint', () => {
    const send = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(<PartsFrame><form onSubmit={send}><Button type="submit" disabled hint="まだです">送る</Button></form></PartsFrame>);
    fireEvent.click(screen.getByRole('button', { name: '送る' }));
    expect(send).not.toHaveBeenCalled();
  });

  it('says whether what it turns on is on, and leaves that to aria-selected on a tab', () => {
    render(<PartsFrame><Button pressed>印</Button><Button role="tab" aria-selected pressed>変更</Button></PartsFrame>);
    expect(screen.getByRole('button', { name: '印' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('tab', { name: '変更' }).hasAttribute('aria-pressed')).toBe(false);
  });
});

describe('fields', () => {
  it('hand over what is typed, checked, and pressed', async () => {
    const user = userEvent.setup();
    const typed = vi.fn();
    const lines = vi.fn();
    const checked = vi.fn();
    const pressed = vi.fn();
    render(
      <PartsFrame>
        <Field aria-label="名前" value="" onChange={(event) => typed(event.target.value)} />
        <Area aria-label="本文" value="" rows={4} onChange={(event) => lines(event.target.value)} />
        <Check checked={false} onChange={checked}>すべてのブランチ</Check>
        <Badge onPress={pressed}>main</Badge>
      </PartsFrame>,
    );
    await user.type(screen.getByLabelText('名前'), 'a');
    await user.type(screen.getByLabelText('本文'), 'b');
    await user.click(screen.getByText('すべてのブランチ'));
    await user.click(screen.getByRole('button', { name: 'main' }));
    expect(typed).toHaveBeenCalledWith('a');
    expect(lines).toHaveBeenCalledWith('b');
    expect(screen.getByLabelText('本文').tagName).toBe('TEXTAREA');
    expect(checked).toHaveBeenCalledWith(true);
    expect(pressed).toHaveBeenCalledOnce();
  });

  it('shows the chosen option by its label', () => {
    render(<PartsFrame><Pick aria-label="モード" value="auto" options={[{ value: 'ask', label: '要承認' }, { value: 'auto', label: '自動' }]} onChange={() => undefined} /></PartsFrame>);
    expect(screen.getByRole('combobox', { name: 'モード' }).textContent).toContain('自動');
  });
});

/** A screen that opens `first`, and whatever a row of it opens. */
const MenuScreen = ({ first }: { readonly first: (open: (menu: PointMenu) => void) => PointMenu }): ReactElement => {
  const [menu, setMenu] = useState<PointMenu | null>(null);
  return (
    <PartsFrame>
      <button type="button" onClick={() => setMenu(first(setMenu))}>開く</button>
      <MenuAt menu={menu} onClose={() => setMenu(null)} />
    </PartsFrame>
  );
};

describe('a menu at a point', () => {
  it('leaves room for a mark only where a row can have one', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<MenuScreen first={() => ({ x: 10, y: 10, entries: [{ label: 'コピー', onSelect: () => undefined }] })} />);
    await user.click(screen.getByText('開く'));
    expect((await screen.findByRole('menuitem', { name: 'コピー' })).hasAttribute('data-inset')).toBe(false);
    unmount();
    render(<MenuScreen first={() => ({ x: 10, y: 10, entries: [{ label: '名前順', checked: true, onSelect: () => undefined }, { label: 'コピー', onSelect: () => undefined }] })} />);
    await user.click(screen.getByText('開く'));
    expect((await screen.findByRole('menuitem', { name: 'コピー' })).hasAttribute('data-inset')).toBe(true);
  });

  it('opens inside the frame, moves by the arrows, and does what the chosen row does', async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    const { container } = render(<MenuScreen first={() => ({ x: 10, y: 10, entries: [{ heading: '並べ方' }, { label: '名前順', checked: true, onSelect: () => chosen('name') }, 'separator', { label: '新しい順', checked: false, onSelect: () => chosen('new') }] })} />);
    await user.click(screen.getByText('開く'));
    const menu = await screen.findByRole('menu');
    expect(container.querySelector('.t3chat')?.contains(menu)).toBe(true);
    expect(screen.getByRole('menuitemcheckbox', { name: '名前順' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    await user.keyboard('{ArrowDown}{ArrowDown}');
    const at = document.activeElement?.textContent;
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(at).toBe('新しい順');
    expect(chosen).toHaveBeenCalledExactlyOnceWith('new');
  });

  it('leaves a disabled row alone, and closes by Escape with the keyboard back where it was', async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(<MenuScreen first={() => ({ x: 0, y: 0, entries: [{ label: '削除', danger: true, disabled: true, onSelect: chosen }, { label: '複製', onSelect: chosen }] })} />);
    await user.click(screen.getByText('開く'));
    fireEvent.click(await screen.findByRole('menuitem', { name: '削除' }));
    expect(chosen).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('開く'));
  });

  it('keeps the menu a row opens', async () => {
    const user = userEvent.setup();
    render(<MenuScreen first={(open) => ({ x: 0, y: 0, entries: [{ label: '送り先…', onSelect: () => open({ x: 5, y: 5, entries: [{ label: 'origin', onSelect: () => undefined }] }) }] })} />);
    await user.click(screen.getByText('開く'));
    await user.click(await screen.findByRole('menuitem', { name: '送り先…' }));
    expect(await screen.findByRole('menuitem', { name: 'origin' })).toBeTruthy();
  });
});

const Question = ({ onAnswer }: { readonly onAnswer: (value: string | null) => void }): ReactElement => {
  const [value, setValue] = useState('前の名前');
  const field = useRef<HTMLInputElement>(null);
  return (
    <PartsFrame>
      <Ask open title="名前を変える" body="ブランチの名前です。" focus={field} onSubmit={() => onAnswer(value)} onClose={() => onAnswer(null)} actions={<><Button onClick={() => onAnswer(null)}>キャンセル</Button><Button type="submit" look="primary">変える</Button></>}>
        <Field ref={field} aria-label="名前" value={value} onChange={(event) => setValue(event.target.value)} />
      </Ask>
    </PartsFrame>
  );
};

describe('a question', () => {
  it('is named by its title, takes the keyboard in its field, and is answered by Enter', async () => {
    const user = userEvent.setup();
    const answer = vi.fn();
    render(<Question onAnswer={answer} />);
    expect(await screen.findByRole('dialog', { name: '名前を変える' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('名前')));
    await user.keyboard('2{Enter}');
    expect(answer).toHaveBeenCalledWith('前の名前2');
  });

  it('is left by Escape', async () => {
    const user = userEvent.setup();
    const answer = vi.fn();
    render(<Question onAnswer={answer} />);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(answer).toHaveBeenCalledWith(null);
  });
});

const SeekScreen = ({ onClose, onChoose }: { readonly onClose: () => void; readonly onChoose: (name: string) => void }): ReactElement => {
  const [query, setQuery] = useState('');
  const found = ['main', 'feature/one', 'feature/two'].filter((name) => name.includes(query)).map((name): FoundRow => ({ key: name, name, choose: () => onChoose(name) }));
  return <PartsFrame><Seek label="ブランチ" placeholder="名前" query={query} onQuery={setQuery} found={found} none="見つかりません。" onClose={onClose} /></PartsFrame>;
};

describe('finding by typing', () => {
  it('chooses the first found by Enter, and the next by the arrows', async () => {
    const user = userEvent.setup();
    const choose = vi.fn();
    render(<SeekScreen onClose={() => undefined} onChoose={choose} />);
    await user.type(await screen.findByRole('combobox', { name: 'ブランチ' }), 'feature');
    await user.keyboard('{Enter}');
    expect(choose).toHaveBeenLastCalledWith('feature/one');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(choose).toHaveBeenLastCalledWith('feature/two');
  });

  it('chooses nothing by the Enter that ends a conversion', async () => {
    const choose = vi.fn();
    render(<SeekScreen onClose={() => undefined} onChoose={choose} />);
    const field = await screen.findByRole('combobox', { name: 'ブランチ' });
    fireEvent.compositionStart(field);
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229, which: 229, isComposing: true });
    expect(choose).not.toHaveBeenCalled();
  });

  it('says when nothing is found, and closes by Escape', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(<SeekScreen onClose={close} onChoose={() => undefined} />);
    await user.type(await screen.findByRole('combobox', { name: 'ブランチ' }), 'zzz');
    expect(await screen.findByText('見つかりません。')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(close).toHaveBeenCalled();
  });
});

describe('the frame', () => {
  it('is where popups open for as long as it is on the page', () => {
    const { container, unmount } = render(<PartsFrame>中身</PartsFrame>);
    expect(container.contains(chatPortalContainer.current)).toBe(true);
    unmount();
    expect(chatPortalContainer.current).toBeNull();
  });

  it('reads out what went wrong at once', async () => {
    const close = vi.fn();
    render(<PartsFrame><Note kind="error" onClose={close}>つながりません</Note></PartsFrame>);
    expect(screen.getByRole('alert').textContent).toContain('つながりません');
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(close).toHaveBeenCalledOnce();
  });
});
