/**
 * What the agent's Claude Code talks to in place of Playwright MCP: the same
 * browser tools, passed through the lock (`gate.ts`), with `browser_login`
 * added and `browser_run_code_unsafe` taken away. That tool runs any code in
 * this process, which holds Chrome's key once a sign-in has asked the
 * keychain for it, and could reach the browser a sign-in launches.
 */

import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import type { Gate } from './gate.ts';

export const LOGIN_TOOL: Tool = {
  name: 'browser_login',
  description: [
    'Sign in to a site with the password the person saved in their own Chrome. You never see the password.',
    'It opens the page the password was saved on in a browser of its own, types the username and password only if that page is still on the site, presses the sign-in button, and closes that browser;',
    'what the site set is then carried into this browser. Every other browser tool is refused until it answers.',
    'Afterwards, open the site with browser_navigate and check with browser_snapshot that you are signed in.',
    'A site that asks for a code, a picture puzzle, or a second device needs a person: say so.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      site: { type: 'string', description: 'The site to sign in to: its address, such as https://www.example.com, or its host.' },
      username: { type: 'string', description: 'Which saved username, when browser_login_sites lists more than one for the site.' },
    },
    required: ['site'],
    additionalProperties: false,
  },
};

export const SITES_TOOL: Tool = {
  name: 'browser_login_sites',
  description: 'List the sites browser_login can sign in to, with the username saved for each. No password is shown.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

/** Never offered, never passed on. */
const WITHHELD = new Set(['browser_run_code_unsafe']);

type Arguments = Record<string, unknown>;

export type ProxyInput = {
  gate: Gate;
  listTools: () => Promise<Tool[]>;
  callTool: (name: string, args: Arguments) => Promise<CallToolResult>;
  /** Signs in and says how it went; it throws when it could not try. */
  login: (site: string, username?: string) => Promise<string>;
  sites: () => Promise<Array<{ site: string; username: string }>>;
};

const text = (said: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: said }], ...(isError ? { isError } : {}) });

const failed = (error: unknown): CallToolResult => text(error instanceof Error ? error.message : String(error), true);

export const createProxy = (input: ProxyInput): { listTools: () => Promise<Tool[]>; callTool: (name: string, args: Arguments) => Promise<CallToolResult> } => {
  const listTools = async (): Promise<Tool[]> => [
    ...(await input.listTools()).filter((tool) => !WITHHELD.has(tool.name)),
    LOGIN_TOOL,
    SITES_TOOL,
  ];

  const login = async (args: Arguments): Promise<CallToolResult> => {
    const { site, username } = args;
    if (typeof site !== 'string' || !site.trim()) return text('browser_login requires the site.', true);
    try {
      return text(await input.gate.exclusive(() => input.login(site, typeof username === 'string' ? username : undefined)));
    } catch (error) {
      return failed(error);
    }
  };

  const callTool = async (name: string, args: Arguments): Promise<CallToolResult> => {
    if (WITHHELD.has(name)) return text(`${name} is not offered here: it could reach the password a sign-in types.`, true);
    if (name === LOGIN_TOOL.name) return await login(args);
    try {
      if (name === SITES_TOOL.name) return text(JSON.stringify(await input.gate.pass(input.sites)));
      return await input.gate.pass(() => input.callTool(name, args));
    } catch (error) {
      return failed(error);
    }
  };

  return { listTools, callTool };
};
