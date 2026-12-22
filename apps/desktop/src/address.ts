/** What was typed, as an address: one with no scheme is a site's, or this machine's when it names it. */
export const addressOf = (typed: string): string => {
  const words = typed.trim();
  if (/^https?:\/\//iu.test(words)) return words;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/iu.test(words)) return `http://${words}`;
  return `https://${words}`;
};

/** A remote's address as it is shown: a password or a key written in it is not. */
export const shownAddress = (url: string): string => url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/iu, (whole, scheme: string) => (whole.includes(':', scheme.length) || /^https?:/iu.test(scheme) ? `${scheme}•••@` : whole));
