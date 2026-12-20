import { createCipheriv } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import { chromeKey, decrypt, pick, readSaved, siteOf, sitesOf } from './chrome.ts';

const KEYCHAIN = 'safe-storage-password';

const seal = (password: string): Uint8Array => {
  const cipher = createCipheriv('aes-128-cbc', chromeKey(KEYCHAIN), Buffer.alloc(16, ' '));
  return Buffer.concat([Buffer.from('v10'), cipher.update(password, 'utf8'), cipher.final()]);
};

type Row = { origin: string; realm: string; username: string; password: string | null; never?: boolean };

const loginData = async (rows: Row[]): Promise<string> => {
  const path = join(await mkdtemp(join(tmpdir(), 'login-data-')), 'Login Data');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE logins (origin_url VARCHAR NOT NULL, action_url VARCHAR, username_element VARCHAR, username_value VARCHAR,
    password_element VARCHAR, password_value BLOB, signon_realm VARCHAR NOT NULL, blacklisted_by_user INTEGER NOT NULL)`);
  const insert = db.prepare('INSERT INTO logins VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const row of rows) {
    insert.run(row.origin, '', 'email', row.username, 'password', row.password === null ? new Uint8Array() : seal(row.password), row.realm, row.never ? 1 : 0);
  }
  db.close();
  return path;
};

describe("the passwords Chrome keeps on this computer", () => {
  it("reads each saved sign-in's site, page, and username, but leaves the password sealed", async () => {
    const path = await loginData([
      { origin: 'https://www.example.com/login', realm: 'https://www.example.com/', username: 'me@example.com', password: 'hunter2' },
      { origin: 'https://never.example.com/', realm: 'https://never.example.com/', username: '', password: null, never: true },
      { origin: 'android://hash@com.example/', realm: 'android://hash@com.example/', username: 'me', password: 'app' },
    ]);

    const saved = await readSaved([path, join(tmpdir(), 'no-such-profile', 'Login Data For Account')]);

    expect(sitesOf(saved)).toEqual([{ site: 'https://www.example.com', username: 'me@example.com' }]);
    expect(saved[0]?.loginUrl).toBe('https://www.example.com/login');
    expect(JSON.stringify(saved)).not.toContain('hunter2');
    expect(decrypt(saved[0]?.sealed ?? new Uint8Array(), chromeKey(KEYCHAIN))).toBe('hunter2');
  });

  it('opens a password only with the keychain password Chrome sealed it with, and never says it', () => {
    const sealed = seal('hunter2');

    expect(() => decrypt(sealed, chromeKey('another'))).toThrow('could not be opened');
    expect(() => decrypt(Buffer.from('v11xxxx'), chromeKey(KEYCHAIN))).toThrow('could not be opened');
    try {
      decrypt(sealed, chromeKey('another'));
    } catch (error) {
      expect(String(error)).not.toContain('hunter2');
    }
  });

  it('finds the sign-in for a site named by its address, and asks which when there are several', async () => {
    const saved = await readSaved([await loginData([
      { origin: 'https://www.example.com/login', realm: 'https://www.example.com/', username: 'me@example.com', password: 'a' },
      { origin: 'https://shop.example.com/signin', realm: 'https://shop.example.com/', username: 'me', password: 'b' },
      { origin: 'https://shop.example.com/signin', realm: 'https://shop.example.com/', username: 'work', password: 'c' },
    ])]);

    expect(siteOf('www.example.com')).toBe('https://www.example.com');
    expect(siteOf('https://www.example.com/some/page?q=1')).toBe('https://www.example.com');
    expect(siteOf('not a site')).toBeNull();

    const one = pick(saved, 'https://www.example.com/anything');
    expect(typeof one === 'string' ? one : one.username).toBe('me@example.com');
    expect(pick(saved, 'shop.example.com')).toContain('me, work');
    const chosen = pick(saved, 'shop.example.com', 'work');
    expect(typeof chosen === 'string' ? chosen : chosen.loginUrl).toBe('https://shop.example.com/signin');
    expect(pick(saved, 'elsewhere.example.com')).toContain('No password is saved');
    expect(pick(saved, 'shop.example.com', 'nobody')).toContain('No password is saved');
  });
});
