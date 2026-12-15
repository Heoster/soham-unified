'use client';

import {
  createContext,
  useContext,
  useState,
  useEffect,
  Suspense,
  type ReactNode,
} from 'react';
import {type User, onAuthStateChanged, getAuth} from 'firebase/auth';
import {app} from '@/lib/firebase';
import {usePathname, useRouter, useSearchParams} from 'next/navigation';
import { SohamLoader } from '@/components/soham-loader';

interface AuthContextType {
  user: User | null;
  loading: boolean;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
});

/**
 * Local preview without Firebase: in a development build only, setting
 * NEXT_PUBLIC_DEV_FAKE_AUTH=true signs the app in as a demo user so the chat
 * screen can be opened without a Firebase project. A production build ignores
 * the flag entirely — it can never bypass sign-in.
 *
 * The value is inlined at build time, so the server render and the browser
 * agree on it and the first paint is already signed in (no "Authenticating…"
 * flash before hydration).
 */
const DEV_FAKE_AUTH =
  process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_DEV_FAKE_AUTH === 'true';

const DEV_FAKE_USER = {
  uid: 'dev-preview-user',
  displayName: 'Preview User',
  email: 'preview@soham.local',
  photoURL: null,
} as unknown as User;

export function AuthProvider({children}: {children: ReactNode}) {
  const [user, setUser] = useState<User | null>(DEV_FAKE_AUTH ? DEV_FAKE_USER : null);
  const [loading, setLoading] = useState(!DEV_FAKE_AUTH);

  useEffect(() => {
    if (DEV_FAKE_AUTH) return;

    const auth = getAuth(app);
    const unsubscribe = onAuthStateChanged(auth, user => {
      setUser(user);
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  return (
    <AuthContext.Provider value={{user, loading}}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

// A wrapper for protected routes
function ProtectedRouteInner({children}: {children: ReactNode}) {
  const {user, loading} = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    // Wait until Firebase has restored the session, then send signed-out
    // visitors to the login page. It comes back here (query included) after
    // sign-in.
    if (loading || user) {
      return;
    }

    const queryString = searchParams?.toString() || '';
    const nextPath = `${pathname}${queryString ? `?${queryString}` : ''}`;
    router.replace(`/login?next=${encodeURIComponent(nextPath)}`);
  }, [loading, user, router, pathname, searchParams]);

  if (loading) {
    return <SohamLoader variant="overlay" label="Authenticating…" />;
  }

  if (!user) {
    return <SohamLoader variant="overlay" label="Redirecting…" />;
  }

  return <>{children}</>;
}

export function ProtectedRoute({children}: {children: ReactNode}) {
  return (
    <Suspense fallback={<SohamLoader variant="overlay" label="Loading…" />}>
      <ProtectedRouteInner>{children}</ProtectedRouteInner>
    </Suspense>
  );
}
