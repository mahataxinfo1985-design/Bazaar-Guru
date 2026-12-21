import crypto from 'crypto';
import { getSupabaseAdmin } from '../lib/supabaseAdmin';
import { HsnRepository, getHsnRepository } from '../hsn/hsnRepository';
import { MembershipResolver, defaultMembershipResolver } from '../auth/authMiddleware';
import { parseAndImportVybArchive } from '../vyb/adapters/adapterRegistry';
import { exportBusinessDataToVyb } from '../vyb/vybExporter';
import { VybSecurityError } from '../vyb/vybArchiveParser';
import {
  BackupDamagedError,
  BackupNewerVersionError,
  isInvBakV2Bytes,
  unpackInvBakV2Container,
} from '../../packages/backup-crypto/index';
import {
  BackupCryptoConfigError,
  BackupMasterKeyProvider,
  ServerEnvBackupKeyProvider,
  openInvBakV2,
  sealInvBakV2,
} from './backupKeyProvider';
import { ParityError, ParityOperationsService, ParityStore, SupabaseParityStore } from './parityOperationsService';
import {
  parseCsvToBackupData,
  serializeBackupToCsv,
} from '../../src/services/backup/csvBackupCodec';
import type { BusinessBackupV3, BackupMetadata } from '../../src/types/sync';
import type { BusinessProfile } from '../../src/types';

export type BackupFormat = 'invbak' | 'json' | 'csv' | 'vyb';
export type RestoreMode = 'skip_duplicates' | 'overwrite_existing' | 'replace_all';

export interface BackupHistoryEntry {
  id: string;
  businessId: string;
  userId?: string | null;
  format: BackupFormat;
  direction: 'export' | 'import' | 'pre_restore_snapshot';
  schemaVersion?: string;
  checksum?: string;
  fileName?: string;
  fileSizeBytes?: number;
  restoreMode?: string;
  recordCounts: Record<string, number>;
  warnings?: string[];
  status: string;
  createdAt: string;
}

export interface BackupPersistenceAdapter {
  collectData(businessId: string): Promise<BusinessBackupV3['data']>;
  restoreData(
    businessId: string,
    incoming: BusinessBackupV3['data'],
    mode: RestoreMode
  ): Promise<{ appliedCounts: Record<string, number>; skippedCounts: Record<string, number> }>;
  insertHistory(entry: BackupHistoryEntry): Promise<void>;
  listHistory(businessId: string): Promise<BackupHistoryEntry[]>;
  logAudit(businessId: string, userId: string, action: string, entityId: string, details: any): Promise<void>;
}

/**
 * In-Memory Adapter wrapping InMemoryParityStore + extra datasets for tests
 */
export class InMemoryBackupAdapter implements BackupPersistenceAdapter {
  public history = new Map<string, BackupHistoryEntry[]>();
  public extraProfiles = new Map<string, BusinessProfile>();
  public injectFailureAtCollection: string | null = null;

  constructor(private readonly parityStore: ParityStore) {}

  async collectData(businessId: string): Promise<BusinessBackupV3['data']> {
    const [
      profMeta,
      parties,
      items,
      warehouses,
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods,
      bankAccounts,
      cashAccounts,
      fundTransfers,
      chequeRecords,
      bankStatements,
      bankStatementLines,
      bankReconciliations,
      stockMovements,
      productBatches,
      stockTransfers,
      stockAdjustments,
    ] = await Promise.all([
      this.parityStore.getBusinessProfile(businessId),
      this.parityStore.listParties(businessId),
      this.parityStore.listItems(businessId),
      this.parityStore.listWarehouses(businessId),
      this.parityStore.listInvoices(businessId),
      this.parityStore.listExpenses(businessId),
      this.parityStore.listAccounts(businessId),
      this.parityStore.listJournalEntries(businessId),
      this.parityStore.listPaymentVouchers(businessId),
      this.parityStore.listAccountingPeriods(businessId),
      this.parityStore.listBankAccounts(businessId),
      this.parityStore.listCashAccounts(businessId),
      this.parityStore.listFundTransfers(businessId),
      this.parityStore.listCheques(businessId),
      this.parityStore.listStatements(businessId),
      this.parityStore.listStatementLines(businessId),
      this.parityStore.listReconciliations(businessId),
      this.parityStore.listStockMovements(businessId),
      this.parityStore.listBatches(businessId),
      this.parityStore.listStockTransfers(businessId),
      this.parityStore.listStockAdjustments(businessId),
    ]);

    const profile: BusinessProfile = this.extraProfiles.get(businessId) || {
      id: businessId,
      name: profMeta?.name || 'My Business',
      gstin: profMeta?.gstin || '',
      address: '',
      state: profMeta?.state || 'Maharashtra',
      phone: '',
      email: '',
      bankName: '',
      bankAccount: '',
      bankIFSC: '',
      bankBranch: '',
      inventoryConfig: profMeta?.inventoryConfig,
    };

    return {
      profile,
      parties,
      items,
      warehouses,
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods,
      bankAccounts,
      cashAccounts,
      fundTransfers,
      chequeRecords,
      bankStatements,
      bankStatementLines,
      bankReconciliations,
      stockMovements,
      inventoryLayers: [],
      productBatches,
      stockTransfers,
      stockAdjustments,
      attachmentsManifest: [],
    };
  }

