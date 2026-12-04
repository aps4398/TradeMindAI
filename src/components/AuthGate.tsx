import { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import { Activity, Lock, Mail, ShieldCheck, User as UserIcon } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase.ts';

type AuthTab = 'login' | 'signup';

function formatAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please verify your credentials.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console > Authentication > Sign-in method. You can use Google Sign-In or enable Email/Password there.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in window was closed before completing authentication.';
    case 'auth/unauthorized-domain':
      return 'This domain is not in Firebase Console > Authentication > Settings > Authorized domains.';
    case 'auth/too-many-requests':
      return 'Too many login attempts. Wait a moment and try again.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed.';
  }
}

export function AuthGate() {
  const [tab, setTab] = useState<AuthTab>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      if (tab === 'signup') {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        const cleanName = name.trim();
        if (cleanName) {
          await updateProfile(cred.user, { displayName: cleanName.slice(0, 80) });
        }
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[#090B0F] px-4 py-10 text-slate-100">
      <div className="mx-auto w-full max-w-md">
        {/* Brand Header */}
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-blue-600 text-white">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-white">
                TradeMind AI
              </h1>
              <p className="text-xs text-slate-400">Quantitative Paper Trading OS</p>
            </div>
          </div>

          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-400">
            DEMO $100K
          </span>
        </div>

        {/* Auth Card */}
        <div className="rounded-md border border-[#1E2533] bg-[#10141C] p-6 shadow-2xl">
          <div className="mb-5 grid grid-cols-2 gap-1 rounded bg-[#161B26] p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                setError(null);
              }}
              className={`rounded py-2 font-semibold transition-colors ${
                tab === 'login' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('signup');
                setError(null);
              }}
              className={`rounded py-2 font-semibold transition-colors ${
                tab === 'signup' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Create Demo Account
            </button>
          </div>

          <p className="mb-4 text-xs text-slate-400">
            {tab === 'login'
              ? 'Sign in to access your persistent $100,000 paper portfolio, strategies, and journal.'
              : 'Register for an isolated $100,000 USD virtual paper-trading account stored in Cloud Firestore.'}
          </p>

          <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-3.5 text-xs">
            {tab === 'signup' && (
              <div>
                <label className="mb-1 block text-slate-400">Trader Display Name</label>
                <div className="flex items-center rounded border border-[#1E2533] bg-[#161B26] px-3 py-2">
                  <UserIcon className="mr-2 h-3.5 w-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Mercer"
                    maxLength={80}
                    className="w-full bg-transparent text-white placeholder:text-slate-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-slate-400">Email Address</label>
              <div className="flex items-center rounded border border-[#1E2533] bg-[#161B26] px-3 py-2">
                <Mail className="mr-2 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="trader@example.com"
                  autoComplete="email"
                  className="w-full bg-transparent text-white placeholder:text-slate-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-slate-400">Password</label>
              <div className="flex items-center rounded border border-[#1E2533] bg-[#161B26] px-3 py-2">
                <Lock className="mr-2 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete={tab === 'signup' ? 'new-password' : 'current-password'}
                  className="w-full bg-transparent text-white placeholder:text-slate-500 focus:outline-none"
                />
              </div>
            </div>

            {error && (
              <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded bg-blue-600 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting
                ? 'Authenticating...'
                : tab === 'login'
                  ? 'Sign In to Terminal'
                  : 'Create $100,000 Demo Account'}
            </button>
          </form>

          <div className="my-4 flex items-center gap-3 text-[11px] text-slate-500">
            <div className="h-px flex-1 bg-[#1E2533]" />
            <span>OR</span>
            <div className="h-px flex-1 bg-[#1E2533]" />
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleGoogleSignIn()}
            className="flex w-full items-center justify-center gap-2 rounded border border-[#1E2533] bg-[#161B26] py-2.5 text-xs font-semibold text-slate-200 hover:bg-[#1E2533] disabled:opacity-50"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.89 3.02c2.28-2.1 3.53-5.19 3.53-8.84z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
              />
              <path
                fill="#34A853"
                d="M12 23c3.24 0 5.95-1.08 7.93-2.91l-3.89-3.02c-1.08.72-2.45 1.16-4.04 1.16-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
            </svg>
            <span>Continue with Google</span>
          </button>

          <div className="mt-5 flex items-start gap-2 rounded border border-[#1E2533] bg-[#0D1017] p-3 text-[11px] text-slate-400">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <span>
              Simulated Trading Only: Starting balance of <strong>$100,000.00 virtual USD</strong> per user. No real-money execution or exchange keys.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
