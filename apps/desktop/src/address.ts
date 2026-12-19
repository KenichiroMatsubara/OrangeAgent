/** What was typed, as an address: one with no scheme is a site's, or this machine's when it names it. */
export const addressOf = (typed: string): string => {
  const words = typed.trim();
  if (/^https?:\/\//iu.test(words)) return words;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/iu.test(words)) return `http://${words}`;
  return `https://${words}`;
};