  async restoreData(businessId: string, incoming: BusinessBackupV3['data'], mode: RestoreMode) {
    const store = this.parityStore as any;
    const keys: Array<[string, any[]]> = [
      ['warehouses', incoming.warehouses || []],
      ['parties', incoming.parties || []],
      ['items', incoming.items || []],
      ['invoices', incoming.invoices || []],
      ['expenses', incoming.expenses || []],
      ['accounts', incoming.accounts || []],
      ['journals', incoming.journalEntries || []],
      ['vouchers', incoming.paymentVouchers || []],
      ['periods', incoming.accountingPeriods || []],
      ['bankAccounts', incoming.bankAccounts || []],
      ['cashAccounts', incoming.cashAccounts || []],
      ['fundTransfers', incoming.fundTransfers || []],
      ['cheques', incoming.chequeRecords || []],
      ['statements', incoming.bankStatements || []],
      ['statementLines', incoming.bankStatementLines || []],
      ['reconciliations', incoming.bankReconciliations || []],
      ['movements', incoming.stockMovements || []],
      ['batches', incoming.productBatches || []],
      ['transfers', incoming.stockTransfers || []],
      ['adjustments', incoming.stockAdjustments || []],
    ];

    // Capture full pre-restore snapshot for atomic rollback on any mid-restore failure
    const prevExtraProfile = this.extraProfiles.get(businessId);
    const prevStoreProfile = store.profiles?.get(businessId);
    const prevCollections = new Map<string, any[]>();
    for (const [mapProp] of keys) {
      const targetMap: Map<string, any[]> | undefined = store[mapProp];
      if (targetMap) {
        prevCollections.set(mapProp, JSON.parse(JSON.stringify(targetMap.get(businessId) || [])));
      }
    }

    const appliedCounts: Record<string, number> = {};
    const skippedCounts: Record<string, number> = {};

    try {
      if (incoming.profile?.name) {
        this.extraProfiles.set(businessId, { ...incoming.profile, id: businessId });
        if (store.profiles) {
          store.profiles.set(businessId, {
            name: incoming.profile.name,
            state: incoming.profile.state || 'Maharashtra',
            gstin: incoming.profile.gstin || '',
            inventoryConfig: incoming.profile.inventoryConfig,
          });
        }
      }

      for (const [mapProp, list] of keys) {
        if (this.injectFailureAtCollection === mapProp) {
          throw new ParityError(
            `Simulated failure mid-restore at ${mapProp}`,
            'ATOMIC_RESTORE_FAILED',
            500
          );
        }
        const targetMap: Map<string, any[]> | undefined = store[mapProp];
        if (!targetMap) continue;
        if (mode === 'replace_all') {
          targetMap.set(businessId, []);
        }
        const cur = [...(targetMap.get(businessId) || [])];
        const byId = new Map(cur.map((r: any) => [r.id, r]));
        let applied = 0;
        let skipped = 0;
        for (const rec of list) {
          if (!rec?.id) continue;
          const scoped = { ...rec, businessId };
          if (byId.has(rec.id) && mode === 'skip_duplicates') {
            skipped++;
            continue;
          }
          byId.set(rec.id, scoped);
          applied++;
        }
        targetMap.set(businessId, Array.from(byId.values()));
        appliedCounts[mapProp] = applied;
        skippedCounts[mapProp] = skipped;
      }

      return { appliedCounts, skippedCounts };
    } catch (err) {
      // Atomic rollback of all collections + profiles
      if (prevExtraProfile !== undefined) this.extraProfiles.set(businessId, prevExtraProfile);
      else this.extraProfiles.delete(businessId);
      if (store.profiles) {
        if (prevStoreProfile !== undefined) store.profiles.set(businessId, prevStoreProfile);
        else store.profiles.delete(businessId);
      }
      for (const [mapProp, prevArr] of prevCollections.entries()) {
        const targetMap: Map<string, any[]> | undefined = store[mapProp];
        if (targetMap) {
          targetMap.set(businessId, prevArr);
        }
      }
      throw err;
    }
  }

  async insertHistory(entry: BackupHistoryEntry): Promise<void> {
    const arr = this.history.get(entry.businessId) || [];
    arr.unshift(entry);
    this.history.set(entry.businessId, arr);
  }

  async listHistory(businessId: string): Promise<BackupHistoryEntry[]> {
    return [...(this.history.get(businessId) || [])];
  }

  async logAudit(businessId: string, userId: string, action: string, entityId: string, details: any) {
    await this.parityStore.logAudit(businessId, userId, action, 'backup_restore', entityId, details);
  }
}

/**
 * Production Supabase PostgreSQL Backup & Restore Adapter
 */
export class SupabaseBackupAdapter implements BackupPersistenceAdapter {
  private readonly parityStore = new SupabaseParityStore();

