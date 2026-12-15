import type { BusinessBackupV3 } from '../../types/sync';

function csvEscapeCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function parseCsvRows(rawCsv: string): string[][] {
  const text = rawCsv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

export function serializeBackupToCsv(data: BusinessBackupV3['data']): string {
  const header = ['record_type', 'id', 'label', 'date', 'amount_or_balance', 'code_or_gstin', 'status', 'payload_json'];
  const lines: string[] = [header.join(',')];
  const pushRow = (
    recordType: string,
    id: string,
    label: string,
    date: string,
    amount: unknown,
    code: string,
    status: string,
    payload: unknown
  ) => {
    lines.push(
      [recordType, id, label, date, amount, code, status, JSON.stringify(payload)]
        .map(csvEscapeCell)
        .join(',')
    );
  };

  if (data.profile) {
    pushRow('profile', 'profile', data.profile.name || '', '', '', data.profile.gstin || '', 'active', data.profile);
  }
  const collections: Array<{ key: keyof BusinessBackupV3['data']; type: string }> = [
    { key: 'parties', type: 'party' },
    { key: 'items', type: 'item' },
    { key: 'warehouses', type: 'warehouse' },
    { key: 'invoices', type: 'invoice' },
    { key: 'expenses', type: 'expense' },
    { key: 'accounts', type: 'account' },
    { key: 'journalEntries', type: 'journal_entry' },
    { key: 'paymentVouchers', type: 'payment_voucher' },
    { key: 'accountingPeriods', type: 'accounting_period' },
    { key: 'bankAccounts', type: 'bank_account' },
    { key: 'cashAccounts', type: 'cash_account' },
    { key: 'fundTransfers', type: 'fund_transfer' },
    { key: 'chequeRecords', type: 'cheque_record' },
    { key: 'productBatches', type: 'product_batch' },
    { key: 'stockTransfers', type: 'stock_transfer' },
    { key: 'stockAdjustments', type: 'stock_adjustment' },
    { key: 'stockMovements', type: 'stock_movement' },
  ];

  for (const col of collections) {
    const arr = (data[col.key] as any[]) || [];
    for (const r of arr) {
      pushRow(
        col.type,
        String(r.id || ''),
        String(
          r.name ||
            r.invoiceNumber ||
            r.voucherNumber ||
            r.entryNumber ||
            r.transferNumber ||
            r.chequeNumber ||
            r.bankName ||
            r.description ||
            ''
        ),
        String(r.date || r.chequeDate || r.startDate || ''),
        r.grandTotal ?? r.outstandingBalance ?? r.amount ?? r.currentBalance ?? r.openingBalance ?? r.stockQty ?? '',
        String(r.gstin || r.hsnCode || r.sacCode || r.code || ''),
        String(r.status || r.paymentStatus || r.type || ''),
        r
      );
    }
  }

  return `\uFEFF${lines.join('\r\n')}`;
}

export function parseCsvToBackupData(rawCsv: string): BusinessBackupV3['data'] | null {
  const rows = parseCsvRows(rawCsv);
  if (rows.length < 2) return null;
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const recTypeIdx = headers.indexOf('record_type');
  const payloadIdx = headers.indexOf('payload_json');

  const data: BusinessBackupV3['data'] = {
    profile: {} as any,
    parties: [],
    items: [],
    warehouses: [],
    invoices: [],
    expenses: [],
    accounts: [],
    journalEntries: [],
    paymentVouchers: [],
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

  if (recTypeIdx >= 0 && payloadIdx >= 0) {
    const typeToKey: Record<string, keyof BusinessBackupV3['data']> = {
      party: 'parties',
      item: 'items',
      warehouse: 'warehouses',
      invoice: 'invoices',
      expense: 'expenses',
      account: 'accounts',
      journal_entry: 'journalEntries',
      payment_voucher: 'paymentVouchers',
      accounting_period: 'accountingPeriods',
      bank_account: 'bankAccounts',
      cash_account: 'cashAccounts',
      fund_transfer: 'fundTransfers',
      cheque_record: 'chequeRecords',
      product_batch: 'productBatches',
      stock_transfer: 'stockTransfers',
      stock_adjustment: 'stockAdjustments',
      stock_movement: 'stockMovements',
    };

    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const recType = String(cells[recTypeIdx] || '').trim().toLowerCase();
      const rawJson = String(cells[payloadIdx] || '').trim();
      if (!recType || !rawJson) continue;
      try {
        const parsed = JSON.parse(rawJson);
        if (recType === 'profile') {
          data.profile = parsed;
        } else if (typeToKey[recType]) {
          (data[typeToKey[recType]] as any[]).push(parsed);
        }
      } catch {
        // skip unparseable payload row safely
      }
    }
    return data;
  }

  if (headers.includes('name')) {
    const objRows = rows.slice(1).map((cells) => {
      const rec: Record<string, string> = {};
      headers.forEach((h, idx) => {
        rec[h] = String(cells[idx] ?? '').trim();
      });
      return rec;
    });
    const isItems =
      headers.includes('hsn_code') ||
      headers.includes('hsncode') ||
      headers.includes('saccode') ||
      headers.includes('unitprice');
    if (isItems) {
      data.items = objRows.map((o, i) => ({
        id: o.id || `csv_itm_${Date.now()}_${i}`,
        name: o.name,
        itemType: (o.itemtype === 'service' || Boolean(o.saccode) ? 'service' : 'goods') as any,
        hsnCode: o.hsncode || o.hsn_code || '',
        sacCode: o.saccode || o.sac_code || undefined,
        unit: o.unit || 'PCS',
        unitPrice: Number(o.unitprice || o.unit_price || o.rate || 0),
        purchasePrice: Number(o.purchaseprice || o.purchase_price || 0),
        costPrice: Number(o.costprice || o.cost_price || o.purchaseprice || 0),
        mrp: Number(o.mrp || 0),
        gstRate: Number(o.gstrate || o.gst_rate || 18),
        stockQty: Number(o.stockqty || o.stock_qty || 0),
        description: o.description || '',
      })) as any;
    } else {
      data.parties = objRows.map((o, i) => ({
        id: o.id || `csv_pty_${Date.now()}_${i}`,
        name: o.name,
        phone: o.phone || '',
        email: o.email || undefined,
        gstin: o.gstin ? o.gstin.toUpperCase() : undefined,
        billingAddress: o.billingaddress || o.billing_address || o.address || '',
        state: o.state || 'Maharashtra',
        type: o.type === 'supplier' ? 'supplier' : 'customer',
        openingBalance: Number(o.openingbalance || o.opening_balance || 0),
        openingBalanceType: o.type === 'supplier' ? 'credit' : 'debit',
        outstandingBalance: Number(o.outstandingbalance || o.openingbalance || 0),
      })) as any;
    }
    return data;
  }

  return null;
}
