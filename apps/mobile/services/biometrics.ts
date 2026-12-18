import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const BIOMETRIC_PREF_KEY = 'bg_biometric_lock_enabled';

export async function isBiometricSupported(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    if (hasHardware && isEnrolled) return true;
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
  }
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
  notEnrolled?: boolean;
}> {
  if (Platform.OS === 'web') {
    return { success: true };
  }
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    if (!hasHardware && level === LocalAuthentication.SecurityLevel.NONE) {
      return {
        success: false,
        notEnrolled: true,
        error: 'No biometric or device passcode lock is enrolled on this device.',
      };
    }
    if (!isEnrolled && level === LocalAuthentication.SecurityLevel.NONE) {
      return {
        success: false,
        notEnrolled: true,
        error: 'Biometric authentication is not enrolled on this device.',
      };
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
  } catch (err: any) {
    return { success: false, error: err?.message || 'Biometric authentication failed.' };
  }
}
