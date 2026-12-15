import React from 'react';
import { ActivityIndicator, Image, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useAuthBusiness } from '../providers/AuthBusinessProvider';
import { BG_COLORS } from '../theme/tokens';

export default function EntryIndex() {
  const { session, authLoading } = useAuthBusiness();

  if (authLoading) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: BG_COLORS.background,
          justifyContent: 'center',
          alignItems: 'center',
          gap: 16,
        }}
      >
        <Image
          source={require('../assets/logo.png')}
          style={{ width: 170, height: 60, resizeMode: 'contain' }}
        />
        <ActivityIndicator size="large" color={BG_COLORS.orange} />
      </View>
    );
  }

  return <Redirect href={session ? '/(tabs)/dashboard' : '/(auth)/landing'} />;
}
