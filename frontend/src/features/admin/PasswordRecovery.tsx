import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Icon } from '@/components/ui/Icon';
import { passwordRecoveryRedirectUrl, supabaseAuth, supabaseAuthConfigurationError } from '@/lib/supabaseAuth';
import './styles/admin.css';

function validEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setMessage('');
    const normalizedEmail = email.trim().toLowerCase();
    if (!validEmail(normalizedEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!supabaseAuth) {
      setError(`Password recovery is not configured. Missing: ${supabaseAuthConfigurationError || 'Supabase environment values'}.`);
      return;
    }
    setBusy(true);
    try {
      const { error: recoveryError } = await supabaseAuth.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: passwordRecoveryRedirectUrl(),
      });
      if (recoveryError) throw recoveryError;
      setMessage('If an account matches that email, a password reset link has been sent.');
    } catch (recoveryFailure) {
      const detail = recoveryFailure instanceof Error && recoveryFailure.message.trim()
        ? recoveryFailure.message
        : 'Unknown Supabase error';
      setError(`Password recovery failed: ${detail}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="miih-admin miih-recovery-screen">
      <form className="miih-auth-card miih-recovery-card" onSubmit={submit}>
        <Link className="miih-recovery-brand" to="/"># Made in India <span>- ZeAI</span></Link>
        <p className="miih-kicker">ADMIN ACCOUNT</p>
        <h1>Forgot your password?</h1>
        <p>Enter your administrator email. We will send a secure reset link if an account matches.</p>
        <label>Email address
          <input
            required
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@zeaisoft.com"
          />
        </label>
        {error && <p className="miih-admin-error" role="alert">{error}</p>}
        {message && <p className="miih-admin-good" role="status">{message}</p>}
        <button className="miih-admin-primary" type="submit" disabled={busy}>
          {busy ? 'Sending…' : 'Send reset link'}
        </button>
        <Link className="miih-auth-return" to="/admin/login">← Back to Admin sign in</Link>
      </form>
    </div>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const queryError = params.get('error_description') || params.get('error');
    if (queryError) {
      setError('This password reset link is invalid or has expired. Request a new link.');
      setChecking(false);
      return;
    }
    if (!supabaseAuth) {
      setError('Password recovery is not configured.');
      setChecking(false);
      return;
    }
    let settled = false;
    const finish = (valid: boolean) => {
      if (!active || settled) return;
      settled = true;
      if (!valid) setError('This password reset link is invalid or has expired. Request a new link.');
      setChecking(false);
    };
    const { data: subscription } = supabaseAuth.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' || session) finish(true);
    });
    supabaseAuth.auth.getSession().then(({ data, error: sessionError }) => {
      finish(!sessionError && Boolean(data.session));
    });
    const timeout = window.setTimeout(() => finish(false), 5000);
    return () => {
      active = false;
      window.clearTimeout(timeout);
      subscription.subscription.unsubscribe();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setMessage('');
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!supabaseAuth) {
      setError('Password recovery is not configured.');
      return;
    }
    setBusy(true);
    try {
      const { error: updateError } = await supabaseAuth.auth.updateUser({ password });
      if (updateError) throw updateError;
      await supabaseAuth.auth.signOut();
      setMessage('Your password has been updated. You can now sign in.');
      window.setTimeout(() => navigate('/admin/login', { replace: true }), 1200);
    } catch {
      setError('The password could not be updated. The reset link may have expired. Request a new link.');
    } finally {
      setBusy(false);
    }
  }

  if (checking) {
    return <div className="miih-admin miih-recovery-screen"><p className="miih-admin-loading">Checking reset link…</p></div>;
  }

  return (
    <div className="miih-admin miih-recovery-screen">
      <form className="miih-auth-card miih-recovery-card" onSubmit={submit}>
        <Link className="miih-recovery-brand" to="/"># Made in India <span>- ZeAI</span></Link>
        <p className="miih-kicker">PASSWORD RESET</p>
        <h1>Choose a new password</h1>
        <p>Enter and confirm your new administrator password.</p>
        <label>New password
          <div className="miih-auth-password">
            <input
              required
              minLength={8}
              type={passwordVisible ? 'text' : 'password'}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <button type="button" aria-label={`${passwordVisible ? 'Hide' : 'Show'} new password`} aria-pressed={passwordVisible} onClick={() => setPasswordVisible((visible) => !visible)}>
              <Icon name={passwordVisible ? 'eyeOff' : 'eye'} />
            </button>
          </div>
        </label>
        <label>Confirm new password
          <div className="miih-auth-password">
            <input
              required
              minLength={8}
              type={confirmVisible ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
            <button type="button" aria-label={`${confirmVisible ? 'Hide' : 'Show'} confirmed password`} aria-pressed={confirmVisible} onClick={() => setConfirmVisible((visible) => !visible)}>
              <Icon name={confirmVisible ? 'eyeOff' : 'eye'} />
            </button>
          </div>
        </label>
        {error && <p className="miih-admin-error" role="alert">{error}</p>}
        {message && <p className="miih-admin-good" role="status">{message}</p>}
        <button className="miih-admin-primary" type="submit" disabled={busy || Boolean(error)}>
          {busy ? 'Updating…' : 'Update password'}
        </button>
        <Link className="miih-auth-return" to="/admin/forgot-password">Request a new reset link</Link>
      </form>
    </div>
  );
}
