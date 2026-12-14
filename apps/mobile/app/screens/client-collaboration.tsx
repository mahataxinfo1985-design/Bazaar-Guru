import React, { useEffect, useState } from 'react';
import { Alert, Text, TouchableOpacity, View } from 'react-native';
import { mobileApi } from '../../lib/api';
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
import { DocumentCaptureButton } from '../../components/DocumentCaptureButton';

export default function ClientCollaborationScreen() {
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const [mode, setMode] = useState<'staff' | 'client'>('staff');
  const [staffData, setStaffData] = useState<any>(null);
  const [clientBusinesses, setClientBusinesses] = useState<any[]>([]);
  const [reqTitle, setReqTitle] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!activeBusinessId) return;
    const [s, c] = await Promise.all([
      mobileApi.getStaffCollaborationOverview().catch(() => null),
      mobileApi.getClientPortalBusinesses().catch(() => ({ accesses: [] })),
    ]);
    setStaffData(s);
    setClientBusinesses(c?.accesses || []);
  };

  useEffect(() => {
    load();
  }, [activeBusinessId]);

  const handleCreateRequest = async () => {
    if (!reqTitle.trim()) return;
    setBusy(true);
    try {
      await mobileApi.createDocumentRequest({ title: reqTitle.trim() });
      setReqTitle('');
      await load();
    } catch (err: any) {
      Alert.alert('Request Error', err?.message || 'Unable to create document request.');
    } finally {
      setBusy(false);
    }
  };

  const handleGrantClient = async () => {
    if (!clientName.trim() || !clientEmail.trim()) {
      Alert.alert('Required', 'Enter client full name and email address.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.grantClientAccess({
        clientName: clientName.trim(),
        clientEmail: clientEmail.trim().toLowerCase(),
        accessRole: 'client_uploader',
      });
      setClientName('');
      setClientEmail('');
      await load();
      Alert.alert('Access Granted', 'External client portal access added by email.');
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Unable to grant client access.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline}>
      <SectionHeader title="Client Collaboration" subtitle="Strict staff vs external client isolation" />

      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(
          [
            { id: 'staff', label: 'Staff Desk' },
            { id: 'client', label: `Client Portal (${clientBusinesses.length})` },
          ] as const
        ).map((m) => (
          <TouchableOpacity
            key={m.id}
            onPress={() => setMode(m.id)}
            style={{
              flex: 1,
              paddingVertical: 9,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: mode === m.id ? BG_COLORS.blue : BG_COLORS.border,
              backgroundColor: mode === m.id ? BG_COLORS.blue : BG_COLORS.card,
              alignItems: 'center',
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: mode === m.id ? '#FFFFFF' : BG_COLORS.muted }}>
              {m.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {mode === 'staff' ? (
        <>
          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Request Compliance Document
            </Text>
            <BgInput value={reqTitle} onChangeText={setReqTitle} placeholder="e.g. GSTR-2B May 2026" />
            <PrimaryButton title="Send Document Request" loading={busy} onPress={handleCreateRequest} />
            <DocumentCaptureButton
              onUploaded={() => Alert.alert('Uploaded', 'Document stored privately with signed access.')}
            />
          </BgCard>

          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Document Requests ({(staffData?.requests || []).length})
            </Text>
            {(staffData?.requests || []).map((r: any) => (
              <View key={r.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{r.title}</Text>
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{r.category}</Text>
                </View>
                <Badge label={r.status} tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'orange'} />
              </View>
            ))}
          </BgCard>

          {can('manage_users', 'team') ? (
            <BgCard style={{ gap: 8 }}>
              <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
                Grant External Client Portal Access
              </Text>
              <BgInput label="Client Name *" value={clientName} onChangeText={setClientName} placeholder="Client Full Name" />
              <BgInput label="Client Email *" autoCapitalize="none" keyboardType="email-address" value={clientEmail} onChangeText={setClientEmail} placeholder="client@company.com" />
              <PrimaryButton title="Grant Client Access" loading={busy} onPress={handleGrantClient} />
            </BgCard>
          ) : null}
        </>
      ) : (
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            External Client Businesses
          </Text>
          {clientBusinesses.length === 0 ? (
            <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
              You have no external client portal memberships on this account.
            </Text>
          ) : (
            clientBusinesses.map((cb) => (
              <View key={cb.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8, flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                  {cb.businessName || 'Client Business'}
                </Text>
                <OutlineButton title={cb.accessRole} onPress={() => {}} />
              </View>
            ))
          )}
        </BgCard>
      )}
    </ScreenShell>
  );
}
