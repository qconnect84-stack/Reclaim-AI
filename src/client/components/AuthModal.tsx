import { useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Headphones, KeyRound, MapPin, ShieldCheck } from 'lucide-react';
import './auth.css';
import type { UserPublic } from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';
import { useAccessibleDialog } from '../hooks/useAccessibleDialog.js';

const logo = new URL('../assets/reclaim-ai-logo.png', import.meta.url).href;

interface AuthModalProps {
  googleLoginEnabled: boolean;
  supabaseLoginEnabled?: boolean;
  supabaseProviders?: Array<'google' | 'github'>;
  googleLoginMessage: string | null;
  open: boolean;
  standalone?: boolean;
  demoUsers: UserPublic[];
  demoUsersEnabled: boolean;
  onClose: () => void;
  onAuthenticated: (user: UserPublic) => void;
}

export function AuthModal(props: AuthModalProps) {
  const {
    open,
    standalone = false,
    demoUsers,
    demoUsersEnabled,
    onClose,
    onAuthenticated,
    googleLoginEnabled,
    supabaseLoginEnabled = false,
    supabaseProviders = ['google'],
    googleLoginMessage,
  } = props;
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useAccessibleDialog(open && !standalone, dialogRef, onClose);

  if (!open && !standalone) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.register({ name, email, password });
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDemo(userId: string) {
    setError(null);
    setBusy(true);
    try {
      const res = await api.demoLogin(userId);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Demo login failed.');
    } finally {
      setBusy(false);
    }
  }

  const headerBar = (
    <header className="auth-page-header">
      <img src={logo} width={1024} height={341} alt="ReClaim AI" />
      {!standalone && (
        <button type="button" className="auth-back" onClick={onClose}>
          <ArrowLeft size={17} aria-hidden="true" /> Back to reports
        </button>
      )}
    </header>
  );

  const authColumns = (
    <>
      <section className="auth-intro" aria-label="ReClaim AI introduction">
          <p className="auth-question">What if lost didn’t mean gone?</p>
          <div className="tracking-scene auth-artwork" aria-hidden="true">
            <div className="tracking-plane"><i /><i /><i /><i className="tracking-pulse" /></div>
            <div className="tracking-beam" />
            <div className="tracking-pin"><div className="tracking-pin-face"><MapPin size={54} strokeWidth={1.55} /></div></div>
            <span className="tracking-chip tracking-chip-keys"><KeyRound size={24} /></span>
            <span className="tracking-chip tracking-chip-audio"><Headphones size={23} /></span>
          </div>
        </section>

        <div className="auth-content">
          <h1 id="auth-modal-title">{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
          <p className="auth-subtitle">
            {mode === 'login' ? 'Sign in to ReClaim AI.' : 'Join ReClaim AI to report and recover items.'}
          </p>

          {(error || googleLoginMessage) && (
            <p className="auth-error" role="alert">{error || googleLoginMessage}</p>
          )}

          {googleLoginEnabled && !busy ? (
            <a className="auth-google" href="/api/auth/google/start"><GoogleMark /> Continue with Google</a>
          ) : (
            <button type="button" className="auth-google" disabled><GoogleMark /> Continue with Google</button>
          )}
          {supabaseLoginEnabled && !busy && (
            <div className="auth-oauth-stack">
              {supabaseProviders.map((provider) => (
                <a
                  key={provider}
                  className="auth-google auth-supabase"
                  href={`/api/auth/supabase/start?provider=${encodeURIComponent(provider)}`}
                >
                  <ShieldCheck size={17} aria-hidden="true" />
                  <span>
                    Continue via Supabase OAuth ({provider === 'github' ? 'GitHub' : 'Google'})
                  </span>
                </a>
              ))}
            </div>
          )}
          {!googleLoginEnabled && !supabaseLoginEnabled && (
            <p className="auth-google-note">OAuth sign-in is unavailable on this server.</p>
          )}
          <div className="auth-divider">or use email</div>

          <form className="form-stack auth-form" onSubmit={(e) => void handleSubmit(e)} aria-busy={busy}>
            {mode === 'register' && (
              <div className="field-group">
                <label htmlFor="auth-name" className="field-label">Full name</label>
                <input id="auth-name" type="text" className="input" required minLength={2}
                  value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              </div>
            )}

            <div className="field-group">
              <label htmlFor="auth-email" className="field-label">Email address</label>
              <input id="auth-email" type="email" className="input" required placeholder="you@example.com"
                value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
            </div>
            <div className="field-group">
              <label htmlFor="auth-password" className="field-label">Password</label>
              <input id="auth-password" type="password" className="input" required
                minLength={mode === 'register' ? 8 : 1} value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                aria-describedby={mode === 'register' ? 'auth-password-hint' : undefined} />
              {mode === 'register' && <p className="field-help" id="auth-password-hint">Use at least 8 characters.</p>}
            </div>
            <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          {demoUsersEnabled && demoUsers.length > 0 && (
            <details className="auth-demo">
              <summary>Try a demo account</summary>
              <div className="auth-demo-actions">
                {demoUsers.map((user) => (
                  <button key={user.id} type="button" className="btn btn-sm" disabled={busy}
                    onClick={() => void handleDemo(user.id)}>{user.name}</button>
                ))}
              </div>
            </details>
          )}

          <p className="auth-switch">
            {mode === 'login' ? 'New to ReClaim AI?' : 'Already have an account?'}{' '}
            <button type="button" disabled={busy} onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setPassword('');
              setError(null);
            }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button>
          </p>
        </div>
    </>
  );

  if (standalone) {
    return (
      <div className="auth-page auth-page-standalone">
        <a href="#main-content" className="skip-link">
          Skip to sign in form
        </a>
        {headerBar}
        <main id="main-content" className="auth-layout">
          {authColumns}
        </main>
      </div>
    );
  }

  return (
    <div
      ref={dialogRef}
      className="auth-page"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      {headerBar}
      <div className="auth-layout">{authColumns}</div>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#4285F4" d="M43.61 24.46c0-1.36-.12-2.66-.34-3.92H24v7.42h11a9.4 9.4 0 0 1-4.07 6.17v5.18h6.59c3.86-3.55 6.09-8.77 6.09-14.85z"/>
      <path fill="#34A853" d="M24 44c5.51 0 10.13-1.83 13.51-4.69l-6.58-5.18c-1.83 1.23-4.17 1.97-6.93 1.97-5.33 0-9.85-3.59-11.46-8.41H5.75v5.31A20 20 0 0 0 24 44z"/>
      <path fill="#FBBC05" d="M12.54 27.69A11.98 11.98 0 0 1 12 24c0-1.28.22-2.52.54-3.69V15H5.75A19.92 19.92 0 0 0 4 24c0 3.22.77 6.27 1.75 9l6.79-5.31z"/>
      <path fill="#EA4335" d="M24 11.9c3.02 0 5.71 1.04 7.85 3.07l5.84-5.85C34.14 5.82 29.51 4 24 4A20 20 0 0 0 5.75 15l6.79 5.31C14.15 15.49 18.67 11.9 24 11.9z"/>
    </svg>
  );
}
