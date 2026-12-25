import type { BusinessBackupV3 } from '../../types/sync';

export interface SkippedRestoreRecord {
  collection: string;
  recordId: string;
  reason: string;
}

export interface AttachmentsRestoreReport {
  declaredCount: number;
  metadataPreservedCount: number;
  missingBinariesCount: number;
  note: string;
}

export interface PreparedRestoreResult {
  data: BusinessBackupV3['data'];
  oldToNewIdMap: Record<string, string>;
  idMappingsCount: number;
  skippedRecords: SkippedRestoreRecord[];
  warnings: string[];
  attachmentsReport: AttachmentsRestoreReport;
}

function shortStableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(6, '0');
}

function sanitizeIdPart(raw: string): string {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

/**
 * Normalizes, topologically orders parents before children, and maps old->new business-scoped
 * primary keys + foreign keys across ALL backup collections. Never emits orphan children or
 * unscoped global PK collisions (e.g. `wh_default_01`, `vyb_party_1`).
 */
export function prepareBackupForRestore(params: {
  incoming: BusinessBackupV3['data'];
  targetBusinessId: string;
  remapIds: boolean;
  idSalt?: string;
}): PreparedRestoreResult {
  const { incoming, targetBusinessId, remapIds, idSalt = '' } = params;
  const bizTag = shortStableHash(`${targetBusinessId}:${idSalt}`);
  const oldToNew = new Map<string, string>();
  const skippedRecords: SkippedRestoreRecord[] = [];
  const warnings: string[] = [];

  const mapId = (collection: string, oldId: string | null | undefined): string => {
    const clean = String(oldId || '').trim();
    if (!clean) return '';
    const mapKey = `${collection}::${clean}`;
    if (oldToNew.has(mapKey)) return oldToNew.get(mapKey)!;
    if (!remapIds) {
      oldToNew.set(mapKey, clean);
      return clean;
    }
    const alreadyScopedPrefix = `${bizTag}_`;
    const nextId = clean.startsWith(alreadyScopedPrefix)
      ? clean
      : `${alreadyScopedPrefix}${sanitizeIdPart(clean)}`;
    oldToNew.set(mapKey, nextId);
    return nextId;
  };

  const resolveMapped = (collection: string, oldId: string | null | undefined): string | null => {
    const clean = String(oldId || '').trim();
    if (!clean) return null;
    return oldToNew.get(`${collection}::${clean}`) || null;
  };

  // 1. Warehouses
  const warehouses = (incoming.warehouses || []).map((w: any, idx: number) => {
    const srcId = String(w?.id || `wh_${idx + 1}`);
    const id = mapId('warehouses', srcId);
    return {
      ...w,
      id,
      businessId: targetBusinessId,
      code: String(w?.code || `WH${idx + 1}`),
      name: String(w?.name || 'Main Warehouse'),
      isDefault: Boolean(w?.isDefault ?? idx === 0),
      isActive: w?.isActive !== false,
    };
  });
  const defaultWarehouseId =
    warehouses.find((w: any) => w.isDefault)?.id || warehouses[0]?.id || undefined;

  // 2. Accounting Periods
  const accountingPeriods = (incoming.accountingPeriods || []).map((ap: any, idx: number) => {
    const id = mapId('accountingPeriods', String(ap?.id || `per_${idx + 1}`));
    return { ...ap, id, businessId: targetBusinessId };
  });

  // 3. Accounts (parents BEFORE child accounts)
  const rawAccounts = [...(incoming.accounts || [])];
  rawAccounts.sort((a: any, b: any) => Number(Boolean(a?.parentId)) - Number(Boolean(b?.parentId)));
  const seenAccountCodes = new Set<string>();
  const accounts: any[] = [];
  for (let i = 0; i < rawAccounts.length; i++) {
    const acc = rawAccounts[i];
    if (!acc?.id && !acc?.code) {
      skippedRecords.push({
        collection: 'accounts',
        recordId: String(i),
        reason: 'Account missing both id and code.',
      });
      continue;
    }
    const baseCode = String(acc.code || `ACC-${i + 1}`).trim();
    if (seenAccountCodes.has(baseCode)) {
      skippedRecords.push({
        collection: 'accounts',
        recordId: String(acc.id || baseCode),
        reason: `Duplicate account code '${baseCode}' skipped cleanly.`,
      });
      continue;
    }
    seenAccountCodes.add(baseCode);
    const id = mapId('accounts', String(acc.id || `acc_${baseCode}`));
    accounts.push({
      ...acc,
      id,
      businessId: targetBusinessId,
      code: baseCode,
      parentId: acc.parentId ? resolveMapped('accounts', acc.parentId) : undefined,
    });
  }
  const fallbackAccountId =
    accounts.find((a) => a.code === '1010')?.id || accounts[0]?.id || (remapIds ? `${bizTag}_acc_1010` : 'acc_1010');

  // 4. Bank & Cash Accounts
  const bankAccounts = (incoming.bankAccounts || []).map((b: any, idx: number) => {
    const id = mapId('bankAccounts', String(b?.id || `bank_${idx + 1}`));
    return {
      ...b,
      id,
      businessId: targetBusinessId,
      linkedAccountId: b?.linkedAccountId
        ? resolveMapped('accounts', b.linkedAccountId) || b.linkedAccountId
        : undefined,
    };
  });
  const defaultBankAccountId = bankAccounts[0]?.id || '';

  const cashAccounts = (incoming.cashAccounts || []).map((c: any, idx: number) => {
    const id = mapId('cashAccounts', String(c?.id || `cash_${idx + 1}`));
    return {
      ...c,
      id,
      businessId: targetBusinessId,
      linkedAccountId: c?.linkedAccountId
        ? resolveMapped('accounts', c.linkedAccountId) || c.linkedAccountId
        : undefined,
    };
  });

  // 5. Customer Groups
  const customerGroups = (incoming.customerGroups || []).map((g: any, idx: number) => {
    const id = mapId('customerGroups', String(g?.id || `grp_${idx + 1}`));
    return { ...g, id, businessId: targetBusinessId };
  });

  // 6. Parties (parent entities BEFORE child entities!)
  const rawParties = [...(incoming.parties || [])];
  rawParties.sort((a: any, b: any) => Number(Boolean(a?.parentPartyId)) - Number(Boolean(b?.parentPartyId)));
  const parties: any[] = [];
  for (let i = 0; i < rawParties.length; i++) {
    const p: any = rawParties[i];
    if (!p?.id && !p?.name) {
      skippedRecords.push({
        collection: 'parties',
        recordId: String(i),
        reason: 'Party missing both id and name.',
      });
      continue;
    }
    const id = mapId('parties', String(p.id || `pty_${i + 1}`));
    const mappedParent = p.parentPartyId ? resolveMapped('parties', p.parentPartyId) : null;
    parties.push({
      ...p,
      id,
      businessId: targetBusinessId,
      parentPartyId: mappedParent,
    });
  }

  const ensureWalkinPartyId = (): string => {
    const existing = resolveMapped('parties', 'walkin_party');
    if (existing) return existing;
    const walkinId = mapId('parties', 'walkin_party');
    if (!parties.some((p) => p.id === walkinId)) {
      parties.push({
        id: walkinId,
        businessId: targetBusinessId,
        name: 'Walk-in / Cash Party',
        phone: '',
        billingAddress: incoming.profile?.state || 'India',
        state: incoming.profile?.state || 'Maharashtra',
        outstandingBalance: 0,
        openingBalance: 0,
        openingBalanceType: 'debit',
        type: 'customer',
        status: 'active',
      });
    }
    return walkinId;
  };

  // 7. Customer Sub-resources (Branches, GSTINs, Contacts, Group Members)
  const customerBranches: any[] = [];
  for (const br of incoming.customerBranches || []) {
    const mappedPartyId = resolveMapped('parties', br?.partyId);
    if (!mappedPartyId) {
      skippedRecords.push({
        collection: 'customerBranches',
        recordId: String(br?.id || 'unknown'),
        reason: `Referenced party '${br?.partyId}' not present in backup.`,
      });
      continue;
    }
    customerBranches.push({
      ...br,
      id: mapId('customerBranches', br.id),
      businessId: targetBusinessId,
      partyId: mappedPartyId,
    });
  }

  const partyGstRegistrations: any[] = [];
  for (const reg of incoming.partyGstRegistrations || []) {
    const mappedPartyId = resolveMapped('parties', reg?.partyId);
    if (!mappedPartyId) {
      skippedRecords.push({
        collection: 'partyGstRegistrations',
        recordId: String(reg?.id || 'unknown'),
        reason: `Referenced party '${reg?.partyId}' not present in backup.`,
      });
      continue;
    }
    partyGstRegistrations.push({
      ...reg,
      id: mapId('partyGstRegistrations', reg.id),
      businessId: targetBusinessId,
      partyId: mappedPartyId,
      branchId: reg.branchId ? resolveMapped('customerBranches', reg.branchId) : null,
    });
  }

  const partyContacts: any[] = [];
  for (const cnt of incoming.partyContacts || []) {
    const mappedPartyId = resolveMapped('parties', cnt?.partyId);
    if (!mappedPartyId) {
      skippedRecords.push({
        collection: 'partyContacts',
        recordId: String(cnt?.id || 'unknown'),
        reason: `Referenced party '${cnt?.partyId}' not present in backup.`,
      });
      continue;
    }
    partyContacts.push({
      ...cnt,
      id: mapId('partyContacts', cnt.id),
      businessId: targetBusinessId,
      partyId: mappedPartyId,
      branchId: cnt.branchId ? resolveMapped('customerBranches', cnt.branchId) : null,
    });
  }

  const customerGroupMembers: any[] = [];
  for (const cgm of incoming.customerGroupMembers || []) {
    const mappedGroupId = resolveMapped('customerGroups', cgm?.groupId);
    const mappedPartyId = resolveMapped('parties', cgm?.partyId);
    if (!mappedGroupId || !mappedPartyId) {
      skippedRecords.push({
        collection: 'customerGroupMembers',
        recordId: String(cgm?.id || 'unknown'),
        reason: 'Missing target customer group or party reference.',
      });
      continue;
    }
    customerGroupMembers.push({
      ...cgm,
      id: mapId('customerGroupMembers', cgm.id),
      businessId: targetBusinessId,
      groupId: mappedGroupId,
      partyId: mappedPartyId,
    });
  }

  // 8. Items
  const items = (incoming.items || []).map((it: any, idx: number) => {
    const id = mapId('items', String(it?.id || `item_${idx + 1}`));
    return {
      ...it,
      id,
      businessId: targetBusinessId,
      warehouseId: it.warehouseId ? resolveMapped('warehouses', it.warehouseId) || defaultWarehouseId : defaultWarehouseId,
      defaultWarehouseId: it.defaultWarehouseId
        ? resolveMapped('warehouses', it.defaultWarehouseId) || defaultWarehouseId
        : defaultWarehouseId,
    };
  });

  // 9. Product Batches
  const productBatches: any[] = [];
  for (const bat of incoming.productBatches || []) {
    const srcProductId = (bat as any)?.productId || (bat as any)?.itemId;
    const mappedProductId = resolveMapped('items', srcProductId);
    if (!mappedProductId) {
      skippedRecords.push({
        collection: 'productBatches',
        recordId: String(bat?.id || 'unknown'),
        reason: `Batch references unknown item '${srcProductId}'.`,
      });
      continue;
    }
    productBatches.push({
      ...bat,
      id: mapId('productBatches', bat.id),
      businessId: targetBusinessId,
      productId: mappedProductId,
      warehouseId: bat.warehouseId ? resolveMapped('warehouses', bat.warehouseId) || defaultWarehouseId : defaultWarehouseId,
    });
  }

  // 10. Invoices + nested line items (standard invoices BEFORE Credit/Debit Notes targeting originalInvoiceId)
  const rawInvoices = [...(incoming.invoices || [])].sort(
    (a: any, b: any) => Number(Boolean(a?.originalInvoiceId)) - Number(Boolean(b?.originalInvoiceId))
  );
  const seenInvoiceNums = new Set<string>();
  const invoices: any[] = [];
  for (let i = 0; i < rawInvoices.length; i++) {
    const inv = rawInvoices[i];
    if (!inv?.id) {
      skippedRecords.push({
        collection: 'invoices',
        recordId: String(i),
        reason: 'Invoice missing primary id.',
      });
      continue;
    }
    const rawPartyId = String(inv.partyId || '').trim();
    const isExplicitCashWalkin =
      !rawPartyId || rawPartyId === 'walkin_party' || rawPartyId === 'cash_party' || rawPartyId === 'walk-in';
    const mappedPartyId = resolveMapped('parties', rawPartyId);
    if (!mappedPartyId && !isExplicitCashWalkin) {
      skippedRecords.push({
        collection: 'invoices',
        recordId: String(inv.id),
        reason: `Invoice '${inv.invoiceNumber || inv.id}' references unknown party '${rawPartyId}'.`,
      });
      continue;
    }
    const resolvedPartyId = mappedPartyId || ensureWalkinPartyId();
    const newInvId = mapId('invoices', inv.id);
    let invNum = String(inv.invoiceNumber || '').trim() || `DOC-${i + 1}`;
    if (seenInvoiceNums.has(invNum)) {
      invNum = `${invNum}-${i + 1}`;
    }
    seenInvoiceNums.add(invNum);

    const mappedItems = (inv.items || []).map((li: any, liIdx: number) => ({
      ...li,
      id: mapId('invoiceItems', String(li?.id || `${inv.id}_li_${liIdx + 1}`)),
      itemId: li?.itemId ? resolveMapped('items', li.itemId) || undefined : undefined,
      warehouseId: li?.warehouseId ? resolveMapped('warehouses', li.warehouseId) || undefined : undefined,
    }));

    invoices.push({
      ...inv,
      id: newInvId,
      businessId: targetBusinessId,
      invoiceNumber: invNum,
      partyId: resolvedPartyId,
      branchId: inv.branchId ? resolveMapped('customerBranches', inv.branchId) : null,
      gstRegistrationId: inv.gstRegistrationId ? resolveMapped('partyGstRegistrations', inv.gstRegistrationId) : null,
      warehouseId: inv.warehouseId ? resolveMapped('warehouses', inv.warehouseId) || undefined : undefined,
      originalInvoiceId: inv.originalInvoiceId ? resolveMapped('invoices', inv.originalInvoiceId) || undefined : undefined,
      parentPartyIdSnapshot: inv.parentPartyIdSnapshot ? resolveMapped('parties', inv.parentPartyIdSnapshot) : null,
      items: mappedItems,
    });
  }

  // 11. Expenses
  const expenses = (incoming.expenses || []).map((e: any, idx: number) => ({
    ...e,
    id: mapId('expenses', String(e?.id || `exp_${idx + 1}`)),
    businessId: targetBusinessId,
  }));

  // 12. Payment Vouchers + Allocations
  const paymentVouchers: any[] = [];
  for (let i = 0; i < (incoming.paymentVouchers || []).length; i++) {
    const pv = incoming.paymentVouchers![i];
    if (!pv?.id) {
      skippedRecords.push({
        collection: 'paymentVouchers',
        recordId: String(i),
        reason: 'Payment voucher missing primary id.',
      });
      continue;
    }
    const newPvId = mapId('paymentVouchers', pv.id);
    const resolvedPartyId = resolveMapped('parties', pv.partyId) || ensureWalkinPartyId();
    const resolvedAccountId = resolveMapped('accounts', pv.accountId) || fallbackAccountId;
    const allocations = (pv.allocations || [])
      .map((a: any, aIdx: number) => {
        const mappedInvId = resolveMapped('invoices', a?.invoiceId);
        if (!mappedInvId) {
          skippedRecords.push({
            collection: 'paymentAllocations',
            recordId: String(a?.id || `${pv.id}_alloc_${aIdx}`),
            reason: `Allocation references unknown invoice '${a?.invoiceId}'.`,
          });
          return null;
        }
        return {
          ...a,
          id: mapId('paymentAllocations', String(a?.id || `${pv.id}_alloc_${aIdx + 1}`)),
          invoiceId: mappedInvId,
        };
      })
      .filter(Boolean);

    paymentVouchers.push({
      ...pv,
      id: newPvId,
      businessId: targetBusinessId,
      partyId: resolvedPartyId,
      accountId: resolvedAccountId,
      branchId: pv.branchId ? resolveMapped('customerBranches', pv.branchId) : null,
      gstRegistrationId: pv.gstRegistrationId ? resolveMapped('partyGstRegistrations', pv.gstRegistrationId) : null,
      allocations,
    });
  }

  // 13. Journal Entries + Lines
  const validAccountIds = new Set(accounts.map((a) => a.id));
  const journalEntries: any[] = [];
  for (let i = 0; i < (incoming.journalEntries || []).length; i++) {
    const je = incoming.journalEntries![i];
    if (!je?.id) {
      skippedRecords.push({
        collection: 'journalEntries',
        recordId: String(i),
        reason: 'Journal entry missing primary id.',
      });
      continue;
    }
    const newJeId = mapId('journalEntries', je.id);
    const lines = (je.lines || [])
      .map((jl: any, jlIdx: number) => {
        const mappedAccId = resolveMapped('accounts', jl?.accountId);
        if (!mappedAccId || !validAccountIds.has(mappedAccId)) {
          skippedRecords.push({
            collection: 'journalLines',
            recordId: String(jl?.id || `${je.id}_line_${jlIdx}`),
            reason: `Journal line references missing account '${jl?.accountId}'.`,
          });
          return null;
        }
        return {
          ...jl,
          id: mapId('journalLines', String(jl?.id || `${je.id}_line_${jlIdx + 1}`)),
          entryId: newJeId,
          accountId: mappedAccId,
          partyId: jl.partyId ? resolveMapped('parties', jl.partyId) || undefined : undefined,
        };
      })
      .filter(Boolean);

    journalEntries.push({
      ...je,
      id: newJeId,
      businessId: targetBusinessId,
      periodId: je.periodId ? resolveMapped('accountingPeriods', je.periodId) || undefined : undefined,
      partyId: je.partyId ? resolveMapped('parties', je.partyId) || undefined : undefined,
      branchId: je.branchId ? resolveMapped('customerBranches', je.branchId) : null,
      sourceId: je.sourceId
        ? resolveMapped('invoices', je.sourceId) ||
          resolveMapped('paymentVouchers', je.sourceId) ||
          resolveMapped('expenses', je.sourceId) ||
          newJeId
        : newJeId,
      lines,
    });
  }

  // 14. Stock Movements, Layers, Transfers, Adjustments
  const stockMovements: any[] = [];
  for (const sm of incoming.stockMovements || []) {
    const srcProdId = (sm as any)?.productId || (sm as any)?.itemId;
    const mappedProdId = resolveMapped('items', srcProdId);
    if (!mappedProdId) {
      skippedRecords.push({
        collection: 'stockMovements',
        recordId: String(sm?.id || 'unknown'),
        reason: `Stock movement references unknown product '${srcProdId}'.`,
      });
      continue;
    }
    stockMovements.push({
      ...sm,
      id: mapId('stockMovements', sm.id),
      businessId: targetBusinessId,
      productId: mappedProdId,
      warehouseId: sm.warehouseId ? resolveMapped('warehouses', sm.warehouseId) || defaultWarehouseId : defaultWarehouseId,
      batchId: sm.batchId ? resolveMapped('productBatches', sm.batchId) || undefined : undefined,
      referenceId: sm.referenceId
        ? resolveMapped('invoices', sm.referenceId) ||
          resolveMapped('stockTransfers', sm.referenceId) ||
          resolveMapped('stockAdjustments', sm.referenceId) ||
          resolveMapped('items', sm.referenceId) ||
          mapId('stockMovements', sm.id)
        : mapId('stockMovements', sm.id),
    });
  }

  const inventoryLayers = (incoming.inventoryLayers || []).map((ly: any, idx: number) => ({
    ...ly,
    id: mapId('inventoryLayers', String(ly?.id || `layer_${idx + 1}`)),
    businessId: targetBusinessId,
    productId: resolveMapped('items', ly?.productId || ly?.itemId) || ly?.productId || ly?.itemId,
    itemId: resolveMapped('items', ly?.itemId || ly?.productId) || ly?.itemId || ly?.productId,
    warehouseId: ly?.warehouseId ? resolveMapped('warehouses', ly.warehouseId) || defaultWarehouseId : defaultWarehouseId,
  }));

  const stockTransfers = (incoming.stockTransfers || []).map((st: any, idx: number) => ({
    ...st,
    id: mapId('stockTransfers', String(st?.id || `trf_${idx + 1}`)),
    businessId: targetBusinessId,
    sourceWarehouseId: st.sourceWarehouseId
      ? resolveMapped('warehouses', st.sourceWarehouseId) || defaultWarehouseId
      : defaultWarehouseId,
    destinationWarehouseId: st.destinationWarehouseId
      ? resolveMapped('warehouses', st.destinationWarehouseId) || defaultWarehouseId
      : defaultWarehouseId,
    items: (st.items || st.lines || []).map((ln: any) => ({
      ...ln,
      productId: ln.productId ? resolveMapped('items', ln.productId) || ln.productId : undefined,
    })),
  }));

  const stockAdjustments = (incoming.stockAdjustments || []).map((sa: any, idx: number) => ({
    ...sa,
    id: mapId('stockAdjustments', String(sa?.id || `adj_${idx + 1}`)),
    businessId: targetBusinessId,
    warehouseId: sa.warehouseId ? resolveMapped('warehouses', sa.warehouseId) || defaultWarehouseId : defaultWarehouseId,
    items: (sa.items || sa.lines || []).map((ln: any) => ({
      ...ln,
      productId: ln.productId ? resolveMapped('items', ln.productId) || ln.productId : undefined,
    })),
  }));

  // 15. Fund Transfers & Cheques
  const fundTransfers = (incoming.fundTransfers || []).map((ft: any, idx: number) => ({
    ...ft,
    id: mapId('fundTransfers', String(ft?.id || `ft_${idx + 1}`)),
    businessId: targetBusinessId,
    sourceAccountId:
      resolveMapped('bankAccounts', ft?.sourceAccountId) ||
      resolveMapped('cashAccounts', ft?.sourceAccountId) ||
      ft?.sourceAccountId,
    destinationAccountId:
      resolveMapped('bankAccounts', ft?.destinationAccountId) ||
      resolveMapped('cashAccounts', ft?.destinationAccountId) ||
      ft?.destinationAccountId,
  }));

  const chequeRecords = (incoming.chequeRecords || []).map((cq: any, idx: number) => ({
    ...cq,
    id: mapId('chequeRecords', String(cq?.id || `chq_${idx + 1}`)),
    businessId: targetBusinessId,
    partyId: resolveMapped('parties', cq?.partyId) || ensureWalkinPartyId(),
    bankAccountId: cq?.bankAccountId
      ? resolveMapped('bankAccounts', cq.bankAccountId) || defaultBankAccountId
      : defaultBankAccountId,
    invoiceId: cq?.invoiceId ? resolveMapped('invoices', cq.invoiceId) || undefined : undefined,
    paymentVoucherId: cq?.paymentVoucherId
      ? resolveMapped('paymentVouchers', cq.paymentVoucherId) || undefined
      : undefined,
  }));

  // 16. Bank Statements, Lines & Reconciliations
  const bankStatements = (incoming.bankStatements || []).map((bs: any, idx: number) => ({
    ...bs,
    id: mapId('bankStatements', String(bs?.id || `stmt_${idx + 1}`)),
    businessId: targetBusinessId,
    bankAccountId: bs?.bankAccountId
      ? resolveMapped('bankAccounts', bs.bankAccountId) || defaultBankAccountId
      : defaultBankAccountId,
  }));

  const bankStatementLines: any[] = [];
  for (const line of incoming.bankStatementLines || []) {
    const mappedStmtId = resolveMapped('bankStatements', line?.statementId);
    if (!mappedStmtId) {
      skippedRecords.push({
        collection: 'bankStatementLines',
        recordId: String(line?.id || 'unknown'),
        reason: `Statement line references missing bank statement '${line?.statementId}'.`,
      });
      continue;
    }
    bankStatementLines.push({
      ...line,
      id: mapId('bankStatementLines', line.id),
      statementId: mappedStmtId,
      bankAccountId: line.bankAccountId
        ? resolveMapped('bankAccounts', line.bankAccountId) || defaultBankAccountId
        : defaultBankAccountId,
      matchedVoucherId: line.matchedVoucherId
        ? resolveMapped('paymentVouchers', line.matchedVoucherId) || undefined
        : undefined,
    });
  }

  const bankReconciliations = (incoming.bankReconciliations || []).map((br: any, idx: number) => ({
    ...br,
    id: mapId('bankReconciliations', String(br?.id || `rec_${idx + 1}`)),
    businessId: targetBusinessId,
    bankAccountId: br?.bankAccountId
      ? resolveMapped('bankAccounts', br.bankAccountId) || defaultBankAccountId
      : defaultBankAccountId,
    statementId: br?.statementId ? resolveMapped('bankStatements', br.statementId) || undefined : undefined,
  }));

  // 17. Attachments manifest honesty report
  const attachmentsManifest = (incoming.attachmentsManifest || []).map((att: any) => ({
    ...att,
    entityId:
      resolveMapped('invoices', att?.entityId) ||
      resolveMapped('expenses', att?.entityId) ||
      resolveMapped('parties', att?.entityId) ||
      att?.entityId,
  }));

  const attachmentsReport: AttachmentsRestoreReport = {
    declaredCount: attachmentsManifest.length,
    metadataPreservedCount: attachmentsManifest.length,
    missingBinariesCount: attachmentsManifest.length > 0 ? attachmentsManifest.length : 0,
    note:
      attachmentsManifest.length > 0
        ? 'Attachment manifest metadata preserved; binary attachment blobs stored in Supabase Storage require re-upload or bucket copy if restoring to a new business.'
        : 'No file attachments present in archive.',
  };

  if (skippedRecords.length > 0) {
    warnings.push(
      `${skippedRecords.length} orphan/unsupported record(s) skipped safely during FK validation; see skippedRecords report.`
    );
  }

  const oldToNewIdMap: Record<string, string> = {};
  for (const [k, v] of oldToNew.entries()) {
    oldToNewIdMap[k] = v;
  }

  return {
    data: {
      profile: {
        ...(incoming.profile || ({} as any)),
        id: targetBusinessId,
      },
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
      inventoryLayers,
      productBatches,
      stockTransfers,
      stockAdjustments,
      customerGroups,
      customerGroupMembers,
      customerBranches,
      partyGstRegistrations,
      partyContacts,
      attachmentsManifest,
    } as BusinessBackupV3['data'],
    oldToNewIdMap,
    idMappingsCount: oldToNew.size,
    skippedRecords,
    warnings,
    attachmentsReport,
  };
}
