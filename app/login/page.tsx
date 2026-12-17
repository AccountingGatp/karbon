'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { APP_NAME } from '@/lib/brand';

const ERR: Record<string, string> = {
  not_in_team: 'This Google account is not part of the firm. Use your company email address.',
  sign_in_failed: 'Sign-in did not complete. Please try again.',
  missing_code: 'Sign-in did not complete. Please try again.'
};

function Login() {
  const err = useSearchParams().get('error');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    await sb().auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${location.origin}/auth/callback`,
        queryParams: { hd: process.env.NEXT_PUBLIC_ALLOWED_DOMAIN || '', prompt: 'select_account' }
      }
    });
  };
  return (
    <div className="login">
      <div className="box">
        <h1 style={{ fontSize: 32 }}>{APP_NAME}</h1>
        <p className="mu" style={{ margin: 0 }}>Shared email and work for your firm. Sign in with your company Google account.</p>
        {err && <div className="err">{ERR[err] || 'Something went wrong. Please try again.'}</div>}
        <button className="pri" onClick={go} disabled={busy}>{busy ? 'Opening Google…' : 'Sign in with Google'}</button>
      </div>
    </div>
  );
}

export default function Page() {
  return <Suspense><Login /></Suspense>;
}