  public async collectData(businessId: string): Promise<BusinessBackupV3['data']> {
    const admin = getSupabaseAdmin();
    const [{ data: biz }, parties, items, warehouses, invoices, expenses, accounts, journalEntries, paymentVouchers, accountingPeriods, bankAccounts, cashAccounts, fundTransfers, chequeRecords, bankStatements, bankStatementLines, bankReconciliations, stockMovements, productBatches, stockTransfers, stockAdjustments] =
      await Promise.all([
        admin.from('businesses').select('*').eq('id', businessId).maybeSingle(),
        this.parityStore.listParties(businessId),
        this.parityStore.listItems(businessId),
        this.parityStore.listWarehouses(businessId),
        this.parityStore.listInvoices(businessId),
        this.parityStore.listExpenses(businessId),
        this.parityStore.listAccounts(businessId),
        this.parityStore.listJournalEntries(businessId),
        this.parityStore.listPaymentVouchers(businessId),
        this.parityStore.listAccountingPeriods(businessId),
        this.parityStore.listBankAccounts(businessId),
        this.parityStore.listCashAccounts(businessId),
        this.parityStore.listFundTransfers(businessId),
        this.parityStore.listCheques(businessId),
        this.parityStore.listStatements(businessId),
        this.parityStore.listStatementLines(businessId),
        this.parityStore.listReconciliations(businessId),
        this.parityStore.listStockMovements(businessId),
        this.parityStore.listBatches(businessId),
        this.parityStore.listStockTransfers(businessId),
        this.parityStore.listStockAdjustments(businessId),
      ]);

    // Strictly sanitized business profile — NEVER exports keys, secrets, or tokens
    const profile: BusinessProfile = {
      id: businessId,
      name: String(biz?.trade_name || biz?.name || 'My Business'),
      gstin: String(biz?.gstin || ''),
      address: String(biz?.address || ''),
      state: String(biz?.state || 'Maharashtra'),
      phone: String(biz?.phone || ''),
      email: String(biz?.email || ''),
      logoUrl: biz?.logo_url || undefined,
      signatureUrl: biz?.signature_url || undefined,
      bankName: String(biz?.bank_name || ''),
      bankAccount: String(biz?.bank_account || ''),
      bankIFSC: String(biz?.bank_ifsc || ''),
      bankBranch: String(biz?.bank_branch || ''),
      termsTemplate: biz?.terms_template || undefined,
      upiId: biz?.upi_id || undefined,
      inventoryConfig: biz?.inventory_config || undefined,
    };

    return {
      profile,
      parties,
      items,
      warehouses,
      invoices,
      expenses,
      accounts,
      journalEntries,
      paymentVouchers,
      accountingPeriods,
      bankAccounts,
      cashAccounts,
      fundTransfers,
      chequeRecords,
      bankStatements,
      bankStatementLines,
      bankReconciliations,
      stockMovements,
      inventoryLayers: [],
      productBatches,
      stockTransfers,
      stockAdjustments,
      attachmentsManifest: [],
    };
  }

  public async restoreData(
    businessId: string,
    incoming: BusinessBackupV3['data'],
    mode: RestoreMode
  ): Promise<{ appliedCounts: Record<string, number>; skippedCounts: Record<string, number> }> {
    const admin = getSupabaseAdmin();
    let { data, error } = await admin.rpc('restore_business_backup_atomic_v2', {
      p_business_id: businessId,
      p_mode: mode,
      p_payload: incoming as any,
    });
    if (error && (error.code === '42883' || error.code === 'PGRST202')) {
      const legacy = await admin.rpc('restore_business_backup_atomic', {
        p_business_id: businessId,
        p_mode: mode,
        p_payload: incoming as any,
      });
      data = legacy.data;
      error = legacy.error;
    }

    if (error) {
      throw new ParityError(
        `Atomic restore transaction failed and rolled back: ${error.message}`,
        error.code === '42883' || error.code === 'PGRST202'
          ? 'ATOMIC_RESTORE_RPC_MISSING'
          : 'ATOMIC_RESTORE_FAILED',
        500
      );
    }

    return {
      appliedCounts: (data as any)?.appliedCounts || {},
      skippedCounts: (data as any)?.skippedCounts || {},
    };
  }

  public async insertHistory(entry: BackupHistoryEntry): Promise<void> {
    try {
      const admin = getSupabaseAdmin();
      await admin.from('backup_history').insert({
        id: entry.id,
        business_id: entry.businessId,
        user_id: entry.userId || null,
        format: entry.format,
        direction: entry.direction,
        schema_version: entry.schemaVersion || '3.0',
        checksum: entry.checksum || null,
        file_name: entry.fileName || null,
        file_size_bytes: entry.fileSizeBytes || null,
        restore_mode: entry.restoreMode || null,
        record_counts: entry.recordCounts || {},
        warnings: entry.warnings || [],
        status: entry.status || 'completed',
        restored_at: entry.direction === 'import' ? entry.createdAt : null,
        created_at: entry.createdAt,
      });
    } catch {
      // ignore if migration not yet run
    }
  }

