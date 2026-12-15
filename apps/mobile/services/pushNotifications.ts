import * as Notifications from 'expo-notifications';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';
import { mobileApi } from '../lib/api';

function isRunningInExpoGo(): boolean {
  return (
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
    Constants.appOwnership === 'expo'
  );
}

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
} catch {
  // Ignore when native notification module is unavailable in host runtime
}

export async function registerDeviceForPushNotifications(
  businessId: string | null
): Promise<string | null> {
  if (Platform.OS === 'web' || !businessId) return null;
  // Expo Go (Android/SDK 58) does not support remote push registration or channel manager reliably
  if (isRunningInExpoGo()) return null;

  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Bazaar-Guru Updates',
        importance: Notifications.AndroidImportance.DEFAULT,
      }).catch(() => null);
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== 'granted') {
      return null;
    }

    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;

    const tokenData = projectId
      ? await Notifications.getExpoPushTokenAsync({ projectId })
      : await Notifications.getExpoPushTokenAsync();
    const expoPushToken = tokenData.data;

    await mobileApi
      .registerPushToken({
        expoPushToken,
        platform: Platform.OS === 'ios' ? 'ios' : 'android',
        appVersion: Constants.expoConfig?.version || '1.0.0',
      })
      .catch(() => {});

    return expoPushToken;
  } catch {
    return null;
  }
}

export async function unregisterDevicePushToken(expoPushToken: string | null): Promise<void> {
  if (!expoPushToken) return;
  await mobileApi.unregisterPushToken(expoPushToken).catch(() => {});
}
