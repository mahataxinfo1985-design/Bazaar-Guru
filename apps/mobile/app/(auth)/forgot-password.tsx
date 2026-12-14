import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, BgInput, PrimaryButton } from '../../components/ui';

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const { sendPasswordReset } = useAuthBusiness();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const handleReset = async () => {
    if (!email.trim()) {
      Alert.alert('Email Required', 'Enter the email address registered with Bazaar-Guru.');
      return;
    }
    setBusy(true);
    try {
      await sendPasswordReset(email);
      Alert.alert('Reset Link Sent', 'Check your inbox for instructions to reset your password.', [
        { text: 'Back to Sign In', onPress: () => router.replace('/(auth)/login') },
      ]);
    } catch (err: any) {
      Alert.alert('Request Failed', err?.message || 'Unable to send password recovery email.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <BgCard style={{ gap: 12 }}>
          <Text style={styles.title}>Reset Your Password</Text>
          <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
            Enter your account email to receive a password recovery link.
          </Text>
          <BgInput
            label="Registered Email"
            autoCapitalize="none"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
            placeholder="owner@company.in"
          />
          <PrimaryButton title="Send Reset Link" loading={busy} onPress={handleReset} />
        </BgCard>

        <TouchableOpacity onPress={() => router.back()} style={{ alignItems: 'center' }}>
          <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.blue }}>Back to Sign In</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG_COLORS.background },
  container: { flexGrow: 1, justifyContent: 'center', padding: 20, gap: 16 },
  title: { fontSize: 18, fontWeight: '800', color: BG_COLORS.navy },
});
