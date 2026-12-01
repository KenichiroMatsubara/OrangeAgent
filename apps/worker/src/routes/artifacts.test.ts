import { ARTIFACT_FRAME_POLICY } from '@mail/domain';
import { afterEach, describe, expect, it } from 'vitest';

import { writeArtifact } from '../artifacts';
import { accountDatabase } from '../storage/database';
import { createTestApp, type TestApp } from '../../test/app';
import { artifactRoutes } from './artifacts';

let fixture: TestApp | undefined;

afterEach(() => fixture?.close());

const base = '/organizations/organization-1/artifacts';

const start = async (): Promise<TestApp> => {
  fixture = createTestApp();
  await writeArtifact(accountDatabase(fixture.account.binding), { name: 'visitor-log', title: '来客の記録', html: '<!doctype html><html><head></head><body><p id="x">"quoted" & more</p></body></html>' });
  return fixture;
};

describe('Artifact routes', () => {
  it('lists the Artifacts and reads one with its revisions', async () => {
    const app = await start();

    const listed = await artifactRoutes.fetch(app.request(base), app.environment);
    const read = await artifactRoutes.fetch(app.request(`${base}/visitor-log`), app.environment);

    await expect(listed.json()).resolves.toMatchObject({ data: [{ name: 'visitor-log', title: '来客の記録', revision: 1 }] });
    await expect(read.json()).resolves.toMatchObject({ data: { name: 'visitor-log', revisions: [{ revision: 1 }], collections: [] } });
  });

  it('serves the page inside a frame that is sandboxed away from the session and the network', async () => {
    const app = await start();

    const response = await artifactRoutes.fetch(app.request(`${base}/visitor-log/page`), app.environment);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Security-Policy')).toBe(ARTIFACT_FRAME_POLICY);
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox allow-scripts');
    expect(response.headers.get('Content-Security-Policy')).not.toContain('allow-same-origin');
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(html).toContain('sandbox="allow-scripts allow-forms allow-modals"');
    // The page is carried as an attribute, so nothing in it can close the frame that holds it.
    expect(html).toContain('&quot;quoted&quot; &amp; more');
    expect(html).not.toContain('<p id="x">');
  });

  it('answers a page’s requests for the Artifact its address names', async () => {
    const app = await start();
    const ask = async (request: unknown, name = 'visitor-log'): Promise<Response> =>
      artifactRoutes.fetch(app.jsonRequest(`${base}/${name}/data`, request), app.environment);

    const written = await ask({ op: 'write', changes: [{ op: 'set', collection: 'visits', id: 'a', data: { who: '田中' } }] });
    const listed = await ask({ op: 'list', collection: 'visits' });
    const malformed = await ask({ op: 'list', collection: 'Visits' });
    const missing = await ask({ op: 'list', collection: 'visits' }, 'nobody');

    await expect(written.json()).resolves.toMatchObject({ data: { documents: [{ id: 'a', version: 1 }] } });
    await expect(listed.json()).resolves.toMatchObject({ data: { documents: [{ id: 'a', data: { who: '田中' } }], more: false } });
    expect(malformed.status).toBe(400);
    expect(missing.status).toBe(404);
  });

  it('brings a revision back and deletes the Artifact', async () => {
    const app = await start();
    await writeArtifact(accountDatabase(app.account.binding), { name: 'visitor-log', title: '来客簿', html: '<p>v2</p>' });

    const restored = await artifactRoutes.fetch(app.jsonRequest(`${base}/visitor-log/restore`, { revision: 1 }), app.environment);
    const removed = await artifactRoutes.fetch(app.request(`${base}/visitor-log`, { method: 'DELETE' }), app.environment);
    const after = await artifactRoutes.fetch(app.request(`${base}/visitor-log`), app.environment);

    await expect(restored.json()).resolves.toMatchObject({ data: { revision: 3, title: '来客の記録' } });
    expect(removed.status).toBe(200);
    expect(after.status).toBe(404);
  });

  it('refuses a request with no session', async () => {
    const app = await start();

    const response = await artifactRoutes.fetch(new Request(`http://localhost${base}/visitor-log/page`), app.environment);

    expect(response.status).toBe(401);
  });
});
