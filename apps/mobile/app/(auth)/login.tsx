import React, { useState } from 'react';
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useAppStore } from '../../store/useAppStore';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, BgInput, PrimaryButton } from '../../components/ui';
import { GoogleAuthButton } from '../../components/GoogleLogo';

export default function LoginScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ inviteToken?: string }>();
  const { signInWithEmail, resendConfirmationEmail, signInWithGoogle } = useAuthBusiness();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);

  const handleLogin = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setUnconfirmedEmail(null);
    if (!email.trim() || !password) {
      const msg = 'Enter both your email address or username and password.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Missing Credentials', msg);
      return;
    }
    setBusy(true);
    try {
      if (params.inviteToken) {
        useAppStore.getState().setPendingInviteToken(params.inviteToken);
      }
      await signInWithEmail(email, password);
      if (params.inviteToken) {
        useAppStore.getState().setPendingInviteToken(null);
        router.replace({ pathname: '/invite', params: { token: params.inviteToken } });
      }
    } catch (err: any) {
      const msg = err?.message || 'Invalid email/username or password.';
      setErrorMsg(msg);
      if (err?.code === 'EMAIL_NOT_CONFIRMED' && err?.email) {
        setUnconfirmedEmail(err.email);
      }
      if (Platform.OS !== 'web') Alert.alert('Sign In Failed', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    if (!unconfirmedEmail || resending) return;
    setResending(true);
    try {
      await resendConfirmationEmail(unconfirmedEmail);
      const okMsg = `Verification link re-sent to ${unconfirmedEmail}. Check your inbox and spam folder.`;
      setStatusMsg(okMsg);
      setErrorMsg(null);
      if (Platform.OS !== 'web') Alert.alert('Email Sent', okMsg);
    } catch (err: any) {
      const msg = err?.message || 'Unable to resend confirmation email right now.';
      setErrorMsg(msg);
    } finally {
      setResending(false);
    }
  };

  const handleGoogle = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err: any) {
      const msg = err?.message || 'Unable to sign in with Google.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Google Sign-In Error', msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <TouchableOpacity
            onPress={() => router.replace('/(auth)/landing')}
            style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 }}
            accessibilityRole="button"
            accessibilityLabel="Back to Bazaar-Guru Home"
          >
            <Text style={styles.link}>← Back to Bazaar-Guru Home</Text>
          </TouchableOpacity>

          <View style={styles.brandBox}>
            <Image
              source={require('../../assets/logo.png')}
              style={{ width: 180, height: 64, resizeMode: 'contain' }}
            />
            <Text style={styles.subtitle}>GST Billing, Inventory & Business Accounting</Text>
          </View>

          <BgCard style={{ gap: 12 }}>
            <Text style={styles.cardTitle}>Sign In to Your Business</Text>

            {errorMsg ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMsg}</Text>
                {unconfirmedEmail ? (
                  <TouchableOpacity
                    onPress={handleResend}
                    disabled={resending}
                    style={styles.resendBtn}
                    accessibilityRole="button"
                    accessibilityLabel="Resend Confirmation Email"
                  >
                    <Text style={styles.resendBtnText}>
                      {resending ? 'Sending link...' : 'Resend Confirmation Email'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : null}

            {statusMsg ? (
              <View style={styles.successBox}>
                <Text style={styles.successText}>{statusMsg}</Text>
              </View>
            ) : null}

            <BgInput
              label="Email Address or Username"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              value={email}
              onChangeText={setEmail}
              placeholder="owner@company.in or username"
            />

            <BgInput
              label="Password"
              secureTextEntry
              value={password}
              onChangeText={setPassword}
              placeholder="Enter your password"
            />

            <TouchableOpacity
              onPress={() => router.push('/(auth)/forgot-password')}
              style={{ alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 }}
              accessibilityRole="button"
              accessibilityLabel="Forgot Password"
            >
              <Text style={styles.link}>Forgot Password?</Text>
            </TouchableOpacity>

            <PrimaryButton title="Sign In" loading={busy} onPress={handleLogin} />
            <GoogleAuthButton label="Continue with Google" disabled={busy} onPress={handleGoogle} />
          </BgCard>

          <View style={styles.footerRow}>
            <Text style={{ color: BG_COLORS.muted, fontSize: 13 }}>New to Bazaar-Guru?</Text>
            <TouchableOpacity
              onPress={() =>
                router.push({
                  pathname: '/(auth)/register',
                  params: params.inviteToken ? { inviteToken: params.inviteToken } : {},
                })
              }
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 }}
              accessibilityRole="button"
              accessibilityLabel="Create Account"
            >
              <Text style={[styles.link, { fontSize: 13 }]}>Create Account</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG_COLORS.background },
  container: { flexGrow: 1, justifyContent: 'center', padding: 20, gap: 18 },
  brandBox: { alignItems: 'center', gap: 6 },
  subtitle: { fontSize: 12, color: BG_COLORS.muted, fontWeight: '600' },
  cardTitle: { fontSize: 18, fontWeight: '800', color: BG_COLORS.navy, marginBottom: 2 },
  link: { fontSize: 12, fontWeight: '700', color: BG_COLORS.blue },
  footerRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6 },
  errorBox: {
    backgroundColor: BG_COLORS.redSoft,
    borderColor: BG_COLORS.red,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  errorText: { fontSize: 12, color: BG_COLORS.red, fontWeight: '700' },
  resendBtn: {
    alignSelf: 'flex-start',
    backgroundColor: BG_COLORS.white,
    borderColor: BG_COLORS.red,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  resendBtnText: { fontSize: 12, fontWeight: '700', color: BG_COLORS.navy },
  successBox: {
    backgroundColor: BG_COLORS.greenSoft,
    borderColor: BG_COLORS.green,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  successText: { fontSize: 12, color: BG_COLORS.green, fontWeight: '700' },
});
