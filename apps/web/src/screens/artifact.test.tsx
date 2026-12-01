import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ARTIFACT_REQUEST, ARTIFACT_RESPONSE, type ArtifactDetail } from '@mail/domain';

import { api } from '../api';
import { fakeApi } from '../fake';
import { ACCOUNT_ID } from './fixtures';
import { renderScreen } from './render';
import * as artifact from './artifact';

fakeApi();

const AT = '2026-11-21T02:30:00.000Z';
const detail = (overrides: Partial<ArtifactDetail> = {}): ArtifactDetail => ({
  id: 'artifact-1', name: 'visitor-log', title: '来客の記録', revision: 2, dataBytes: 212, createdAt: '2026-11-20T01:00:00.000Z', updatedAt: AT,
  revisions: [{ revision: 2, title: '来客の記録', size: 900, createdAt: AT }, { revision: 1, title: '来客の記録', size: 800, createdAt: '2026-11-20T01:00:00.000Z' }],
  collections: [{ collection: 'visits', documents: 2 }],
  ...overrides,
});

const open = async (): Promise<HTMLIFrameElement> => {
  const rendered = renderScreen('artifacts/:artifactName', artifact, '/artifacts/visitor-log');
  await screen.findByRole('heading', { name: '来客の記録' });
  return rendered.container.querySelector('iframe') as HTMLIFrameElement;
};

/** A message as the page's frame posts it, or as another window does. */
const post = async (source: MessageEventSource | null, data: unknown): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { data, source }));
    await Promise.resolve();
  });
};

describe('Artifact screen', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.artifact).mockResolvedValue(detail());
    vi.mocked(api.artifactPageUrl).mockImplementation((_account, name, revision) => `/page/${name}${revision === undefined ? '' : `?revision=${revision}`}`);
  });

  it('runs the page in a frame served by the Worker, which sandboxes it', async () => {
    const frame = await open();

    expect(frame.getAttribute('src')).toBe('/page/visitor-log');
    expect(frame.getAttribute('title')).toBe('来客の記録');
    expect(api.artifact).toHaveBeenCalledWith(ACCOUNT_ID, 'visitor-log');
  });

  it('answers what its own frame asks of the documents, for the Artifact shown, whatever the request names', async () => {
    vi.mocked(api.artifactData).mockResolvedValue({ documents: [], more: false });
    const frame = await open();
    const page = frame.contentWindow as Window;
    const replied = vi.spyOn(page, 'postMessage').mockImplementation(() => undefined);
    const request = { op: 'list', collection: 'visits', name: 'another-artifact' };

    await post(page, { type: ARTIFACT_REQUEST, id: 7, request });

    expect(api.artifactData).toHaveBeenCalledWith(ACCOUNT_ID, 'visitor-log', request);
    await waitFor(() => expect(replied).toHaveBeenCalledWith({ type: ARTIFACT_RESPONSE, id: 7, ok: true, data: { documents: [], more: false } }, '*'));
  });

  it('tells the page why a request was refused', async () => {
    vi.mocked(api.artifactData).mockRejectedValue(new Error('collection names a collection of documents'));
    const frame = await open();
    const page = frame.contentWindow as Window;
    const replied = vi.spyOn(page, 'postMessage').mockImplementation(() => undefined);

    await post(page, { type: ARTIFACT_REQUEST, id: 1, request: { op: 'list', collection: 'Visits' } });

    await waitFor(() => expect(replied).toHaveBeenCalledWith({ type: ARTIFACT_RESPONSE, id: 1, ok: false, error: 'collection names a collection of documents' }, '*'));
  });

  it('answers no other window, and nothing that is not a request', async () => {
    const frame = await open();

    await post(window, { type: ARTIFACT_REQUEST, id: 1, request: { op: 'list', collection: 'visits' } });
    await post(null, { type: ARTIFACT_REQUEST, id: 2, request: { op: 'list', collection: 'visits' } });
    await post(frame.contentWindow, { type: 'something-else', id: 3, request: { op: 'list', collection: 'visits' } });
    await post(frame.contentWindow, 'text');

    expect(api.artifactData).not.toHaveBeenCalled();
  });

  it('shows an earlier revision of the page and brings it back as the one shown', async () => {
    vi.mocked(api.restoreArtifact).mockResolvedValue({ ...detail(), revision: 3 });
    const user = userEvent.setup();
    const rendered = renderScreen('artifacts/:artifactName', artifact, '/artifacts/visitor-log');
    const versions = await screen.findByRole('combobox', { name: '画面の版' });
    expect(within(versions).getAllByRole('option').map((option) => option.textContent)).toEqual(['11月21日（土）11:30（いまの版）', '11月20日（金）10:00']);

    await user.selectOptions(versions, '1');

    expect(rendered.container.querySelector('iframe')?.getAttribute('src')).toBe('/page/visitor-log?revision=1');
    expect(screen.getByText('前の版の画面を表示しています。データはいまのものです。')).toBeTruthy();
    vi.mocked(api.artifact).mockResolvedValue(detail({ revision: 3, revisions: [{ revision: 3, title: '来客の記録', size: 800, createdAt: AT }, ...detail().revisions] }));
    await user.click(screen.getByRole('button', { name: 'この版に戻す' }));

    await waitFor(() => expect(api.restoreArtifact).toHaveBeenCalledWith(ACCOUNT_ID, 'visitor-log', 1));
    await waitFor(() => expect(rendered.container.querySelector('iframe')?.getAttribute('src')).toBe('/page/visitor-log'));
  });

  it('deletes the Artifact with what it kept, once the person confirms, and returns to the list', async () => {
    vi.mocked(api.removeArtifact).mockResolvedValue({ name: 'visitor-log', removed: true });
    const user = userEvent.setup();
    await open();

    await user.click(screen.getByRole('button', { name: '削除' }));
    const sheet = await screen.findByRole('dialog', { name: '「来客の記録」を削除しますか？' });
    expect(within(sheet).getByText(/保存したデータをすべて削除します。元に戻せません。/u)).toBeTruthy();
    expect(api.removeArtifact).not.toHaveBeenCalled();
    await user.click(within(sheet).getByRole('button', { name: '削除する' }));

    await waitFor(() => expect(api.removeArtifact).toHaveBeenCalledWith(ACCOUNT_ID, 'visitor-log'));
    expect(await screen.findByText('別の画面')).toBeTruthy();
  });
});
