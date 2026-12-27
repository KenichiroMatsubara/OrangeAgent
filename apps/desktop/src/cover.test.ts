import { expect, test } from 'vitest';

import { meets, type Box } from './cover';

const page: Box = { left: 600, top: 100, right: 1400, bottom: 900 };

test('a dialog in the middle of the window reaches the page beside the chat', () => {
  expect(meets(page, { left: 500, top: 300, right: 900, bottom: 600 })).toBe(true);
  expect(meets({ left: 500, top: 300, right: 900, bottom: 600 }, page)).toBe(true);
});

test('a menu that stays in the chat, or only touches the page, does not', () => {
  expect(meets(page, { left: 240, top: 500, right: 560, bottom: 800 })).toBe(false);
  expect(meets(page, { left: 300, top: 500, right: 600, bottom: 800 })).toBe(false);
  expect(meets(page, { left: 700, top: 40, right: 900, bottom: 100 })).toBe(false);
});
