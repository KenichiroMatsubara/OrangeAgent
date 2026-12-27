import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { useRenderedAppearance } from '~/hooks/useTheme';

function Shown(): ReactElement {
  return <p>{useRenderedAppearance()}</p>;
}

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

describe('how the chat looks', () => {
  it('is light on a page that says nothing, whatever the system prefers', () => {
    render(<Shown />);
    expect(screen.getByText('light')).toBeTruthy();
  });

  it('follows the page when it turns dark, and back', async () => {
    render(<Shown />);
    await act(async () => { document.documentElement.classList.add('dark'); });
    expect(await screen.findByText('dark')).toBeTruthy();
    await act(async () => { document.documentElement.classList.remove('dark'); });
    expect(await screen.findByText('light')).toBeTruthy();
  });
});
