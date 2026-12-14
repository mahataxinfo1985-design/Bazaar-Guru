import React, { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Camera, FileUp } from 'lucide-react-native';
import { mobileApi } from '../lib/api';
import { OutlineButton } from './ui';
import { BG_COLORS } from '../theme/tokens';

export interface UploadedPrivateDocument {
  storagePath: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
}

export function DocumentCaptureButton({
  onUploaded,
}: {
  onUploaded: (doc: UploadedPrivateDocument) => void;
}) {
  const [busy, setBusy] = useState(false);

  const uploadBinaryToSignedUrl = async (params: {
    uri: string;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
  }) => {
    setBusy(true);
    try {
      const signed = await mobileApi.requestDocumentUploadUrl({
        fileName: params.fileName,
        mimeType: params.mimeType,
        fileSizeBytes: params.fileSizeBytes,
      });

      const fileRes = await fetch(params.uri);
      const blob = await fileRes.blob();
      const uploadRes = await fetch(signed.signedUrl, {
        method: 'PUT',
        headers: { 'Content-Type': params.mimeType },
        body: blob,
      });
      if (!uploadRes.ok) {
        throw new Error(`Storage upload failed (HTTP ${uploadRes.status}).`);
      }

      onUploaded({
        storagePath: signed.path,
        fileName: params.fileName,
        mimeType: params.mimeType,
        fileSizeBytes: params.fileSizeBytes,
      });
    } catch (err: any) {
      Alert.alert('Upload Failed', err?.message || 'Unable to upload document privately.');
    } finally {
      setBusy(false);
    }
  };

  const handleCameraCapture = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Permission Required', 'Camera access is needed to capture receipts and invoices.');
      return;
    }
    const res = await ImagePicker.launchCameraAsync({
      quality: 0.85,
      allowsEditing: false,
    });
    if (res.canceled || !res.assets[0]) return;
    const asset = res.assets[0];
    await uploadBinaryToSignedUrl({
      uri: asset.uri,
      fileName: asset.fileName || `bill_${Date.now()}.jpg`,
      mimeType: asset.mimeType || 'image/jpeg',
      fileSizeBytes: asset.fileSize || 1024 * 250,
    });
  };

  const handlePickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/jpeg', 'image/png'],
      copyToCacheDirectory: true,
    });
    if (res.canceled || !res.assets[0]) return;
    const asset = res.assets[0];
    await uploadBinaryToSignedUrl({
      uri: asset.uri,
      fileName: asset.name || `doc_${Date.now()}.pdf`,
      mimeType: asset.mimeType || 'application/pdf',
      fileSizeBytes: asset.size || 1024 * 100,
    });
  };

  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <View style={{ flex: 1 }}>
        <OutlineButton
          title={busy ? 'Uploading...' : 'Camera Capture'}
          disabled={busy}
          color={BG_COLORS.blue}
          icon={<Camera size={15} color={BG_COLORS.blue} />}
          onPress={handleCameraCapture}
        />
      </View>
      <View style={{ flex: 1 }}>
        <OutlineButton
          title="Pick PDF / Image"
          disabled={busy}
          color={BG_COLORS.navy}
          icon={<FileUp size={15} color={BG_COLORS.navy} />}
          onPress={handlePickFile}
        />
      </View>
    </View>
  );
}
