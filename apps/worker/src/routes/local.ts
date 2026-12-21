import type { LocalComputer, LocalTaskResult } from '@mail/domain';

import { personOfIdentity } from '../credential';
import { accountLocal, presentLocal } from '../local';
import { conflict, invalid, upstream } from '../refusal';
import { resource } from '../response';
import { accountRoute } from './account';

/**
 * The member's computer connected as the Account's Local Agent (`local.ts`),
 * as a screen or a CLI reaches it: what it is, what the Account may spend
 * there, and a task handed straight to it, with no model of OrangeAgent's
 * between. The socket the computer itself holds is opened in `tokens.ts`.
 */
export const localRoutes = resource();

/** The computer that is connected now, or null when none is. */
localRoutes.get('/organizations/:accountId/local', accountRoute(async ({ env, accountId }): Promise<LocalComputer | null> => {
  const present = env.LOCAL_CALLS ? await presentLocal({ namespace: env.LOCAL_CALLS, accountId }) : null;
  if (!present) return null;
  const person = await personOfIdentity(env.CONTROL_DB, present.identityId);
  return { email: person?.email ?? '', name: present.state?.name ?? null, app: present.state?.app ?? null, budget: present.state?.budget ?? null };
}));

/**
 * Hands the computer one task and waits for its answer, as `local.ask` does
 * for a model. The person asking is at the request, so nothing asks them
 * again; the computer's own owner bounds what it does, where it is.
 */
localRoutes.post('/organizations/:accountId/local/tasks', accountRoute<{ task?: unknown; conversation?: unknown }>(async ({ env, accountId, db, body }): Promise<LocalTaskResult> => {
  const task = typeof body.task === 'string' ? body.task.trim() : '';
  if (!task) throw invalid('頼む仕事を task に書いてください。');
  const conversation = typeof body.conversation === 'string' && body.conversation.trim() ? body.conversation.trim() : undefined;
  const local = await accountLocal({ env, accountId, db, at: new Date() });
  if (!local) throw conflict('手元の PC がつながっていません。PC で OrangeDesk を開き、「リモート操作」でつないでください。');
  const outcome = await local.ask(task, conversation);
  if ('isError' in outcome) throw upstream(outcome.message);
  return { answer: outcome.answer, conversation: outcome.conversation ?? null, costUsd: outcome.costUsd ?? null };
}));
