import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  FileSpreadsheet,
  ShieldCheck,
  Upload,
} from 'lucide-react-native';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { mobileApi } from '../../lib/api';
import { shareSavedFile, writeExportFile } from '../../lib/fileShare';
import { BG_COLORS } from '../../theme/tokens';
import {
  Badge,
  BgCard,
  OutlineButton,
  PrimaryButton,
  ScreenShell,
  SectionHeader,
} from '../../components/ui';

type ExportBackupFormat = 'invbak' | 'json' | 'csv';
type RestoreBackupFormat = 'json' | 'vyb' | 'invbak' | 'csv';

export default function BackupManagerScreen() {
  const queryClient = useQueryClient();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();

  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  // Selected Backup File for Preview / Restore (.json, .vyb, .invbak, .csv ONLY)
  const [selectedFileName, setSelectedFileName] = useState('');
  const [selectedBase64, setSelectedBase64] = useState('');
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

  const handleExport = async (format: ExportBackupFormat) => {
    setBusy(true);
    try {
      const res = await mobileApi.exportFullBackup(format);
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

  const handlePickFile = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const file = picked.assets[0];
      const nameLower = (file.name || '').toLowerCase();

      let guessedFmt: RestoreBackupFormat;
      if (nameLower.endsWith('.json')) guessedFmt = 'json';
      else if (nameLower.endsWith('.vyb')) guessedFmt = 'vyb';
      else if (nameLower.endsWith('.invbak')) guessedFmt = 'invbak';
      else if (nameLower.endsWith('.csv')) guessedFmt = 'csv';
      else {
        Alert.alert(
          'Unsupported Format',
          'Only .json, .vyb, .invbak, and .csv backup files are supported for restoration.'
        );
        return;
      }

      setBusy(true);
      const base64 = await FileSystem.readAsStringAsync(file.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const pv = await mobileApi.previewFullRestore({
        format: guessedFmt,
        contentBase64: base64,
      });
      setSelectedFileName(file.name || `backup.${guessedFmt}`);
      setSelectedBase64(base64);
      setSelectedFormat(pv.detectedFormat as RestoreBackupFormat);
      setPreview(pv);
      setConfirmed(false);
    } catch (err: any) {
      Alert.alert('Preview Failed', err?.message || 'Could not inspect selected backup file.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!preview || !selectedBase64) return;
    if (!preview.valid || !preview.checksumMatch) {
      Alert.alert('Integrity Block', 'Cannot restore a backup that failed verification.');
      return;
    }
    if (!confirmed) {
      Alert.alert('Confirmation Required', 'Tick the confirmation box before restoring business data.');
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApi.executeFullRestore({
        format: selectedFormat,
        contentBase64: selectedBase64,
        mode: restoreMode,
        confirmed: true,
        fileName: selectedFileName,
      });
      setPreview(null);
      setSelectedBase64('');
      setConfirmed(false);
      await loadHistory();
      await queryClient.invalidateQueries();
      Alert.alert(
        'Restore Complete',
        `Restored safely (${res.mode}). Pre-restore snapshot ID: ${res.preRestoreSnapshotId}`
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
        subtitle="Export (.invbak, .json, .csv) & Restore (.json, .vyb, .invbak, .csv)"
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
            Includes all parties, items, godowns, transfers, batches, invoices, bank/cash accounts, cheques, periods, and ledgers — strictly sanitized (zero secrets).
          </Text>
          <PrimaryButton
            title="Export .invbak (Recommended)"
            loading={busy}
            onPress={() => handleExport('invbak')}
            icon={<ShieldCheck size={16} color="#FFF" />}
          />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <OutlineButton title="Export .json" onPress={() => handleExport('json')} />
            </View>
            <View style={{ flex: 1 }}>
              <OutlineButton
                title="Export .csv"
                onPress={() => handleExport('csv')}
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
                    label={preview.valid && preview.checksumMatch ? 'VERIFIED' : 'INVALID'}
                    tone={preview.valid && preview.checksumMatch ? 'green' : 'red'}
                  />
                </View>

                <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
                  Format: .{String(preview.detectedFormat).toLowerCase()} • Source: {preview.metadata?.businessName}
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
                    I confirm restoring this backup after automatic pre-restore safety snapshot.
                  </Text>
                </TouchableOpacity>

                <PrimaryButton
                  title="Execute Verified Restore"
                  loading={busy}
                  disabled={!preview.valid || !preview.checksumMatch || !confirmed}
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
    </ScreenShell>
  );
}
