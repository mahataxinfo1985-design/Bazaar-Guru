import React, { useState, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import {
  EMAIL_REGEX,
  isEmailIdentifier,
  isValidUsername,
  normalizeAuthEmail,
  normalizeUsername,
} from '../../packages/validation/index';
import { Mail, Lock, LogIn, UserPlus, Sparkles, Building2, AlertCircle, KeyRound, ArrowLeft, Check, X, AtSign, MailCheck } from 'lucide-react';

interface AuthScreenProps {
  onAuthSuccess: () => void;
  initialMode?: 'signin' | 'signup';
  inviteToken?: string;
}

export default function AuthScreen({ onAuthSuccess, initialMode = 'signin', inviteToken }: AuthScreenProps) {
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup' | 'magiclink' | 'forgot_password' | 'confirm_email'>(initialMode);
  const [pendingConfirmEmail, setPendingConfirmEmail] = useState('');
  const [unconfirmedLoginEmail, setUnconfirmedLoginEmail] = useState<string | null>(null);
  const [forgotStep, setForgotStep] = useState<'email' | 'otp' | 'password'>('email');
  const [otpCode, setOtpCode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
      setMessage(null);
      setUnconfirmedLoginEmail(null);
    }
  }, [initialMode]);

  // Password Security Strength Evaluation
  const checkPasswordStrength = (pwd: string) => {
    const hasMinLength = pwd.length >= 8;
    const hasNumber = /\d/.test(pwd);
    const hasLetters = /[a-zA-Z]/.test(pwd);
    const hasUpperLower = /[a-z]/.test(pwd) && /[A-Z]/.test(pwd);
    const hasSpecial = /[^a-zA-Z0-9]/.test(pwd);

    let score = 0;
    if (pwd.length > 0) score += 15;
    if (hasMinLength) score += 35;
    if (hasNumber) score += 20;
    if (hasUpperLower || (hasLetters && hasSpecial)) score += 15;
    if (hasSpecial) score += 15;

    score = Math.min(score, 100);

    let label = 'Too short';
    let barColor = 'bg-red-500';
    let textColor = 'text-red-600';

    if (!hasMinLength) {
      label = 'Weak (Must be at least 8 digits/characters)';
      barColor = 'bg-red-500';
      textColor = 'text-red-600';
    } else if (score < 60) {
      label = 'Moderate (Add uppercase letters & symbols)';
      barColor = 'bg-amber-500';
      textColor = 'text-amber-600';
    } else if (score < 85) {
      label = 'Good password';
      barColor = 'bg-blue-500';
      textColor = 'text-blue-600';
    } else {
      label = 'Strong password';
      barColor = 'bg-emerald-600';
      textColor = 'text-emerald-700';
    }

    return {
      score,
      label,
      barColor,
      textColor,
      hasMinLength,
      hasNumber,
      hasUpperLower,
      hasSpecial
    };
  };

  const pwdSecurity = checkPasswordStrength(mode === 'forgot_password' && forgotStep === 'password' ? newPassword : password);

  const handleGoogleSignIn = async () => {
    try {
      setGoogleLoading(true);
      setMessage(null);
      if (inviteToken && typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('bg_pending_invite_token', inviteToken);
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: {
            access_type: 'offline',
            prompt: 'select_account',
          },
        },
      });
      if (error) throw error;
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err.message || 'Google authentication failed. Please try again.',
      });
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleResendConfirmation = async (targetEmail: string) => {
    const cleanEmail = normalizeAuthEmail(targetEmail);
    if (!EMAIL_REGEX.test(cleanEmail)) {
      setMessage({ type: 'error', text: 'Enter your registered email address to resend confirmation.' });
      return;
    }
    setResending(true);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: {
          emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) throw error;
      setMessage({
        type: 'success',
        text: `Confirmation link re-sent to ${cleanEmail}. Please check your inbox and spam folder.`,
      });
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err?.message || 'Unable to resend confirmation email. Please wait a moment and try again.',
      });
    } finally {
      setResending(false);
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    setUnconfirmedLoginEmail(null);

    try {
      if (mode === 'magiclink') {
        const cleanEmail = normalizeAuthEmail(email);
        if (!EMAIL_REGEX.test(cleanEmail)) {
          throw new Error('Please enter a valid email address.');
        }
        const { error } = await supabase.auth.signInWithOtp({
          email: cleanEmail,
          options: {
            emailRedirectTo: window.location.origin,
          },
        });
        if (error) throw error;
        setMessage({
          type: 'success',
          text: `Magic login link sent to ${cleanEmail}! Please check your inbox.`,
        });
      } else if (mode === 'forgot_password') {
        const cleanEmail = normalizeAuthEmail(email);
        if (forgotStep === 'email') {
          const resp = await fetch('/api/auth/forgot-password/send-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: cleanEmail }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.error || 'Failed to send verification OTP.');
          setOtpCode('');
          setForgotStep('otp');
          setMessage({
            type: 'success',
            text: `A 6-digit verification OTP has been sent to ${cleanEmail}.`,
          });
        } else if (forgotStep === 'otp') {
          const cleanOtp = otpCode.replace(/\s+/g, '').trim();
          const resp = await fetch('/api/auth/forgot-password/verify-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: cleanEmail, otp: cleanOtp }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.error || 'Invalid or expired OTP code.');
          setResetToken(data.resetToken);
          setForgotStep('password');
          setMessage({
            type: 'success',
            text: 'OTP verified! Enter your new password below (minimum 8 characters).',
          });
        } else {
          if (newPassword.length < 8) {
            throw new Error('Password security requirement: Minimum 8 characters or digits are required.');
          }
          if (newPassword !== confirmNewPassword) {
            throw new Error('New password and confirm password do not match.');
          }
          const resp = await fetch('/api/auth/forgot-password/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: cleanEmail,
              resetToken,
              newPassword,
            }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) throw new Error(data.error || 'Failed to update password.');
          setPassword('');
          setNewPassword('');
          setConfirmNewPassword('');
          setOtpCode('');
          setResetToken('');
          setForgotStep('email');
          setMode('signin');
          setMessage({
            type: 'success',
            text: 'Password updated successfully! Please sign in now using your new password.',
          });
        }
      } else if (mode === 'signup') {
        const cleanEmail = normalizeAuthEmail(email);
        if (!EMAIL_REGEX.test(cleanEmail)) {
          throw new Error('Please enter a valid email address.');
        }

        const cleanUsername = username.trim() ? normalizeUsername(username) : '';
        if (cleanUsername) {
          if (!isValidUsername(cleanUsername)) {
            throw new Error('Username must be 3–32 characters (lowercase letters, numbers, dots, underscores, or hyphens).');
          }
          const checkResp = await fetch(`/api/auth/check-username?username=${encodeURIComponent(cleanUsername)}`).catch(() => null);
          if (checkResp?.ok) {
            const checkJson = await checkResp.json().catch(() => null);
            if (checkJson && !checkJson.available) {
              throw new Error('That username is already taken. Choose another or leave username blank.');
            }
          }
        }

        // Enforce 8 digits / characters minimum
        if (password.length < 8) {
          setMessage({
            type: 'error',
            text: 'Password security requirement: Minimum 8 characters or digits are required.',
          });
          setLoading(false);
          return;
        }

        const cleanBizName = inviteToken ? undefined : (businessName.trim() || 'My Business');
        if (inviteToken && typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('bg_pending_invite_token', inviteToken);
        }

        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
            data: {
              name: cleanBizName || cleanEmail.split('@')[0],
              ...(cleanBizName ? { business_name: cleanBizName } : {}),
              ...(cleanUsername ? { username: cleanUsername } : {}),
              ...(inviteToken ? { invite_token: inviteToken } : {}),
            },
          },
        });
        if (error) throw error;

        // Supabase returns empty identities array when email already exists and confirmation protection is enabled
        if (data?.user && Array.isArray((data.user as any).identities) && (data.user as any).identities.length === 0) {
          setMessage({
            type: 'error',
            text: `An account already exists for ${cleanEmail}. Please sign in with your password or reset it if needed.`,
          });
          setMode('signin');
          setEmail(cleanEmail);
          return;
        }

        if (!data?.session) {
          setPendingConfirmEmail(cleanEmail);
          setEmail(cleanEmail);
          setPassword('');
          setMode('confirm_email');
          setMessage({
            type: 'success',
            text: `Account created for ${cleanEmail}! Please verify your email using the link sent to your inbox before signing in.`,
          });
          return;
        }

        onAuthSuccess();
      } else {
        const rawIdentifier = email.trim();
        if (!rawIdentifier || !password) {
          throw new Error('Enter your email or username and password.');
        }

        if (isEmailIdentifier(rawIdentifier)) {
          const cleanEmail = normalizeAuthEmail(rawIdentifier);
          if (!EMAIL_REGEX.test(cleanEmail)) {
            throw new Error('Please enter a valid email address.');
          }
          const { error } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password,
          });
          if (error) {
            if (/email not confirmed/i.test(error.message || '')) {
              setUnconfirmedLoginEmail(cleanEmail);
              throw new Error(`Email address ${cleanEmail} is not confirmed yet. Check your inbox or click Resend Confirmation below.`);
            }
            throw error;
          }
          onAuthSuccess();
        } else {
          const resp = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: rawIdentifier, password }),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || !data?.session?.access_token) {
            if (data?.code === 'EMAIL_NOT_CONFIRMED') {
              setUnconfirmedLoginEmail(data?.email || '');
            }
            throw new Error(data?.error || 'Invalid username or password.');
          }
          const { error: sessErr } = await supabase.auth.setSession({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
          });
          if (sessErr) throw sessErr;
          onAuthSuccess();
        }
      }
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err.message || 'An error occurred during authentication.',
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full">
      {/* Header */}
      <div className="text-center mb-5">
        <div className="flex justify-center mb-2">
          <img 
            src="/logo.png" 
            alt="Bazaar-Guru" 
            className="h-12 w-auto object-contain" 
          />
        </div>
        <p className="text-[#3E5368] text-xs font-semibold">
          {mode === 'confirm_email'
            ? 'Verify Your Email Address'
            : mode === 'signup'
            ? (inviteToken ? 'Create Your Account to Join Team Workspace' : 'Create Your Business Workspace (Register New Account)')
            : mode === 'forgot_password'
            ? 'Reset Your Password'
            : 'Sign in with email or username to access your cloud workspace'}
        </p>
      </div>

      {message && (
        <div className={`p-3.5 rounded-lg mb-5 flex flex-col gap-2 text-xs font-semibold ${
          message.type === 'success' 
            ? 'bg-[#E6F6EE] text-[#1E8E5A] border border-[#1E8E5A]/20' 
            : 'bg-[#FDECEC] text-[#C23B3B] border border-[#C23B3B]/20'
        }`}>
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{message.text}</span>
          </div>
          {unconfirmedLoginEmail && EMAIL_REGEX.test(unconfirmedLoginEmail) && (
            <button
              type="button"
              disabled={resending}
              onClick={() => handleResendConfirmation(unconfirmedLoginEmail)}
              className="self-start px-3 py-1.5 rounded-md bg-white border border-[#C23B3B]/30 text-[#12263A] hover:bg-[#FFFBF3] text-[11px] font-bold cursor-pointer disabled:opacity-50"
            >
              {resending ? 'Sending confirmation...' : 'Resend Confirmation Email'}
            </button>
          )}
        </div>
      )}

      {mode === 'confirm_email' ? (
        <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-5 text-center space-y-4">
          <MailCheck className="w-10 h-10 text-[#1F86CC] mx-auto" />
          <div className="space-y-1.5">
            <h3 className="text-sm font-bold text-[#12263A]">Confirm your inbox to continue</h3>
            <p className="text-xs text-[#3E5368] leading-relaxed">
              We sent a verification link to <strong className="text-[#12263A]">{pendingConfirmEmail || email}</strong>.
              Open the email and click the link to activate your account, then sign in.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={resending}
              onClick={() => handleResendConfirmation(pendingConfirmEmail || email)}
              className="w-full h-10 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
            >
              {resending ? 'Sending...' : 'Resend Confirmation Email'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setMessage(null);
              }}
              className="w-full h-10 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFF8EC] text-[#12263A] text-xs font-semibold cursor-pointer"
            >
              I've Confirmed — Go to Sign In
            </button>
          </div>
        </div>
      ) : (
      <>
      {/* Google OAuth Button */}
      {mode !== 'forgot_password' && (
        <div className="mb-4">
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={googleLoading}
            className="w-full flex items-center justify-center gap-3 h-10 bg-white hover:bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg transition duration-150 text-xs font-semibold text-[#12263A] cursor-pointer shadow-2xs disabled:opacity-50"
          >
            {googleLoading ? (
              <div className="w-4 h-4 border-2 border-[#E0771A]/30 border-t-[#E0771A] rounded-full animate-spin" />
            ) : (
              <>
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>Continue with Google</span>
              </>
            )}
          </button>

          <div className="relative my-4">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-[#E8DFCF]" />
            </div>
            <div className="relative flex justify-center text-[10px] uppercase font-bold text-[#3E5368]">
              <span className="bg-white px-2">Or continue with email</span>
            </div>
          </div>
        </div>
      )}

      {/* Email Form */}
      <form onSubmit={handleAuth} className="space-y-3.5">
        {mode === 'signup' && !inviteToken && (
          <div>
            <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider mb-1">
              Business / Company Name
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E5368]/60">
                <Building2 className="w-4 h-4" />
              </div>
              <input
                type="text"
                required
                placeholder="e.g. Aditya Retail Private Limited"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                className="block w-full pl-9 pr-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-xs font-medium"
              />
            </div>
          </div>
        )}

        <div>
          <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider mb-1">
            {mode === 'signin' ? 'Email Address or Username' : 'Email Address'}
          </label>
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E5368]/60">
              <Mail className="w-4 h-4" />
            </div>
            <input
              type={mode === 'signin' ? 'text' : 'email'}
              autoCapitalize="none"
              autoCorrect="off"
              required
              disabled={mode === 'forgot_password' && forgotStep !== 'email'}
              placeholder={mode === 'signin' ? 'name@company.com or username' : 'name@company.com'}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="block w-full pl-9 pr-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-xs font-medium disabled:opacity-70"
            />
          </div>
        </div>

        {mode === 'signup' && (
          <div>
            <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider mb-1">
              Username <span className="text-[#3E5368]/70 font-normal">(Optional)</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E5368]/60">
                <AtSign className="w-4 h-4" />
              </div>
              <input
                type="text"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="e.g. aditya_retail"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="block w-full pl-9 pr-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-xs font-medium"
              />
            </div>
          </div>
        )}

        {mode === 'forgot_password' && forgotStep === 'otp' && (
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider">
                6-Digit Email OTP
              </label>
              <button
                type="button"
                onClick={() => { setForgotStep('email'); setMessage(null); }}
                className="text-[11px] text-[#1F86CC] hover:underline font-medium cursor-pointer"
              >
                Change email / Resend
              </button>
            </div>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              placeholder="Enter 6-digit OTP"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
              className="block w-full px-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-sm tracking-widest font-mono font-bold text-center"
            />
          </div>
        )}

        {mode === 'forgot_password' && forgotStep === 'password' && (
          <div className="space-y-3">
            <div>
              <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider mb-1">
                New Password <span className="text-[#E0771A] font-bold">(Min. 8 chars)</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E5368]/60">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  type="password"
                  required
                  placeholder="Min 8 characters / digits"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="block w-full pl-9 pr-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-xs font-medium"
                />
              </div>
              {newPassword.length > 0 && (
                <div className="mt-2 p-2.5 bg-[#FFF8EC] rounded-lg border border-[#E8DFCF]/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[#3E5368]">Security Strength:</span>
                    <span className={`font-bold ${pwdSecurity.textColor}`}>{pwdSecurity.label}</span>
                  </div>
                  <div className="w-full h-1.5 bg-[#E8DFCF] rounded-full overflow-hidden">
                    <div className={`h-full transition-all duration-300 rounded-full ${pwdSecurity.barColor}`} style={{ width: `${pwdSecurity.score}%` }} />
                  </div>
                </div>
              )}
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider mb-1">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                placeholder="Re-enter new password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                className="block w-full px-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-xs font-medium"
              />
            </div>
          </div>
        )}

        {mode !== 'magiclink' && mode !== 'forgot_password' && (
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[11px] font-semibold text-[#3E5368] uppercase tracking-wider">
                Password {mode === 'signup' && <span className="text-[#E0771A] font-bold">(Min. 8 digits/chars)</span>}
              </label>
              {mode === 'signin' && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('forgot_password');
                    setForgotStep('email');
                    setOtpCode('');
                    setResetToken('');
                    setNewPassword('');
                    setConfirmNewPassword('');
                    setMessage(null);
                  }}
                  className="text-[11px] text-[#1F86CC] hover:underline font-medium cursor-pointer"
                >
                  Forgot password?
                </button>
              )}
            </div>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#3E5368]/60">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type="password"
                required
                placeholder={mode === 'signup' ? 'Min 8 characters / digits' : '••••••••'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="block w-full pl-9 pr-3 h-10 bg-[#FFFBF3] border border-[#E8DFCF] rounded-lg focus:outline-hidden focus:border-[#3BA0E6] text-[#12263A] placeholder-[#3E5368]/50 text-xs font-medium"
              />
            </div>

            {/* Real-time Password Security Progress Bar & Checklist for Registration */}
            {mode === 'signup' && password.length > 0 && (
              <div className="mt-2 p-2.5 bg-[#FFF8EC] rounded-lg border border-[#E8DFCF]/70 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#3E5368]">Security Strength:</span>
                  <span className={`font-bold ${pwdSecurity.textColor}`}>{pwdSecurity.label}</span>
                </div>
                
                {/* Progress Bar */}
                <div className="w-full h-1.5 bg-[#E8DFCF] rounded-full overflow-hidden">
                  <div 
                    className={`h-full transition-all duration-300 rounded-full ${pwdSecurity.barColor}`}
                    style={{ width: `${pwdSecurity.score}%` }}
                  />
                </div>

                {/* Requirements Checklist */}
                <div className="grid grid-cols-2 gap-1.5 pt-1 text-[10px]">
                  <div className={`flex items-center gap-1 ${pwdSecurity.hasMinLength ? 'text-[#1E8E5A] font-semibold' : 'text-[#3E5368]/70'}`}>
                    {pwdSecurity.hasMinLength ? <Check size={11} className="text-[#1E8E5A]" /> : <X size={11} className="text-red-400" />}
                    <span>Min. 8 characters/digits</span>
                  </div>
                  <div className={`flex items-center gap-1 ${pwdSecurity.hasNumber ? 'text-[#1E8E5A] font-semibold' : 'text-[#3E5368]/70'}`}>
                    {pwdSecurity.hasNumber ? <Check size={11} className="text-[#1E8E5A]" /> : <X size={11} className="text-red-400" />}
                    <span>At least 1 digit (0-9)</span>
                  </div>
                  <div className={`flex items-center gap-1 ${pwdSecurity.hasUpperLower ? 'text-[#1E8E5A] font-semibold' : 'text-[#3E5368]/70'}`}>
                    {pwdSecurity.hasUpperLower ? <Check size={11} className="text-[#1E8E5A]" /> : <X size={11} className="text-red-400" />}
                    <span>Upper & lower letters</span>
                  </div>
                  <div className={`flex items-center gap-1 ${pwdSecurity.hasSpecial ? 'text-[#1E8E5A] font-semibold' : 'text-[#3E5368]/70'}`}>
                    {pwdSecurity.hasSpecial ? <Check size={11} className="text-[#1E8E5A]" /> : <X size={11} className="text-red-400" />}
                    <span>Special character (!@#)</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full flex items-center justify-center gap-2 h-10 bg-[#E0771A] hover:bg-[#B85D0F] disabled:opacity-50 text-white font-semibold rounded-lg transition duration-150 text-xs cursor-pointer shadow-2xs mt-2"
        >
          {loading ? (
            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
          ) : mode === 'magiclink' ? (
            <>
              <Sparkles className="w-4 h-4" />
              Send Magic Link
            </>
          ) : mode === 'forgot_password' ? (
            <>
              <KeyRound className="w-4 h-4" />
              {forgotStep === 'email'
                ? 'Send 6-Digit OTP'
                : forgotStep === 'otp'
                ? 'Verify OTP & Continue'
                : 'Update Password & Sign In'}
            </>
          ) : mode === 'signup' ? (
            <>
              <UserPlus className="w-4 h-4" />
              {inviteToken ? 'Create Account & Join Team' : 'Register Business & Create Account'}
            </>
          ) : (
            <>
              <LogIn className="w-4 h-4" />
              Sign In
            </>
          )}
        </button>
      </form>

      {/* Navigation Footer */}
      <div className="mt-4 pt-3 border-t border-[#E8DFCF] flex flex-col gap-2 text-center text-xs">
        {mode === 'forgot_password' ? (
          <button
            type="button"
            onClick={() => {
              setMode('signin');
              setForgotStep('email');
              setMessage(null);
            }}
            className="flex items-center justify-center gap-1.5 text-[#1F86CC] hover:underline font-semibold cursor-pointer"
          >
            <ArrowLeft size={14} />
            <span>Back to Sign In</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                setMode(mode === 'signup' ? 'signin' : 'signup');
                setMessage(null);
              }}
              className="text-[#1F86CC] hover:underline font-semibold cursor-pointer"
            >
              {mode === 'signup' ? 'Already registered? Sign In here' : "Don't have an account? Register new business"}
            </button>

            <button
              type="button"
              onClick={() => {
                setMode(mode === 'magiclink' ? 'signin' : 'magiclink');
                setMessage(null);
              }}
              className="text-[#3E5368] hover:text-[#12263A] font-medium transition cursor-pointer"
            >
              {mode === 'magiclink' ? 'Back to password login' : 'Or log in with passwordless magic link'}
            </button>
          </>
        )}
      </div>
      </>
      )}
    </div>
  );
}
