import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isRouteErrorResponse, NavLink, Outlet, ScrollRestoration, useLoaderData, useNavigate, useNavigation, useParams, useRevalidator, useRouteError, useSearchParams } from 'react-router-dom';

import type { AppState } from '@mail/domain';

import { api } from './api';
import { SetupBrand } from './brand';
import { setupPhaseLabel, SignedOutEntry } from './entry';
import { pendingKey, usePendingOperations } from './pending';
import { PendingOverlay } from './progress';

/**
 * A route loader can run several API calls in parallel (e.g. switching
 * Account) while the previous page stays on screen, so without this bar
 * that wait looks indistinguishable from the app being stuck.
 */
export const NavigationProgress = () => {
  const navigation = useNavigation();
  const active = navigation.state !== 'idle';
  return <div className={active ? 'nav-progress active' : 'nav-progress'} role="progressbar" aria-hidden={!active}>
    {active && <span className="sr-only">読み込み中…</span>}
  </div>;
};

/**
 * The key a scroll position is remembered under. A page loaded from the address
 * bar always has the key `default`, so it is told apart by its path instead;
 * otherwise a reload of one screen would restore the position of another.
 */
export const scrollKey = (location: { key: string; pathname: string }): string =>
  location.key === 'default' ? location.pathname : location.key;

/** Every screen opens at its top, and the back button returns to where the reader was. */
export const RootLayout = () => <><NavigationProgress /><ScrollRestoration getKey={scrollKey} /><Outlet /></>;

export const OAuthError = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryError = searchParams.get('error') ?? '';
  const [error, setError] = useState(queryError);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!queryError) return;
    setError(queryError);
    setSearchParams({}, { replace: true });
  }, [queryError, setSearchParams]);
  const signIn = async () => {
    setBusy(true); setError('');
    try { window.location.assign((await api.beginGoogleLogin()).authorizationUrl); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Google 認可を開始できませんでした。'); setBusy(false); }
  };
  return <SignedOutEntry busy={busy} error={error} onSignIn={() => void signIn()} />;
};

const SetupCard = ({ children }: { children: React.ReactNode }) => <main className="setup-shell"><section className="setup-card login-card">{children}</section></main>;

/**
 * A signed-in person with no Account of their own yet. Starting one asks for
 * no name and no Google permission: it is named after them, and its mailbox is
 * connected later on the 接続 screen.
 */
export const SetupRoute = () => {
  const state = useLoaderData<AppState>();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Signing this Google account out returns the browser to whoever else is signed in on it, or to the entry.
  const logout = async () => {
    setBusy(true);
    try { await api.logout(); window.location.assign('/'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'ログアウトできませんでした。'); setBusy(false); }
  };
  if (state.kind !== 'unassigned') return null;
  const previous = state.people[1];
  const start = async () => {
    setBusy(true); setError('');
    try { await api.startAccount(); navigate('/setup/provisioning', { replace: true }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'はじめられませんでした。'); setBusy(false); }
  };
  return <SetupCard>
    <SetupBrand caption="WELCOME" />
    <p className="eyebrow">{state.identity.email}</p><h1>OrangeAgentをはじめる</h1>
    <p className="setup-copy">このGoogleアカウントで使い始めます。Gmail・カレンダー・Drive は、使いたくなったときに「接続」画面からつなげます。</p>
    {error && <p className="setup-error">{error}</p>}
    <button className="primary" onClick={() => void start()} disabled={busy}>{busy ? '準備しています…' : 'はじめる'}</button>
    <button className="quiet-button" onClick={() => void logout()} disabled={busy}>{previous ? `ログアウトして ${previous.email} に戻る` : '別のGoogleアカウントでログインする'}</button>
  </SetupCard>;
};

export const SetupProgressRoute = ({ failed }: { failed: boolean }) => {
  const state = useLoaderData<AppState>();
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (failed || state.kind !== 'provisioning') return undefined;
    const timer = window.setInterval(() => void revalidator.revalidate(), 5_000);
    return () => window.clearInterval(timer);
  }, [failed, revalidator, state.kind]);
  if (failed && state.kind !== 'provisioning_failed') return null;
  if (!failed && state.kind !== 'provisioning') return null;
  const retry = async () => {
    setBusy(true); setError('');
    try { await api.retryOnboarding(); navigate('/setup/provisioning', { replace: true }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '再試行できませんでした。'); setBusy(false); }
  };
  const restart = async () => {
    setBusy(true); setError('');
    try { await api.cancelOnboarding(); navigate('/setup', { replace: true }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '最初からやり直せませんでした。'); setBusy(false); }
  };
  if (failed && state.kind === 'provisioning_failed') return <SetupCard>
    <p className="eyebrow">FAILED</p><h1>アカウントを準備できませんでした</h1>
    <p className="setup-copy">{setupPhaseLabel(state.phase)}</p>
    <p className="setup-error">{state.error ?? 'データベースを用意できませんでした。'}{error && ` ${error}`}</p>
    <button className="primary" onClick={() => void retry()} disabled={busy}>{busy ? '再試行中…' : 'この段階から再試行する'}</button>
    <button className="quiet-button" onClick={() => void restart()} disabled={busy}>最初からやり直す</button>
  </SetupCard>;
  if (!failed && state.kind === 'provisioning') return <SetupCard>
    <p className="eyebrow">PREPARING</p><h1>アカウントを準備しています</h1>
    <p className="setup-copy">{setupPhaseLabel(state.phase)}</p>
    <div className="loading"><RefreshCw className="spin" size={18} />{revalidator.state === 'idle' ? '5秒ごとに状態を確認しています…' : '状態を確認中…'}</div>
  </SetupCard>;
  return null;
};

export const NotFoundRoute = () => <SetupCard><p className="eyebrow">404</p><h1>ページが見つかりません</h1><p className="setup-copy">このURLには対応する画面がありません。</p><NavLink className="primary" to="/">入口へ戻る</NavLink></SetupCard>;

type Logout = () => Promise<{ loggedOut: boolean }>;
type EntryNavigation = (to: string, options: { replace: true }) => void;

export const logoutFromRouteError = async (
  logout: Logout,
  navigate: EntryNavigation,
): Promise<void> => {
  await logout();
  navigate('/', { replace: true });
};

export const RouteError = ({ logout = api.logout }: { logout?: Logout }) => {
  const error = useRouteError();
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const message = isRouteErrorResponse(error) ? error.status === 404 ? 'Accountまたはページが見つかりません。' : error.statusText : error instanceof Error ? error.message : '画面を表示できませんでした。';
  const leave = async () => {
    setBusy(true);
    setLogoutError('');
    try {
      await logoutFromRouteError(logout, navigate);
    } catch (cause) {
      setLogoutError(cause instanceof Error ? cause.message : 'ログアウトできませんでした。');
      setBusy(false);
    }
  };
  return <SetupCard>
    <p className="eyebrow">ROUTE ERROR</p>
    <h1>画面を表示できません</h1>
    <p className="setup-error">{message}</p>
    {logoutError && <p className="setup-error">{logoutError}</p>}
    <button className="primary" type="button" onClick={() => void revalidator.revalidate()} disabled={revalidator.state !== 'idle'}>
      {revalidator.state !== 'idle' ? '再試行中…' : '再試行'}
    </button>
    <button className="quiet-button" type="button" onClick={() => void leave()} disabled={busy}>
      {busy ? 'ログアウト中…' : 'ログアウトして入口へ戻る'}
    </button>
  </SetupCard>;
};

export const LoadingRoute = () => <SetupCard><div className="loading"><RefreshCw className="spin" size={18} />読み込み中…</div></SetupCard>;
