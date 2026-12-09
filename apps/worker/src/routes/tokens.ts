import { asc, eq, inArray } from 'drizzle-orm';
import { OPERATOR_TOKEN_RUN, withoutBrowser, withoutMailbox, type AccessToken, type IssuedAccessToken, type IssuedLoginCode, type McpEndpoint, type OperatorToken, type OperatorTokenGrant } from '@mail/domain';

import { accessTokenHash, generateAccessToken, presentedToken } from '../access-token';
import { bearerChallenge, mcpUrl } from '../authorization';
import { channelCredentials } from '../channel';
import { now } from '../clock';
import { BRIEF_MEMORY_LIMIT, brief } from '../brief';
import { hasAutomationInbox, openInbox, type InboxSession } from '../inbox';
import { accessTokenRun, grantedServerTools, handleMcpServerRequest, serveMcpServerRequest, type JsonRpcRequest, type McpServerReply } from '../mcp-server';
import { authenticateAccessToken, publishedPrompts, recordAccessTokenUse } from '../mcp-server-store';
import {
  authenticateOperatorToken,
  exchangeLoginCode,
  isActiveIdentity,
  issueLoginCode,
  listOperatorTokens,
  personOf,
  recordOperatorTokenUse,
  revokeOperatorToken,
} from '../operator';
import { exportedLogins, keyBrowser } from '../logins';
import { memoryStoreOf, standingMemories } from '../memory/store';
import type { Providers } from '../providers';
import { gone, invalid, noAccess } from '../refusal';
import { json, resource } from '../response';
import { accessTokens, accessTokenTools, skills as skillTable } from '../storage/account-schema';
import { accountDatabase as drizzleAccountDatabase } from '../storage/database';
import { activeAccountDatabase } from './request-context';
import { accountKeyFor } from '../keys';
import { accountRoute, publicAccount } from './account';
import { channelPorts } from '../sending';
import { presentLocal, serveLocal } from '../local';
import { isRunToken, reachRun } from '../rendezvous';
import type { SkillStore } from '../skills';
import { toolHandlers } from '../tools';
import type { Bindings } from '../types';

/** Where the person's CLI exchanges a Login Code for an Operator Token. */
const exchangeUrl = (env: Bindings, accountId: string): string =>
  `${env.APP_URL.replace(/\/$/u, '')}/api/public/organizations/${encodeURIComponent(accountId)}/operator-tokens`;

