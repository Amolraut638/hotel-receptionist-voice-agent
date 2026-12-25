import { useState, type SubmitEvent } from 'react';
import { ApiError, loginStaff } from '../api';
import type { SessionState } from '../types';

interface LoginFormProps {
  onSuccess: (session: SessionState) => void;
}

export function LoginForm({ onSuccess }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const session = await loginStaff(email, password);
      onSuccess(session);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to reach server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <h1>Hotel Staff Login</h1>
        <p className="muted">
          Sign in with your hotel staff account. Accounts are created by admin CLI.
        </p>
        <form
          className="login-form"
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
        >
          <label className="field">
            <span>Staff Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              placeholder="staff@hotel.example"
              disabled={submitting}
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              disabled={submitting}
            />
          </label>
          {error ? (
            <div className="alert-error" role="alert">
              {error}
            </div>
          ) : null}
          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
