import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { UserPublic } from '../../shared/schemas.js';
import { api, ApiError } from '../api/client.js';

interface AuthModalProps {
  open: boolean;
  demoUsers: UserPublic[];
  demoUsersEnabled: boolean;
  onClose: () => void;
  onAuthenticated: (user: UserPublic) => void;
}

export function AuthModal(props: AuthModalProps) {
  const { open, demoUsers, demoUsersEnabled, onClose, onAuthenticated } = props;
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.85rem',
          }}
        >
          <h2 id="auth-modal-title" style={{ margin: 0, fontSize: '1.15rem' }}>
            {mode === 'login' ? 'Sign in to ReClaim AI' : 'Create your ReClaim AI account'}
          </h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close authentication dialog"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {demoUsersEnabled && demoUsers.length > 0 && (
          <div
            style={{
              padding: '0.85rem',
              borderRadius: '8px',
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              marginBottom: '1rem',
            }}
          >
            <p style={{ margin: '0 0 0.5rem', fontSize: '0.86rem', fontWeight: 700 }}>
              Instant Demo Roles (for multi-party Lost/Found walkthroughs)
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              {demoUsers.map((du) => (
                <button
                  key={du.id}
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void handleDemo(du.id)}
                >
                  {du.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
          {error && (
            <div className="banner-alert error" role="alert">
              <span>{error}</span>
            </div>
          )}

          {mode === 'register' && (
            <div className="field-group">
              <label htmlFor="auth-name" className="field-label">
                Full name
              </label>
              <input
                id="auth-name"
                type="text"
                className="input"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
              />
            </div>
          )}

          <div className="field-group">
            <label htmlFor="auth-email" className="field-label">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              className="input"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>

          <div className="field-group">
            <label htmlFor="auth-password" className="field-label">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              className="input"
              required
              minLength={mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            />
            {mode === 'register' && (
              <p className="field-help">Minimum 8 characters. Stored using salted scrypt hash.</p>
            )}
          </div>

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <div style={{ marginTop: '0.9rem', fontSize: '0.88rem' }}>
          {mode === 'login' ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
            >
              Need a new account? Register
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              Already have an account? Sign in
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
