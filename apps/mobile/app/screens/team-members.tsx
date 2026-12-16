import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Plus, RefreshCw, X } from 'lucide-react-native';
import { canManageRole, ROLE_METADATA } from '@permissions';
import { validateTeamInviteInput } from '@validation';
import { mobileApi, TeamOverviewPayload } from '../../lib/api';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  BgInput,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';
import type { BusinessRole } from '@shared-types';

const INVITE_ROLES: BusinessRole[] = [
  'admin',
  'accountant',
  'sales_manager',
  'sales_staff',
  'purchase_manager',
  'inventory_manager',
  'cashier',
  'viewer',
];

export default function TeamMembersScreen() {
  const { activeBusinessId, activeBusinessRole, user, refreshBusinesses, isOnline, can } = useAuthBusiness();
  const [overview, setOverview] = useState<TeamOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');

  // Compact + Add Member modal (Full Name, Email Address, Role ONLY — Brevo Email Only)
  const [addOpen, setAddOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<BusinessRole>('accountant');

  // Role editor modal
  const [roleModalMember, setRoleModalMember] = useState<TeamOverviewPayload['members'][number] | null>(null);
  const [pendingRole, setPendingRole] = useState<BusinessRole>('accountant');

  const canManage = can('manage_users', 'team');

  const load = async () => {
    if (!activeBusinessId) return;
    setLoading(true);
    try {
      const res = await mobileApi.getTeamOverview(activeBusinessId);
      setOverview(res);
    } catch (err: any) {
      Alert.alert('Team Load Error', err?.message || 'Unable to load team members.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [activeBusinessId]);

  const handleSendInvite = async () => {
    if (!activeBusinessId) return;
    const errMsg = validateTeamInviteInput({ invitedName: fullName, email, role });
    if (errMsg) {
      Alert.alert('Validation', errMsg);
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApi.inviteMemberByEmail(activeBusinessId, {
        invitedName: fullName.trim(),
        email: email.trim().toLowerCase(),
        assignedRole: role,
      });
      setFullName('');
      setEmail('');
      setAddOpen(false);
      await load();
      if (res.delivery.ok) {
        Alert.alert('Invitation Sent', `Email invitation sent via Brevo to ${email.trim().toLowerCase()}.`);
      } else {
        Alert.alert(
          'Saved — Delivery Failed',
          res.delivery.error || 'Invitation was saved, but the email provider rejected delivery.'
        );
      }
    } catch (err: any) {
      Alert.alert('Invitation Error', err?.message || 'Unable to send invitation.');
    } finally {
      setBusy(false);
    }
  };

  const activeMembers = (overview?.members || []).filter((m) => m.isActive);
  const invitations = overview?.invitations || [];
  const pendingCount = invitations.filter((i) => i.status === 'pending' || i.status === 'expired').length;

  const q = search.trim().toLowerCase();
  const visibleMembers = activeMembers.filter(
    (m) =>
      !q ||
      (m.name || '').toLowerCase().includes(q) ||
      (m.email || '').toLowerCase().includes(q) ||
      m.role.toLowerCase().includes(q)
  );
  const visibleInvites = invitations.filter(
    (inv) =>
      !q ||
      (inv.invitedName || '').toLowerCase().includes(q) ||
      (inv.invitedEmail || '').toLowerCase().includes(q)
  );

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader
        title="Team Members"
        subtitle="Manage who has access to your business"
        right={
          canManage ? (
            <PrimaryButton
              title="Add Member"
              icon={<Plus size={14} color="#FFFFFF" />}
              onPress={() => setAddOpen(true)}
            />
          ) : null
        }
      />

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <BgCard style={{ flex: 1 }}>
          <Text style={styles.statLabel}>Total</Text>
          <Text style={styles.statVal}>{overview?.members.length || 0}</Text>
        </BgCard>
        <BgCard style={{ flex: 1 }}>
          <Text style={styles.statLabel}>Active</Text>
          <Text style={[styles.statVal, { color: BG_COLORS.green }]}>{activeMembers.length}</Text>
        </BgCard>
        <BgCard style={{ flex: 1 }}>
          <Text style={styles.statLabel}>Pending</Text>
          <Text style={[styles.statVal, { color: BG_COLORS.orange }]}>{pendingCount}</Text>
        </BgCard>
      </View>

      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <View style={{ flex: 1 }}>
          <BgInput value={search} onChangeText={setSearch} placeholder="Search name, email, or role..." />
        </View>
        <OutlineButton title="" icon={<RefreshCw size={15} color={BG_COLORS.navy} />} onPress={load} />
      </View>

      {loading && !overview ? (
        <ActivityIndicator size="large" color={BG_COLORS.orange} />
      ) : (
        <>
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Active Members</Text>
            {visibleMembers.map((m) => (
              <View key={m.id} style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                    {m.name || m.email || 'Team Member'}
                  </Text>
                  {m.email ? <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{m.email}</Text> : null}
                  <Text style={{ fontSize: 11, color: BG_COLORS.blue, fontWeight: '700', marginTop: 2 }}>
                    {ROLE_METADATA[m.role]?.label || m.role}
                  </Text>
                </View>
                {canManage && canManageRole(activeBusinessRole, m.role, m.userId === user?.id) ? (
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity
                      onPress={() => {
                        setRoleModalMember(m);
                        setPendingRole(m.role);
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.blue }}>Change Role</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        Alert.alert('Revoke Access?', `Remove ${m.name || m.email || 'member'}?`, [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Revoke',
                            style: 'destructive',
                            onPress: () =>
                              mobileApi
                                .revokeMember(activeBusinessId!, m.id)
                                .then(async () => {
                                  await Promise.all([load(), refreshBusinesses()]);
                                })
                                .catch((e: any) => Alert.alert('Revoke Failed', e?.message)),
                          },
                        ]);
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: BG_COLORS.red }}>Revoke</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <Badge label={m.role === 'owner' ? 'Owner' : m.userId === user?.id ? 'You' : 'Active'} tone="green" />
                )}
              </View>
            ))}
          </BgCard>

          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Pending & Recent Invitations</Text>
            {visibleInvites.length === 0 ? (
              <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>No email invitations sent yet.</Text>
            ) : (
              visibleInvites.map((inv) => (
                <View key={inv.id} style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                      {inv.invitedName || inv.invitedEmail || 'Invited Employee'}
                    </Text>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{inv.invitedEmail}</Text>
                    <View style={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
                      <Badge
                        label={inv.deliveryStatus === 'delivery_failed' ? 'Delivery Failed' : inv.status}
                        tone={inv.deliveryStatus === 'delivery_failed' || inv.status === 'revoked' ? 'red' : inv.status === 'accepted' ? 'green' : 'orange'}
                      />
                    </View>
                  </View>
                  {canManage && (inv.status === 'pending' || inv.status === 'expired') ? (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity
                        onPress={() =>
                          mobileApi
                            .resendInvitation(activeBusinessId!, inv.id)
                            .then(() => {
                              load();
                              Alert.alert('Resent', 'Fresh invitation email sent.');
                            })
                            .catch((e: any) => Alert.alert('Resend Failed', e?.message))
                        }
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.blue }}>Resend</Text>
                      </TouchableOpacity>
                      {inv.status === 'pending' ? (
                        <TouchableOpacity
                          onPress={() =>
                            Alert.alert(
                              'Revoke Invitation?',
                              `Cancel invitation for ${inv.invitedEmail || inv.invitedName || 'this user'}?`,
                              [
                                { text: 'Keep', style: 'cancel' },
                                {
                                  text: 'Revoke',
                                  style: 'destructive',
                                  onPress: () =>
                                    mobileApi
                                      .revokeInvitation(activeBusinessId!, inv.id)
                                      .then(load)
                                      .catch((e: any) => Alert.alert('Revoke Failed', e?.message)),
                                },
                              ]
                            )
                          }
                        >
                          <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.red }}>Revoke</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ))
            )}
          </BgCard>
        </>
      )}

      {/* + Add Member Dialog (Name, Email, Role only) */}
      <Modal visible={addOpen} transparent animationType="slide" onRequestClose={() => setAddOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Add Team Member</Text>
              <TouchableOpacity onPress={() => setAddOpen(false)}>
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>
            <BgInput label="Full Name *" value={fullName} onChangeText={setFullName} placeholder="e.g. Priya Sharma" />
            <BgInput label="Email Address *" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} placeholder="employee@company.com" />

            <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.muted }}>Role *</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {INVITE_ROLES.filter((r) => canManageRole(activeBusinessRole, r, false)).map((r) => (
                <TouchableOpacity
                  key={r}
                  onPress={() => setRole(r)}
                  style={[styles.roleChip, role === r && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: role === r ? '#FFFFFF' : BG_COLORS.muted }}>
                    {ROLE_METADATA[r]?.label || r}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
              <View style={{ flex: 1 }}>
                <OutlineButton title="Cancel" onPress={() => setAddOpen(false)} />
              </View>
              <View style={{ flex: 1 }}>
                <PrimaryButton title="Send Invitation" loading={busy} onPress={handleSendInvite} />
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* Change Member Role Selector Modal */}
      <Modal
        visible={Boolean(roleModalMember)}
        transparent
        animationType="slide"
        onRequestClose={() => setRoleModalMember(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>
                Assign Role • {roleModalMember?.name || roleModalMember?.email || 'Member'}
              </Text>
              <TouchableOpacity onPress={() => setRoleModalMember(null)}>
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>

            <View style={{ gap: 6 }}>
              {INVITE_ROLES.filter((r) =>
                canManageRole(activeBusinessRole, r, roleModalMember?.userId === user?.id)
              ).map((r) => (
                <TouchableOpacity
                  key={r}
                  onPress={() => setPendingRole(r)}
                  style={[
                    styles.roleChip,
                    { paddingVertical: 9, paddingHorizontal: 12 },
                    pendingRole === r && { backgroundColor: BG_COLORS.blueSoft, borderColor: BG_COLORS.blue },
                  ]}
                >
                  <Text style={{ fontSize: 12.5, fontWeight: '800', color: pendingRole === r ? BG_COLORS.blue : BG_COLORS.navy }}>
                    {ROLE_METADATA[r]?.label || r}
                  </Text>
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                    {ROLE_METADATA[r]?.description}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
              <View style={{ flex: 1 }}>
                <OutlineButton title="Cancel" onPress={() => setRoleModalMember(null)} />
              </View>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  title="Update Role"
                  loading={busy}
                  onPress={async () => {
                    if (!activeBusinessId || !roleModalMember) return;
                    setBusy(true);
                    try {
                      await mobileApi.changeMemberRole(activeBusinessId, roleModalMember.id, pendingRole);
                      setRoleModalMember(null);
                      await Promise.all([load(), refreshBusinesses()]);
                      Alert.alert('Role Updated', `Member assigned to ${ROLE_METADATA[pendingRole]?.label || pendingRole}.`);
                    } catch (e: any) {
                      Alert.alert('Role Update Failed', e?.message || 'Unable to update role.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  statLabel: { fontSize: 10, fontWeight: '700', color: BG_COLORS.muted, textTransform: 'uppercase' },
  statVal: { fontSize: 20, fontWeight: '800', color: BG_COLORS.navy, marginTop: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: BG_COLORS.border,
    paddingTop: 8,
    gap: 8,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(18,38,58,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: BG_COLORS.card,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    gap: 10,
  },
  roleChip: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
});
