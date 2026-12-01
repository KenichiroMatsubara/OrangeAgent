import { ARTIFACT_FRAME_POLICY, artifactFrame, type Artifact, type ArtifactDetail } from '@mail/domain';

import { artifactData, artifactDetail, artifactPage, listArtifacts, removeArtifact, restoreArtifact } from '../artifacts';
import { invalid } from '../refusal';
import { resource } from '../response';
import { accountRoute } from './account';

/**
 * The アーティファクト screen and the frame a page runs in. A page is written
 * by the agent (`artifact.write`); a person opens it, brings an earlier
 * revision back, and deletes it here.
 */
export const artifactRoutes = resource();

const nameOf = (params: Record<string, string>): string => params.name ?? '';

artifactRoutes.get('/organizations/:accountId/artifacts', accountRoute(async (request): Promise<Artifact[]> => listArtifacts(request.db)));

artifactRoutes.get('/organizations/:accountId/artifacts/:name', accountRoute(async (request): Promise<ArtifactDetail> =>
  artifactDetail(request.db, nameOf(request.params))));

/**
 * The page, inside the frame that keeps it from the Account's session and
 * from the network (`artifactFrame`). `revision` shows an earlier one.
 */
artifactRoutes.get('/organizations/:accountId/artifacts/:name/page', accountRoute(async (request): Promise<Response> => {
  const asked = request.query('revision');
  const revision = asked === undefined ? undefined : Number(asked);
  if (revision !== undefined && !Number.isInteger(revision)) throw invalid('revision は版の番号です。');
  const page = await artifactPage(request.db, nameOf(request.params), revision);
  return new Response(artifactFrame(page.html), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': ARTIFACT_FRAME_POLICY,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}));

/** What a page asks of its documents, passed on by the screen showing it: the address names the Artifact, so a page reaches only its own. */
artifactRoutes.post('/organizations/:accountId/artifacts/:name/data', accountRoute<unknown>(async (request) =>
  artifactData(request.db, nameOf(request.params), request.body)));

artifactRoutes.post('/organizations/:accountId/artifacts/:name/restore', accountRoute<{ revision?: unknown }>(async (request): Promise<Artifact> => {
  const { revision } = request.body;
  if (typeof revision !== 'number' || !Number.isInteger(revision)) throw invalid('戻す版（revision）を指定してください。');
  return restoreArtifact(request.db, nameOf(request.params), revision);
}));

artifactRoutes.delete('/organizations/:accountId/artifacts/:name', accountRoute(async (request) => {
  const name = nameOf(request.params);
  await removeArtifact(request.db, name);
  return { name, removed: true };
}));
