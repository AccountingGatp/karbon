'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { APP_NAME, FIRM_NAME } from '@/lib/brand';
import Mark from '@/components/Mark';

const ERR: Record<string, string> = {
  not_in_team: 'This Google account is not part of the firm. Use your company email address.',
  sign_in_failed: 'Sign-in did not complete. Please try again.',
  missing_code: 'Sign-in did not complete. Please try again.'
};

// Envelopes for the illustration: x, y, rotation, scale, light (true) or blue
const ENV: [number, number, number, number, boolean][] = [
  [140, 110, -14, 1.1, false], [355, 90, 11, 0.8, true], [320, 245, -7, 1.3, false],
  [115, 255, 13, 0.8, true], [430, 400, -18, 0.6, true], [225, 170, 4, 0.55, true]
];

function Art() {
  return (
    <svg viewBox="0 0 480 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="lg-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#101a44" /><stop offset="1" stopColor="#04071a" /></linearGradient>
        <linearGradient id="lg-blue" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6d8bff" /><stop offset="1" stopColor="#1530b8" /></linearGradient>
        <linearGradient id="lg-lite" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#aebcff" /></linearGradient>
        <linearGradient id="lg-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#04071a" stopOpacity="0" /><stop offset=".55" stopColor="#04071a" stopOpacity=".92" /><stop offset="1" stopColor="#04071a" /></linearGradient>
        <linearGradient id="lg-flap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#000" stopOpacity=".28" /><stop offset="1" stopColor="#000" stopOpacity="0" /></linearGradient>
      </defs>
      <rect width="480" height="540" fill="url(#lg-bg)" />
      <g fill="#fff" opacity=".05">
        {Array.from({ length: 6 }).flatMap((_, r) => Array.from({ length: 5 }).map((__, c) => (
          (r + c) % 2 === 0 ? <rect key={`${r}-${c}`} x={c * 96} y={r * 96} width="96" height="96" /> : null
        )))}
      </g>
      {ENV.map(([x, y, rot, s, lite], i) => (
        <g key={i} transform={`translate(${x} ${y}) rotate(${rot}) scale(${s})`}>
          <rect x="-66" y="-30" width="140" height="92" rx="12" fill="#000" opacity=".35" />
          <rect x="-70" y="-46" width="140" height="92" rx="12" fill={lite ? 'url(#lg-lite)' : 'url(#lg-blue)'} />
          <path d="M-70 -34 L0 10 L70 -34 L70 -40 Q70 -46 64 -46 L-64 -46 Q-70 -46 -70 -40 Z" fill="url(#lg-flap)" />
          <path d="M-62 -38 L0 4 L62 -38" fill="none" stroke={lite ? '#7f93e6' : '#a9b9ff'} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M-68 -44 L68 -44" stroke="#fff" strokeOpacity=".5" strokeWidth="2" />
        </g>
      ))}
      <rect y="300" width="480" height="240" fill="url(#lg-fade)" />
    </svg>
  );
}

function Google() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function Login() {
  const err = useSearchParams().get('error');
  const [busy, setBusy] = useState(false);
  const domain = process.env.NEXT_PUBLIC_ALLOWED_DOMAIN || '';
  const go = async () => {
    setBusy(true);
    const { error } = await sb().auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${location.origin}/auth/callback`, queryParams: { hd: domain, prompt: 'select_account' } }
    });
    if (error) setBusy(false);
  };
  return (
    <div className="lg">
      <div className="lg-card">
        <div className="lg-left">
          <div className="lg-brand"><Mark size={30} />{APP_NAME}<span className="lg-pill">{FIRM_NAME} internal page</span></div>
          <div className="lg-form">
            <h1>Sign in to {APP_NAME}</h1>
            <p className="mu">Your firm’s shared inbox and work, in one place.</p>
            {err && <div className="err" role="alert">{ERR[err] || 'Something went wrong. Please try again.'}</div>}
            <button className="lg-btn" onClick={go} disabled={busy}><Google />{busy ? 'Opening Google…' : 'Continue with Google'}</button>
            {domain && <p className="sm mu lg-note">Only @{domain} accounts can sign in.</p>}
          </div>
          <p className="sm mu lg-foot">{FIRM_NAME} internal page. Access is limited to the {FIRM_NAME} team.</p>
        </div>
        <div className="lg-art">
          <Art />
          <div className="lg-tag"><b>{APP_NAME}</b><span>Shared inbox</span><span>and practice work</span></div>
        </div>
      </div>
    </div>
  );
}

export default function Page() {
  return <Suspense><Login /></Suspense>;
}
