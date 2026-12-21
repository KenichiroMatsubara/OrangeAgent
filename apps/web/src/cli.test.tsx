// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { cliLoginCommand, exchangeCommand, localAgentCommand, LoginCodeNotice } from './cli';

describe('Login Code', () => {
  const issued = {
    code: 'K7QF-2M9X',
    expiresAt: '2026-10-25T01:10:00.000Z',
    exchangeUrl: 'https://orangeagent.example.workers.dev/api/public/organizations/org-1/operator-tokens',
    serverUrl: 'https://orangeagent.example.workers.dev/api/public/organizations/org-1/mcp',
  };

  it('shows the code and until when it lasts, in Asia/Tokyo', () => {
    const markup = renderToStaticMarkup(<LoginCodeNotice issued={issued} />);

    expect(markup).toContain('K7QF-2M9X');
    expect(markup).toContain('10:10まで');
  });

  it('exchanges the code at the Account’s exchange URL', () => {
    expect(exchangeCommand(issued)).toBe(
      `curl -fsS -X POST -H 'Content-Type: application/json' -d '{"code":"K7QF-2M9X"}' ${issued.exchangeUrl}`,
    );
  });

  it('signs the orange CLI in with the MCP Server address and the code, so the key is never on a screen', () => {
    expect(cliLoginCommand(issued)).toBe(`npx orange login ${issued.serverUrl} K7QF-2M9X`);
    const markup = renderToStaticMarkup(<LoginCodeNotice issued={issued} />);
    expect(markup).toContain('orange CLI でログインする');
    expect(markup).toContain('npx orange claude');
  });

  it('signs a computer in as the Local Agent with the MCP Server address and the code, which the program exchanges itself', () => {
    expect(localAgentCommand(issued)).toBe(`npm run login -w @mail/local -- ${issued.serverUrl} K7QF-2M9X`);
    expect(renderToStaticMarkup(<LoginCodeNotice issued={issued} />)).toContain('この PC を手元の PC としてつなぐ');
  });
});
