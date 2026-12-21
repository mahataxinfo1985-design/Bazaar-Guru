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
import { BgCard, BgInput, OutlineButton, PrimaryButton } from '../../components/ui';
import { GoogleAuthButton } from '../../components/GoogleLogo';

function getPasswordStrength(pw: string): { score: number; label: string; color: string } {
  let score = 0;
  if (pw.length >= 8) score += 25;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 25;
  if (/[0-9]/.test(pw)) score += 25;
  if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 12) score += 25;
  if (score <= 25) return { score, label: 'Weak (min 8 chars required)', color: BG_COLORS.red };
  if (score <= 50) return { score, label: 'Fair', color: BG_COLORS.orange };
  if (score <= 75) return { score, label: 'Good', color: BG_COLORS.blue };
  return { score, label: 'Strong', color: BG_COLORS.green };
}

export default function RegisterScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ inviteToken?: string }>();
  const { signUpWithEmail, resendConfirmationEmail, signInWithGoogle } = useAuthBusiness();

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingConfirmEmail, setPendingConfirmEmail] = useState<string | null>(null);
  const [resendStatus, setResendStatus] = useState<string | null>(null);

  const strength = getPasswordStrength(password);

  const handleRegister = async () => {
    setErrorMsg(null);
    if (!fullName.trim() || !email.trim()) {
      const msg = 'Enter your full name and email address.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Required Fields', msg);
      return;
    }
    if (password.length < 8) {
      const msg = 'Password must be at least 8 characters long.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Weak Password', msg);
      return;
    }
    if (password !== confirm) {
      const msg = 'Password and confirmation do not match.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Mismatch', msg);
      return;
    }

    setBusy(true);
    try {
      if (params.inviteToken) {
        useAppStore.getState().setPendingInviteToken(params.inviteToken);
      }
      const res = await signUpWithEmail(
        email,
        password,
        fullName,
        params.inviteToken || null,
        username || null
      );
      if (res.confirmationRequired) {
        setPendingConfirmEmail(res.email);
        setPassword('');
        setConfirm('');
      } else if (params.inviteToken) {
        useAppStore.getState().setPendingInviteToken(null);
        router.replace({ pathname: '/invite', params: { token: params.inviteToken } });
      }
    } catch (err: any) {
      const msg = err?.message || 'Unable to create account.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Registration Failed', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    if (!pendingConfirmEmail || resending) return;
    setResending(true);
    setResendStatus(null);
    try {
      await resendConfirmationEmail(pendingConfirmEmail);
      setResendStatus(`Confirmation email re-sent to ${pendingConfirmEmail}.`);
    } catch (err: any) {
      setResendStatus(err?.message || 'Unable to resend confirmation link.');
    } finally {
      setResending(false);
    }
  };

  const handleGoogleSignUp = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (err: any) {
      const msg = err?.message || 'Unable to continue with Google.';
      setErrorMsg(msg);
      if (Platform.OS !== 'web') Alert.alert('Google Sign-Up Error', msg);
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

          <View style={{ alignItems: 'center', gap: 4 }}>
            <Image
              source={require('../../assets/logo.png')}
              style={{ width: 170, height: 56, resizeMode: 'contain' }}
            />
          </View>

          {pendingConfirmEmail ? (
            <BgCard style={{ gap: 12 }}>
              <Text style={styles.title}>Verify Your Email</Text>
              <Text style={{ fontSize: 13, color: BG_COLORS.muted, lineHeight: 19 }}>
                Account created for <Text style={{ fontWeight: '800', color: BG_COLORS.navy }}>{pendingConfirmEmail}</Text>.
                Open the verification email sent to your inbox, click the link to confirm your account, and then sign in.
              </Text>
              {resendStatus ? (
                <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>{resendStatus}</Text>
              ) : null}
              <PrimaryButton
                title="Resend Confirmation Email"
                loading={resending}
                onPress={handleResend}
              />
              <OutlineButton
                title="I've Confirmed — Go to Sign In"
                onPress={() => router.replace('/(auth)/login')}
              />
            </BgCard>
          ) : (
          <BgCard style={{ gap: 12 }}>
            <Text style={styles.title}>
              {params.inviteToken ? 'Create Invited Team Account' : 'Create Bazaar-Guru Account'}
            </Text>
            {errorMsg ? (
              <View style={{ backgroundColor: BG_COLORS.redSoft, borderColor: BG_COLORS.red, borderWidth: 1, borderRadius: 10, padding: 10 }}>
                <Text style={{ fontSize: 12, color: BG_COLORS.red, fontWeight: '700' }}>{errorMsg}</Text>
              </View>
            ) : null}
            <BgInput
              label="Full Name"
              value={fullName}
              onChangeText={setFullName}
              placeholder="e.g. Rajesh Sharma"
            />
            <BgInput
              label="Email Address"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              value={email}
              onChangeText={setEmail}
              placeholder="you@company.in"
            />
            <BgInput
              label="Username (Optional)"
              autoCapitalize="none"
              autoCorrect={false}
              value={username}
              onChangeText={setUsername}
              placeholder="e.g. rajesh_sharma"
            />
            <BgInput
              label="Password (Min 8 characters)"
              secureTextEntry
              value={password}
              onChangeText={setPassword}
              placeholder="Minimum 8 characters"
            />

            {/* Password Security Check Progress Bar */}
            {password.length > 0 ? (
              <View style={{ gap: 4 }}>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      { width: `${strength.score}%`, backgroundColor: strength.color },
                    ]}
                  />
                </View>
                <Text style={{ fontSize: 11, fontWeight: '700', color: strength.color }}>
                  Security: {strength.label}
                </Text>
              </View>
            ) : null}

            <BgInput
              label="Confirm Password"
              secureTextEntry
              value={confirm}
              onChangeText={setConfirm}
              placeholder="Re-enter password"
            />

            <PrimaryButton title="Create Account" loading={busy} onPress={handleRegister} />
            <GoogleAuthButton label="Sign Up with Google" disabled={busy} onPress={handleGoogleSignUp} />
          </BgCard>
          )}

          <TouchableOpacity
            onPress={() => router.replace('/(auth)/login')}
            style={{ alignItems: 'center', justifyContent: 'center', minHeight: 44 }}
            accessibilityRole="button"
            accessibilityLabel="Already have an account? Sign In"
          >
            <Text style={styles.link}>Already have an account? Sign In</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG_COLORS.background },
  container: { flexGrow: 1, justifyContent: 'center', padding: 20, gap: 16 },
  title: { fontSize: 18, fontWeight: '800', color: BG_COLORS.navy },
  barTrack: {
    height: 6,
    borderRadius: 4,
    backgroundColor: BG_COLORS.border,
    overflow: 'hidden',
  },
  barFill: { height: '100%' },
  link: { fontSize: 13, fontWeight: '700', color: BG_COLORS.blue },
});
