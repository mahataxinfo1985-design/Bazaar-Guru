import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Shield,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { canManageRole } from '../../services/auth/rbacService';
import {
  BusinessInvitationDTO,
  changeTeamMemberRole,
  fetchTeamOverview,
  resendBusinessInvitation,
  revokeBusinessInvitation,
  revokeTeamMemberAccess,
  TeamMemberDTO,
} from '../../services/team/teamClientService';
import { BusinessRole } from '../../types/workspace';
import { ROLE_METADATA } from '../../services/auth/rbacService';
import AddMemberModal from '../../components/modals/AddMemberModal';

interface TeamMembersViewProps {
  businessId: string | null;
  businessName?: string;
  userRole: BusinessRole | null;
}

function formatFriendlyTeamError(raw: string): string {
  const lower = (raw || '').toLowerCase();
  if (lower.includes('schema_not_ready') || lower.includes('pgrst205') || lower.includes('could not find the table')) {
    return 'Team management database setup is not completed yet for this environment. Please run the database migrations first.';
  }
  if (lower.includes('no_active_membership') || lower.includes('active business membership')) {
    return 'Your account is not linked to an active business workspace yet. Refresh or create your business workspace to manage team members.';
  }
  return raw || 'Unable to load team members.';
}

function formatDisplayDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function getInvitationBadge(inv: BusinessInvitationDTO): {
  label: string;
  className: string;
} {
  if (inv.status === 'pending' && (inv.deliveryStatus === 'delivery_failed' || inv.deliveryStatus === 'skipped_unconfigured')) {
    return {
      label: 'Delivery Failed',
      className: 'bg-[#FDECEC] text-[#C23B3B] border border-[#C23B3B]/20',
    };
  }
  switch (inv.status) {
    case 'pending':
      return { label: 'Pending', className: 'bg-[#FFF3E0] text-[#E0771A] border border-[#E0771A]/20' };
    case 'accepted':
      return { label: 'Accepted', className: 'bg-[#E6F6EE] text-[#1E8E5A] border border-[#1E8E5A]/20' };
    case 'expired':
      return { label: 'Expired', className: 'bg-slate-100 text-[#3E5368] border border-[#E8DFCF]' };
    case 'revoked':
      return { label: 'Revoked', className: 'bg-[#FDECEC] text-[#C23B3B] border border-[#C23B3B]/20' };
    case 'declined':
      return { label: 'Declined', className: 'bg-[#FDECEC] text-[#C23B3B] border border-[#C23B3B]/20' };
    default:
      return { label: inv.status, className: 'bg-slate-100 text-[#3E5368]' };
  }
}