/** The Access Tokens outside agents hold, the Operator Tokens the person's CLIs hold, and the MCP Server both reach. */
export const tokenRoutes = (providers: Providers) => {
  const routes = resource();

  routes.get('/organizations/:accountId/access-tokens', accountRoute(async ({ db }): Promise<AccessToken[]> => {
    const rows = await db.select().from(accessTokens).orderBy(asc(accessTokens.name)).all();
    const grants = rows.length
      ? await db.select().from(accessTokenTools).where(inArray(accessTokenTools.tokenId, rows.map(({ id }) => id))).all()
      : [];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      lastUsedAt: row.lastUsedAt,
      tools: grantedServerTools(grants.flatMap((grant) => grant.tokenId === row.id ? [grant.tool] : [])),
    }));
  }));

  /** Issues a Token once; the credential is shown here and never again, because only its hash is stored. */
  routes.post('/organizations/:accountId/access-tokens', accountRoute<{ name?: string; tools?: unknown }>(async ({ db, env, accountId, body }): Promise<IssuedAccessToken> => {
    const name = body.name?.trim() ?? '';
    if (!name) throw invalid('鍵の名前を入力してください。');
    const requested = Array.isArray(body.tools) ? body.tools.filter((tool): tool is string => typeof tool === 'string') : [];
    const tools = grantedServerTools(requested);
    if (!tools.length) throw invalid('許可するツールを1つ以上選んでください。');
    const token = generateAccessToken();
    const id = crypto.randomUUID();
    const timestamp = now();
    await db.insert(accessTokens).values({
      id,
      accountId,
      name,
      tokenHash: await accessTokenHash(token),
      createdAt: timestamp,
      updatedAt: timestamp,
    }).run();
    for (const tool of tools) await db.insert(accessTokenTools).values({ tokenId: id, tool }).run();
    return {
      id,
      name,
      tools,
      token,
      url: mcpUrl(env, accountId),
    };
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
   * (`local.ts`): a WebSocket it holds open, admitted by the member's Operator
   * Token alone. An Access Token is an outside agent's, not a member's
   * computer, so it is not admitted.
   */
  routes.get('/public/organizations/:accountId/local', async (context) => {
    const env = context.env;
    const accountId = context.req.param('accountId');
    if (context.req.header('Upgrade')?.toLowerCase() !== 'websocket') return context.text('The Local Agent connects by WebSocket.', 426);
    const presented = presentedToken(context.req.raw);
    if (!presented) return context.text('An Operator Token must be presented in the Authorization header.', 401);
    if (!env.LOCAL_CALLS) return context.text('This Worker takes no Local Agent.', 503);
    const database = await activeAccountDatabase(env, accountId);
    if (!database) return context.text('This Account is not available.', 503);
    const db = drizzleAccountDatabase(database);
    const at = new Date();
    const operator = await authenticateOperatorToken({ db, presented, at });
    if (!operator) return context.text('This Operator Token is not recognised, or it has expired.', 401);
    if (!await isActiveIdentity({ control: env.CONTROL_DB, accountId, identityId: operator.identityId })) {
      return context.text('The person this Operator Token acts as is no longer in this Account.', 403);
    }
    await recordOperatorTokenUse({ db, tokenId: operator.id, at });
    return serveLocal({ namespace: env.LOCAL_CALLS, accountId, holder: { tokenId: operator.id, identityId: operator.identityId } });
  });

  /**
   * The Account's saved browser sign-ins, for a member's own computer to start
   * its own browser with (`apps/local`), so its Claude Code browses signed in
   * without Browser Run (ADR 0207). A plain request rather than an MCP tool,
   * so the cookies never pass through a model; admitted by the member's
   * Operator Token alone, as the Local Agent is.
   */
  routes.get('/public/organizations/:accountId/browser-logins', async (context) => {
    const env = context.env;
    const accountId = context.req.param('accountId');
    const presented = presentedToken(context.req.raw);
    if (!presented) return context.text('An Operator Token must be presented in the Authorization header.', 401);
    const database = await activeAccountDatabase(env, accountId);
    if (!database) return context.text('This Account is not available.', 503);
    const db = drizzleAccountDatabase(database);
    const at = new Date();
    const operator = await authenticateOperatorToken({ db, presented, at });
    if (!operator) return context.text('This Operator Token is not recognised, or it has expired.', 401);
    if (!await isActiveIdentity({ control: env.CONTROL_DB, accountId, identityId: operator.identityId })) {
      return context.text('The person this Operator Token acts as is no longer in this Account.', 403);
    }
    await recordOperatorTokenUse({ db, tokenId: operator.id, at });
    const state = await exportedLogins(db, await accountKeyFor(env, accountId), accountId);
    if (!state) return context.text('The Account has not turned its browser on. Turn it on on the ブラウザ screen.', 403);
    context.header('Cache-Control', 'no-store');
    return context.json(state);
  });

  /**
   * The MCP Server. An outside agent presents an Access Token, the person's CLI
   * an Operator Token, and a program a run handed one a Run Token, each in the
   * Authorization header alone; it answers in JSON-RPC even when it refuses, in
   * whichever revision the request speaks. A Run Token's calls are answered by
   * the run that issued it, as its own calls are (ADR 0199).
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
        return rpcError(-32001, 'An Access Token, an Operator Token, or a Run Token must be presented in the Authorization header.', 401);
      }
      // A Run Token names its run's object by its hash and needs nothing of the Account's database.
      const ran = isRunToken(presented) && env.RUN_CALLS ? await reachRun({ namespace: env.RUN_CALLS, presented, accountId }) : null;
      if (ran) {
        const request = await context.req.json<JsonRpcRequest>();
        return send(await serveMcpServerRequest({ request, headers: context.req.raw.headers, answer: (era) => handleMcpServerRequest({
          request,
          era,
          origin: env.WEB_ORIGIN || env.APP_URL,
          run: { tools: ran.tools },
          prompts: [],
          handlers: Object.fromEntries(ran.tools.map(({ name }) => [name, (arguments_: Record<string, unknown>) => ran.call(name, arguments_)])),
        }) }));
      }
      const database = await activeAccountDatabase(env, accountId);
      if (!database) return rpcError(-32003, 'This Account is not available.', 503);
      const db = drizzleAccountDatabase(database);
      const at = new Date();
      const token = await authenticateAccessToken({ database, presented });
      const operator = token ? null : await authenticateOperatorToken({ db, presented, at });
      if (!token && !operator) {
        context.header('WWW-Authenticate', bearerChallenge(env, accountId, true));
        return rpcError(-32001, 'This token is not recognised, or it has expired.', 401);
      }
      if (operator && !await isActiveIdentity({ control: env.CONTROL_DB, accountId, identityId: operator.identityId })) {
        return rpcError(-32002, 'The person this Operator Token acts as is no longer in this Account.', 403);
      }

      const request = await context.req.json<JsonRpcRequest>();
      if (token) await recordAccessTokenUse({ database, token, at });
      if (operator) await recordOperatorTokenUse({ db, tokenId: operator.id, at });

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
      const browser = await keyBrowser({ binding: env.BROWSER, database, key: accountKey, accountId, keyId: token ? token.id : operator?.id ?? '' });
      // The person an Operator Token acts as; an Access Token is held by an outside agent, not a person.
      const person = operator ? await personOf({ control: env.CONTROL_DB, identityId: operator.identityId }) : null;
      // What a memory is kept under, so 記憶 shows which key or whose CLI wrote it.
      const author = { kind: 'cli' as const, name: token ? token.name : person?.name || person?.email || '' };
      const memoryStore = memoryStoreOf(env, db, accountId);
      // Both keys reach what and whom Operator Chat reaches; an Access Token is narrowed by its Tool Grant alone.
      const shared = {
        database, accountId, mail: { kind: 'mailbox' as const },
        google: { provider: providers.google, session: inbox }, ports,
        origin: { automationId: null, sourceMessageId: null }, skills, at: () => at,
        memory: { store: memoryStore, author },
        ...(browser ? { browser } : {}),
      };
      const reached = token ? accessTokenRun(token.grant) : OPERATOR_TOKEN_RUN;
      const held = mailbox ? reached : withoutMailbox(reached);
      const run = browser ? held : withoutBrowser(held);
      const handlers = toolHandlers(shared);
      try {
        return send(await serveMcpServerRequest({ request, headers: context.req.raw.headers, answer: (era) => handleMcpServerRequest({
          request,
          era,
          origin: env.WEB_ORIGIN || env.APP_URL,
          run,
          prompts,
          // Told of the tools it is offered alone, who it works for, and what that person asked to be kept in mind.
          instructions: async (offered) => brief({
            tools: offered,
            person,
            key: token ? token.name : null,
            memories: offered.includes('memory_search') ? await standingMemories(memoryStore, BRIEF_MEMORY_LIMIT) : [],
            skills: await db.select({ name: skillTable.name, description: skillTable.description }).from(skillTable).orderBy(asc(skillTable.name)).all(),
          }),
          handlers,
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
