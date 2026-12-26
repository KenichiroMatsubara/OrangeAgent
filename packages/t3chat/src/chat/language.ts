/** Starts the copy's translations, once for the page: whatever of it says a word of its own reads them. */
import { startI18n } from '~/i18n/runtime';

let started = false;

export const startLanguage = (): void => {
  if (started) return;
  started = true;
  startI18n();
};
