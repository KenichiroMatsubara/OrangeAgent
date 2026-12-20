/**
 * The passwords the person's own Chrome keeps on this computer, read straight
 * from its profile's `Login Data` files (SQLite) for `browser_login`. A
 * password stays sealed until the moment it is typed: it is opened with the
 * key Chrome keeps in the macOS keychain as "Chrome Safe Storage", which the
 * keychain hands over only when the person allows it.
 *
 * Nothing here says a password: not in a return value meant for a model, not
 * in an error.
 */

import { execFile } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { access, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** One password Chrome saved: the site it signs in to, the page it was saved on, and the name typed with it. */
export type Saved = { site: string; loginUrl: string; username: string; sealed: Uint8Array };

/**
 * The profile's two password stores: the one kept on this computer, and the
 * one Chrome keeps for the Google Account. `ORANGEAGENT_CHROME_PROFILE` names
 * another profile folder than `Default`.
 */
export const loginDataFiles = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const profile = join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', env.ORANGEAGENT_CHROME_PROFILE || 'Default');
  return [join(profile, 'Login Data'), join(profile, 'Login Data For Account')];
};

/** The origin a site is named by, from an address or a bare host; null when it names none. */
export const siteOf = (name: string): string | null => {
  const text = name.trim();
  if (!text || /\s/u.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

type LoginRow = { origin_url: string; username_value: string | null; password_value: Uint8Array | null; signon_realm: string };

/** Reads one store from a copy, as Chrome may hold the file open. */
const readStore = async (path: string): Promise<Saved[]> => {
  if (!(await exists(path))) return [];
  const folder = await mkdtemp(join(tmpdir(), 'orangeagent-login-'));
  try {
    const copy = join(folder, 'Login Data');
    await copyFile(path, copy);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      const rows = db.prepare('SELECT origin_url, username_value, password_value, signon_realm FROM logins WHERE blacklisted_by_user = 0').all() as LoginRow[];
      return rows.flatMap((row): Saved[] => {
        const site = siteOf(row.signon_realm);
        if (!site || !row.password_value || row.password_value.length === 0) return [];
        if (siteOf(row.origin_url) !== site) return [];
        return [{ site, loginUrl: row.origin_url, username: row.username_value ?? '', sealed: row.password_value }];
      });
    } finally {
      db.close();
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

/** Every password saved in the given stores, still sealed; a store that is not there has none. */
export const readSaved = async (files: readonly string[]): Promise<Saved[]> => {
  const stores = await Promise.all(files.map(readStore));
  return stores.flat();
};

/** What a model may see of the saved passwords: the sites and the names, once each. */
export const sitesOf = (saved: readonly Saved[]): Array<{ site: string; username: string }> => {
  const seen = new Set<string>();
  return saved.flatMap((entry) => {
    const key = `${entry.site}\n${entry.username}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ site: entry.site, username: entry.username }];
  });
};

/** The one saved password for a site, or what to say when there is none or more than one. */
export const pick = (saved: readonly Saved[], name: string, username?: string): Saved | string => {
  const site = siteOf(name);
  if (!site) return `${name} is not the address of a site.`;
  const forSite = saved.filter((entry) => entry.site === site && (username === undefined || entry.username === username));
  if (forSite.length === 0) return `No password is saved in Chrome for ${site}${username === undefined ? '' : ` as ${username}`}.`;
  const names = [...new Set(forSite.map((entry) => entry.username))];
  if (names.length > 1) return `Chrome keeps several passwords for ${site}; say which username: ${names.join(', ')}.`;
  return forSite[0] as Saved;
};

/** The key Chrome on macOS seals passwords with, made from the keychain's "Chrome Safe Storage" password. */
export const chromeKey = (keychainPassword: string): Buffer => pbkdf2Sync(keychainPassword, 'saltysalt', 1003, 16, 'sha1');

const UNOPENED = 'A password Chrome saved could not be opened; Chrome may seal its passwords another way than this program knows.';

/** Opens one sealed password. */
export const decrypt = (sealed: Uint8Array, key: Buffer): string => {
  const bytes = Buffer.from(sealed);
  if (bytes.subarray(0, 3).toString('latin1') !== 'v10') throw new Error(UNOPENED);
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    return Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(UNOPENED);
  }
};

/**
 * Asks the keychain for Chrome's key. macOS shows the person a dialog the
 * first time; answering 許可 (not 常に許可) keeps the keychain asking again
 * the next time this program starts.
 */
export const keychainKey = async (): Promise<Buffer> => {
  const password = await new Promise<string>((resolve, reject) => {
    execFile('/usr/bin/security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage'], (error, stdout) => {
      if (error) {
        reject(new Error('The keychain did not hand over Chrome\'s key; allow it in the dialog macOS shows.'));
        return;
      }
      resolve(stdout.replace(/\n$/u, ''));
    });
  });
  return chromeKey(password);
};