export default function TeamMembersView({
  businessId,
  businessName,
  userRole,
}: TeamMembersViewProps) {
  const [members, setMembers] = useState<TeamMemberDTO[]>([]);
  const [invitations, setInvitations] = useState<BusinessInvitationDTO[]>([]);
  const [assignableRoles, setAssignableRoles] = useState<BusinessRole[]>([]);
  const [currentUserEmail, setCurrentUserEmail] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);

  const canManageUsers = Boolean(
    userRole && ['owner', 'admin', 'secondary_admin'].includes(userRole)
  );

  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (mounted) setCurrentUserEmail(session?.user?.email ?? null);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const loadTeam = async () => {
    if (!businessId) return;
    setLoading(true);
    setError(null);
    try {
      const overview = await fetchTeamOverview(businessId);
      setMembers(overview.members || []);
      setInvitations(overview.invitations || []);
      setAssignableRoles(overview.assignableRoles || []);
    } catch (err: any) {
      setError(formatFriendlyTeamError(err?.message || ''));
      setMembers([]);
      setInvitations([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTeam();
  }, [businessId]);

  const activeMembers = useMemo(() => members.filter((m) => m.isActive), [members]);
  const pendingInvitations = useMemo(
    () => invitations.filter((inv) => inv.status === 'pending' || inv.status === 'expired'),
    [invitations]
  );

  const filteredActiveMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeMembers;
    return activeMembers.filter((m) => {
      const roleLabel = ROLE_METADATA[m.role]?.label || m.role;
      return (
        (m.name || '').toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q) ||
        roleLabel.toLowerCase().includes(q)
      );
    });
  }, [activeMembers, searchQuery]);

  const filteredInvitations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return invitations;
    return invitations.filter((inv) => {
      const roleLabel = ROLE_METADATA[inv.assignedRole]?.label || inv.assignedRole;
      return (
        (inv.invitedName || '').toLowerCase().includes(q) ||
        (inv.invitedEmail || '').toLowerCase().includes(q) ||
        roleLabel.toLowerCase().includes(q) ||
        inv.status.toLowerCase().includes(q)
      );
    });
  }, [invitations, searchQuery]);

  const handleRoleChange = async (memberId: string, nextRole: BusinessRole) => {
    if (!businessId) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await changeTeamMemberRole(businessId, memberId, nextRole);
      await loadTeam();
      setNotice(`Role updated to ${ROLE_METADATA[nextRole]?.label || nextRole}.`);
    } catch (err: any) {
      setError(err?.message || 'Unable to update team member role.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeMember = async (member: TeamMemberDTO) => {
    if (!businessId) return;
    const label = member.name || member.email || 'this team member';
    if (!window.confirm(`Revoke business access for ${label}? They will lose access immediately.`)) {
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await revokeTeamMemberAccess(businessId, member.id);
      await loadTeam();
      setNotice(`Access revoked for ${label}.`);
    } catch (err: any) {
      setError(err?.message || 'Unable to revoke team member access.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResend = async (inv: BusinessInvitationDTO) => {
    if (!businessId) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await resendBusinessInvitation(businessId, inv.id);
      await loadTeam();
      if (res.delivery.ok) {
        setNotice(`Invitation email resent to ${inv.invitedEmail || 'recipient'}.`);
      } else {
        setError(
          `Invitation refreshed, but email delivery failed: ${
            res.delivery.error || 'Email service is not configured.'
          }`
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to resend invitation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeInvite = async (inv: BusinessInvitationDTO) => {
    if (!businessId) return;
    const label = inv.invitedName || inv.invitedEmail || 'this recipient';
    if (!window.confirm(`Cancel the pending invitation for ${label}?`)) {
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await revokeBusinessInvitation(businessId, inv.id);
      await loadTeam();
      setNotice(`Invitation cancelled for ${label}.`);
    } catch (err: any) {
      setError(err?.message || 'Unable to cancel invitation.');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#12263A] tracking-tight flex items-center gap-2">
            <Users size={20} className="text-[#1F86CC]" />
            <span>Team Members</span>
          </h2>
          <p className="text-xs text-[#3E5368] mt-0.5">
            Manage who has access to {businessName ? businessName : 'your business'}.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadTeam}
            disabled={loading || !businessId}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFFBF3] px-3 py-2 text-xs font-semibold text-[#12263A] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>

          {canManageUsers && (
            <button
              type="button"
              disabled={!businessId || actionBusy}
              onClick={() => {
                setError(null);
                setIsAddOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] text-white px-4 py-2 text-xs font-semibold shadow-2xs transition cursor-pointer disabled:opacity-50"
            >
              <Plus size={14} />
              <span>Add Member</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[#3E5368]">Total Members</p>
            <p className="text-2xl font-bold text-[#12263A] mt-1">{members.length}</p>
          </div>
          <div className="h-10 w-10 rounded-lg bg-[#EAF5FD] text-[#1F86CC] flex items-center justify-center">
            <Users size={18} />
          </div>
        </div>

        <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[#3E5368]">Active Members</p>
            <p className="text-2xl font-bold text-[#1E8E5A] mt-1">{activeMembers.length}</p>
          </div>
          <div className="h-10 w-10 rounded-lg bg-[#E6F6EE] text-[#1E8E5A] flex items-center justify-center">
            <UserCheck size={18} />
          </div>
        </div>

        <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[#3E5368]">Pending Invitations</p>
            <p className="text-2xl font-bold text-[#E0771A] mt-1">{pendingInvitations.length}</p>
          </div>
          <div className="h-10 w-10 rounded-lg bg-[#FFF3E0] text-[#E0771A] flex items-center justify-center">
            <Clock size={18} />
          </div>
        </div>
      </div>

      {/* Feedback Alerts */}
      {error && (
        <div className="rounded-xl border border-[#C23B3B]/30 bg-[#FDECEC] px-4 py-3 text-xs font-medium text-[#C23B3B]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#1E8E5A]/30 bg-[#E6F6EE] px-4 py-3 text-xs font-medium text-[#1E8E5A] flex items-center gap-2">
          <CheckCircle2 size={15} />
          <span>{notice}</span>
        </div>
      )}

      {/* Search Bar */}
      <div className="relative">
        <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#3E5368]" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search team members or invitations by name, email, or role..."
          className="w-full h-10 rounded-xl border border-[#E8DFCF] bg-white pl-10 pr-4 text-xs text-[#12263A] shadow-2xs focus:outline-none focus:border-[#1F86CC]"
        />
      </div>

      {/* Section 1: Active Members */}
      <div className="rounded-xl border border-[#E8DFCF] bg-white shadow-2xs overflow-hidden">
        <div className="bg-[#FFFBF3] px-4 py-3 border-b border-[#E8DFCF] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield size={15} className="text-[#1F86CC]" />
            <h3 className="text-sm font-bold text-[#12263A]">Active Members</h3>
          </div>
          <span className="text-[11px] font-semibold text-[#3E5368]">
            {filteredActiveMembers.length} {filteredActiveMembers.length === 1 ? 'member' : 'members'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#FFFBF3]/60 border-b border-[#E8DFCF] text-[#3E5368] font-semibold">
              <tr>
                <th className="p-3">Member</th>
                <th className="p-3">Role</th>
                <th className="p-3">Status</th>
                <th className="p-3">Date Added</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8DFCF]">
              {loading ? (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-xs text-[#3E5368]">
                    Loading active members...
                  </td>
                </tr>
              ) : filteredActiveMembers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-xs text-[#3E5368]">
                    {businessId
                      ? 'No active team members match your search.'
                      : 'Select an active business workspace to view team members.'}
                  </td>
                </tr>
              ) : (
                filteredActiveMembers.map((member) => {
                  const isSelf = Boolean(
                    currentUserEmail &&
                      member.email &&
                      member.email.toLowerCase() === currentUserEmail.toLowerCase()
                  );
                  const canEditTarget = Boolean(
                    canManageUsers &&
                      userRole &&
                      !isSelf &&
                      canManageRole(userRole, member.role, false)
                  );
                  const displayName = member.name?.trim() || member.email || 'Team Member';

                  return (
                    <tr key={member.id} className="hover:bg-[#FFFBF3]/50 transition">
                      <td className="p-3">
                        <div className="font-bold text-[#12263A]">{displayName}</div>
                        {member.email && (
                          <div className="text-[11px] text-[#3E5368]">{member.email}</div>
                        )}
                      </td>
                      <td className="p-3">
                        {canEditTarget && assignableRoles.length > 0 ? (
                          <select
                            disabled={actionBusy}
                            value={member.role}
                            onChange={(e) =>
                              handleRoleChange(member.id, e.target.value as BusinessRole)
                            }
                            aria-label={`Change role for ${displayName}`}
                            className="h-8 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-2.5 text-xs font-semibold text-[#12263A] focus:outline-none focus:border-[#1F86CC]"
                          >
                            {assignableRoles.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_METADATA[r]?.label || r}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#EAF5FD] text-[#1F86CC]">
                            {ROLE_METADATA[member.role]?.label || member.role}
                          </span>
                        )}
                      </td>
                      <td className="p-3">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#E6F6EE] text-[#1E8E5A]">
                          Active
                        </span>
                      </td>
                      <td className="p-3 text-[#3E5368]">{formatDisplayDate(member.createdAt)}</td>
                      <td className="p-3 text-right">
                        {canEditTarget ? (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleRevokeMember(member)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E8DFCF] px-2.5 py-1 text-[11px] font-semibold text-[#C23B3B] hover:bg-[#FDECEC] cursor-pointer disabled:opacity-40"
                          >
                            <UserX size={12} />
                            <span>Revoke Access</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#3E5368]">
                            {isSelf ? 'You' : member.role === 'owner' ? 'Business Owner' : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Pending & Recent Email Invitations */}
      <div className="rounded-xl border border-[#E8DFCF] bg-white shadow-2xs overflow-hidden">
        <div className="bg-[#FFFBF3] px-4 py-3 border-b border-[#E8DFCF] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Mail size={15} className="text-[#E0771A]" />
            <h3 className="text-sm font-bold text-[#12263A]">Pending Invitations</h3>
          </div>
          <span className="text-[11px] font-semibold text-[#3E5368]">
            {pendingInvitations.length} pending
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#FFFBF3]/60 border-b border-[#E8DFCF] text-[#3E5368] font-semibold">
              <tr>
                <th className="p-3">Recipient</th>
                <th className="p-3">Role</th>
                <th className="p-3">Status</th>
                <th className="p-3">Date Sent / Added</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8DFCF]">
              {loading ? (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-xs text-[#3E5368]">
                    Loading invitations...
                  </td>
                </tr>
              ) : filteredInvitations.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-xs text-[#3E5368]">
                    No email invitations yet. Click <strong>+ Add Member</strong> to invite an employee.
                  </td>
                </tr>
              ) : (
                filteredInvitations.map((inv) => {
                  const badge = getInvitationBadge(inv);
                  return (
                    <tr key={inv.id} className="hover:bg-[#FFFBF3]/50 transition">
                      <td className="p-3">
                        <div className="font-bold text-[#12263A]">
                          {inv.invitedName?.trim() || inv.invitedEmail || 'Invited Employee'}
                        </div>
                        {inv.invitedEmail && (
                          <div className="text-[11px] text-[#3E5368]">{inv.invitedEmail}</div>
                        )}
                      </td>
                      <td className="p-3">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#EAF5FD] text-[#1F86CC]">
                          {ROLE_METADATA[inv.assignedRole]?.label || inv.assignedRole}
                        </span>
                      </td>
                      <td className="p-3">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${badge.className}`}>
                          {badge.label}
                        </span>
                        {inv.deliveryError && inv.status === 'pending' && (
                          <p className="mt-1 text-[10px] text-[#C23B3B] max-w-[220px] truncate" title={inv.deliveryError}>
                            {inv.deliveryError}
                          </p>
                        )}
                      </td>
                      <td className="p-3 text-[#3E5368]">
                        <div>{formatDisplayDate(inv.createdAt)}</div>
                        {inv.status === 'pending' && (
                          <div className="text-[10px] text-[#3E5368]">
                            Expires {formatDisplayDate(inv.expiresAt)}
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-right space-x-2">
                        {canManageUsers && (inv.status === 'pending' || inv.status === 'expired') && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleResend(inv)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#3BA0E6]/40 bg-[#EAF5FD] hover:bg-[#DCEEFB] px-2.5 py-1 text-[11px] font-semibold text-[#1F86CC] cursor-pointer disabled:opacity-40"
                          >
                            Resend Invitation
                          </button>
                        )}
                        {canManageUsers && inv.status === 'pending' && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleRevokeInvite(inv)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E8DFCF] px-2.5 py-1 text-[11px] font-semibold text-[#C23B3B] hover:bg-[#FDECEC] cursor-pointer disabled:opacity-40"
                          >
                            Revoke Access
                          </button>
                        )}
                        {(inv.status === 'accepted' || inv.status === 'revoked' || inv.status === 'declined') && (
                          <span className="text-[11px] text-[#3E5368]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Member Dialog (Full Name, Email Address, Role only) */}
      <AddMemberModal
        isOpen={isAddOpen}
        businessId={businessId}
        assignableRoles={assignableRoles}
        onClose={() => setIsAddOpen(false)}
        onSuccess={async (res) => {
          setIsAddOpen(false);
          await loadTeam();
          if (res.delivery.ok) {
            setNotice(
              `Invitation email sent to ${res.invitation.invitedEmail || 'recipient'}.`
            );
          } else {
            setError(
              `Invitation saved, but email delivery failed: ${
                res.delivery.error || 'Email service is unavailable or not configured.'
              }`
            );
          }
        }}
      />
    </div>
  );
}
