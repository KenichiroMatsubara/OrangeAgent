#!/usr/bin/env node
/**
 * The Local Agent's program: a Claude Code channel. Claude Code starts it as
 * an MCP server over stdio; it holds one WebSocket open to the member's
 * OrangeAgent Account, puts each task that arrives to the session as a channel
 * event, and sends what the session replies back up the socket.
 *
 *   node src/index.ts login <MCP Server address> <Login Code>   once, to sign this computer in
 *   claude --dangerously-load-development-channels server:orangeagent-local
 *   node src/index.ts browser [Playwright MCP options]          this computer's browser, signed in as the Account's is (`browser.ts`)
 *
 * Standard output is the MCP transport, so everything said to a person goes to
 * standard error.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { createBridge, INSTRUCTIONS, REPLY_TOOL, type Link } from './bridge.ts';
import { serveBrowser } from './browser.ts';
import { configPath, login, readConfig, writeConfig, type Config } from './config.ts';

/** As `@mail/domain` names them; this program reads that package as types alone, so it runs unbuilt. */
const PING = 'ping';
const PONG = 'pong';

const PING_EVERY_MS = 30_000;
const PONG_WITHIN_MS = 10_000;
const RETRY_FROM_MS = 1_000;
const RETRY_UP_TO_MS = 60_000;

const say = (message: string): void => {
  process.stderr.write(`orangeagent-local: ${message}\n`);
};

const signIn = async (serverUrl: string | undefined, code: string | undefined): Promise<number> => {
  if (!serverUrl || !code) {
    say('usage: node src/index.ts login <MCP Server address> <Login Code>');
    return 2;
  }
  try {
    const config = await login({ serverUrl, code, fetch });
    await writeConfig(configPath(), config);
    say(`signed in until ${config.expiresAt}; kept in ${configPath()}`);
    return 0;
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

/** Node's WebSocket takes request headers as undici does, which the DOM's type does not say. */
const openSocket = (config: Config): WebSocket => {
  const Socket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
  return new Socket(config.url, { headers: { Authorization: `Bearer ${config.token}` } });
};

/**
 * Keeps one socket to OrangeAgent open for as long as the program runs: a
 * socket that closes, or stops answering its ping after the computer slept, is
 * opened again, waiting longer after each failure and from the start after a
 * success.
 */
const stayConnected = (config: Config, bridge: ReturnType<typeof createBridge>): void => {
  let retryIn = RETRY_FROM_MS;

  const connect = (): void => {
    const socket = openSocket(config);
    const link: Link = { send: (data) => socket.send(data) };
    let ping: ReturnType<typeof setInterval> | undefined;
    let overdue: ReturnType<typeof setTimeout> | undefined;
    let left = false;

    const leave = (why: string): void => {
      if (left) return;
      left = true;
      clearInterval(ping);
      clearTimeout(overdue);
      bridge.detach(link);
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      say(`${why}; connecting again in ${Math.round(retryIn / 1000)}s`);
      setTimeout(connect, retryIn);
      retryIn = Math.min(retryIn * 2, RETRY_UP_TO_MS);
    };

    socket.addEventListener('open', () => {
      retryIn = RETRY_FROM_MS;
      bridge.attach(link);
      say('connected to OrangeAgent');
      ping = setInterval(() => {
        socket.send(PING);
        overdue ??= setTimeout(() => leave('OrangeAgent stopped answering'), PONG_WITHIN_MS);
      }, PING_EVERY_MS);
    });
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      if (event.data === PONG) {
        clearTimeout(overdue);
        overdue = undefined;
        return;
      }
      void bridge.receive(event.data);
    });
    socket.addEventListener('close', (event) => leave(`disconnected (${event.code}${event.reason ? ` ${event.reason}` : ''})`));
    socket.addEventListener('error', () => leave('could not reach OrangeAgent, or the Operator Token was refused'));
  };

  connect();
};

const serve = async (): Promise<number> => {
  const config = await readConfig(configPath());
  if (!config) {
    say(`this computer is not signed in. Run: node ${process.argv[1] ?? 'src/index.ts'} login <MCP Server address> <Login Code>`);
    return 1;
  }
  if (Date.parse(config.expiresAt) <= Date.now()) say(`the Operator Token expired at ${config.expiresAt}; sign in again with a new Login Code`);

  const mcp = new Server(
    { name: 'orangeagent-local', version: '0.1.0' },
    { capabilities: { experimental: { 'claude/channel': {} }, tools: {} }, instructions: INSTRUCTIONS },
  );
  const bridge = createBridge({
    notify: (content, meta) => mcp.notification({ method: 'notifications/claude/channel', params: { content, meta } }),
  });

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [REPLY_TOOL] }));
  mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== REPLY_TOOL.name) throw new Error(`No tool is named ${request.params.name}.`);
    const { ask_id: askId, text, failed } = request.params.arguments ?? {};
    if (typeof askId !== 'string' || typeof text !== 'string') throw new Error('reply requires ask_id and text.');
    const replied = bridge.reply({ askId, text, failed: failed === true });
    return { content: [{ type: 'text', text: replied.note }], isError: !replied.delivered };
  });

  const transport = new StdioServerTransport();
  // Claude Code closing the transport is the session ending, so the program ends with it.
  transport.onclose = () => process.exit(0);
  process.stdin.on('end', () => process.exit(0));
  await mcp.connect(transport);
  stayConnected(config, bridge);
  return await new Promise<number>(() => {});
};

const [command, ...rest] = process.argv.slice(2);
const run = (): Promise<number> => {
  if (command === 'login') return signIn(rest[0], rest[1]);
  if (command === 'browser') return readConfig(configPath()).then((config) => serveBrowser({ config, extra: rest, say }));
  return serve();
};
process.exitCode = await run();