  public async listHistory(businessId: string): Promise<BackupHistoryEntry[]> {
    try {
      const admin = getSupabaseAdmin();
      const { data, error } = await admin
        .from('backup_history')
        .select('*')
        .eq('business_id', businessId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) return [];
      return (data || []).map((r: any) => ({
        id: String(r.id),
        businessId: String(r.business_id),
        userId: r.user_id || null,
        format: r.format as BackupFormat,
        direction: r.direction as BackupHistoryEntry['direction'],
        schemaVersion: r.schema_version || undefined,
        checksum: r.checksum || undefined,
        fileName: r.file_name || undefined,
        fileSizeBytes: r.file_size_bytes ? Number(r.file_size_bytes) : undefined,
        restoreMode: r.restore_mode || undefined,
        recordCounts: r.record_counts || {},
        warnings: Array.isArray(r.warnings) ? r.warnings : [],
        status: String(r.status || 'completed'),
        createdAt: String(r.created_at),
      }));
    } catch {
      return [];
    }
  }

  public async logAudit(businessId: string, userId: string, action: string, entityId: string, details: any) {
    await this.parityStore.logAudit(businessId, userId, action, 'backup_restore', entityId, details);
  }
}

export class BackupRestoreServerService {
  private readonly adapter: BackupPersistenceAdapter;
  private readonly hsnRepo: HsnRepository;
  private readonly keyProvider: BackupMasterKeyProvider;
  private readonly membershipResolver: MembershipResolver;

  constructor(
    adapter?: BackupPersistenceAdapter,
    hsnRepo?: HsnRepository,
    keyProvider?: BackupMasterKeyProvider,
    membershipResolver?: MembershipResolver
  ) {
    this.adapter = adapter || new SupabaseBackupAdapter();
    this.hsnRepo = hsnRepo || getHsnRepository();
    this.keyProvider = keyProvider || new ServerEnvBackupKeyProvider();
    this.membershipResolver = membershipResolver || defaultMembershipResolver;
  }

  public getKeyProviderStatus() {
    return this.keyProvider.getStatus();
  }

  private computeCounts(data: BusinessBackupV3['data']): BackupMetadata['counts'] {
    return {
      parties: data.parties.length,
      items: data.items.length,
      warehouses: data.warehouses.length,
      invoices: data.invoices.length,
      expenses: data.expenses.length,
      accounts: data.accounts.length,
      journalEntries: data.journalEntries.length,
      paymentVouchers: data.paymentVouchers.length,
      bankAccounts: data.bankAccounts.length,
      fundTransfers: data.fundTransfers.length,
      chequeRecords: data.chequeRecords.length,
      stockMovements: data.stockMovements.length,
      stockTransfers: data.stockTransfers.length,
      stockAdjustments: data.stockAdjustments.length,
      batches: data.productBatches.length,
    };
  }

  private sha256(str: string): string {
    return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
  }

  public async exportBackup(businessId: string, userId: string, format: BackupFormat) {
    const data = await this.adapter.collectData(businessId);
    const counts = this.computeCounts(data);
    const checksum = this.sha256(JSON.stringify(data));
    const safeName = (data.profile.name || 'BazaarGuru_Business').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().slice(0, 10);

    const metadata: BackupMetadata = {
      version: '3.0',
      generator: 'BazaarGuru_Backup_Engine',
      businessId,
      businessName: data.profile.name || 'My Business',
      gstin: data.profile.gstin || 'UNREGISTERED',
      exportedAt: new Date().toISOString(),
      schemaVersion: 5,
      environment: 'production',
      checksum,
      counts,
    };

    let contentBase64 = '';
    let filename = '';
    let mimeType = 'application/json';
    let encrypted = false;
    let formatVersion: number | undefined;
    let keyId: string | undefined;

    if (format === 'vyb') {
      const vybOut = await exportBusinessDataToVyb(data, { businessName: data.profile.name });
      contentBase64 = vybOut.buffer.toString('base64');
      filename = vybOut.filename;
      mimeType = 'application/octet-stream';
    } else if (format === 'csv') {
      const csvStr = serializeBackupToCsv(data);
      contentBase64 = Buffer.from(csvStr, 'utf8').toString('base64');
      filename = `${safeName}_Backup_${dateStr}.csv`;
      mimeType = 'text/csv';
    } else if (format === 'invbak') {
      const legacyPlainEnabled =
        String(process.env.LEGACY_PLAIN_INVBAK_EXPORT || 'false').toLowerCase() === 'true';
      const payload: BusinessBackupV3 = { metadata, data };
      if (legacyPlainEnabled) {
        const jsonStr = JSON.stringify(payload, null, 2);
        contentBase64 = Buffer.from(jsonStr, 'utf8').toString('base64');
        filename = `${safeName}_Backup_v3_${dateStr}.invbak`;
        mimeType = 'application/json';
      } else {
        const sealed = await sealInvBakV2({
          payload,
          sourceBusinessId: businessId,
          createdByUserId: userId,
          schemaVersion: Number(metadata.schemaVersion || 5),
          exportedAt: metadata.exportedAt,
          keyProvider: this.keyProvider,
        });
        contentBase64 = sealed.fileBytes.toString('base64');
        filename = `${safeName}_Backup_v2_${dateStr}.invbak`;
        mimeType = 'application/octet-stream';
        encrypted = true;
        formatVersion = 2;
        keyId = sealed.keyId;
      }
    } else {
      const payload: BusinessBackupV3 = { metadata, data };
      const jsonStr = JSON.stringify(payload, null, 2);
      contentBase64 = Buffer.from(jsonStr, 'utf8').toString('base64');
      filename = `${safeName}_Backup_${dateStr}.json`;
      mimeType = 'application/json';
    }

    const bakId = `bak_${crypto.randomUUID().slice(0, 12)}`;
    await this.adapter.insertHistory({
      id: bakId,
      businessId,
      userId,
      format,
      direction: 'export',
      schemaVersion: formatVersion ? `3.0-enc-v${formatVersion}` : '3.0',
      checksum,
      fileName: filename,
      fileSizeBytes: Buffer.byteLength(contentBase64, 'base64'),
      recordCounts: counts,
      status: 'completed',
      createdAt: new Date().toISOString(),
    });
    // Audit metadata only: NEVER log master keys, DEKs, or plaintext backup contents
    await this.adapter.logAudit(businessId, userId, `export_${format}_backup`, bakId, {
      filename,
      encrypted,
      ...(formatVersion ? { formatVersion } : {}),
      ...(keyId ? { keyId } : {}),
      checksum,
      counts,
    });

    return {
      id: bakId,
      filename,
      mimeType,
      format,
      encrypted,
      ...(formatVersion ? { formatVersion } : {}),
      ...(keyId ? { keyId } : {}),
      metadata,
      contentBase64,
    };
  }

