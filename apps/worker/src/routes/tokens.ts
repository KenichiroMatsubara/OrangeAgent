import { asc, eq } from 'drizzle-orm';
import { KEY_RUN, withLocal, withoutBrowser, withoutMailbox, type AccessToken, type IssuedAccessToken, type IssuedLoginCode, type McpEndpoint, type OperatorToken, type OperatorTokenGrant } from '@mail/domain';

import { accessTokenHash, generateAccessToken, presentedToken } from '../access-token';
import { bearerChallenge, mcpUrl } from '../authorization';
import { channelCredentials } from '../channel';
import { now } from '../clock';
import { BRIEF_MEMORY_LIMIT, brief } from '../brief';
import { hasAutomationInbox, openInbox, type InboxSession } from '../inbox';
import { listChatServers } from '../chat-store';
import { admit, type Credential } from '../credential';
import { handleMcpServerRequest, mcpToolName, serveMcpServerRequest, type JsonRpcRequest, type McpServerReply } from '../mcp-server';
import { publishedPrompts } from '../mcp-server-store';
import {
  exchangeLoginCode,
  isActiveIdentity,
  issueLoginCode,
  listOperatorTokens,
  personOf,
  revokeOperatorToken,
} from '../operator';
import { exportedLogins, keyBrowser } from '../logins';
import { memoryStoreOf, standingMemories } from '../memory/store';
import type { Providers } from '../providers';
import { gone, invalid, noAccess } from '../refusal';
import { json, resource } from '../response';
import { accessTokens, skills as skillTable } from '../storage/account-schema';
import { accountDatabase as drizzleAccountDatabase } from '../storage/database';
import { activeAccountDatabase } from './request-context';
import { accountKeyFor } from '../keys';
import { accountRoute, publicAccount } from './account';
import { channelPorts } from '../sending';
import { accountLocal, presentLocal, serveLocal } from '../local';
import { isRunToken, reachRun } from '../rendezvous';
import type { SkillStore } from '../skills';
import { describedTools, toolHandlers } from '../tools';
import { resolveTools, toolCaller } from '../turns';
import type { Bindings } from '../types';

/** Where the person's CLI exchanges a Login Code for an Operator Token. */
const exchangeUrl = (env: Bindings, accountId: string): string =>
  `${env.APP_URL.replace(/\/$/u, '')}/api/public/organizations/${encodeURIComponent(accountId)}/operator-tokens`;

/**
 * Admits a request that names an Account in its path and presents a key in
 * its Authorization header, for the entrances that answer in a shape of their
 * own (a socket, JSON-RPC) and so cannot be declared with `accountRoute`.
 */
const keyed = async (env: Bindings, accountId: string, request: Request): Promise<
  | { admitted: true; credential: Credential; database: D1Database }
  | { admitted: false; status: 401 | 403 | 503; presented: boolean; message: string }
> => {
  const presented = presentedToken(request);
  if (!presented) return { admitted: false, status: 401, presented: false, message: 'A key of this Account must be presented in the Authorization header.' };
  const database = await activeAccountDatabase(env, accountId);
  if (!database) return { admitted: false, status: 503, presented: true, message: 'This Account is not available.' };
  const admission = await admit({ control: env.CONTROL_DB, accountId, database, presented, at: new Date() });
  if (admission.admitted) return { admitted: true, credential: admission.credential, database };
  return admission.reason === 'departed'
    ? { admitted: false, status: 403, presented: true, message: 'The person this key acts as is no longer in this Account.' }
    : { admitted: false, status: 401, presented: true, message: 'This key is not recognised, or it has expired.' };
};

