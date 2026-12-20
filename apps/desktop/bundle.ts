/**
 * Builds the `.app` and `.dmg` (`npm run bundle`), signed on macOS with a code-signing identity
 * from the login keychain when there is one.
 *
 * macOS keeps what the person allowed an app — reaching the screen, other apps, folders, a
 * keychain item — under the app's signature. An app signed ad hoc gets a new signature with every
 * build, so each build is a stranger and asks for all of it again. Signed with the same identity,
 * every build is the same app, and what was allowed once stays allowed.
 *
 * `APPLE_SIGNING_IDENTITY`, which Tauri reads, chooses the identity; left unset, the first
 * Apple Development identity is taken, then any other. The repository names none, since an
 * identity names its person.
 */
import { execFileSync, spawnSync } from 'node:child_process';

const PREFERRED = ['Apple Development', 'Developer ID Application', 'Apple Distribution'];

/** The code-signing identities of the keychain, by the names `codesign` takes. */
const identities = (): string[] => {
  try {
    const listed = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    return [...listed.matchAll(/^\s*\d+\)\s+[0-9A-F]{40}\s+"([^"]+)"/gmu)].map((match) => match[1] ?? '').filter(Boolean);
  } catch {
    return [];
  }
};

const chosen = (): string | null => {
  const named = process.env['APPLE_SIGNING_IDENTITY']?.trim();
  if (named) return named;
  if (process.platform !== 'darwin') return null;
  const found = identities();
  return PREFERRED.map((kind) => found.find((identity) => identity.startsWith(kind))).find((identity) => identity !== undefined) ?? found[0] ?? null;
};

const identity = chosen();
if (process.platform === 'darwin' && identity === null) {
  console.warn('署名の鍵がキーチェーンにないので、署名せずにビルドします。ビルドするたびに、画面収録やアクセシビリティなどの許可を macOS がやり直させます。');
}
const built = spawnSync('npx', ['tauri', 'build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: identity === null ? process.env : { ...process.env, APPLE_SIGNING_IDENTITY: identity },
});
process.exit(built.status ?? 1);
