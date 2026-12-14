import React, { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Clock,
  Mail,
  Phone,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  KeyRound,
  ArrowRight,
  RefreshCw,
} from 'lucide-react';
import AuthScreen from './AuthScreen';
import { ROLE_METADATA } from '../services/auth/rbacService';
import {
  PublicInvitationPreviewDTO,
  acceptInvitationToken,
  declineInvitationToken,
  previewInvitationToken,
  sendInvitationPhoneOtp,
  verifyInvitationPhoneOtp,
} from '../services/team/teamClientService';

interface InviteAcceptancePageProps {
  token: string;
  sessionUser: { id: string; email?: string } | null;
  onAccepted: (businessId: string) => Promise<void> | void;
  onExit: () => void;
}

export default function InviteAcceptancePage({
  token,
  sessionUser,
  onAccepted,
  onExit,
}: InviteAcceptancePageProps) {
  const [preview, setPreview] = useState<PublicInvitationPreviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Phone OTP workflow state
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);

  // Declined / Success end state
  const [completedMessage, setCompletedMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    previewInvitationToken(token)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err: any) => {
        if (active) setError(err?.message || 'Unable to inspect invitation link.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSendOtp = async () => {
    setActionBusy(true);
    setError(null);
    setOtpNotice(null);
    try {
      const res = await sendInvitationPhoneOtp(token);
      setOtpSent(true);
      setOtpNotice(`Verification SMS dispatched to ${res.maskedPhone}.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to send verification OTP.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    setActionBusy(true);
    setError(null);
    try {
      const res = await verifyInvitationPhoneOtp(token, otpCode);
      if (res.verified) {
        setPhoneVerified(true);
        setOtpNotice('Phone number verified. You may now accept the invitation.');
      }
    } catch (err: any) {
      setError(err?.message || 'Invalid verification code.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAccept = async () => {
    setActionBusy(true);
    setError(null);
    try {
      const res = await acceptInvitationToken(token);
      setCompletedMessage(`Successfully joined "${res.businessName}" as ${ROLE_METADATA[res.role]?.label || res.role}.`);
      await onAccepted(res.businessId);
    } catch (err: any) {
      setError(err?.message || 'Unable to accept invitation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDecline = async () => {
    if (!confirm('Are you sure you want to decline this workspace invitation?')) return;
    setActionBusy(true);
    setError(null);
    try {
      await declineInvitationToken(token);
      setCompletedMessage('You have declined this invitation.');
      setPreview((prev) => (prev ? { ...prev, valid: false, status: 'declined' } : prev));
    } catch (err: any) {
      setError(err?.message || 'Unable to decline invitation.');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FFF8EC] flex items-center justify-center p-4 text-[#12263A]">
      <div className="w-full max-w-lg rounded-2xl bg-white border border-[#E8DFCF] shadow-xl overflow-hidden">
        <div className="bg-[#FFFBF3] px-6 py-4 border-b border-[#E8DFCF] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/app-icon.png" alt="Bazaar-Guru" className="w-8 h-8 rounded-lg object-contain" />
            <div>
              <h1 className="text-base font-bold text-[#12263A]">Team Workspace Invitation</h1>
              <p className="text-[11px] text-[#3E5368]">Secure verified business onboarding</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onExit}
            className="text-xs font-semibold text-[#3E5368] hover:text-[#12263A] cursor-pointer"
          >
            Back to App
          </button>
        </div>

        <div className="p-6 space-y-5">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-xs text-[#3E5368]">
              <RefreshCw className="animate-spin text-[#1F86CC] mr-2" size={16} />
              Validating invitation link...
            </div>
          ) : !preview ? (
            <div className="space-y-4 text-center py-4">
              <XCircle className="mx-auto text-[#C23B3B]" size={36} />
              <p className="text-sm font-bold text-[#12263A]">Invitation Unavailable</p>
              <p className="text-xs text-[#C23B3B]">{error || 'This invitation link is invalid or has been removed.'}</p>
              <button
                type="button"
                onClick={onExit}
                className="px-4 py-2 rounded-lg bg-[#1F86CC] text-white text-xs font-semibold cursor-pointer"
              >
                Return to Bazaar-Guru
              </button>
            </div>
          ) : completedMessage ? (
            <div className="space-y-4 text-center py-4">
              <CheckCircle2 className="mx-auto text-[#1E8E5A]" size={36} />
              <p className="text-sm font-bold text-[#12263A]">{completedMessage}</p>
              <button
                type="button"
                onClick={onExit}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E0771A] text-white text-xs font-semibold cursor-pointer"
              >
                <span>Open Workspace</span>
                <ArrowRight size={14} />
              </button>
            </div>
          ) : (
            <>
              {/* Invitation Summary Card */}
              <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-bold text-sm text-[#12263A]">
                    <Building2 size={16} className="text-[#1F86CC]" />
                    {preview.businessName}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                      preview.status === 'pending'
                        ? 'bg-[#EAF5FD] text-[#1F86CC]'
                        : 'bg-[#FDECEC] text-[#C23B3B]'
                    }`}
                  >
                    {preview.status}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[#3E5368]">
                  <p className="flex items-center gap-1.5">
                    <ShieldCheck size={14} className="text-[#1E8E5A]" />
                    Role:{' '}
                    <strong className="text-[#12263A]">
                      {ROLE_METADATA[preview.assignedRole]?.label || preview.assignedRole}
                    </strong>
                  </p>
                  <p className="flex items-center gap-1.5">
                    {preview.invitationMethod === 'email' ? (
                      <Mail size={14} className="text-[#1F86CC]" />
                    ) : (
                      <Phone size={14} className="text-[#1F86CC]" />
                    )}
                    Target: <strong className="font-mono text-[#12263A]">{preview.maskedContact}</strong>
                  </p>
                </div>

                <p className="flex items-center gap-1.5 text-[11px] text-[#3E5368]">
                  <Clock size={12} />
                  Expires: {new Date(preview.expiresAt).toLocaleString()}
                </p>
              </div>

              {error && (
                <div className="rounded-lg border border-[#C23B3B]/30 bg-[#FDECEC] p-3 text-xs font-medium text-[#C23B3B] flex items-start gap-2">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {otpNotice && (
                <div className="rounded-lg border border-[#1E8E5A]/30 bg-[#E6F6EE] p-3 text-xs font-medium text-[#1E8E5A]">
                  {otpNotice}
                </div>
              )}

              {!preview.valid ? (
                <div className="text-center py-2 space-y-3">
                  <p className="text-xs text-[#3E5368]">
                    This invitation is <strong>{preview.status}</strong> and can no longer be accepted. Please request a fresh invitation from the business owner or administrator.
                  </p>
                  <button
                    type="button"
                    onClick={onExit}
                    className="px-4 py-2 rounded-lg border border-[#E8DFCF] text-xs font-semibold text-[#12263A] hover:bg-[#FFFBF3] cursor-pointer"
                  >
                    Return to Application
                  </button>
                </div>
              ) : !sessionUser ? (
                <div className="space-y-3 border-t border-[#E8DFCF] pt-4">
                  <p className="text-xs font-semibold text-[#12263A]">
                    Sign in or create an account to accept this invitation:
                  </p>
                  <AuthScreen
                    initialMode="signin"
                    inviteToken={token}
                    onAuthSuccess={() => {}}
                  />
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-lg border border-[#E8DFCF] p-3 bg-white text-xs text-[#3E5368]">
                    Signed in as <strong className="text-[#12263A]">{sessionUser.email || sessionUser.id}</strong>
                  </div>

                  {preview.invitationMethod === 'phone' && !phoneVerified && (
                    <div className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                      <p className="text-xs font-bold text-[#12263A] flex items-center gap-1.5">
                        <KeyRound size={14} className="text-[#E0771A]" /> Phone Ownership Verification Required
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={handleSendOtp}
                          className="px-3 py-1.5 rounded-lg bg-[#1F86CC] hover:bg-[#14689F] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          {otpSent ? 'Resend SMS OTP' : 'Send SMS Verification OTP'}
                        </button>
                      </div>

                      <div className="flex gap-2">
                        <input
                          type="text"
                          maxLength={6}
                          value={otpCode}
                          onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                          placeholder="Enter 6-digit OTP"
                          className="flex-1 h-9 rounded-lg border border-[#E8DFCF] px-3 bg-white text-xs font-mono"
                        />
                        <button
                          type="button"
                          disabled={actionBusy || otpCode.length !== 6}
                          onClick={handleVerifyOtp}
                          className="px-4 h-9 rounded-lg bg-[#1E8E5A] hover:bg-[#177047] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          Verify Code
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E8DFCF]">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={handleDecline}
                      className="px-3.5 py-2 rounded-lg border border-[#E8DFCF] text-xs font-semibold text-[#C23B3B] hover:bg-[#FDECEC] disabled:opacity-50 cursor-pointer"
                    >
                      Decline
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy || (preview.invitationMethod === 'phone' && !phoneVerified)}
                      onClick={handleAccept}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] text-white text-xs font-semibold shadow-2xs disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 size={14} />
                      <span>{actionBusy ? 'Joining...' : 'Accept & Join Business'}</span>
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
