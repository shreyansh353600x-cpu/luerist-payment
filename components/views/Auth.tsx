'use client';
import React, { useState } from 'react';
import { post, Field, useApp } from '../ui';

function Art({ children }: { children?: any }) {
  return (
    <div className="auth-art">
      <div className="ring" /><div className="ring two" />
      <div>
        <div className="word">LUÉRIST</div>
        <div className="tag">Enterprise Resource Portal</div>
      </div>
      <div style={{ maxWidth: 420, position: 'relative' }}>
        {children || (
          <p style={{ color: '#d6b8c0', lineHeight: 1.7, margin: 0 }}>
            Funding, manufacturing, inventory, sales and every rupee in between — one connected record for the whole brand.
          </p>
        )}
        <div style={{ marginTop: 26, fontSize: 12, letterSpacing: 2, color: '#a07b86' }}>WWW.LUERIST.IN · @THELUERIST</div>
      </div>
    </div>
  );
}

function Pw({ value, onChange, auto = 'current-password', placeholder }: any) {
  const [show, setShow] = useState(false);
  return (
    <div className="pw">
      <input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={auto} placeholder={placeholder} />
      <button type="button" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
    </div>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'login' | '2fa' | 'forgot'>('login');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      if (step === 'login') {
        const r = await post<any>('auth/login', { identifier: id, password: pw });
        if (r.twofa) setStep('2fa'); else onDone();
      } else if (step === '2fa') {
        await post('auth/2fa', { code });
        onDone();
      } else {
        const r = await post<any>('auth/forgot', { identifier: id });
        setMsg(r.message);
      }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <form className="auth-card" onSubmit={submit}>
          <h2>{step === '2fa' ? 'Verify it’s you' : step === 'forgot' ? 'Reset password' : 'Welcome back'}</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            {step === '2fa' ? 'Enter the 6-digit code from your authenticator app.' : step === 'forgot' ? 'We’ll alert the administrator to send you a secure reset link.' : 'Sign in with your username, email or employee ID.'}
          </p>
          <div className="form mt">
            {step !== '2fa' && <Field label="Username / Email / Employee ID"><input autoFocus value={id} onChange={(e) => setId(e.target.value)} autoComplete="username" /></Field>}
            {step === 'login' && <Field label="Password"><Pw value={pw} onChange={setPw} /></Field>}
            {step === '2fa' && <Field label="Authentication code"><input autoFocus inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} style={{ fontSize: 22, letterSpacing: 8, textAlign: 'center' }} /></Field>}
            {err && <div className="err-box">{err}</div>}
            {msg && <div className="ok-box">{msg}</div>}
            <button className="btn primary" style={{ justifyContent: 'center', padding: '11px' }} disabled={busy}>
              {busy ? 'Please wait…' : step === 'login' ? 'Sign in' : step === '2fa' ? 'Verify' : 'Request reset'}
            </button>
            <div className="row between small">
              {step === 'login' ? <button type="button" className="link" onClick={() => { setStep('forgot'); setErr(''); }}>Forgot password?</button>
                : <button type="button" className="link" onClick={() => { setStep('login'); setErr(''); setMsg(''); }}>← Back to sign in</button>}
              <span className="muted">Accounts are created by the administrator</span>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export function Setup({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState<any>({ full_name: '', username: '', email: '', password: '', setup_key: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setV({ ...v, [k]: e.target.value });
  return (
    <div className="auth">
      <Art><p style={{ color: '#d6b8c0', lineHeight: 1.7 }}>First-time setup. Create the Founder / Super Admin account. Every other login is created from inside the ERP — there is no public registration.</p></Art>
      <div className="auth-form">
        <form className="auth-card" onSubmit={async (e) => {
          e.preventDefault(); setErr(''); setBusy(true);
          try { await post('setup', v); onDone(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
        }}>
          <h2>Set up LUÉRIST ERP</h2>
          <div className="form mt">
            <Field label="Setup key" hint="From the deployment settings (SETUP_KEY)"><input value={v.setup_key} onChange={set('setup_key')} /></Field>
            <Field label="Full name" req><input value={v.full_name} onChange={set('full_name')} /></Field>
            <Field label="Username" req><input value={v.username} onChange={set('username')} autoComplete="username" /></Field>
            <Field label="Email"><input type="email" value={v.email} onChange={set('email')} /></Field>
            <Field label="Password" req hint="At least 8 characters with letters and numbers"><Pw value={v.password} onChange={(x: string) => setV({ ...v, password: x })} auto="new-password" /></Field>
            {err && <div className="err-box">{err}</div>}
            <button className="btn primary" style={{ justifyContent: 'center', padding: 11 }} disabled={busy}>{busy ? 'Creating…' : 'Create Super Admin'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function ForcePassword({ onDone }: { onDone: () => void }) {
  const [cur, setCur] = useState('');
  const [n1, setN1] = useState('');
  const [n2, setN2] = useState('');
  const [err, setErr] = useState('');
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <form className="auth-card" onSubmit={async (e) => {
          e.preventDefault(); setErr('');
          if (n1 !== n2) return setErr('New passwords do not match');
          try { await post('auth/change-password', { current_password: cur, new_password: n1 }); onDone(); } catch (e: any) { setErr(e.message); }
        }}>
          <h2>Choose your password</h2>
          <p className="muted">You signed in with a temporary password. Set your own to continue.</p>
          <div className="form mt">
            <Field label="Temporary password"><Pw value={cur} onChange={setCur} /></Field>
            <Field label="New password" hint="At least 8 characters with letters and numbers"><Pw value={n1} onChange={setN1} auto="new-password" /></Field>
            <Field label="Confirm new password"><Pw value={n2} onChange={setN2} auto="new-password" /></Field>
            {err && <div className="err-box">{err}</div>}
            <button className="btn primary" style={{ justifyContent: 'center', padding: 11 }}>Save & continue</button>
            <button type="button" className="link small" onClick={async () => { await post('auth/logout').catch(() => {}); window.location.href = '/'; }}>Sign out</button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function ResetPassword({ token }: { token: string }) {
  const [n1, setN1] = useState('');
  const [n2, setN2] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <form className="auth-card" onSubmit={async (e) => {
          e.preventDefault(); setErr('');
          if (n1 !== n2) return setErr('Passwords do not match');
          try { await post('auth/reset', { token, password: n1 }); setDone(true); } catch (e: any) { setErr(e.message); }
        }}>
          <h2>Set a new password</h2>
          {done ? (
            <div className="form mt"><div className="ok-box">Password updated. You can sign in now.</div><a className="btn primary" href="/">Go to sign in</a></div>
          ) : (
            <div className="form mt">
              <Field label="New password"><Pw value={n1} onChange={setN1} auto="new-password" /></Field>
              <Field label="Confirm password"><Pw value={n2} onChange={setN2} auto="new-password" /></Field>
              {err && <div className="err-box">{err}</div>}
              <button className="btn primary" style={{ justifyContent: 'center', padding: 11 }}>Update password</button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}

export function NoDatabase() {
  return (
    <div className="auth">
      <Art />
      <div className="auth-form">
        <div className="auth-card">
          <h2>Database not connected</h2>
          <p className="muted">In Vercel, open this project → Storage → Create Database → Neon (Postgres) → connect it to this project, then redeploy.</p>
          <a className="btn" href="/legacy.html">Open the previous LUÉRIST app</a>
        </div>
      </div>
    </div>
  );
}
