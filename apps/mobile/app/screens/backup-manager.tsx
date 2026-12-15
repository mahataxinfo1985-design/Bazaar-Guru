import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ExpoCrypto from 'expo-crypto';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  FileSpreadsheet,
  KeyRound,
  Lock,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react-native';
import {
  decryptInvBakAuto,
  encryptInvBak,
  formatSha256Sidecar,
  generateRandomKeyfileBytes,
  tryParseLegacyPlainJsonBackup,
  verifySha256Sidecar,
} from '@backup-crypto';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { mobileApi } from '../../lib/api';
import {
  base64ToUint8Array,
  readPickerFileBytes,
  readPickerFileText,
  shareSavedFile,
  uint8ArrayToBase64,
  writeExportFile,
} from '../../lib/fileShare';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  BgInput,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';

type ExportBackupFormat = 'invbak' | 'json' | 'csv';
type RestoreBackupFormat = 'json' | 'vyb' | 'invbak' | 'csv';

const IS_LEGACY_PLAIN_EXPORT =
  String(process.env.EXPO_PUBLIC_LEGACY_PLAIN_INVBAK_EXPORT || 'false').toLowerCase() === 'true';

export default function BackupManagerScreen() {
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();

  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progressPct, setProgressPct] = useState<number>(0);

  // Encrypted .invbak Export Modal state (kept strictly in local component state, never logged or uploaded)
  const [encryptModalOpen, setEncryptModalOpen] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportConfirm, setExportConfirm] = useState('');
  const [exportKeyfileBytes, setExportKeyfileBytes] = useState<Uint8Array | null>(null);
  const [exportKeyfileName, setExportKeyfileName] = useState('');

  // Selected Backup File for Preview / Restore (.json, .vyb, .invbak, .csv ONLY)
  const [selectedFileName, setSelectedFileName] = useState('');
  const [pendingRawBytes, setPendingRawBytes] = useState<Uint8Array | null>(null);
  const [sidecarChecked, setSidecarChecked] = useState(false);
  const [sidecarModalOpen, setSidecarModalOpen] = useState(false);

  // On-device decrypt prompt for encrypted .invbak
  const [decryptModalOpen, setDecryptModalOpen] = useState(false);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restoreKeyfileUsed, setRestoreKeyfileUsed] = useState(false);
  const [restoreKeyfileBytes, setRestoreKeyfileBytes] = useState<Uint8Array | null>(null);
  const [restoreKeyfileName, setRestoreKeyfileName] = useState('');

  const [selectedBase64, setSelectedBase64] = useState('');
  const [selectedJsonPayload, setSelectedJsonPayload] = useState<any>(null);
  const [selectedFormat, setSelectedFormat] = useState<RestoreBackupFormat>('invbak');
  const [preview, setPreview] = useState<any>(null);
  const [restoreMode, setRestoreMode] = useState<'skip_duplicates' | 'overwrite_existing' | 'replace_all'>('skip_duplicates');
  const [confirmed, setConfirmed] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const res = await mobileApi.getBackupHistory();
      setHistory(res.history || []);
    } catch {
      setHistory([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, activeBusinessId]);

  const handleGenerateMobileKeyfile = async () => {
    try {
      const bytes = generateRandomKeyfileBytes((n) => ExpoCrypto.getRandomBytes(n));
      const keyUri = await writeExportFile({ filename: 'backup.key', bytes });
      setExportKeyfileBytes(bytes);
      setExportKeyfileName('backup.key (newly generated)');
      await shareSavedFile(keyUri, {
        mimeType: 'application/octet-stream',
        dialogTitle: 'Save Keyfile (backup.key)',
      });
      Alert.alert(
        'Keyfile Generated',
        'Lose this and the backup cannot be opened. Save backup.key in a safe location separate from your .invbak file.'
      );
    } catch (err: any) {
      Alert.alert('Keyfile Error', err?.message || 'Unable to generate backup.key.');
    }
  };

  const handlePickKeyfile = async (target: 'export' | 'restore') => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];
      const bytes = await readPickerFileBytes(asset.uri);
      if (target === 'export') {
        setExportKeyfileBytes(bytes);
        setExportKeyfileName(asset.name || 'keyfile');
      } else {
        setRestoreKeyfileBytes(bytes);
        setRestoreKeyfileName(asset.name || 'keyfile');
      }
    } catch (err: any) {
      Alert.alert('Keyfile Read Error', err?.message || 'Unable to read keyfile.');
    }
  };

  const handleExport = async (format: ExportBackupFormat) => {
    if (format === 'invbak' && !IS_LEGACY_PLAIN_EXPORT) {
      setExportPassphrase('');
      setExportConfirm('');
      setExportKeyfileBytes(null);
      setExportKeyfileName('');
      setEncryptModalOpen(true);
      return;
    }

    setBusy(true);
    try {
      const res = await mobileApi.exportFullBackup(format === 'invbak' ? 'invbak' : format);
      const fileUri = await writeExportFile({
        filename: res.filename,
        base64: res.contentBase64,
      });
      await loadHistory();
      const shared = await shareSavedFile(fileUri, {
        mimeType: res.mimeType,
        dialogTitle: `Share .${format.toUpperCase()} Business Backup`,
      });
      if (!shared) {
        Alert.alert('Backup Created', `Saved to device cache: ${res.filename}`);
      }
    } catch (err: any) {
      Alert.alert('Backup Export Failed', err?.message || 'Unable to generate backup.');
    } finally {
      setBusy(false);
    }
  };

  const handleEncryptedInvbakExport = async () => {
    if (!exportPassphrase) {
      Alert.alert('Passphrase Required', 'Enter an encryption passphrase.');
      return;
    }
    if (exportPassphrase !== exportConfirm) {
      Alert.alert('Mismatch', 'Passphrase and confirm passphrase do not match.');
      return;
    }

    setBusy(true);
    setProgressPct(0);
    try {
      const jsonExport = await mobileApi.exportFullBackup('json');
      const decoder = new TextDecoder('utf-8');
      const rawBytes = base64ToUint8Array(jsonExport.contentBase64);
      const backupObj = JSON.parse(decoder.decode(rawBytes));

      const invFilename = jsonExport.filename.replace(/\.json$/i, '.invbak').replace('_Backup_', '_Backup_v3_');
      const sidecarFilename = `${invFilename}.sha256`;

      const { encryptedBytes, sha256Hex } = await encryptInvBak(backupObj, exportPassphrase, {
        keyfileBytes: exportKeyfileBytes,
        getRandomBytes: (n) => ExpoCrypto.getRandomBytes(n),
        onProgress: (p) => setProgressPct(Math.round(p * 100)),
      });

      const sidecarText = formatSha256Sidecar(sha256Hex, invFilename);
      const invUri = await writeExportFile({ filename: invFilename, bytes: encryptedBytes });
      const sidecarUri = await writeExportFile({ filename: sidecarFilename, text: sidecarText });

      // Scrub passphrase & keyfile from state immediately
      setExportPassphrase('');
      setExportConfirm('');
      setExportKeyfileBytes(null);
      setExportKeyfileName('');
      setEncryptModalOpen(false);
      await loadHistory();

      await shareSavedFile(invUri, {
        mimeType: 'application/octet-stream',
        dialogTitle: `Share Encrypted Backup (${invFilename})`,
      });
      Alert.alert(
        'Encrypted Backup Ready',
        `Saved ${invFilename} and integrity sidecar ${sidecarFilename}.`,
        [
          {
            text: 'Share .sha256 Sidecar',
            onPress: () =>
              void shareSavedFile(sidecarUri, {
                mimeType: 'text/plain',
                dialogTitle: `Share ${sidecarFilename}`,
              }).catch(() => {}),
          },
          { text: 'Done', style: 'cancel' },
        ]
      );
    } catch (err: any) {
      Alert.alert('Encrypted Export Failed', err?.message || 'Unable to secure backup.');
    } finally {
      setBusy(false);
      setProgressPct(0);
    }
  };

  const inspectDecryptedOrPlainInvbak = async (
    fileBytes: Uint8Array,
    fileName: string,
    passphrase?: string,
    keyfileBytes?: Uint8Array | null
  ) => {
    const res = await decryptInvBakAuto(fileBytes, {
      passphrase,
      keyfileBytes,
      onProgress: (p) => setProgressPct(Math.round(p * 100)),
    });
    const pv = await mobileApi.previewFullRestore({
      format: 'json',
      backupJson: res.payload,
    });
    setSelectedFileName(fileName);
    setSelectedBase64('');
    setSelectedJsonPayload(res.payload);
    setSelectedFormat('invbak');
    setPreview({
      ...pv,
      detectedFormat: 'invbak',
      schemaVersionLabel: res.isLegacyPlainJson
        ? 'Legacy Plain .invbak'
        : `Encrypted .invbak v${res.formatVersion}`,
    });
    setConfirmed(false);
  };

  const proceedInvbakAfterSidecar = async (fileBytes: Uint8Array, fileName: string) => {
    const legacyParsed = tryParseLegacyPlainJsonBackup(fileBytes);
    if (legacyParsed !== null) {
      setBusy(true);
      try {
        await inspectDecryptedOrPlainInvbak(fileBytes, fileName);
      } catch (err: any) {
        Alert.alert('Preview Failed', err?.message || 'Could not inspect legacy backup.');
      } finally {
        setBusy(false);
      }
      return;
    }

    setRestorePassphrase('');
    setRestoreKeyfileUsed(false);
    setRestoreKeyfileBytes(null);
    setRestoreKeyfileName('');
    setDecryptModalOpen(true);
  };

  const handlePickFile = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const file = picked.assets[0];
      const nameLower = (file.name || '').toLowerCase();

      // Route strictly by .invbak extension FIRST (encrypted bytes starting with 0x50 0x4B never go to .vyb!)
      let guessedFmt: RestoreBackupFormat;
      if (nameLower.endsWith('.invbak')) guessedFmt = 'invbak';
      else if (nameLower.endsWith('.json')) guessedFmt = 'json';
      else if (nameLower.endsWith('.vyb')) guessedFmt = 'vyb';
      else if (nameLower.endsWith('.csv')) guessedFmt = 'csv';
      else {
        Alert.alert(
          'Unsupported Format',
          'Only .json, .vyb, .invbak, and .csv backup files are supported for restoration.'
        );
        return;
      }

      setBusy(true);
      const rawBytes = await readPickerFileBytes(file.uri);
      setSelectedFileName(file.name || `backup.${guessedFmt}`);
      setPreview(null);
      setConfirmed(false);

      if (guessedFmt === 'invbak') {
        setPendingRawBytes(rawBytes);
        setSidecarChecked(false);
        setSidecarModalOpen(true);
        setBusy(false);
        return;
      }

      const b64 = uint8ArrayToBase64(rawBytes);
      const pv = await mobileApi.previewFullRestore({
        format: guessedFmt,
        contentBase64: b64,
      });
      setPendingRawBytes(null);
      setSelectedJsonPayload(null);
      setSelectedBase64(b64);
      setSelectedFormat(pv.detectedFormat as RestoreBackupFormat);
      setPreview(pv);
    } catch (err: any) {
      Alert.alert('Preview Failed', err?.message || 'Could not inspect selected backup file.');
    } finally {
      setBusy(false);
    }
  };

  const handlePickOptionalSidecar = async () => {
    if (!pendingRawBytes) return;
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const sidecarText = await readPickerFileText(picked.assets[0].uri);
      verifySha256Sidecar(pendingRawBytes, sidecarText);
      setSidecarChecked(true);
      setSidecarModalOpen(false);
      await proceedInvbakAfterSidecar(pendingRawBytes, selectedFileName);
    } catch (err: any) {
      setSidecarModalOpen(false);
      setPendingRawBytes(null);
      Alert.alert('Integrity Check Failed', err?.message || 'File is damaged or incomplete');
    }
  };

  const handleSkipSidecar = async () => {
    if (!pendingRawBytes) return;
    setSidecarModalOpen(false);
    await proceedInvbakAfterSidecar(pendingRawBytes, selectedFileName);
  };

  const handleDecryptOnDevice = async () => {
    if (!pendingRawBytes) return;
    if (!restorePassphrase) {
      Alert.alert('Passphrase Required', 'Enter the passphrase used to create this backup.');
      return;
    }
    if (restoreKeyfileUsed && !restoreKeyfileBytes) {
      Alert.alert('Keyfile Required', 'Select the keyfile used to create this backup.');
      return;
    }
    setBusy(true);
    setProgressPct(0);
    try {
      await inspectDecryptedOrPlainInvbak(
        pendingRawBytes,
        selectedFileName,
        restorePassphrase,
        restoreKeyfileUsed ? restoreKeyfileBytes : null
      );
      setRestorePassphrase('');
      setRestoreKeyfileBytes(null);
      setRestoreKeyfileName('');
      setDecryptModalOpen(false);
      setPendingRawBytes(null);
    } catch (err: any) {
      Alert.alert('Decryption Failed', err?.message || 'Could not decrypt. Wrong passphrase, wrong keyfile, or damaged file.');
    } finally {
      setBusy(false);
      setProgressPct(0);
    }
  };

  const handleConfirmRestore = async () => {
    if (!preview || (!selectedBase64 && !selectedJsonPayload)) return;
    if (!preview.valid || !preview.checksumMatch || preview.schemaCompatible === false) {
      Alert.alert('Integrity Block', 'Cannot restore a backup that failed verification or compatibility checks.');
      return;
    }
    if (!confirmed) {
      Alert.alert('Confirmation Required', 'Tick the confirmation box before restoring business data.');
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApi.executeFullRestore({
        format: selectedJsonPayload ? 'json' : selectedFormat,
        ...(selectedJsonPayload ? { backupJson: selectedJsonPayload } : { contentBase64: selectedBase64 }),
        mode: restoreMode,
        confirmed: true,
        fileName: selectedFileName,
      });
      setPreview(null);
      setSelectedBase64('');
      setSelectedJsonPayload(null);
      setConfirmed(false);
      await loadHistory();
      await queryClient.invalidateQueries();
      Alert.alert(
        'Restore Complete',
        `Restored atomically (${res.mode}). Pre-restore snapshot ID: ${res.preRestoreSnapshotId}`
      );
    } catch (err: any) {
      Alert.alert('Restore Failed', err?.message || 'Backup restoration could not complete.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenShell isOnline={isOnline} scroll={false}>
      <SectionHeader
        title="Full Backup & Restore"
        subtitle="AES-256-GCM encrypted .invbak, .json & .csv export | .json, .vyb, .invbak & .csv restore"
      />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 12, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void loadHistory(); }} />
        }
      >
        {/* Export Section (.invbak, .json, .csv ONLY) */}
        <BgCard style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <DatabaseBackup size={18} color={BG_COLORS.blue} />
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Export Complete Business Backup
            </Text>
          </View>
          <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
            Includes all parties, items, godowns, transfers, batches, invoices, bank/cash accounts, cheques, periods, and ledgers — encrypted on-device with AES-256-GCM + scrypt.
          </Text>
          <PrimaryButton
            title={IS_LEGACY_PLAIN_EXPORT ? 'Export .invbak (Legacy Plain)' : 'Export .invbak (Encrypted + .sha256)'}
            loading={busy}
            onPress={() => void handleExport('invbak')}
            icon={<ShieldCheck size={16} color="#FFF" />}
          />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <OutlineButton title="Export .json" onPress={() => void handleExport('json')} />
            </View>
            <View style={{ flex: 1 }}>
              <OutlineButton
                title="Export .csv"
                onPress={() => void handleExport('csv')}
                icon={<FileSpreadsheet size={14} color={BG_COLORS.navy} />}
              />
            </View>
          </View>
        </BgCard>

        {/* Restore Section (.json, .vyb, .invbak, .csv ONLY) */}
        {can('manage_settings', 'settings') ? (
          <BgCard style={{ gap: 10 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
              Restore from Backup File
            </Text>
            <OutlineButton
              title="Choose .json, .vyb, .invbak or .csv File"
              onPress={handlePickFile}
              icon={<Upload size={15} color={BG_COLORS.navy} />}
            />

            {preview ? (
              <BgCard style={{ gap: 8, backgroundColor: BG_COLORS.surface }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '800', color: BG_COLORS.navy }}>
                    {selectedFileName}
                  </Text>
                  <Badge
                    label={preview.valid && preview.checksumMatch && preview.schemaCompatible !== false ? 'VERIFIED' : 'INVALID'}
                    tone={preview.valid && preview.checksumMatch && preview.schemaCompatible !== false ? 'green' : 'red'}
                  />
                </View>

                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                  Format: .{String(preview.detectedFormat).toLowerCase()}
                  {sidecarChecked ? ' • Sidecar SHA-256 Verified' : ''} • Source: {preview.metadata?.businessName}
                </Text>

                {(preview.validationErrors || []).map((e: string, i: number) => (
                  <Text key={i} style={{ fontSize: 12, color: BG_COLORS.red, fontWeight: '700' }}>
                    • {e}
                  </Text>
                ))}

                <View style={{ backgroundColor: BG_COLORS.white, padding: 10, borderRadius: 8, gap: 3 }}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>
                    Incoming Records vs Current Database ({preview.totalConflicts} overlapping IDs)
                  </Text>
                  {['parties', 'items', 'invoices', 'warehouses', 'productBatches', 'bankAccounts', 'chequeRecords'].map(
                    (k) => (
                      <Text key={k} style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                        • {k}: +{preview.incomingCounts?.[k] || 0} incoming (currently {preview.existingCounts?.[k] || 0}, conflicts {preview.conflicts?.[k] || 0})
                      </Text>
                    )
                  )}
                </View>

                <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>
                  Restore Strategy
                </Text>
                {(
                  [
                    { id: 'skip_duplicates', label: 'Skip Duplicates (Safe Merge)' },
                    { id: 'overwrite_existing', label: 'Overwrite Existing Matching Records' },
                    { id: 'replace_all', label: 'Replace All Business Records' },
                  ] as const
                ).map((m) => (
                  <TouchableOpacity
                    key={m.id}
                    onPress={() => setRestoreMode(m.id)}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: restoreMode === m.id ? BG_COLORS.orange : BG_COLORS.border,
                      backgroundColor: restoreMode === m.id ? BG_COLORS.orangeSoft : BG_COLORS.white,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy }}>{m.label}</Text>
                  </TouchableOpacity>
                ))}

                <TouchableOpacity
                  onPress={() => setConfirmed((v) => !v)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
                >
                  {confirmed ? (
                    <CheckCircle2 size={18} color={BG_COLORS.green} />
                  ) : (
                    <AlertTriangle size={18} color={BG_COLORS.orange} />
                  )}
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.navy, flex: 1 }}>
                    I confirm atomic restoration after automatic pre-restore safety snapshot.
                  </Text>
                </TouchableOpacity>

                <PrimaryButton
                  title="Execute Verified Restore"
                  loading={busy}
                  disabled={!preview.valid || !preview.checksumMatch || preview.schemaCompatible === false || !confirmed}
                  onPress={handleConfirmRestore}
                />
              </BgCard>
            ) : null}
          </BgCard>
        ) : null}

        {/* History Log */}
        <BgCard style={{ gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>
            Backup & Restore Audit Log
          </Text>
          {loading ? (
            <ActivityIndicator size="small" color={BG_COLORS.orange} />
          ) : history.length === 0 ? (
            <Text style={{ fontSize: 12.5, color: BG_COLORS.muted }}>
              No server backup exports or restores logged yet.
            </Text>
          ) : (
            history.map((h) => (
              <View
                key={h.id}
                style={{ borderBottomWidth: 1, borderBottomColor: BG_COLORS.border, paddingBottom: 7 }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
                    {h.direction.replace(/_/g, ' ').toUpperCase()} ({String(h.format).toUpperCase()})
                  </Text>
                  <Badge label={h.status.toUpperCase()} tone="green" />
                </View>
                <Text style={{ fontSize: 11.5, color: BG_COLORS.muted }}>
                  {h.fileName || h.id} • {h.createdAt?.slice(0, 16).replace('T', ' ')}
                </Text>
                {h.checksum ? (
                  <Text style={{ fontSize: 10.5, color: BG_COLORS.muted }}>
                    SHA-256: {h.checksum.slice(0, 18)}...
                  </Text>
                ) : null}
              </View>
            ))
          )}
        </BgCard>
      </ScrollView>

      {/* Encrypt Export Passphrase & Keyfile Modal */}
      <Modal visible={encryptModalOpen} transparent animationType="slide" onRequestClose={() => setEncryptModalOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(18,38,58,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 12 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Lock size={18} color={BG_COLORS.orange} />
                <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Encrypt Backup (.invbak)</Text>
              </View>
              <TouchableOpacity onPress={() => setEncryptModalOpen(false)}>
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>

            <BgInput
              label="Encryption Passphrase *"
              secureTextEntry
              value={exportPassphrase}
              onChangeText={setExportPassphrase}
              placeholder="Passphrase never leaves this device"
            />
            <BgInput
              label="Confirm Passphrase *"
              secureTextEntry
              value={exportConfirm}
              onChangeText={setExportConfirm}
              placeholder="Re-enter passphrase"
            />

            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <OutlineButton
                  title={exportKeyfileName ? `Key: ${exportKeyfileName}` : 'Attach Keyfile (Optional)'}
                  onPress={() => void handlePickKeyfile('export')}
                  icon={<KeyRound size={14} color={BG_COLORS.navy} />}
                />
              </View>
              <View style={{ flex: 1 }}>
                <OutlineButton
                  title="Generate keyfile"
                  color={BG_COLORS.blue}
                  onPress={() => void handleGenerateMobileKeyfile()}
                />
              </View>
            </View>

            {exportKeyfileBytes ? (
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#B45309', backgroundColor: BG_COLORS.orangeSoft, padding: 8, borderRadius: 8 }}>
                Lose this and the backup cannot be opened. Store backup.key separately.
              </Text>
            ) : null}

            {busy ? (
              <View style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>Securing backup...</Text>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>{progressPct}%</Text>
                </View>
                <View style={{ height: 6, backgroundColor: BG_COLORS.border, borderRadius: 99, overflow: 'hidden' }}>
                  <View style={{ height: '100%', width: `${progressPct}%`, backgroundColor: BG_COLORS.orange }} />
                </View>
              </View>
            ) : null}

            <PrimaryButton
              title={busy ? `Securing backup... ${progressPct}%` : 'Encrypt & Export .invbak'}
              loading={busy}
              onPress={() => void handleEncryptedInvbakExport()}
            />
          </View>
        </View>
      </Modal>

      {/* Optional Sidecar Verification Modal BEFORE Passphrase Prompt */}
      <Modal visible={sidecarModalOpen} transparent animationType="fade" onRequestClose={() => setSidecarModalOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(18,38,58,0.45)', justifyContent: 'center', padding: 20 }}>
          <BgCard style={{ gap: 12 }}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>
              Optional Integrity Check (.sha256)
            </Text>
            <Text style={{ fontSize: 12.5, color: BG_COLORS.muted }}>
              If you also have the matching <Text style={{ fontWeight: '800' }}>.invbak.sha256</Text> sidecar file, verify it now before entering your passphrase.
            </Text>
            <PrimaryButton title="Select .sha256 Sidecar File" onPress={() => void handlePickOptionalSidecar()} />
            <OutlineButton title="Skip Sidecar & Continue" onPress={() => void handleSkipSidecar()} />
          </BgCard>
        </View>
      </Modal>

      {/* Decrypt .invbak Passphrase + "Was a keyfile used?" Modal */}
      <Modal visible={decryptModalOpen} transparent animationType="slide" onRequestClose={() => setDecryptModalOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(18,38,58,0.45)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: BG_COLORS.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 12 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: BG_COLORS.navy }}>Decrypt .invbak Backup</Text>
              <TouchableOpacity onPress={() => setDecryptModalOpen(false)}>
                <X size={20} color={BG_COLORS.muted} />
              </TouchableOpacity>
            </View>

            <BgInput
              label="Backup Passphrase *"
              secureTextEntry
              value={restorePassphrase}
              onChangeText={setRestorePassphrase}
              placeholder="Enter passphrase"
            />

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>Was a keyfile used?</Text>
              <Switch
                value={restoreKeyfileUsed}
                onValueChange={(v) => {
                  setRestoreKeyfileUsed(v);
                  if (!v) {
                    setRestoreKeyfileBytes(null);
                    setRestoreKeyfileName('');
                  }
                }}
              />
            </View>

            {restoreKeyfileUsed ? (
              <OutlineButton
                title={restoreKeyfileName ? `Keyfile: ${restoreKeyfileName}` : 'Choose Keyfile'}
                onPress={() => void handlePickKeyfile('restore')}
                icon={<KeyRound size={14} color={BG_COLORS.navy} />}
              />
            ) : null}

            {busy ? (
              <View style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.blue }}>Decrypting on-device...</Text>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.navy }}>{progressPct}%</Text>
                </View>
                <View style={{ height: 6, backgroundColor: BG_COLORS.border, borderRadius: 99, overflow: 'hidden' }}>
                  <View style={{ height: '100%', width: `${progressPct}%`, backgroundColor: BG_COLORS.blue }} />
                </View>
              </View>
            ) : null}

            <PrimaryButton
              title={busy ? `Decrypting... ${progressPct}%` : 'Decrypt & Preview Backup'}
              loading={busy}
              onPress={() => void handleDecryptOnDevice()}
            />
          </View>
        </View>
      </Modal>
    </ScreenShell>
  );
}