/** The Account's keys, the ones the 接続 screen issues under a name and the ones a person's CLIs and apps hold, and the MCP Server they reach. */
export const tokenRoutes = (providers: Providers) => {
  const routes = resource();

  routes.get('/organizations/:accountId/access-tokens', accountRoute(async ({ db }): Promise<AccessToken[]> => {
    const rows = await db.select().from(accessTokens).orderBy(asc(accessTokens.name)).all();
    return rows.map((row) => ({ id: row.id, name: row.name, lastUsedAt: row.lastUsedAt }));
  }));

  /**
   * Issues a key once; the credential is shown here and never again, because
   * only its hash is stored. It acts as the person who issued it and reaches
   * every API the Account has.
   */
  routes.post('/organizations/:accountId/access-tokens', accountRoute<{ name?: string }>(async ({ db, env, accountId, body, session }): Promise<IssuedAccessToken> => {
    const name = body.name?.trim() ?? '';
    if (!name) throw invalid('鍵の名前を入力してください。');
    const token = generateAccessToken();
    const id = crypto.randomUUID();
    const timestamp = now();
    await db.insert(accessTokens).values({
      id,
      accountId,
      name,
      tokenHash: await accessTokenHash(token),
      identityId: session.identity_id,
      createdAt: timestamp,
      updatedAt: timestamp,
    }).run();
    return { id, name, token, url: mcpUrl(env, accountId) };
  }));

  routes.delete('/organizations/:accountId/access-tokens/:tokenId', accountRoute(async ({ db, params }) => {
    const tokenId = params.tokenId ?? '';
    await db.delete(accessTokens).where(eq(accessTokens.id, tokenId)).run();
    return { id: tokenId, revoked: true };
  }));

  /**
   * Shows the signed-in person a Login Code their CLI exchanges for an Operator
   * Token. Their Google sign-in is what admits the CLI, so the long-lived
   * credential is never shown on a screen, only handed to the CLI that asks.
   */
  routes.post('/organizations/:accountId/login-codes', accountRoute(async ({ db, env, accountId, session }): Promise<IssuedLoginCode> => {
    const issued = await issueLoginCode({ db, identityId: session.identity_id, at: new Date() });
    return { ...issued, exchangeUrl: exchangeUrl(env, accountId), serverUrl: mcpUrl(env, accountId) };
  }));

  routes.get('/organizations/:accountId/operator-tokens', accountRoute(async ({ db, env, accountId }): Promise<OperatorToken[]> => {
    const [tokens, holder] = await Promise.all([
      listOperatorTokens({ db, control: env.CONTROL_DB, at: new Date() }),
      env.LOCAL_CALLS ? presentLocal({ namespace: env.LOCAL_CALLS, accountId }) : null,
    ]);
    return tokens.map((token) => ({ ...token, local: token.id === holder?.tokenId }));
  }));

  /** The URL the person gives Claude or another app to connect, exactly as its OAuth metadata names it. */
  routes.get('/organizations/:accountId/mcp-endpoint', accountRoute(async ({ env, accountId }): Promise<McpEndpoint> => ({ url: mcpUrl(env, accountId) })));

  routes.delete('/organizations/:accountId/operator-tokens/:tokenId', accountRoute(async ({ db, params }) => {
    const tokenId = params.tokenId ?? '';
    await revokeOperatorToken({ db, tokenId });
    return { id: tokenId, revoked: true };
  }));

  /** The person's CLI exchanges the Login Code it was given for its Operator Token, once. */
  routes.post('/public/organizations/:accountId/operator-tokens', async (context) => {
    const accountId = context.req.param('accountId');
    const { db } = await publicAccount(context.env, accountId, 'Operator Token');
    const body = await context.req.json<{ code?: unknown }>().catch(() => ({ code: undefined }));
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!code) throw invalid('ログインコードを送ってください。');
    const exchanged = await exchangeLoginCode({ db, presented: code, at: new Date() });
    if (!exchanged) throw gone('ログインコードが違うか、期限が切れたか、すでに使われています。接続画面で新しいコードを表示してください。');
    if (!await isActiveIdentity({ control: context.env.CONTROL_DB, accountId, identityId: exchanged.identityId })) {
      await revokeOperatorToken({ db, tokenId: exchanged.id });
      throw noAccess('このログインコードを発行した本人は、このアカウントに参加していません。');
    }
    return json<OperatorTokenGrant>(context, { token: exchanged.token, expiresAt: exchanged.expiresAt, url: mcpUrl(context.env, accountId) });
  });

  /**
   * Where a member's own computer connects as the Account's Local Agent
   * (`local.ts`): a WebSocket it holds open, admitted by a key of the Account
   * as every other entrance is.
   */
  routes.get('/public/organizations/:accountId/local', async (context) => {
    const env = context.env;
    const accountId = context.req.param('accountId');
    if (context.req.header('Upgrade')?.toLowerCase() !== 'websocket') return context.text('The Local Agent connects by WebSocket.', 426);
    if (!env.LOCAL_CALLS) return context.text('This Worker takes no Local Agent.', 503);
    const entered = await keyed(context.env, accountId, context.req.raw);
    if (!entered.admitted) return context.text(entered.message, entered.status);
    return serveLocal({ namespace: env.LOCAL_CALLS, accountId, holder: { tokenId: entered.credential.id, identityId: entered.credential.identityId } });
  });

  /**
   * The Account's saved browser sign-ins, for a member's own computer to start
   * its own browser with (`apps/local`), so its Claude Code browses signed in
   * without Browser Run (ADR 0207). A plain request rather than an MCP tool,
   * so the cookies never pass through a model.
   */
  routes.get('/public/organizations/:accountId/browser-logins', async (context) => {
    const env = context.env;
    const accountId = context.req.param('accountId');
    const entered = await keyed(env, accountId, context.req.raw);
    if (!entered.admitted) return context.text(entered.message, entered.status);
    const state = await exportedLogins(drizzleAccountDatabase(entered.database), await accountKeyFor(env, accountId), accountId);
    if (!state) return context.text('The Account has not turned its browser on. Turn it on on the ブラウザ screen.', 403);
    context.header('Cache-Control', 'no-store');
    return context.json(state);
  });

  /**
   * The MCP Server. A caller presents a key of the Account, and a program a
   * run handed one a Run Token, each in the Authorization header alone; it
   * answers in JSON-RPC even when it refuses, in whichever revision the
   * request speaks. A Run Token's calls are answered by the run that issued
   * it, as its own calls are (ADR 0199).
   */
  routes.post('/public/organizations/:accountId/mcp', async (context) => {
    const rpcError = (code: number, message: string, status: 200 | 401 | 403 | 429 | 503) =>
      context.json({ jsonrpc: '2.0', id: null, error: { code, message } }, status);
    const send = (reply: McpServerReply) => reply.body ? context.json(reply.body, reply.status) : context.body(null, reply.status);
    try {
      const env = context.env;
      const accountId = context.req.param('accountId');
      const presented = presentedToken(context.req.raw);
      // A 401 names where the authorization server is, so an OAuth client such as Claude can sign the person in.
      if (!presented) {
        context.header('WWW-Authenticate', bearerChallenge(env, accountId, false));
        return rpcError(-32001, 'A key of this Account or a Run Token must be presented in the Authorization header.', 401);
      }
      // A Run Token names its run's object by its hash and needs nothing of the Account's database.
      const ran = isRunToken(presented) && env.RUN_CALLS ? await reachRun({ namespace: env.RUN_CALLS, presented, accountId }) : null;
      if (ran) {
        const request = await context.req.json<JsonRpcRequest>();
        return send(await serveMcpServerRequest({ request, headers: context.req.raw.headers, answer: (era) => handleMcpServerRequest({
          request,
          era,
          origin: env.WEB_ORIGIN || env.APP_URL,
          tools: ran.tools,
          dotted: true,
          prompts: [],
          handlers: Object.fromEntries(ran.tools.map(({ name }) => [name, (arguments_: Record<string, unknown>) => ran.call(name, arguments_)])),
        }) }));
      }
      const entered = await keyed(env, accountId, context.req.raw);
      if (!entered.admitted && entered.status === 401) {
        context.header('WWW-Authenticate', bearerChallenge(env, accountId, true));
        return rpcError(-32001, entered.message, 401);
      }
      if (!entered.admitted) return rpcError(entered.status === 403 ? -32002 : -32003, entered.message, entered.status);
      const { credential, database } = entered;
      const db = drizzleAccountDatabase(database);
      const at = new Date();
      const request = await context.req.json<JsonRpcRequest>();

      const accountKey = await accountKeyFor(env, accountId);
      const ports = channelPorts({ database, credentials: await channelCredentials({ database, accountKey, accountId }) });
      const prompts = await publishedPrompts({ db, bucket: env.RECOVERY_RECEIPTS, accountId });
      let session: Promise<InboxSession> | undefined;
      const inbox = (): Promise<InboxSession> => {
        session ??= openInbox({ env, accountId, database, google: providers.google });
        return session;
      };
      const skills: SkillStore = { db, bucket: env.RECOVERY_RECEIPTS, accountId };
      const mailbox = await hasAutomationInbox(database);
      // The Account's browser, kept open between this key's calls; null when the Account has not turned it on.
      const browser = await keyBrowser({ binding: env.BROWSER, database, key: accountKey, accountId, keyId: credential.id });
      // The member's computer, when one is connected as this call arrives.
      const local = await accountLocal({ env, accountId, db, at });
      // The person the key acts as, whom its caller is told it works for.
      const person = await personOf({ control: env.CONTROL_DB, identityId: credential.identityId });
      // What a memory is kept under, so 記憶 shows which key or whose CLI wrote it.
      const author = { kind: 'cli' as const, name: credential.kind === 'access' ? credential.name ?? '' : person?.name || person?.email || '' };
      const memoryStore = memoryStoreOf(env, db, accountId);
      // Every key reaches what and whom Operator Chat reaches.
      const shared = {
        database, accountId, mail: { kind: 'mailbox' as const },
        google: { provider: providers.google, session: inbox }, ports,
        origin: { automationId: null, sourceMessageId: null }, skills, at: () => at,
        memory: { store: memoryStore, author },
        ...(browser ? { browser } : {}),
        ...(local ? { local } : {}),
      };
      const reached = local ? withLocal(KEY_RUN) : KEY_RUN;
      const held = mailbox ? reached : withoutMailbox(reached);
      const run = browser ? held : withoutBrowser(held);
      // The Account's MCP Servers are asked for their tools only by a request that lists tools or calls one of theirs.
      const own = describedTools(run);
      const called = request.method === 'tools/call' && typeof request.params?.name === 'string' ? request.params.name : null;
      const ownCall = called !== null && own.some(({ name }) => name === called || mcpToolName(name) === called);
      const servers = request.method === 'notifications/initialized' || request.method.startsWith('prompts/') || ownCall
        ? []
        : await listChatServers({ database, accountKey, accountId, fetch: providers.fetch });
      const resolved = await resolveTools({ run, servers, fetch: providers.fetch });
      const call = toolCaller({ tools: resolved.tools, handlers: toolHandlers(shared), fetch: providers.fetch });
      try {
        return send(await serveMcpServerRequest({ request, headers: context.req.raw.headers, answer: (era) => handleMcpServerRequest({
          request,
          era,
          origin: env.WEB_ORIGIN || env.APP_URL,
          tools: resolved.tools,
          prompts,
          // Told of the tools it is offered alone, who it works for, and what that person asked to be kept in mind.
          instructions: async (offered) => brief({
            tools: offered,
            person,
            key: credential.kind === 'access' ? credential.name : null,
            memories: offered.includes('memory_search') ? await standingMemories(memoryStore, BRIEF_MEMORY_LIMIT) : [],
            skills: await db.select({ name: skillTable.name, description: skillTable.description }).from(skillTable).orderBy(asc(skillTable.name)).all(),
          }),
          handlers: Object.fromEntries(resolved.tools.map(({ name }) => [name, (arguments_: Record<string, unknown>) => call(name, arguments_)])),
        }) }));
      } finally {
        // Writes the sign-ins back and lets go of the browser, which stays open for the key's next call.
        await browser?.close();
      }
    } catch (error) {
      return rpcError(-32603, error instanceof Error ? error.message : 'The MCP Server failed.', 503);
    }
  });

  /** The endpoint takes only POST: a client of an older revision that opens a stream or ends a session is told so. */
  routes.on(['GET', 'DELETE'], '/public/organizations/:accountId/mcp', (context) => context.body(null, 405, { Allow: 'POST' }));

  return routes;
};