  private async decodeIncomingBackup(
    businessId: string,
    input: { format?: BackupFormat; contentBase64?: string; backupJson?: any },
    callerUserId?: string
  ): Promise<{
    detectedFormat: BackupFormat;
    formatVersion?: number;
    keyId?: string;
    sourceBusinessId?: string;
    crossBusiness?: boolean;
    valid: boolean;
    checksumMatch: boolean;
    schemaCompatible: boolean;
    validationErrors: string[];
    warnings: string[];
    metadata: BackupMetadata;
    data: BusinessBackupV3['data'] | null;
  }> {
    const rawBuffer = input.contentBase64 ? Buffer.from(input.contentBase64, 'base64') : null;

    // 0. Handle v2 single-file encrypted .invbak container (AES-256-GCM + server-wrapped DEK)
    if (rawBuffer && isInvBakV2Bytes(new Uint8Array(rawBuffer))) {
      let headerPreview;
      try {
        headerPreview = unpackInvBakV2Container(new Uint8Array(rawBuffer)).header;
      } catch (err: any) {
        if (err instanceof BackupNewerVersionError) {
          throw new ParityError(err.message, 'BACKUP_NEWER_VERSION', 422);
        }
        throw new ParityError(
          err?.message || 'Backup integrity verification failed: file is damaged or invalid.',
          'CHECKSUM_MISMATCH',
          422
        );
      }

      const sourceBizId = headerPreview.sourceBusinessId;
      const isCrossBusiness = Boolean(sourceBizId && sourceBizId !== businessId);
      if (isCrossBusiness) {
        if (!callerUserId) {
          throw new ParityError(
            'Cross-business restore requires authenticated owner or admin verification on the source business.',
            'CROSS_BUSINESS_BACKUP_FORBIDDEN',
            403
          );
        }
        const sourceMem = await this.membershipResolver(callerUserId, sourceBizId);
        const isSourcePrivileged =
          sourceMem.found && (sourceMem.role === 'owner' || sourceMem.role === 'admin');
        if (!isSourcePrivileged) {
          throw new ParityError(
            'Cross-business restore denied: only an authorized owner or admin of the source business can decrypt this .invbak backup.',
            'CROSS_BUSINESS_BACKUP_FORBIDDEN',
            403
          );
        }
      }

      let opened;
      try {
        opened = await openInvBakV2({
          fileBytes: new Uint8Array(rawBuffer),
          keyProvider: this.keyProvider,
        });
      } catch (err: any) {
        if (err instanceof BackupCryptoConfigError) {
          throw new ParityError(err.message, err.code, err.statusCode);
        }
        throw new ParityError(
          err?.message || 'Failed to decrypt or authenticate .invbak v2 archive.',
          'CHECKSUM_MISMATCH',
          422
        );
      }

      const validationErrors: string[] = [];
      const warnings: string[] = [];
      if (isCrossBusiness) {
        warnings.push(
          `Cross-business backup detected (originated from business ${sourceBizId}). Confirm restoring records under your current business (${businessId}).`
        );
      }

      const payload = opened.payload;
      const data = payload?.data;
      const metadata: BackupMetadata = payload?.metadata || {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId,
        businessName: data?.profile?.name || 'Encrypted Backup',
        gstin: data?.profile?.gstin || '',
        exportedAt: opened.header.exportedAt,
        schemaVersion: opened.header.schemaVersion,
        environment: 'production',
        checksum: '',
        counts: this.computeCounts(data),
      };

      const numericSchema = Number(metadata.schemaVersion ?? opened.header.schemaVersion ?? 5);
      let schemaCompatible = true;
      if (!Number.isFinite(numericSchema) || numericSchema > 5) {
        schemaCompatible = false;
        validationErrors.push(
          `Unsupported future backup schemaVersion (${metadata.schemaVersion}). Please upgrade the app.`
        );
      }

      let checksumMatch = true;
      const actualDataChecksum = data ? this.sha256(JSON.stringify(data)) : '';
      if (!metadata.checksum || metadata.checksum !== actualDataChecksum) {
        checksumMatch = false;
        validationErrors.push('Backup payload checksum mismatch.');
      }

      return {
        detectedFormat: 'invbak',
        formatVersion: opened.formatVersion,
        keyId: opened.header.keyId,
        sourceBusinessId: sourceBizId,
        crossBusiness: isCrossBusiness,
        valid: validationErrors.length === 0 && checksumMatch && schemaCompatible,
        checksumMatch,
        schemaCompatible,
        validationErrors,
        warnings,
        metadata: {
          ...metadata,
          businessId,
        },
        data: data || null,
      };
    }

    // 1. Check for binary .vyb ZIP signature ONLY when format is NOT explicitly .invbak
    //    (random encrypted .invbak files can start with 0x50 0x4B "PK" bytes 1 in 65536 times).
    const looksLikeZip = Boolean(rawBuffer && rawBuffer.length >= 4 && rawBuffer[0] === 0x50 && rawBuffer[1] === 0x4b);

    if (input.format === 'vyb' || (input.format !== 'invbak' && input.format !== 'csv' && input.format !== 'json' && looksLikeZip)) {
      if (!rawBuffer) {
        throw new ParityError('Missing binary archive content for .vyb restore.', 'MISSING_BACKUP_FILE', 400);
      }
      try {
        const vybResult = await parseAndImportVybArchive(rawBuffer, businessId, this.hsnRepo);
        const checksum = this.sha256(JSON.stringify(vybResult.backupPayload.data));
        return {
          detectedFormat: 'vyb',
          valid: vybResult.success,
          checksumMatch: true,
          schemaCompatible: true,
          validationErrors: vybResult.errors || [],
          warnings: vybResult.warnings || [],
          metadata: { ...vybResult.backupPayload.metadata, checksum },
          data: vybResult.backupPayload.data,
        };
      } catch (err: any) {
        const msg = err instanceof VybSecurityError ? err.message : err?.message || 'Corrupted .vyb archive';
        return {
          detectedFormat: 'vyb',
          valid: false,
          checksumMatch: false,
          schemaCompatible: false,
          validationErrors: [msg],
          warnings: [],
          metadata: {
            version: '3.0',
            generator: 'BazaarGuru_Backup_Engine',
            businessId,
            businessName: 'Invalid .vyb Archive',
            gstin: '',
            exportedAt: new Date().toISOString(),
            schemaVersion: 5,
            environment: 'production',
            checksum: '',
            counts: {} as any,
          },
          data: null,
        };
      }
    }

    // 2. Parse .csv when specified or text looks like CSV rather than JSON
    if (
      input.format === 'csv' ||
      (rawBuffer && !rawBuffer.toString('utf8').trimStart().startsWith('{'))
    ) {
      const csvText = rawBuffer ? rawBuffer.toString('utf8') : '';
      const csvData = csvText ? parseCsvToBackupData(csvText) : null;
      if (csvData) {
        const checksum = this.sha256(JSON.stringify(csvData));
        return {
          detectedFormat: 'csv',
          valid: true,
          checksumMatch: true,
          schemaCompatible: true,
          validationErrors: [],
          warnings: [],
          metadata: {
            version: '3.0',
            generator: 'BazaarGuru_Backup_Engine',
            businessId,
            businessName: csvData.profile?.name || 'CSV Backup Restore',
            gstin: csvData.profile?.gstin || '',
            exportedAt: new Date().toISOString(),
            schemaVersion: 5,
            environment: 'production',
            checksum,
            counts: this.computeCounts(csvData),
          },
          data: csvData,
        };
      }
      if (input.format === 'csv') {
        throw new ParityError('CSV backup file has unrecognized headers or is empty.', 'INVALID_CSV_BACKUP', 400);
      }
    }

    // 3. Parse .invbak / .json
    let parsed: any = input.backupJson;
    if (!parsed && rawBuffer) {
      try {
        parsed = JSON.parse(rawBuffer.toString('utf8'));
      } catch {
        throw new ParityError(
          input.format === 'invbak'
            ? 'Encrypted .invbak files must be decrypted on your device before restoring.'
            : 'Backup file is not valid JSON or .invbak format.',
          'INVALID_BACKUP_FORMAT',
          400
        );
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new ParityError('Backup payload is missing or empty.', 'EMPTY_BACKUP', 400);
    }

    const validationErrors: string[] = [];
    const warnings: string[] = [];
    let data: BusinessBackupV3['data'];
    let metadata: BackupMetadata;
    let checksumMatch = true;
    let schemaCompatible = true;

    // Support legacy v2.0 plain JSON backups (checksum optional on v2.0 only)
    if (parsed.version === '2.0' && !parsed.metadata) {
      warnings.push('Legacy v2.0 backup detected. Normalized to v3.0 schema.');
      data = {
        profile: parsed.business || ({} as any),
        parties: parsed.parties || [],
        items: parsed.items || [],
        warehouses: [],
        invoices: parsed.invoices || [],
        expenses: parsed.expenses || [],
        accounts: parsed.accounts || [],
        journalEntries: parsed.journalEntries || [],
        paymentVouchers: parsed.paymentVouchers || [],
        accountingPeriods: [],
        bankAccounts: [],
        cashAccounts: [],
        fundTransfers: [],
        chequeRecords: [],
        bankStatements: [],
        bankStatementLines: [],
        bankReconciliations: [],
        stockMovements: [],
        inventoryLayers: [],
        productBatches: [],
        stockTransfers: [],
        stockAdjustments: [],
      };
      if (parsed.checksum) {
        const actual = this.sha256(JSON.stringify(data));
        if (actual !== parsed.checksum) {
          warnings.push('Legacy v2.0 checksum mismatch; verify records carefully.');
        }
      } else {
        warnings.push('No checksum present in legacy v2.0 backup (allowed for v2.0).');
      }
      metadata = {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId,
        businessName: data.profile?.name || 'Legacy Backup',
        gstin: data.profile?.gstin || '',
        exportedAt: parsed.timestamp || new Date().toISOString(),
        schemaVersion: 2,
        environment: 'offline_local',
        checksum: parsed.checksum || '',
        counts: this.computeCounts(data),
      };
    } else if (parsed.metadata && parsed.data) {
      metadata = parsed.metadata;
      data = parsed.data;
      const numericSchema = Number(metadata.schemaVersion ?? 5);
      if (!Number.isFinite(numericSchema) || numericSchema > 5) {
        schemaCompatible = false;
        validationErrors.push(
          `Unsupported future backup schemaVersion (${metadata.schemaVersion}). Please upgrade the app.`
        );
      }
      if (!metadata.checksum || typeof metadata.checksum !== 'string') {
        checksumMatch = false;
        validationErrors.push('Backup integrity check failed: missing required SHA-256 checksum in v3.0 metadata.');
      } else {
        const actual = this.sha256(JSON.stringify(data));
        if (actual !== metadata.checksum) {
          checksumMatch = false;
          validationErrors.push('Backup integrity check failed: SHA-256 checksum mismatch (file was altered or corrupted).');
        }
      }
      if (metadata.version !== '3.0') {
        warnings.push(`Older backup schema (${metadata.version}); defaults will be mapped safely.`);
      }
    } else if (Array.isArray(parsed.parties) || Array.isArray(parsed.invoices) || Array.isArray(parsed.items)) {
      data = {
        profile: parsed.profile || ({} as any),
        parties: parsed.parties || [],
        items: parsed.items || [],
        warehouses: parsed.warehouses || [],
        invoices: parsed.invoices || [],
        expenses: parsed.expenses || [],
        accounts: parsed.accounts || [],
        journalEntries: parsed.journalEntries || [],
        paymentVouchers: parsed.paymentVouchers || [],
        accountingPeriods: parsed.accountingPeriods || [],
        bankAccounts: parsed.bankAccounts || [],
        cashAccounts: parsed.cashAccounts || [],
        fundTransfers: parsed.fundTransfers || [],
        chequeRecords: parsed.chequeRecords || [],
        bankStatements: parsed.bankStatements || [],
        bankStatementLines: parsed.bankStatementLines || [],
        bankReconciliations: parsed.bankReconciliations || [],
        stockMovements: parsed.stockMovements || [],
        inventoryLayers: parsed.inventoryLayers || [],
        productBatches: parsed.productBatches || [],
        stockTransfers: parsed.stockTransfers || [],
        stockAdjustments: parsed.stockAdjustments || [],
      };
      metadata = {
        version: '3.0',
        generator: 'BazaarGuru_Backup_Engine',
        businessId,
        businessName: data.profile?.name || 'Imported Business',
        gstin: data.profile?.gstin || '',
        exportedAt: new Date().toISOString(),
        schemaVersion: 5,
        environment: 'production',
        checksum: this.sha256(JSON.stringify(data)),
        counts: this.computeCounts(data),
      };
    } else {
      throw new ParityError('Unrecognized backup schema. Expected Bazaar-Guru V3 .invbak, .json, or Vyapar .vyb.', 'UNKNOWN_SCHEMA', 400);
    }

    return {
      detectedFormat: input.format === 'json' ? 'json' : 'invbak',
      valid: validationErrors.length === 0,
      checksumMatch,
      schemaCompatible,
      validationErrors,
      warnings,
      metadata,
      data,
    };
  }

  public async previewRestore(
    businessId: string,
    input: { format?: BackupFormat; contentBase64?: string; backupJson?: any },
    callerUserId?: string
  ) {
    const decoded = await this.decodeIncomingBackup(businessId, input, callerUserId);
    const existing = await this.adapter.collectData(businessId);
    const existingCounts = this.computeCounts(existing);

    const conflicts: Record<string, number> = {};
    if (decoded.data) {
      const checkConflict = (key: keyof BusinessBackupV3['data'], existingArr: any[]) => {
        const incArr: any[] = (decoded.data as any)[key] || [];
        const idSet = new Set(existingArr.map((r) => r.id));
        conflicts[key as string] = incArr.filter((r) => idSet.has(r.id)).length;
      };
      checkConflict('parties', existing.parties);
      checkConflict('items', existing.items);
      checkConflict('invoices', existing.invoices);
      checkConflict('expenses', existing.expenses);
      checkConflict('warehouses', existing.warehouses);
      checkConflict('productBatches', existing.productBatches);
      checkConflict('bankAccounts', existing.bankAccounts);
      checkConflict('chequeRecords', existing.chequeRecords);
    }

    return {
      valid: decoded.valid,
      detectedFormat: decoded.detectedFormat,
      ...(decoded.formatVersion ? { formatVersion: decoded.formatVersion } : {}),
      ...(decoded.keyId ? { keyId: decoded.keyId } : {}),
      ...(decoded.sourceBusinessId ? { sourceBusinessId: decoded.sourceBusinessId } : {}),
      ...(decoded.crossBusiness !== undefined ? { crossBusiness: decoded.crossBusiness } : {}),
      checksumMatch: decoded.checksumMatch,
      schemaCompatible: decoded.schemaCompatible,
      validationErrors: decoded.validationErrors,
      warnings: decoded.warnings,
      metadata: decoded.metadata,
      existingCounts,
      incomingCounts: decoded.data ? this.computeCounts(decoded.data) : {},
      conflicts,
      totalConflicts: Object.values(conflicts).reduce((s, n) => s + n, 0),
    };
  }

  public async executeRestore(
    businessId: string,
    userId: string,
    input: {
      format?: BackupFormat;
      contentBase64?: string;
      backupJson?: any;
      mode: RestoreMode;
      confirmed: boolean;
      fileName?: string;
    }
  ) {
    if (input.confirmed !== true) {
      throw new ParityError('Explicit user confirmation is required before restoring backup data.', 'CONFIRMATION_REQUIRED', 400);
    }
    const mode: RestoreMode = ['skip_duplicates', 'overwrite_existing', 'replace_all'].includes(input.mode)
      ? input.mode
      : 'skip_duplicates';

    const decoded = await this.decodeIncomingBackup(businessId, input, userId);
    if (!decoded.valid || !decoded.checksumMatch || !decoded.data) {
      throw new ParityError(
        decoded.validationErrors[0] || 'Backup failed integrity/checksum verification.',
        'CHECKSUM_MISMATCH',
        422,
        { validationErrors: decoded.validationErrors }
      );
    }

    // 1. Pre-Restore Safety Snapshot
    const currentSnapshot = await this.adapter.collectData(businessId);
    const snapCounts = this.computeCounts(currentSnapshot);
    const snapChecksum = this.sha256(JSON.stringify(currentSnapshot));
    const snapId = `snap_${crypto.randomUUID().slice(0, 12)}`;
    await this.adapter.insertHistory({
      id: snapId,
      businessId,
      userId,
      format: 'invbak',
      direction: 'pre_restore_snapshot',
      schemaVersion: '3.0',
      checksum: snapChecksum,
      fileName: `pre_restore_${new Date().toISOString().slice(0, 10)}.invbak`,
      recordCounts: snapCounts,
      status: 'completed',
      createdAt: new Date().toISOString(),
    });

    // 2. Apply scoped restoration
    const { appliedCounts, skippedCounts } = await this.adapter.restoreData(businessId, decoded.data, mode);

    // 3. Log restore completion
    const restoreId = `rst_${crypto.randomUUID().slice(0, 12)}`;
    await this.adapter.insertHistory({
      id: restoreId,
      businessId,
      userId,
      format: decoded.detectedFormat,
      direction: 'import',
      schemaVersion: decoded.metadata.version,
      checksum: decoded.metadata.checksum,
      fileName: input.fileName || `restored.${decoded.detectedFormat}`,
      restoreMode: mode,
      recordCounts: appliedCounts,
      warnings: decoded.warnings,
      status: 'completed',
      createdAt: new Date().toISOString(),
    });
    await this.adapter.logAudit(businessId, userId, 'execute_backup_restore', restoreId, {
      format: decoded.detectedFormat,
      ...(decoded.formatVersion ? { formatVersion: decoded.formatVersion } : {}),
      ...(decoded.keyId ? { keyId: decoded.keyId } : {}),
      ...(decoded.crossBusiness ? { crossBusiness: true, sourceBusinessId: decoded.sourceBusinessId } : {}),
      mode,
      preRestoreSnapshotId: snapId,
      appliedCounts,
      skippedCounts,
    });

    return {
      success: true,
      restoreId,
      preRestoreSnapshotId: snapId,
      format: decoded.detectedFormat,
      ...(decoded.formatVersion ? { formatVersion: decoded.formatVersion } : {}),
      ...(decoded.keyId ? { keyId: decoded.keyId } : {}),
      mode,
      appliedCounts,
      skippedCounts,
      warnings: decoded.warnings,
    };
  }

  public async listHistory(businessId: string) {
    return this.adapter.listHistory(businessId);
  }
}
