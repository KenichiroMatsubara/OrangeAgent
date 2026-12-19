import React from 'react';
import { createRoot } from 'react-dom/client';

import { setChatWords } from '@mail/t3chat/words';

import { App } from './app';
import { words } from './words';
import './styles.css';
import './ui/tokens.css';

// The chat holds no words of its own for OrangeAgent's tools and models; it is handed them here, before any screen shows it.
setChatWords(words);

const root = document.getElementById('root');
if (!root) throw new Error('Root element was not found');

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
