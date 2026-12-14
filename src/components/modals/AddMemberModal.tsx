import React, { useEffect, useState } from 'react';
import { Mail, Send, UserPlus, X } from 'lucide-react';
import { BusinessRole } from '../../types/workspace';
import { ROLE_METADATA } from '../../services/auth/rbacService';
import {
  BusinessInvitationDTO,
  createBusinessInvitation,
  DeliveryOutcomeDTO,
} from '../../services/team/teamClientService';

export const TEAM_INVITABLE_ROLES: BusinessRole[] = [
  'admin',
  'accountant',
  'sales_manager',
  'sales_staff',
  'purchase_manager',
  'inventory_manager',
  'cashier',
  'viewer',
];

interface AddMemberModalProps {
  isOpen: boolean;
  businessId: string | null;
  assignableRoles?: BusinessRole[];
  onClose: () => void;
  onSuccess: (result: {
    invitation: BusinessInvitationDTO;
    delivery: DeliveryOutcomeDTO;
  }) => Promise<void> | void;
}

export default function AddMemberModal({
  isOpen,
  businessId,
  assignableRoles,
  onClose,
  onSuccess,
}: AddMemberModalProps) {
  const allowedRoles: BusinessRole[] = (assignableRoles && assignableRoles.length > 0
    ? assignableRoles
    : TEAM_INVITABLE_ROLES
  ).filter((r) => r !== 'owner');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<BusinessRole>(allowedRoles[0] || 'accountant');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      if (allowedRoles.length > 0 && !allowedRoles.includes(role)) {
        setRole(allowedRoles[0]);
      }
    }
  }, [isOpen, assignableRoles]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!businessId) {
      setError('Select an active business workspace before inviting team members.');
      return;
    }

    const cleanName = fullName.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName) {
      setError('Full Name is required.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!allowedRoles.includes(role)) {
      setError('Please select a valid team role.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await createBusinessInvitation(businessId, {
        invitationMethod: 'email',
        invitedName: cleanName,
        email: cleanEmail,
        assignedRole: role,
      });
      setFullName('');
      setEmail('');
      await onSuccess(result);
    } catch (err: any) {
      setError(err?.message || 'Unable to create and send email invitation.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-member-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[#E8DFCF] overflow-hidden animate-in fade-in duration-150">
        <div className="bg-[#FFFBF3] px-5 py-4 border-b border-[#E8DFCF] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-[#EAF5FD] text-[#1F86CC] flex items-center justify-center">
              <UserPlus size={16} />
            </div>
            <div>
              <h3 id="add-member-modal-title" className="text-sm font-bold text-[#12263A]">
                Add Team Member
              </h3>
              <p className="text-[11px] text-[#3E5368]">
                Send a secure email invitation to join your business
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#3E5368] hover:bg-[#EAF5FD] hover:text-[#12263A] cursor-pointer"
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          {error && (
            <div className="rounded-lg border border-[#C23B3B]/30 bg-[#FDECEC] px-3 py-2.5 text-xs font-medium text-[#C23B3B]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-[#3E5368] mb-1">
              Full Name <span className="text-[#C23B3B]">*</span>
            </label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Priya Sharma"
              disabled={submitting}
              className="w-full h-9 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 text-[#12263A] focus:outline-none focus:border-[#1F86CC]"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#3E5368] mb-1">
              Email Address <span className="text-[#C23B3B]">*</span>
            </label>
            <div className="relative">
              <Mail size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#3E5368]" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="employee@company.com"
                disabled={submitting}
                className="w-full h-9 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] pl-9 pr-3 text-[#12263A] focus:outline-none focus:border-[#1F86CC]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#3E5368] mb-1">
              Role <span className="text-[#C23B3B]">*</span>
            </label>
            <select
              required
              value={role}
              onChange={(e) => setRole(e.target.value as BusinessRole)}
              disabled={submitting || allowedRoles.length === 0}
              className="w-full h-9 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 text-[#12263A] font-medium focus:outline-none focus:border-[#1F86CC]"
            >
              {allowedRoles.map((r) => (
                <option key={r} value={r}>
                  {ROLE_METADATA[r]?.label || r}
                </option>
              ))}
            </select>
            {ROLE_METADATA[role]?.description && (
              <p className="mt-1 text-[11px] text-[#3E5368]">{ROLE_METADATA[role].description}</p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E8DFCF]">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFFBF3] text-xs font-semibold text-[#3E5368] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || allowedRoles.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] text-xs font-semibold text-white shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              <Send size={13} />
              <span>{submitting ? 'Sending...' : 'Send Invitation'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
