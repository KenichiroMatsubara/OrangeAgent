import React from 'react';
import { createRoot } from 'react-dom/client';

import '@xterm/xterm/css/xterm.css';

import { setChatWords } from '@mail/t3chat/words';

import { App } from './app';
import { native, openExternal } from './host';
import { fail } from './notice';
import './styles.css';
import { words } from './words';

// The chat keeps no words of its own for the agent's tools, models, and modes; it is handed them before it shows a conversation.
setChatWords(words);

// The chat's styles are dark under a `dark` class; the app follows the system, so the class does too.
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
const followScheme = (): void => {
  document.documentElement.classList.toggle('dark', scheme.matches);
};
followScheme();
scheme.addEventListener('change', followScheme);

// A file dropped outside the chat, which takes it as an attachment, is left alone: the window would otherwise open it in place of the app.
const refuse = (event: DragEvent): void => {
  if (!event.dataTransfer?.types.includes('Files') || event.defaultPrevented) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'none';
};
window.addEventListener('dragover', refuse);
window.addEventListener('drop', refuse);

// A link to a page of the web, wherever on the screen it is (an answer, a tool's result), opens in the person's default browser.
// Left to the window, it would load the page in place of the app, or do nothing.
const outside = (url: string): void => void openExternal(url).catch(fail);
if (native) {
  window.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || event.defaultPrevented || !/^https?:$/u.test(link.protocol)) return;
    // A link to the screen itself is the screen's own.
    if (link.origin === window.location.origin) return;
    event.preventDefault();
    outside(link.href);
  });
  const openHere = window.open.bind(window);
  window.open = (url, ...rest) => {
    const address = url === undefined ? '' : String(url);
    if (!/^https?:\/\//iu.test(address)) return openHere(url, ...rest);
    outside(address);
    return null;
  };
}

const root = document.getElementById('root');
if (!root) throw new Error('Root element was not found');

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
