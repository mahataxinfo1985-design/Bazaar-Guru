import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ROLE_METADATA } from '@permissions';
import { confirmAction } from '../lib/confirm';
import { mobileApi } from '../lib/api';
import { useAuthBusiness } from '../providers/AuthBusinessProvider';
import { useAppStore } from '../store/useAppStore';
import { BG_COLORS } from '../theme/tokens';
import { Badge, BgCard, OutlineButton, PrimaryButton, ScreenShell } from '../components/ui';

export default function InviteAcceptanceScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string; invite?: string }>();
  const rawToken = String(params.token || params.invite || '').trim();
  const { session, user, refreshBusinesses, selectBusiness } = useAuthBusiness();

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<any>(null);

  useEffect(() => {
    if (!rawToken) {
      setError('Missing invitation token.');
      setLoading(false);
      return;
    }
    setLoading(true);
    mobileApi
      .previewInvitation(rawToken)
      .then((res) => setPreview(res))
      .catch((err: any) => setError(err?.message || 'Invitation is invalid or expired.'))
      .finally(() => setLoading(false));
  }, [rawToken]);

  const handleAccept = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await mobileApi.acceptInvitation(rawToken);
      useAppStore.getState().setPendingInviteToken(null);
      await refreshBusinesses();
      await selectBusiness(res.businessId);
      useAppStore.getState().setWorkspaceConfirmed(true);
      Alert.alert(
        'Invitation Accepted',
        `You joined ${res.businessName} as ${ROLE_METADATA[res.role]?.label || res.role}.`,
        [{ text: 'Open Workspace', onPress: () => router.replace('/(tabs)/dashboard') }]
      );
    } catch (err: any) {
      Alert.alert('Cannot Accept Invitation', err?.message || 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDecline = () => {
    if (busy) return;
    confirmAction({
      title: 'Decline Invitation?',
      message: `Decline the invitation to join ${preview?.businessName || 'this business'}?`,
      confirmText: 'Decline',
      cancelText: 'Keep',
      destructive: true,
      onConfirm: async () => {
        setBusy(true);
        try {
          await mobileApi.declineInvitation(rawToken);
          useAppStore.getState().setPendingInviteToken(null);
          Alert.alert('Invitation Declined', 'You declined this team invitation.', [
            { text: 'OK', onPress: () => router.replace('/') },
          ]);
        } catch (err: any) {
          Alert.alert('Decline Failed', err?.message || 'Unable to decline invitation.');
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <ScreenShell>
      {loading ? (
        <View style={{ padding: 40, alignItems: 'center' }}>
          <ActivityIndicator size="large" color={BG_COLORS.blue} />
        </View>
      ) : error || !preview ? (
        <BgCard style={{ gap: 10 }}>
          <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.red }}>
            Invitation Unavailable
          </Text>
          <Text style={{ fontSize: 13, color: BG_COLORS.muted }}>
            {error || 'This link is invalid or has already been used.'}
          </Text>
          <OutlineButton title="Go Back" onPress={() => router.replace('/')} />
        </BgCard>
      ) : (
        <BgCard style={{ gap: 12 }}>
          <Badge label={preview.status} tone={preview.valid ? 'blue' : 'red'} />
          <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.navy }}>
            {preview.businessName}
          </Text>
          <Text style={{ fontSize: 13, color: BG_COLORS.muted }}>
            Role: <Text style={{ fontWeight: '700', color: BG_COLORS.navy }}>{ROLE_METADATA[preview.assignedRole as keyof typeof ROLE_METADATA]?.label || preview.assignedRole}</Text>
          </Text>
          <Text style={{ fontSize: 13, color: BG_COLORS.muted }}>
            Invited Email: <Text style={{ fontWeight: '700', color: BG_COLORS.navy }}>{preview.maskedContact}</Text>
          </Text>

          {!preview.valid || preview.invitationMethod !== 'email' ? (
            <Text style={{ fontSize: 12, color: BG_COLORS.red }}>
              {preview.status === 'expired'
                ? 'This invitation has expired. Ask the business owner to send a fresh email invitation.'
                : preview.status === 'revoked'
                  ? 'This invitation was revoked by the business owner or admin.'
                  : preview.status === 'declined'
                    ? 'This invitation was previously declined.'
                    : 'This invitation can no longer be accepted. Request a new email invitation from the business owner.'}
            </Text>
          ) : !session ? (
            <View style={{ gap: 10, marginTop: 8 }}>
              <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                Sign in or create an account with your invited email address to join cleanly without creating a separate business.
              </Text>
              <PrimaryButton
                title="Sign In to Accept"
                onPress={() => {
                  useAppStore.getState().setPendingInviteToken(rawToken);
                  router.push({ pathname: '/(auth)/login', params: { inviteToken: rawToken } });
                }}
              />
              <OutlineButton
                title="Create Invited Account"
                onPress={() => {
                  useAppStore.getState().setPendingInviteToken(rawToken);
                  router.push({ pathname: '/(auth)/register', params: { inviteToken: rawToken } });
                }}
              />
            </View>
          ) : (
            <View style={{ gap: 10, marginTop: 8 }}>
              <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                Signed in as: {user?.email || 'Authenticated User'}
              </Text>
              <PrimaryButton title="Accept & Join Business" disabled={busy} loading={busy} onPress={handleAccept} />
              <OutlineButton title="Decline Invitation" disabled={busy} onPress={handleDecline} />
            </View>
          )}
        </BgCard>
      )}
    </ScreenShell>
  );
}
