import React, { useEffect, useState } from 'react';
import { Alert, Linking, Text, TouchableOpacity, View } from 'react-native';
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
  const [selectedClientBizId, setSelectedClientBizId] = useState<string | null>(null);
  const [clientWorkspace, setClientWorkspace] = useState<any>(null);
  const [portalComment, setPortalComment] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reqTitle, setReqTitle] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskInternalOnly, setTaskInternalOnly] = useState(true);
  const [staffNote, setStaffNote] = useState('');
  const [staffNoteVis, setStaffNoteVis] = useState<'internal_only' | 'client_visible'>('internal_only');
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoadError(null);
    try {
      const [sRes, cRes] = await Promise.allSettled([
        activeBusinessId && can('view', 'team')
          ? mobileApi.getStaffCollaborationOverview()
          : Promise.resolve(null),
        mobileApi.getClientPortalBusinesses(),
      ]);
      if (sRes.status === 'fulfilled') {
        setStaffData(sRes.value);
      } else if (activeBusinessId && can('view', 'team')) {
        setLoadError((sRes.reason as any)?.message || 'Unable to load staff collaboration overview.');
      }
      if (cRes.status === 'fulfilled') {
        setClientBusinesses(cRes.value?.businesses || []);
      } else {
        setLoadError((cRes.reason as any)?.message || 'Unable to load client portal memberships.');
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load collaboration data.');
    }
  };

  useEffect(() => {
    void load();
  }, [activeBusinessId]);

  const openClientWorkspace = async (businessId: string) => {
    setBusy(true);
    setLoadError(null);
    try {
      const ws = await mobileApi.getClientPortalWorkspace(businessId);
      setSelectedClientBizId(businessId);
      setClientWorkspace(ws);
    } catch (err: any) {
      Alert.alert('Portal Error', err?.message || 'Unable to open client portal workspace.');
    } finally {
      setBusy(false);
    }
  };

  const handlePostPortalComment = async () => {
    if (!selectedClientBizId || !portalComment.trim()) return;
    const firstReq = clientWorkspace?.requests?.[0];
    const firstDoc = clientWorkspace?.documents?.[0];
    const firstTask = clientWorkspace?.tasks?.[0];
    const target: { entityType: 'request' | 'document' | 'task'; entityId: string } | null = firstReq
      ? { entityType: 'request', entityId: firstReq.id }
      : firstDoc
        ? { entityType: 'document', entityId: firstDoc.id }
        : firstTask
          ? { entityType: 'task', entityId: firstTask.id }
          : null;
    if (!target) {
      Alert.alert('No Target Thread', 'A document request, document, or task is required before commenting.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.addClientPortalComment(selectedClientBizId, {
        entityType: target.entityType,
        entityId: target.entityId,
        body: portalComment.trim(),
      });
      setPortalComment('');
      await openClientWorkspace(selectedClientBizId);
    } catch (err: any) {
      Alert.alert('Comment Failed', err?.message || 'Unable to send comment.');
    } finally {
      setBusy(false);
    }
  };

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

      {loadError ? (
        <BgCard style={{ backgroundColor: '#FEF2F2', borderColor: '#FCA5A5', gap: 6 }}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.red }}>{loadError}</Text>
          <OutlineButton title="Retry" onPress={() => void load()} />
        </BgCard>
      ) : null}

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
            accessibilityRole="button"
            accessibilityState={{ selected: mode === m.id }}
            style={{
              flex: 1,
              minHeight: 44,
              justifyContent: 'center',
              paddingVertical: 10,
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
              <View key={r.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{r.title}</Text>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{r.category}</Text>
                  </View>
                  <Badge label={r.status} tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'orange'} />
                </View>
                {can('edit', 'team') || can('manage_settings', 'settings') ? (
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TouchableOpacity
                      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
                      accessibilityRole="button"
                      accessibilityLabel={`Approve document request ${r.title}`}
                      onPress={() => mobileApi.reviewDocumentRequest(r.id, { status: 'approved' }).then(load)}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.green }}>Approve</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
                      accessibilityRole="button"
                      accessibilityLabel={`Reject document request ${r.title}`}
                      onPress={() => mobileApi.reviewDocumentRequest(r.id, { status: 'rejected', reviewNotes: 'Resubmit clearer copy' }).then(load)}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.red }}>Reject</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            ))}
          </BgCard>

          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Submitted Client Documents ({(staffData?.documents || []).length})
            </Text>
            {(staffData?.documents || []).map((doc: any) => (
              <View key={doc.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 12, color: BG_COLORS.navy, flex: 1 }}>{doc.fileName}</Text>
                <TouchableOpacity
                  style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={`View or download ${doc.fileName}`}
                  onPress={() =>
                    mobileApi
                      .getStaffDocumentSignedUrl(doc.id)
                      .then((res) => { if (res.signedUrl) void Linking.openURL(res.signedUrl); })
                      .catch((e: any) => Alert.alert('Download Error', e?.message))
                  }
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>View / Download</Text>
                </TouchableOpacity>
              </View>
            ))}
          </BgCard>

          <BgCard style={{ gap: 8 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Compliance Tasks & Internal / Client Notes
            </Text>
            <BgInput value={taskTitle} onChangeText={setTaskTitle} placeholder="e.g. Verify GSTR-3B ITC match" />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity
                onPress={() => setTaskInternalOnly((v) => !v)}
                accessibilityRole="switch"
                accessibilityState={{ checked: taskInternalOnly }}
                style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: BG_COLORS.border, backgroundColor: BG_COLORS.surface }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.navy }}>
                  {taskInternalOnly ? 'Staff Internal Only' : 'Visible to Client'}
                </Text>
              </TouchableOpacity>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  title="Add Task"
                  loading={busy}
                  onPress={() =>
                    taskTitle.trim() &&
                    mobileApi
                      .createPortalTask({ title: taskTitle.trim(), isInternalOnly: taskInternalOnly })
                      .then(() => { setTaskTitle(''); void load(); })
                  }
                />
              </View>
            </View>
            {(staffData?.tasks || []).map((t: any) => (
              <View key={t.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6 }}>
                <Text style={{ fontSize: 12, color: BG_COLORS.navy, flex: 1 }}>
                  {t.title} {t.isInternalOnly ? '(Internal)' : '(Client Visible)'}
                </Text>
                <TouchableOpacity onPress={() => mobileApi.updatePortalTaskStatus(t.id, t.status === 'completed' ? 'open' : 'completed').then(load)}>
                  <Badge label={t.status} tone={t.status === 'completed' ? 'green' : 'blue'} />
                </TouchableOpacity>
              </View>
            ))}
            <BgInput value={staffNote} onChangeText={setStaffNote} placeholder="Post staff internal or client-visible note..." />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity
                onPress={() => setStaffNoteVis((v) => (v === 'internal_only' ? 'client_visible' : 'internal_only'))}
                accessibilityRole="switch"
                accessibilityState={{ checked: staffNoteVis === 'client_visible' }}
                style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: BG_COLORS.border, backgroundColor: BG_COLORS.surface }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: BG_COLORS.navy }}>
                  Visibility: {staffNoteVis === 'internal_only' ? 'Internal' : 'Client Visible'}
                </Text>
              </TouchableOpacity>
              <View style={{ flex: 1 }}>
                <OutlineButton
                  title="Post Note"
                  onPress={() => {
                    const targetId = staffData?.requests?.[0]?.id || staffData?.tasks?.[0]?.id;
                    if (!targetId || !staffNote.trim()) return Alert.alert('Note', 'Create a request/task first and enter note text.');
                    void mobileApi
                      .addStaffPortalComment({
                        entityType: staffData?.requests?.[0] ? 'request' : 'task',
                        entityId: targetId,
                        visibility: staffNoteVis,
                        body: staffNote.trim(),
                      })
                      .then(() => { setStaffNote(''); void load(); });
                  }}
                />
              </View>
            </View>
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
      ) : selectedClientBizId && clientWorkspace ? (
        <BgCard style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: '800', color: BG_COLORS.navy }}>
                {clientWorkspace.businessName || 'Client Workspace'}
              </Text>
              <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                Role: {clientWorkspace.access?.accessRole || 'client'}
              </Text>
            </View>
            <OutlineButton
              title="All Businesses"
              onPress={() => {
                setSelectedClientBizId(null);
                setClientWorkspace(null);
              }}
            />
          </View>

          <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.navy }}>
            Document Requests ({(clientWorkspace.requests || []).length})
          </Text>
          {(clientWorkspace.requests || []).length === 0 ? (
            <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>No pending document requests.</Text>
          ) : (
            (clientWorkspace.requests || []).map((r: any) => (
              <View key={r.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6, flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy, flex: 1 }}>{r.title}</Text>
                <Badge label={r.status} tone={r.status === 'approved' ? 'green' : 'orange'} />
              </View>
            ))
          )}

          <Text style={{ fontSize: 12.5, fontWeight: '800', color: BG_COLORS.navy }}>
            Visible Comments ({(clientWorkspace.comments || []).length})
          </Text>
          {(clientWorkspace.comments || []).slice(-5).map((cm: any) => (
            <View key={cm.id} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 4 }}>
              <Text style={{ fontSize: 12, color: BG_COLORS.navy }}>{cm.body}</Text>
              <Text style={{ fontSize: 10, color: BG_COLORS.muted }}>{cm.authorName || cm.authorType}</Text>
            </View>
          ))}
          <BgInput value={portalComment} onChangeText={setPortalComment} placeholder="Reply in client portal..." />
          <PrimaryButton title="Send Reply" loading={busy} onPress={handlePostPortalComment} />
        </BgCard>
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
              <View key={cb.id || cb.businessId} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                    {cb.businessName || 'Client Business'}
                  </Text>
                  <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>{cb.accessRole}</Text>
                </View>
                <OutlineButton title="Open Portal" onPress={() => void openClientWorkspace(cb.businessId)} />
              </View>
            ))
          )}
        </BgCard>
      )}
    </ScreenShell>
  );
}
