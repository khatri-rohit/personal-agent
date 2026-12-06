import { useEffect, useState, type ReactNode } from 'react';
import { PRODUCT } from '@agent/agent-models';

import { sessionToken, SIGNED_OUT_EVENT } from '@/api/session';

/** The app, or how to sign in when this browser holds no token the server accepts. */
export function SignInGate({ children }: { children: ReactNode }) {
  const [signedIn, setSignedIn] = useState(() => sessionToken() !== undefined);
  useEffect(() => {
    const onSignedOut = () => setSignedIn(false);
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);
  if (signedIn) return children;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 p-8">
      <h1 className="type-hero-title text-foreground/95">Open it from your terminal</h1>
      <p className="text-sm text-muted-foreground">
        This browser is not signed in to {PRODUCT.title}. Run{' '}
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">{PRODUCT.command} web</code> in the
        folder you want to work in: it opens a signed-in page. The link it prints works once.
      </p>
    </main>
  );
}
