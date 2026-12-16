import React, { useState } from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScanBarcode, X } from 'lucide-react-native';
import { BG_COLORS } from '../theme/tokens';
import { PrimaryButton } from './ui';

export function BarcodeScannerModal({
  visible,
  title = 'Scan Product Barcode / QR',
  onScanned,
  onClose,
}: {
  visible: boolean;
  title?: string;
  onScanned: (code: string) => void;
  onClose: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [locked, setLocked] = useState(false);
  const insets = useSafeAreaInsets();

  const handleScan = async (result: { data: string }) => {
    if (locked) return;
    const raw = String(result?.data || '').trim();
    if (!raw || raw.length > 128) return;
    setLocked(true);
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onScanned(raw);
    setTimeout(() => setLocked(false), 1200);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.container}>
        <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 8, 16) }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <ScanBarcode size={20} color="#FFFFFF" />
            <Text style={styles.title}>{title}</Text>
          </View>
          <TouchableOpacity
            onPress={onClose}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="Close barcode scanner"
          >
            <X size={20} color="#FFFFFF" />
          </TouchableOpacity>
        </View>

        {!permission ? (
          <View style={styles.centerBox}>
            <Text style={styles.infoText}>Checking camera permission...</Text>
          </View>
        ) : !permission.granted ? (
          <View style={styles.centerBox}>
            <Text style={styles.infoText}>
              Camera permission is needed to scan product barcodes and QR codes.
            </Text>
            <PrimaryButton title="Allow Camera Access" onPress={requestPermission} />
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{
                barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr'],
              }}
              onBarcodeScanned={handleScan}
            />
            <View style={[styles.overlayBottom, { bottom: Math.max(insets.bottom + 16, 28) }]}>
              <Text style={styles.hint}>
                Align the barcode inside the frame. Scanning looks up catalog items without deducting stock automatically.
              </Text>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B1622' },
  topBar: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    backgroundColor: BG_COLORS.navy,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  centerBox: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    gap: 16,
  },
  infoText: { color: '#FFFFFF', fontSize: 14, textAlign: 'center' },
  overlayBottom: {
    position: 'absolute',
    bottom: 32,
    left: 20,
    right: 20,
    backgroundColor: 'rgba(18, 38, 58, 0.85)',
    borderRadius: 12,
    padding: 14,
  },
  hint: { color: '#FFFFFF', fontSize: 12, textAlign: 'center' },
});
