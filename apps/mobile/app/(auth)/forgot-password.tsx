import React, { useMemo, useState } from 'react';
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
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, CheckCircle2, KeyRound, MailCheck, ShieldCheck } from 'lucide-react-native';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, BgInput, OutlineButton, PrimaryButton } from '../../components/ui';

type ResetStep = 'email' | 'otp' | 'password';

function evaluateStrength(pwd: string) {
  const hasMinLength = pwd.length >= 8;
  const hasDigit = /\d/.test(pwd);
  const hasMixed = /[a-z]/.test(pwd) && /[A-Z]/.test(pwd);
  const hasSpecial = /[^a-zA-Z0-9]/.test(pwd);
  let score = 0;
  if (pwd.length > 0) score += 15;
  if (hasMinLength) score += 35;
  if (hasDigit) score += 20;
  if (hasMixed) score += 15;
  if (hasSpecial) score += 15;
  score = Math.min(100, score);

  if (!hasMinLength) {
    return { score, color: BG_COLORS.red, label: 'Weak (Min. 8 chars/digits required)', ok: false };
  }
  if (score < 65) {
    return { score, color: '#D97706', label: 'Moderate', ok: true };
  }
  if (score < 85) {
    return { score, color: BG_COLORS.blue, label: 'Good Password', ok: true };
  }
  return { score, color: BG_COLORS.green, label: 'Strong Password', ok: true };
}

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const [step, setStep] = useState<ResetStep>('email');
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const strength = useMemo(() => evaluateStrength(newPassword), [newPassword]);

  const handleSendOtp = async () => {
    if (!email.trim()) {
      Alert.alert('Email Required', 'Enter your registered email address.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.sendPasswordResetOtp(email.trim().toLowerCase());
      setOtp('');
      setStep('otp');
      Alert.alert('OTP Sent', `A 6-digit verification code has been emailed to ${email.trim().toLowerCase()}.`);
    } catch (err: any) {
      Alert.alert('Unable to Send OTP', err?.message || 'Could not send OTP verification email.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    const cleanOtp = otp.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      Alert.alert('Invalid Code', 'Enter the 6-digit numeric OTP sent to your email.');
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApi.verifyPasswordResetOtp(email.trim().toLowerCase(), cleanOtp);
      setResetToken(res.resetToken);
      setStep('password');
    } catch (err: any) {
      Alert.alert('OTP Verification Failed', err?.message || 'Invalid or expired OTP code.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePassword = async () => {
    if (newPassword.length < 8) {
      Alert.alert('Weak Password', 'New password must be at least 8 characters or digits.');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Mismatch', 'Password and Confirm Password do not match.');
      return;
    }
    setBusy(true);
    try {
      await mobileApi.completePasswordReset(email.trim().toLowerCase(), resetToken, newPassword);
      if (Platform.OS === 'web') {
        router.replace('/(auth)/login');
      } else {
        Alert.alert(
          'Password Updated',
          'Your password has been changed successfully. Please sign in now using your new password.',
          [
            {
              text: 'Sign In Now',
              onPress: () => router.replace('/(auth)/login'),
            },
          ]
        );
      }
    } catch (err: any) {
      Alert.alert('Reset Failed', err?.message || 'Could not update your password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.flex}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <TouchableOpacity
            onPress={() => router.replace('/(auth)/login')}
            style={styles.backRow}
            accessibilityRole="button"
            accessibilityLabel="Back to Sign In"
          >
            <ArrowLeft size={16} color={BG_COLORS.blue} />
            <Text style={styles.backText}>Back to Sign In</Text>
          </TouchableOpacity>

        <View style={styles.logoWrap}>
          <Image source={require('../../assets/logo.png')} style={styles.logo} />
        </View>

        <BgCard style={{ gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={styles.stepBadge}>
              <Text style={styles.stepBadgeText}>
                Step {step === 'email' ? '1 of 3' : step === 'otp' ? '2 of 3' : '3 of 3'}
              </Text>
            </View>
            <Text style={styles.title}>
              {step === 'email'
                ? 'Verify Account Email'
                : step === 'otp'
                ? 'Confirm 6-Digit OTP'
                : 'Set New Password'}
            </Text>
          </View>

          {step === 'email' ? (
            <>
              <Text style={styles.desc}>
                Enter your registered account email. We will send a 6-digit OTP so you can reset your password right inside the app.
              </Text>
              <BgInput
                label="Email Address"
                autoCapitalize="none"
                keyboardType="email-address"
                placeholder="name@company.com"
                value={email}
                onChangeText={setEmail}
              />
              <PrimaryButton
                title="Send 6-Digit OTP"
                loading={busy}
                onPress={handleSendOtp}
                icon={<MailCheck size={16} color="#FFF" />}
              />
            </>
          ) : null}

          {step === 'otp' ? (
            <>
              <Text style={styles.desc}>
                Enter the 6-digit verification code sent to{' '}
                <Text style={{ fontWeight: '800', color: BG_COLORS.navy }}>{email.trim().toLowerCase()}</Text>.
              </Text>
              <BgInput
                label="6-Digit OTP Code"
                keyboardType="number-pad"
                maxLength={6}
                placeholder="123456"
                value={otp}
                onChangeText={(t) => setOtp(t.replace(/[^0-9]/g, '').slice(0, 6))}
              />
              <PrimaryButton
                title="Verify OTP & Continue"
                loading={busy}
                onPress={handleVerifyOtp}
                icon={<ShieldCheck size={16} color="#FFF" />}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <OutlineButton title="Change Email" onPress={() => setStep('email')} />
                </View>
                <View style={{ flex: 1 }}>
                  <OutlineButton title="Resend OTP" onPress={handleSendOtp} color={BG_COLORS.orange} />
                </View>
              </View>
            </>
          ) : null}

          {step === 'password' ? (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#E6F6EE', padding: 10, borderRadius: 8 }}>
                <CheckCircle2 size={16} color={BG_COLORS.green} />
                <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.green, flex: 1 }}>
                  Email verified! Choose a new password (min. 8 characters).
                </Text>
              </View>

              <BgInput
                label="New Password (Min. 8 characters)"
                secureTextEntry
                placeholder="••••••••"
                value={newPassword}
                onChangeText={setNewPassword}
              />

              {newPassword.length > 0 ? (
                <View style={{ gap: 5 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 11, color: BG_COLORS.muted, fontWeight: '600' }}>Password Strength</Text>
                    <Text style={{ fontSize: 11, color: strength.color, fontWeight: '800' }}>{strength.label}</Text>
                  </View>
                  <View style={{ height: 6, backgroundColor: BG_COLORS.border, borderRadius: 99, overflow: 'hidden' }}>
                    <View style={{ height: '100%', width: `${strength.score}%`, backgroundColor: strength.color }} />
                  </View>
                </View>
              ) : null}

              <BgInput
                label="Confirm New Password"
                secureTextEntry
                placeholder="Re-enter password"
                value={confirmPassword}
                onChangeText={setConfirmPassword}
              />

              <PrimaryButton
                title="Save New Password & Sign In"
                loading={busy}
                onPress={handleUpdatePassword}
                icon={<KeyRound size={16} color="#FFF" />}
              />
            </>
          ) : null}
        </BgCard>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: BG_COLORS.background },
  container: { flexGrow: 1, justifyContent: 'center', padding: 20, gap: 16 },
  backRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 4 },
  backText: { fontSize: 13, fontWeight: '700', color: BG_COLORS.blue },
  logoWrap: { alignItems: 'center', marginBottom: 4 },
  logo: { width: 150, height: 48, resizeMode: 'contain' },
  stepBadge: {
    backgroundColor: BG_COLORS.blueSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  stepBadgeText: { fontSize: 11, fontWeight: '800', color: BG_COLORS.blue },
  title: { fontSize: 18, fontWeight: '800', color: BG_COLORS.navy },
  desc: { fontSize: 13, color: BG_COLORS.muted, lineHeight: 19 },
});
