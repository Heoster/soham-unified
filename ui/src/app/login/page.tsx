
'use client';

import {
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  signOut,
  getAuth,
} from 'firebase/auth';
import {app, firebaseConfigured, googleProvider} from '@/lib/firebase';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {useRouter, useSearchParams} from 'next/navigation';
import {useAuth} from '@/hooks/use-auth';
import {useEffect, useState} from 'react';
import {Eye, EyeOff} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {SohamMark} from '@/components/soham-mark';
import Link from 'next/link';
import {useToast} from '@/hooks/use-toast';
import {Suspense} from 'react';
import {SohamLoader} from '@/components/soham-loader';
import {getEnabledModels} from '@/lib/model-catalog';

/** Read from the same config the model selector uses — never a typed-in number. */
const LANDING_MODEL_COUNT = getEnabledModels().length;

const GoogleIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" {...props}>
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
    <path d="M1 1h22v22H1z" fill="none" />
  </svg>
);

const getFirebaseAuthErrorMessage = (error: unknown): string => {
  const appCheckDebugSteps = "\n\nThis is often caused by a Firebase App Check configuration issue. Please verify the following:\n1. The reCAPTCHA v3 Site Key in your .env file (NEXT_PUBLIC_RECAPTCHA_V3_SITE_KEY) is correct and not a placeholder.\n2. Your domain (e.g., localhost) is whitelisted in your Firebase project: App Check -> Apps.\n3. If App Check enforcement is enabled for Authentication, ensure it's initializing correctly.";

  if (typeof error !== 'object' || error === null) {
    return 'An unknown error occurred. Please try again.';
  }

  const err = error as { code?: string; message?: string };

  // Prioritize App Check related errors as they are common and cryptic.
  if (
    (err.message && err.message.includes('INTERNAL ASSERTION FAILED')) ||
    String(error).includes('INTERNAL ASSERTION FAILED') ||
    err.code === 'auth/firebase-app-check-token-is-invalid' ||
    err.code === 'auth/network-request-failed' 
  ) {
    return `Authentication failed due to a security policy misconfiguration. ${appCheckDebugSteps}`;
  }
  
  if (!err.code) {
    return `An unknown authentication error occurred. ${appCheckDebugSteps}`;
  }
  
  switch (err.code) {
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'Invalid credentials. Please check your email and password.';
    case 'auth/email-already-in-use':
      return 'This email is already registered. Please sign in or use a different email.';
    case 'auth/weak-password':
      return 'Your password is too weak. It must be at least 6 characters long.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/operation-not-allowed':
      return 'Email/password accounts are not enabled. Please contact support.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return ''; // Return an empty string to signify that this should be ignored.
    case 'auth/popup-blocked':
      return 'Pop-up blocked. Trying redirect authentication...';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for authentication. Please go to your Firebase project -> Authentication -> Settings -> Authorized domains, and add your domain.';
    default:
      return `An authentication error occurred. Please try again later. (Error: ${err.code})`;
  }
};

