import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const BIOMETRIC_PREF_KEY = 'bg_biometric_lock_enabled';

export async function isBiometricSupported(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const isEnrolled = await LocalAuthentication.isEnrolledAsync();
  return hasHardware && isEnrolled;
}

export async function getBiometricPreference(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const val = await SecureStore.getItemAsync(BIOMETRIC_PREF_KEY);
    return val === 'true';
  } catch {
    return false;
  }
}

export async function setBiometricPreference(enabled: boolean): Promise<void> {
  if (Platform.OS === 'web') return;
  await SecureStore.setItemAsync(BIOMETRIC_PREF_KEY, enabled ? 'true' : 'false');
}

export async function authenticateWithBiometrics(): Promise<{
  success: boolean;
  error?: string;
}> {
  const supported = await isBiometricSupported();
  if (!supported) {
    return { success: false, error: 'Biometric authentication is not enrolled on this device.' };
  }
  const res = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Bazaar-Guru Workspace',
    fallbackLabel: 'Use Device Passcode',
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });
  return res.success
    ? { success: true }
    : { success: false, error: res.error || 'Authentication cancelled.' };
}
