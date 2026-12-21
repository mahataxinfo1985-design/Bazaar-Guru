import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Plus, Trash2 } from 'lucide-react-native';
import { formatINRCurrency } from '@business-rules';
import { mobileApi } from '../../lib/api';
import { confirmAction } from '../../lib/confirm';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, BgInput, OutlineButton, PrimaryButton, ScreenShell } from '../../components/ui';
import { ModalSheet } from '../../components/ModalSheet';
import { SearchableSelectField } from '../../components/SearchableSelectModal';

export default function PartyDetailScreen() {
  const router = useRouter();
  const { partyId } = useLocalSearchParams<{ partyId: string }>();
  const { isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [mode, setMode] = useState<'entity' | 'parent_consolidated' | 'branch'>('entity');
  const [branchId, setBranchId] = useState<string | undefined>(undefined);
  const [workspaceSection, setWorkspaceSection] = useState<'ledger' | 'invoices' | 'payments'>('ledger');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [ledger, setLedger] = useState<any>(null);
  const [allGroups, setAllGroups] = useState<any[]>([]);

  // Modal state for Branch, GST Registration, Contact, Group, or Parent Link
  const [modalType, setModalType] = useState<'branch' | 'gst' | 'contact' | 'group' | 'parent' | null>(null);
  const [saving, setSaving] = useState(false);

  const [branchName, setBranchName] = useState('');
  const [branchState, setBranchState] = useState('Maharashtra');
  const [branchAddress, setBranchAddress] = useState('');

  const [regGstin, setRegGstin] = useState('');
  const [regType, setRegType] = useState('regular');

  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactRole, setContactRole] = useState('Accounts');

  const [newGroupName, setNewGroupName] = useState('');

  const loadPartyLedger = () => {
    if (!partyId) return;
    setLoading(true);
    setError(null);
    const activeBranchFilter = mode === 'branch' ? branchId : undefined;
    Promise.all([
      mobileApi.getCustomerWorkspace(partyId, { scope: mode, branchId: activeBranchFilter }),
      mobileApi.listCustomerGroups().catch(() => ({ groups: [] })),
    ])
      .then(([workspace, g]) => {
        setDetail(workspace);
        setLedger(workspace?.ledger ? { ledger: workspace.ledger, ...workspace.ledger } : null);
        setAllGroups(g?.groups || []);
        if (!branchId && workspace?.branches?.length > 0) {
          setBranchId(workspace.branches[0].id);
        }
      })
      .catch((err: any) => {
        setError(err?.message || 'Unable to load customer workspace.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadPartyLedger();
  }, [partyId, mode, branchId]);

  const canEditCustomer = can('edit', 'parties') || can('edit', 'customers');
  const candidateParents = (data?.parties || []).filter(
    (p: any) => p.id !== partyId && !p.parentPartyId
  );

  const handleSaveModal = async () => {
    if (!partyId) return;
    setSaving(true);
    try {
      if (modalType === 'branch') {
        if (!branchName.trim() || !branchAddress.trim()) {
          Alert.alert('Required', 'Branch name and address are required.');
          return;
        }
        await mobileApi.addCustomerBranch(partyId, {
          branchName: branchName.trim(),
          address: branchAddress.trim(),
          state: branchState.trim() || 'Maharashtra',
        });
        setBranchName('');
        setBranchAddress('');
      } else if (modalType === 'gst') {
        if (!regGstin.trim()) {
          Alert.alert('GSTIN Required', 'Enter a valid 15-digit GSTIN.');
          return;
        }
        await mobileApi.addCustomerGstRegistration(partyId, {
          gstin: regGstin.trim().toUpperCase(),
          registrationType: regType,
        });
        setRegGstin('');
      } else if (modalType === 'contact') {
        if (!contactName.trim()) {
          Alert.alert('Name Required', 'Enter contact person name.');
          return;
        }
        await mobileApi.addCustomerContact(partyId, {
          contactName: contactName.trim(),
          phone: contactPhone.trim() || undefined,
          email: contactEmail.trim() || undefined,
          role: contactRole.trim() || undefined,
        });
        setContactName('');
        setContactPhone('');
        setContactEmail('');
      } else if (modalType === 'group') {
        if (!newGroupName.trim()) {
          Alert.alert('Group Name Required', 'Enter a customer group name.');
          return;
        }
        const created = await mobileApi.createCustomerGroup({ name: newGroupName.trim() });
        if (created?.group?.id) {
          await mobileApi.assignCustomerToGroup(created.group.id, partyId);
        }
        setNewGroupName('');
      }
      setModalType(null);
      loadPartyLedger();
    } catch (err: any) {
      Alert.alert('Save Failed', err?.message || 'Unable to save hierarchy record.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline}>
      {loading ? (
        <View style={{ padding: 30, alignItems: 'center' }}>
          <ActivityIndicator size="large" color={BG_COLORS.blue} />
        </View>
      ) : error ? (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.red }}>
            Failed to Load Party Ledger
          </Text>
          <Text style={{ fontSize: 12.5, color: BG_COLORS.muted }}>{error}</Text>
          <TouchableOpacity
            onPress={loadPartyLedger}
            style={{ alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, backgroundColor: BG_COLORS.blue }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>Retry</Text>
          </TouchableOpacity>
        </BgCard>
      ) : (
        <>
          <BgCard style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.navy }}>
                  {detail?.party?.displayName || detail?.party?.name || ledger?.ledger?.party?.name || 'Party Account'}
                </Text>
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                  {detail?.party?.gstin ? `GSTIN: ${detail.party.gstin}` : 'Unregistered'} • {detail?.party?.state || 'Maharashtra'}
                </Text>
                {(detail?.party as any)?.pan ? (
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>PAN: {(detail.party as any).pan}</Text>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  <Badge
                    label={detail?.party?.dualRole ? 'Dual Role (Customer & Supplier)' : detail?.party?.type === 'supplier' ? 'Supplier' : 'Customer'}
                    tone={detail?.party?.dualRole ? 'orange' : 'blue'}
                  />
                  {(detail?.party as any)?.creditLimit ? (
                    <Badge label={`Limit ${formatINRCurrency(Number((detail.party as any).creditLimit))}`} tone="green" />
                  ) : null}
                </View>
              </View>
              {canEditCustomer ? (
                <TouchableOpacity onPress={() => setModalType('parent')} style={styles.smallBtn}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.blue }}>
                    {detail?.party?.parentPartyId ? 'Change Parent' : '+ Link Parent'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            {/* Quick Workspace Actions */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
              {(detail?.party?.type === 'customer' || detail?.party?.dualRole) ? (
                <TouchableOpacity
                  onPress={() =>
                    router.push({
                      pathname: '/screens/create-invoice',
                      params: { partyId: partyId!, ...(mode === 'branch' && branchId ? { branchId } : {}) },
                    })
                  }
                  style={[styles.smallBtn, { backgroundColor: BG_COLORS.orange, borderColor: BG_COLORS.orange }]}
                >
                  <Plus size={12} color="#FFFFFF" />
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FFFFFF' }}>New Invoice</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                onPress={() =>
                  router.push({
                    pathname: '/screens/payments-expenses',
                    params: {
                      section: 'payment',
                      partyId: partyId!,
                      payType: detail?.party?.type === 'supplier' ? 'payment_out' : 'payment_in',
                    },
                  })
                }
                style={[styles.smallBtn, { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FFFFFF' }}>
                  {detail?.party?.type === 'supplier' ? 'Pay Supplier' : 'Receive Payment'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Branches */}
            <View style={{ marginTop: 8, gap: 4, borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                  Branches ({(detail?.branches || []).length})
                </Text>
                {canEditCustomer ? (
                  <TouchableOpacity onPress={() => setModalType('branch')} style={styles.smallBtn}>
                    <Plus size={11} color={BG_COLORS.blue} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.blue }}>Add Branch</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              {(detail?.branches || []).map((b: any) => (
                <View key={b.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <TouchableOpacity onPress={() => { setBranchId(b.id); setMode('branch'); }} style={{ flex: 1 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: branchId === b.id && mode === 'branch' ? '800' : '500', color: branchId === b.id && mode === 'branch' ? BG_COLORS.blue : BG_COLORS.muted }}>
                      • {b.branchName} ({b.state})
                    </Text>
                  </TouchableOpacity>
                  {canEditCustomer ? (
                    <TouchableOpacity
                      style={styles.trashBtn}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete branch ${b.branchName}`}
                      onPress={() =>
                        confirmAction({
                          title: 'Delete Branch?',
                          message: `Remove ${b.branchName}?`,
                          confirmText: 'Delete',
                          destructive: true,
                          onConfirm: () => mobileApi.deleteCustomerBranch(partyId!, b.id).then(loadPartyLedger),
                        })
                      }
                    >
                      <Trash2 size={14} color={BG_COLORS.red} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))}
            </View>

            {/* Multi-GST Registrations */}
            <View style={{ marginTop: 6, gap: 4, borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                  GST Registrations ({(detail?.gstRegistrations || []).length})
                </Text>
                {canEditCustomer ? (
                  <TouchableOpacity onPress={() => setModalType('gst')} style={styles.smallBtn}>
                    <Plus size={11} color={BG_COLORS.blue} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.blue }}>Add GSTIN</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              {(detail?.gstRegistrations || []).map((g: any) => (
                <View key={g.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                    • {g.gstin} ({g.registrationType || g.status || 'regular'})
                  </Text>
                  {canEditCustomer ? (
                    <TouchableOpacity
                      style={styles.trashBtn}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete GSTIN ${g.gstin}`}
                      onPress={() =>
                        confirmAction({
                          title: 'Delete GST Registration?',
                          message: `Remove ${g.gstin}?`,
                          confirmText: 'Delete',
                          destructive: true,
                          onConfirm: () => mobileApi.deleteCustomerGstRegistration(partyId!, g.id).then(loadPartyLedger),
                        })
                      }
                    >
                      <Trash2 size={14} color={BG_COLORS.red} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))}
            </View>

            {/* Contacts */}
            <View style={{ marginTop: 6, gap: 4, borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                  Contacts ({(detail?.contacts || []).length})
                </Text>
                {canEditCustomer ? (
                  <TouchableOpacity onPress={() => setModalType('contact')} style={styles.smallBtn}>
                    <Plus size={11} color={BG_COLORS.blue} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.blue }}>Add Contact</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              {(detail?.contacts || []).map((c: any) => (
                <Text key={c.id} style={{ fontSize: 11, color: BG_COLORS.muted }}>
                  • {c.contactName} {c.role ? `(${c.role})` : ''} {c.phone ? `• ${c.phone}` : ''}
                </Text>
              ))}
            </View>

            {/* Customer Groups */}
            <View style={{ marginTop: 6, gap: 4, borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                  Customer Groups ({(detail?.groups || []).length})
                </Text>
                {canEditCustomer ? (
                  <TouchableOpacity onPress={() => setModalType('group')} style={styles.smallBtn}>
                    <Plus size={11} color={BG_COLORS.blue} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.blue }}>Assign Group</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(detail?.groups || []).map((grp: any) => (
                  <Badge key={grp.id} label={grp.name} tone="orange" />
                ))}
              </View>
            </View>
          </BgCard>

          <View style={{ flexDirection: 'row', gap: 6 }}>
            {(
              [
                { id: 'entity', label: 'Entity Ledger' },
                { id: 'parent_consolidated', label: 'Consolidated' },
                { id: 'branch', label: 'Branch View' },
              ] as const
            ).map((m) => (
              <TouchableOpacity
                key={m.id}
                onPress={() => setMode(m.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === m.id }}
                style={{
                  flex: 1,
                  minHeight: 44,
                  justifyContent: 'center',
                  paddingVertical: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: mode === m.id ? BG_COLORS.blue : BG_COLORS.border,
                  backgroundColor: mode === m.id ? BG_COLORS.blue : BG_COLORS.card,
                  alignItems: 'center',
                }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: mode === m.id ? '#FFFFFF' : BG_COLORS.muted }}>
                  {m.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Workspace Section Selector */}
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {(
              [
                { id: 'ledger', label: 'Ledger' },
                { id: 'invoices', label: `Invoices (${(detail?.invoices || []).length})` },
                { id: 'payments', label: `Payments (${(detail?.paymentVouchers || []).length})` },
              ] as const
            ).map((sec) => (
              <TouchableOpacity
                key={sec.id}
                onPress={() => setWorkspaceSection(sec.id)}
                style={{
                  flex: 1,
                  minHeight: 44,
                  justifyContent: 'center',
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: workspaceSection === sec.id ? BG_COLORS.orange : BG_COLORS.border,
                  backgroundColor: workspaceSection === sec.id ? BG_COLORS.orange : BG_COLORS.card,
                  alignItems: 'center',
                }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: workspaceSection === sec.id ? '#FFFFFF' : BG_COLORS.navy }}>
                  {sec.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {workspaceSection === 'invoices' ? (
            <BgCard style={{ gap: 8 }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                ID-Linked Invoices & Bills
              </Text>
              {(detail?.invoices || []).length === 0 ? (
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>No invoices found for this customer scope.</Text>
              ) : (
                (detail?.invoices || []).slice(0, 30).map((inv: any) => (
                  <TouchableOpacity
                    key={inv.id}
                    onPress={() => router.push({ pathname: '/screens/invoice-detail', params: { invoiceId: inv.id } })}
                    style={{
                      borderTopWidth: 1,
                      borderTopColor: BG_COLORS.border,
                      paddingTop: 8,
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.navy }}>
                        {inv.invoiceNumber} • {inv.type}
                      </Text>
                      <Text style={{ fontSize: 10.5, color: BG_COLORS.muted }}>
                        {inv.date} • {inv.status} • {inv.paymentStatus}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.orange }}>
                      {formatINRCurrency(Number(inv.grandTotal || 0))}
                    </Text>
                  </TouchableOpacity>
                ))
              )}
            </BgCard>
          ) : workspaceSection === 'payments' ? (
            <BgCard style={{ gap: 8 }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                Receipts & Payment Vouchers
              </Text>
              {(detail?.paymentVouchers || []).length === 0 ? (
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>No payment vouchers found for this scope.</Text>
              ) : (
                (detail?.paymentVouchers || []).slice(0, 30).map((v: any) => (
                  <View
                    key={v.id}
                    style={{
                      borderTopWidth: 1,
                      borderTopColor: BG_COLORS.border,
                      paddingTop: 8,
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: BG_COLORS.navy }}>
                        {v.voucherNumber} ({v.type === 'payment_in' ? 'Receipt' : 'Paid Out'})
                      </Text>
                      <Text style={{ fontSize: 10.5, color: BG_COLORS.muted }}>
                        {v.date} • {v.paymentMode}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.green }}>
                      {formatINRCurrency(Number(v.amount || 0))}
                    </Text>
                  </View>
                ))
              )}
            </BgCard>
          ) : (
            <BgCard style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                  Ledger Summary
                </Text>
                <Badge label={mode.replace('_', ' ')} tone="blue" />
              </View>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.orange }}>
                Closing Balance: {formatINRCurrency(ledger?.closingBalance ?? 0)} ({ledger?.closingBalanceType || 'Dr'})
              </Text>
              {(ledger?.entries || []).length === 0 ? (
                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                  No ledger entries posted yet for this view.
                </Text>
              ) : (
                (ledger?.entries || []).slice(0, 30).map((e: any, idx: number) => (
                  <View
                    key={e.id || idx}
                    style={{
                      borderTopWidth: 1,
                      borderTopColor: BG_COLORS.border,
                      paddingTop: 6,
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                        {e.narration || e.referenceNumber || e.particulars || e.type || 'Ledger Entry'}
                      </Text>
                      <Text style={{ fontSize: 10, color: BG_COLORS.muted }}>
                        {e.date}{e.referenceNumber ? ` • ${e.referenceNumber}` : ''}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: e.debit > 0 ? BG_COLORS.navy : BG_COLORS.green }}>
                      {e.debit > 0 ? `Dr ${formatINRCurrency(e.debit)}` : `Cr ${formatINRCurrency(e.credit)}`}
                    </Text>
                  </View>
                ))
              )}
            </BgCard>
          )}

          {/* Hierarchy CRUD Modal */}
          <ModalSheet
            visible={Boolean(modalType)}
            title={
              modalType === 'branch'
                ? 'Add Branch Location'
                : modalType === 'gst'
                  ? 'Add Customer GSTIN'
                  : modalType === 'contact'
                    ? 'Add Contact Person'
                    : modalType === 'group'
                      ? 'Assign / Create Customer Group'
                      : 'Select Parent Organization'
            }
            onClose={() => setModalType(null)}
          >
            {modalType === 'branch' && (
              <>
                <BgInput label="Branch Name *" value={branchName} onChangeText={setBranchName} placeholder="e.g. Pune Chakan Plant" />
                <BgInput label="State *" value={branchState} onChangeText={setBranchState} placeholder="Maharashtra" />
                <BgInput label="Address *" value={branchAddress} onChangeText={setBranchAddress} placeholder="Plot 12, MIDC" />
                <PrimaryButton title="Save Branch" loading={saving} onPress={handleSaveModal} />
              </>
            )}
            {modalType === 'gst' && (
              <>
                <BgInput label="15-Digit GSTIN *" autoCapitalize="characters" maxLength={15} value={regGstin} onChangeText={setRegGstin} placeholder="27..." />
                <BgInput label="Registration Type" value={regType} onChangeText={setRegType} placeholder="regular" />
                <PrimaryButton title="Save GSTIN" loading={saving} onPress={handleSaveModal} />
              </>
            )}
            {modalType === 'contact' && (
              <>
                <BgInput label="Contact Name *" value={contactName} onChangeText={setContactName} placeholder="e.g. Ramesh Kulkarni" />
                <BgInput label="Phone" keyboardType="phone-pad" value={contactPhone} onChangeText={setContactPhone} />
                <BgInput label="Email" autoCapitalize="none" value={contactEmail} onChangeText={setContactEmail} />
                <BgInput label="Role / Department" value={contactRole} onChangeText={setContactRole} />
                <PrimaryButton title="Save Contact" loading={saving} onPress={handleSaveModal} />
              </>
            )}
            {modalType === 'group' && (
              <>
                {allGroups.length > 0 && (
                  <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.muted }}>Existing Groups (Tap to Assign)</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {allGroups.map((g: any) => (
                        <TouchableOpacity
                          key={g.id}
                          onPress={() => mobileApi.assignCustomerToGroup(g.id, partyId!).then(() => { setModalType(null); loadPartyLedger(); })}
                          style={styles.smallBtn}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>+ {g.name}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                )}
                <BgInput label="Or Create New Group *" value={newGroupName} onChangeText={setNewGroupName} placeholder="e.g. Tier-1 Distributors" />
                <PrimaryButton title="Create & Assign Group" loading={saving} onPress={handleSaveModal} />
              </>
            )}
            {modalType === 'parent' && (
              <View style={{ gap: 10 }}>
                <SearchableSelectField
                  label="Search Parent Customer / Organization"
                  valueId={detail?.party?.parentPartyId || ''}
                  placeholder="Tap to search parent organization..."
                  modalTitle="Select Parent Organization"
                  allowClear
                  clearLabel="Clear Parent (Make Standalone)"
                  options={candidateParents.map((p: any) => ({
                    id: p.id,
                    label: p.name,
                    subtitle: `${p.gstin ? `GSTIN ${p.gstin}` : 'Unregistered'} • ${p.state || 'Maharashtra'}`,
                  }))}
                  onSelect={(parentId) => {
                    void mobileApi
                      .setParentCustomer(partyId!, parentId || null)
                      .then(() => {
                        setModalType(null);
                        loadPartyLedger();
                      })
                      .catch((err: any) => Alert.alert('Update Failed', err?.message || 'Unable to update parent.'));
                  }}
                />
                {detail?.party?.parentPartyId ? (
                  <OutlineButton
                    title="Clear Parent (Make Standalone)"
                    color={BG_COLORS.red}
                    onPress={() =>
                      mobileApi.setParentCustomer(partyId!, null).then(() => {
                        setModalType(null);
                        loadPartyLedger();
                      })
                    }
                  />
                ) : null}
              </View>
            )}
          </ModalSheet>
        </>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  smallBtn: {
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surface,
  },
  trashBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
