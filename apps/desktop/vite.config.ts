import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { t3chat } from '@mail/t3chat/vite';

/**
 * The app's screen. Tauri loads it from this server while developing (`npm run app`) and from
 * `dist` once bundled; `npm run dev` alone serves it to an ordinary browser, which reaches the
 * core through the development host (`npm run serve`, then `?host=<the address it prints>`).
 */
export default defineConfig({
  plugins: [...t3chat(), react()],
  clearScreen: false,
  server: { port: 5310, strictPort: true, watch: { ignored: ['**/target/**', '**/src-tauri/**', '**/core/**'] } },
  build: { target: 'safari16', chunkSizeWarningLimit: 4000 },
});