export default function LoginPage() {
  return (
    <Suspense fallback={<SohamLoader variant="overlay" label="Loading…" />}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {user, loading} = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const {toast} = useToast();

  const [isNamePromptOpen, setIsNamePromptOpen] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);
  // Only true when a popup actually failed. Rendering the fallback
  // unconditionally puts a second-choice path in front of every visitor.
  const [needsRedirectFallback, setNeedsRedirectFallback] = useState(false);
  const nextPath = searchParams?.get('next') || '/chat';

  const handleAuthError = (error: unknown) => {
    console.error('Authentication Error:', error);
    const errorMessage = getFirebaseAuthErrorMessage(error);
    if (errorMessage) {
      setError(errorMessage);
    } else {
      // If the error message is empty, it&apos;s an ignored error (like popup closed)
      setError(null);
    }
  }

  const handleGoogleSignIn = async () => {
    setError(null);
    const auth = getAuth(app);
    try {
      // First, try popup authentication
      await signInWithPopup(auth, googleProvider);
    } catch (error: unknown) {
      const err = error as { code?: string; message?: string };
      
      // If popup is blocked, automatically try redirect
      if (err.code === 'auth/popup-blocked') {
        try {
          setIsRedirecting(true);
          toast({
            title: 'Pop-up blocked',
            description: 'Redirecting to Google sign-in...',
          });
          await signInWithRedirect(auth, googleProvider);
          // Note: signInWithRedirect will redirect the page, so code after this won't execute
        } catch (redirectError: unknown) {
          setIsRedirecting(false);
          handleAuthError(redirectError);
        }
      } else {
        const code = (error as { code?: string })?.code;
        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
          setNeedsRedirectFallback(true);
        }
        handleAuthError(error);
      }
    }
  };

  const handleEmailSignUp = async () => {
    setError(null);
    if (password.length < 6) {
      setError('Password should be at least 6 characters.');
      return;
    }
    const auth = getAuth(app);
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      toast({
        title: 'Account Created! 🎉',
        description: 'Please enter your name to complete registration.',
      });
    } catch (error: unknown) {
      handleAuthError(error);
    }
  };

  const handleEmailSignIn = async () => {
    setError(null);
    const auth = getAuth(app);
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error: unknown) {
      handleAuthError(error);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authMode === 'signup') {
      await handleEmailSignUp();
      return;
    }
    await handleEmailSignIn();
  };

  const handleSaveName = async () => {
    if (!newUserName.trim()) {
      setError('Please enter your name.');
      return;
    }
    const auth = getAuth(app);
    const currentUser = auth.currentUser;
    if (!currentUser) {
      setError('An error occurred. Please try logging in again.');
      return;
    }
    setIsSavingName(true);
    setError(null);
    try {
      await updateProfile(currentUser, {displayName: newUserName.trim()});
      // The dialog closes on the auth-state event that follows, once Firebase
      // has the new name — closing it here could hide a failed write.
      setNewUserName('');
    } catch {
      setError('Could not save your name. Please try again.');
    } finally {
      setIsSavingName(false);
    }
  };

  // Hold the redirect until the name is saved.
  //
  // Without `isNamePromptOpen` in this guard the effect ran twice in quick
  // succession: it opened the welcome dialog, then — still seeing a user with
  // no display name — the next render sent them straight to /chat with the
  // dialog closed behind them. New accounts never got to give a name, so every
  // reply was authored by an unnamed user.
  useEffect(() => {
    if (loading || !user) return;
    if (!user.displayName) {
      setIsNamePromptOpen(true);
      return;
    }
    if (isNamePromptOpen) return;
    router.replace(nextPath);
  }, [user, loading, router, nextPath, isNamePromptOpen]);

  // Handle redirect result from Google sign-in
  useEffect(() => {
    const handleRedirectResult = async () => {
      const auth = getAuth(app);
      try {
        // Completes a Google sign-in that fell back to a redirect
        await getRedirectResult(auth);
      } catch (error: unknown) {
        handleAuthError(error);
      }
    };

    handleRedirectResult();
  }, []);

  if (loading) {
    return <SohamLoader variant="overlay" label="Authenticating…" />;
  }

  if (user && user.displayName) {
    return <SohamLoader variant="overlay" label="Redirecting…" />;
  }

  /*
   * No Firebase project attached: say so, and point at the thing that still
   * works. An unconfigured deployment used to render a normal sign-in form
   * whose every action threw `auth/invalid-api-key` — the failure surfaced as
   * a crash page rather than as the configuration fact it is.
   */
  if (!firebaseConfigured) {
    return (
      <div className="relative isolate flex min-h-screen w-full items-center justify-center bg-background px-4 py-10 text-foreground">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(circle_at_50%_-10%,hsl(var(--brand-orange)/0.12),transparent_55%),radial-gradient(circle_at_85%_110%,hsl(var(--brand-lime)/0.10),transparent_50%)]"
        />
        <main className="w-full max-w-[26rem]">
          <div className="rounded-3xl border border-border/70 bg-card p-6 shadow-[0_20px_60px_-24px_rgba(0,0,0,0.55)] sm:p-8">
            <div className="flex flex-col items-center text-center">
              <SohamMark size={56} animated className="rounded-2xl" title={null} />
              <h1 className="mt-5 text-2xl font-semibold tracking-tight">Accounts aren&apos;t configured</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                This build has no Firebase project attached, so signing in is switched off. SOHAM still works
                without an account: chat runs as an anonymous visitor and what it learns stays on this device.
              </p>
            </div>
            <Button className="mt-6 h-11 w-full" onClick={() => router.push('/chat')}>
              Continue to SOHAM
            </Button>
            <p className="mt-3 text-center text-xs text-muted-foreground">
              Operators: set <code className="rounded bg-muted px-1 py-0.5">NEXT_PUBLIC_FIREBASE_*</code> to enable
              accounts.
            </p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <>
      {/*
        One centred card. The previous layout was a two-column split: a 500px
        marketing panel on the left and the form on the right. It read as a
        pitch, pushed the actual inputs below the fold on a laptop, and lost the
        panel entirely on a phone — where most traffic arrives. Everything the
        panel said that a person signing up needs is now one line beneath the
        card. The rest was argument, and this screen is not the place to argue.
      */}
      <div className="relative isolate flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-background px-4 py-10 text-foreground sm:px-6">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(circle_at_50%_-10%,hsl(var(--primary)/0.10),transparent_55%),radial-gradient(circle_at_85%_110%,hsl(var(--brand-blue)/0.12),transparent_50%)]"
        />

        <main className="w-full max-w-[26rem] auth-rise-lg">
          <div className="rounded-3xl border border-border/70 bg-card p-6 shadow-[0_20px_60px_-24px_rgba(0,0,0,0.55)] sm:p-8">
            <div className="flex flex-col items-center text-center">
              <SohamMark size={56} animated className="rounded-2xl" title={null} />
              <h1 className="mt-5 text-2xl font-semibold tracking-tight text-foreground">
                {authMode === 'signin' ? 'Sign in to SOHAM' : 'Create your account'}
              </h1>
              <p className="mt-1.5 text-sm text-muted-foreground">
                {authMode === 'signin'
                  ? 'Pick up where you left off.'
                  : 'Free, and it takes about twenty seconds.'}
              </p>
            </div>

            <div className="mt-6 grid gap-3">
              <Button
                onClick={handleGoogleSignIn}
                variant="outline"
                className="h-11 w-full justify-center gap-2.5 bg-background/60 text-sm font-medium hover:bg-muted hover:text-foreground"
                disabled={isRedirecting}
              >
                <GoogleIcon className="h-[18px] w-[18px]" />
                {isRedirecting ? 'Redirecting…' : 'Continue with Google'}
              </Button>

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t border-border/70" />
                </div>
                <div className="relative flex justify-center">
                  <span className="bg-card px-3 text-[11px] uppercase tracking-wide text-muted-foreground">
                    or
                  </span>
                </div>
              </div>
            </div>

            {/* Keyed on the mode so the block re-animates when it switches. */}
            <form key={authMode} onSubmit={handleEmailSubmit} className="auth-swap mt-4 space-y-3.5">
              <div className="grid gap-1.5">
                <Label htmlFor="email" className="sr-only">
                  Email
                </Label>
                <Input
                  id="email"
                  type="email"
                  name="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  inputMode="email"
                  placeholder="you@example.com"
                  className="h-11"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  aria-invalid={Boolean(error)}
                  required
                />
              </div>

              <div className="grid gap-1.5">
                <div className="relative">
                  <Label htmlFor="password" className="sr-only">
                    Password
                  </Label>
                  <Input
                    id="password"
                    type={isPasswordVisible ? 'text' : 'password'}
                    name="password"
                    autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                    placeholder={authMode === 'signup' ? 'Choose a password' : 'Password'}
                    className="h-11 pr-11"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    aria-describedby={error ? 'auth-error' : undefined}
                    required
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-1 top-1/2 h-9 w-9 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    onClick={() => setIsPasswordVisible(!isPasswordVisible)}
                    aria-label={isPasswordVisible ? 'Hide password' : 'Show password'}
                  >
                    {isPasswordVisible ? <EyeOff size={16} /> : <Eye size={16} />}
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <p className="text-[11px] text-muted-foreground">
                    {authMode === 'signup' ? 'At least 6 characters' : '\u00a0'}
                  </p>
                  {authMode === 'signin' && (
                    <Link
                      href="/forgot-password"
                      className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
              </div>

              {error && (
                <p
                  id="auth-error"
                  role="alert"
                  aria-live="assertive"
                  className="whitespace-pre-wrap rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
                >
                  {error}
                </p>
              )}

              <Button
                type="submit"
                className="h-11 w-full bg-foreground text-sm font-medium text-background hover:bg-foreground/90"
              >
                {authMode === 'signin' ? 'Sign in' : 'Create account'}
              </Button>
            </form>

            <p className="mt-5 text-center text-sm text-muted-foreground">
              {authMode === 'signin' ? (
                <>
                  New here?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setAuthMode('signup');
                    }}
                    className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                  >
                    Create an account
                  </button>
                </>
              ) : (
                <>
                  Already have one?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setAuthMode('signin');
                    }}
                    className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                  >
                    Sign in
                  </button>
                </>
              )}
            </p>
          </div>

          <p className="mt-5 text-center text-[11px] leading-5 text-muted-foreground">
            {LANDING_MODEL_COUNT} models · free to use · chats stay in your browser
          </p>
        </main>

        <footer className="mt-8 space-y-2 text-center text-[11px] text-muted-foreground">
          <p>
            By continuing you agree to the{' '}
            <Link
              href="/terms"
              className="underline underline-offset-2 hover:text-foreground"
              target="_blank"
              rel="noopener noreferrer"
            >
              Terms
            </Link>{' '}
            and{' '}
            <Link
              href="/privacy"
              className="underline underline-offset-2 hover:text-foreground"
              target="_blank"
              rel="noopener noreferrer"
            >
              Privacy Policy
            </Link>
            .
          </p>
          <p className="text-muted-foreground/70">
            SOHAM by CODEEX-AI · Self Organising Hyper Adaptive Machine
          </p>
        </footer>

        {needsRedirectFallback && (
          <button
            type="button"
            onClick={async () => {
              setIsRedirecting(true);
              try {
                await signInWithRedirect(getAuth(app), googleProvider);
              } catch (err: unknown) {
                setIsRedirecting(false);
                handleAuthError(err);
              }
            }}
            className="mt-4 rounded-full border border-border/70 px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            Pop-up blocked — continue with redirect sign-in
          </button>
        )}
      </div>

      {/*
        Not dismissible. Closing it left the visitor signed in with no display
        name and no way back to this screen, because the redirect guard waits
        for the name. The only exit is to sign out and start again.
      */}
      <Dialog open={isNamePromptOpen} onOpenChange={() => {}}>
        <DialogContent
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>One thing before you start</DialogTitle>
            <DialogDescription>
              What should SOHAM call you? It appears next to your messages and
              can be changed later in settings.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="name">Your name</Label>
              <Input
                id="name"
                autoFocus
                autoComplete="given-name"
                maxLength={60}
                placeholder="Your name"
                value={newUserName}
                onChange={e => setNewUserName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    handleSaveName();
                  }
                }}
              />
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground"
              onClick={async () => {
                await signOut(getAuth(app));
                setIsNamePromptOpen(false);
              }}
            >
              Use a different account
            </Button>
            <Button onClick={handleSaveName} disabled={isSavingName || !newUserName.trim()}>
              {isSavingName ? 'Saving…' : 'Start chatting'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}


