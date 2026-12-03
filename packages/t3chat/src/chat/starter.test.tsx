import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { scopeThreadRef } from '@t3tools/client-runtime/environment/index.ts';
import { EnvironmentId, ThreadId } from '@t3tools/contracts';

import ChatStarter from './starter.tsx';
import type { ChatStartModes, ChatStarterHandle, ChatStarterSource } from './api.ts';
import { startI18n, whenLocaleReady } from '~/i18n/runtime';
import { useComposerDraftStore } from '~/composerDraftStore';

/** A browser that answers every media query as `matches` says. */
const media = (matches: (query: string) => boolean): void => {
  window.matchMedia = (query: string) => ({
    matches: matches(query), media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  });
};

const sourceOf = (started = true, modes: ChatStartModes = { modes: ['read_only', 'ask', 'unrestricted'], mode: 'ask' }): ChatStarterSource & { start: ReturnType<typeof vi.fn> } => ({
  start: vi.fn(async () => started),
  modes: async () => modes,
  capabilities: async () => ({ models: ['claude-sonnet-5-5', 'claude-opus-5-5'], efforts: {}, drivePicker: false }),
  chosenModel: () => null,
  chooseModel: () => undefined,
});

beforeAll(async () => {
  startI18n();
  await whenLocaleReady();
  media(() => false);
  const noRects = (): DOMRectList => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = noRects;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.getClientRects = noRects;
  document.elementFromPoint = () => null;
  Object.defineProperty(document, 'fonts', { configurable: true, value: { addEventListener: () => undefined, removeEventListener: () => undefined, ready: Promise.resolve() } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useComposerDraftStore.getState().clearComposerContent(DRAFT);
  media(() => false);
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

/** The draft the box keeps until it is sent. */
const DRAFT = scopeThreadRef(EnvironmentId.make('orangeagent'), ThreadId.make('orangeagent-start'));
const written = (): string => useComposerDraftStore.getState().getComposerDraft(DRAFT)?.prompt ?? '';

describe('the box a conversation starts from', () => {
  it('starts a new line on Enter on a touch screen, as a conversation does, and starts the conversation from the send button', async () => {
    media((query) => query.includes('pointer: coarse'));
    const source = sourceOf();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ChatStarter source={source} busy={false} />);
    const editor = await screen.findByTestId('composer-editor', {}, { timeout: 10_000 });
    expect(editor.getAttribute('enterkeyhint')).toBe('enter');

    await user.click(editor);
    await user.keyboard('一行目{Enter}二行目');
    expect(source.start).not.toHaveBeenCalled();
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'メッセージを送信' }));
    });

    await waitFor(() => expect(source.start).toHaveBeenCalledWith('一行目\n二行目', { files: [] }));
    await waitFor(() => expect(written()).toBe(''));
  }, 30_000);

  it('holds the pictures and files a person attaches before there is a conversation, and sends them when it starts', async () => {
    // jsdom's File is not the Blob Node's URL.createObjectURL takes; the picture's thumbnail needs only some URL.
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL(): string {
        return 'blob:picture';
      }

      static override revokeObjectURL(): void {}
    });
    const source = sourceOf();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { container } = render(<ChatStarter source={source} busy={false} />);
    const editor = await screen.findByTestId('composer-editor', {}, { timeout: 10_000 });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'チラシ.png', { type: 'image/png' });
    const memo = new File(['19:00 開始'], 'memo.txt', { type: 'text/plain' });

    await act(async () => {
      await user.upload(input, [photo, memo]);
    });
    await waitFor(() => expect(document.body.textContent).toContain('memo.txt'));
    await waitFor(() => expect(useComposerDraftStore.getState().getComposerDraft(DRAFT)?.images.length).toBe(1));
    expect(source.start).not.toHaveBeenCalled();
    await user.click(editor);
    await user.keyboard('この予定を入れて');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'メッセージを送信' }));
    });

    await waitFor(() => expect(source.start).toHaveBeenCalled());
    const [text, options] = source.start.mock.calls[0] as [string, { files: File[] }];
    expect(text).toContain('この予定を入れて');
    expect(options.files.map((file) => file.name).sort()).toEqual(['memo.txt', 'チラシ.png'].sort());
  }, 30_000);

  it('says why a picture it cannot take was not attached', async () => {
    const source = sourceOf();
    const user = userEvent.setup({ pointerEventsCheck: 0, applyAccept: false });
    const { container } = render(<ChatStarter source={source} busy={false} />);
    await screen.findByTestId('composer-editor', {}, { timeout: 10_000 });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const scan = new File([new Uint8Array([0, 0, 0, 12])], 'scan.jp2', { type: 'image/jp2' });

    await act(async () => {
      await user.upload(input, scan);
    });

    expect(await screen.findByText(/scan\.jp2.*サポートされていない画像形式です/, {}, { timeout: 10_000 })).toBeTruthy();
    expect(useComposerDraftStore.getState().getComposerDraft(DRAFT)?.images ?? []).toEqual([]);
  }, 30_000);

  it('starts the conversation on Enter at a keyboard, with the model chosen in the box', async () => {
    const source = sourceOf();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ChatStarter source={source} busy={false} />);

    const choice = await screen.findByRole('button', { name: '答えるモデル: Claude Sonnet 5.5' }, { timeout: 10_000 });
    await act(async () => {
      await user.click(choice);
    });
    const options = await screen.findAllByRole('menuitemradio');
    await act(async () => {
      await user.click(options[1] as HTMLElement);
    });
    await user.click(await screen.findByTestId('composer-editor'));
    await user.keyboard('急ぎで');
    await act(async () => {
      await user.keyboard('{Enter}');
    });

    await waitFor(() => expect(source.start).toHaveBeenCalledWith('急ぎで', { files: [], model: 'claude-opus-5-5' }));
  }, 30_000);

  it('shows the mode a new conversation starts in, and starts it in the mode chosen there', async () => {
    const source = sourceOf(true, { modes: ['read_only', 'ask', 'auto', 'unrestricted'], mode: 'ask' });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ChatStarter source={source} busy={false} />);

    const chip = await screen.findByRole('button', { name: '権限: 要承認' }, { timeout: 10_000 });
    await waitFor(async () => {
      await user.click(chip);
      expect(screen.getAllByRole('menuitemradio').length).toBeGreaterThan(1);
    });
    expect(screen.getAllByRole('menuitemradio').map((item) => item.getAttribute('aria-label'))).toEqual(['読み取りのみ', '要承認', '自動', '無制限']);
    await act(async () => {
      await user.click(screen.getByRole('menuitemradio', { name: '読み取りのみ' }));
    });
    await screen.findByRole('button', { name: '権限: 読み取りのみ' });
    await user.click(screen.getByTestId('composer-editor'));
    await user.keyboard('見るだけで');
    await act(async () => {
      await user.keyboard('{Enter}');
    });

    await waitFor(() => expect(source.start).toHaveBeenCalledWith('見るだけで', { files: [], mode: 'read_only' }));
  }, 30_000);

  it('names no mode when the one a new conversation starts in is left as it is', async () => {
    const source = sourceOf();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ChatStarter source={source} busy={false} />);
    await screen.findByRole('button', { name: '権限: 要承認' }, { timeout: 10_000 });
    await user.click(screen.getByTestId('composer-editor'));
    await user.keyboard('そのまま');
    await act(async () => {
      await user.keyboard('{Enter}');
    });

    await waitFor(() => expect(source.start).toHaveBeenCalledWith('そのまま', { files: [] }));
  }, 30_000);

  it('keeps what was written when the conversation did not start', async () => {
    const source = sourceOf(false);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ChatStarter source={source} busy={false} />);
    await user.click(await screen.findByTestId('composer-editor', {}, { timeout: 10_000 }));
    await user.keyboard('残して');
    await act(async () => {
      await user.keyboard('{Enter}');
    });

    await waitFor(() => expect(source.start).toHaveBeenCalled());
    expect(written()).toBe('残して');
  }, 30_000);

  it('takes what the screen puts in it, to send or rewrite', async () => {
    const source = sourceOf();
    const box = createRef<ChatStarterHandle>();
    render(<ChatStarter ref={box} source={source} busy={false} />);
    await screen.findByTestId('composer-editor', {}, { timeout: 10_000 });

    act(() => box.current?.put('今日の予定を教えて'));

    await waitFor(() => expect(screen.getByTestId('composer-editor').textContent).toBe('今日の予定を教えて'));
  }, 30_000);

  it('attaches a picture pasted into it, shows it, and sends it with the first message', async () => {
    const source = sourceOf();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ChatStarter source={source} busy={false} />);
    const editor = await screen.findByTestId('composer-editor', {}, { timeout: 10_000 });
    // jsdom's File is not the Blob Node's URL.createObjectURL takes; the preview only needs a URL.
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL(): string {
        return 'blob:photo';
      }

      static override revokeObjectURL(): void {}
    });
    const picture = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'photo.png', { type: 'image/png' });

    await act(async () => {
      fireEvent.paste(editor, { clipboardData: { files: [picture], items: undefined, types: ['Files'], getData: () => '' } });
    });

    await waitFor(() => expect(useComposerDraftStore.getState().getComposerDraft(DRAFT)?.images.map((image) => image.name)).toEqual(['photo.png']), { timeout: 10_000 });
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'メッセージを送信' }));
    });
    await waitFor(() => expect(source.start).toHaveBeenCalledTimes(1));
    const [, options] = source.start.mock.calls[0] as [string, { files: File[] }];
    expect(options.files.map((file) => file.name)).toEqual(['photo.png']);
  }, 30_000);
});
