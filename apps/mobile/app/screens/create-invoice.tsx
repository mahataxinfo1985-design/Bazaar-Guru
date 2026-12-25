import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Save, ScanBarcode, Trash2, X } from 'lucide-react-native';
import {
  calculateGstDocument,
  calculationResultFromStoredInvoice,
  computeGodownStockQty,
  formatINRCurrency,
  INVOICE_MODE_OPTIONS,
  resolveEffectiveWarehouse,
  round2,
  safeAdd,
  safeSub,
  shouldRecalculateDocument,
} from '@business-rules';
import { getDocumentPermissionScope } from '@permissions';
import { generateIdempotencyKey } from '@api-client';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { BG_COLORS } from '../../theme/tokens';
import {
  BgCard,
  BgInput,
  OutlineButton,
  PrimaryButton,
  SectionHeader,
} from '../../components/ui';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { ModalSheet } from '../../components/ModalSheet';
import { SearchableSelectField } from '../../components/SearchableSelectModal';
import {
  LocalInvoiceDraft,
  loadUnconfirmedDrafts,
  removeUnconfirmedDraft,
  saveUnconfirmedDraft,
} from '../../storage/draftStorage';
import type { InvoiceMode, InvoiceType, LineEntryMode } from '@shared-types';

type DraftLine = LocalInvoiceDraft['items'][number];

export default function CreateInvoiceScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const allowLeaveRef = useRef(false);
  const params = useLocalSearchParams<{
    type?: string;
    draftId?: string;
    scannedItemId?: string;
    editInvoiceId?: string;
    duplicateInvoiceId?: string;
    returnFromInvoiceId?: string;
    partyId?: string;
    branchId?: string;
  }>();

  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [docType, setDocType] = useState<InvoiceType>(
    (params.type as InvoiceType) || 'Tax Invoice'
  );
  const [invoiceMode, setInvoiceMode] = useState<InvoiceMode>('non_inventory');
  const [warehouseId, setWarehouseId] = useState('');
  const [partyId, setPartyId] = useState(params.partyId || '');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentMode, setPaymentMode] = useState<'Cash' | 'Bank Transfer' | 'UPI' | 'Cheque' | 'Credit'>('Credit');
  const [amountReceived, setAmountReceived] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [poNumber, setPoNumber] = useState('');
  const [terms, setTerms] = useState('');
  const [placeOfSupplyState, setPlaceOfSupplyState] = useState('');
  const [invoiceDiscount, setInvoiceDiscount] = useState('');
  const [branchId, setBranchId] = useState(params.branchId || '');
  const [partyBranches, setPartyBranches] = useState<any[]>([]);
  const [exportType, setExportType] = useState<'without_payment' | 'with_payment'>('without_payment');
  const [lutNumber, setLutNumber] = useState('');
  const [shippingBillNo, setShippingBillNo] = useState('');
  const [portCode, setPortCode] = useState('');
  const [destinationCountry, setDestinationCountry] = useState('');
  const [isReverseCharge, setIsReverseCharge] = useState(false);
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<
    Array<DraftLine & { entryMode?: LineEntryMode; enteredLineTotal?: number; batchNumber?: string; discount?: number; cessRate?: number }>
  >([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Quick-add product/service modal right inside invoice creation
  const [quickItemOpen, setQuickItemOpen] = useState(false);
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickType, setQuickType] = useState<'goods' | 'service'>('goods');
  const [quickName, setQuickName] = useState('');
  const [quickCode, setQuickCode] = useState('');
  const [quickSuggestions, setQuickSuggestions] = useState<Array<{ code: string; description: string | null }>>([]);
  const [quickRate, setQuickRate] = useState('');
  const [quickGst, setQuickGst] = useState('18');
  const [quickStock, setQuickStock] = useState('0');
  const [quickUnit, setQuickUnit] = useState('PCS');
  const [quickBarcode, setQuickBarcode] = useState('');

  useEffect(() => {
    mobileApi.getBatches().then((res) => setBatches(res.batches || [])).catch(() => {});
  }, [activeBusinessId]);
  const [submitting, setSubmitting] = useState(false);
  const [hasEdited, setHasEdited] = useState(false);

  const [draftId] = useState(() => params.draftId || `draft_${Date.now()}`);
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey('doc'));

  const isDirty = useMemo(
    () =>
      hasEdited ||
      Boolean(partyId) ||
      lines.length > 0 ||
      Boolean(notes.trim()) ||
      Boolean(amountReceived.trim()),
    [hasEdited, partyId, lines.length, notes, amountReceived]
  );

  useEffect(() => {
    const unsubscribe = (navigation as any).addListener('beforeRemove', (e: any) => {
      if (allowLeaveRef.current || submitting || !isDirty) {
        return;
      }
      e.preventDefault();
      Alert.alert(
        'Unsaved Document Changes',
        'You have unsaved invoice details. Save as a local draft or discard changes before leaving?',
        [
          { text: 'Keep Editing', style: 'cancel' },
          {
            text: 'Save Draft & Exit',
            onPress: () => {
              void (async () => {
                if (activeBusinessId) {
                  await saveUnconfirmedDraft({
                    draftId,
                    businessId: activeBusinessId,
                    idempotencyKey,
                    type: docType as any,
                    invoiceMode,
                    warehouseId: invoiceMode === 'inventory_linked' ? warehouseId : undefined,
                    partyId,
                    partyName: selectedParty?.name || '',
                    date,
                    paymentMode,
                    notes,
                    items: lines,
                    updatedAt: new Date().toISOString(),
                    isUnconfirmedLocalDraft: true,
                  });
                }
                allowLeaveRef.current = true;
                navigation.dispatch(e.data.action);
              })();
            },
          },
          {
            text: 'Discard',
            style: 'destructive',
            onPress: () => {
              allowLeaveRef.current = true;
              navigation.dispatch(e.data.action);
            },
          },
        ]
      );
    });
    return unsubscribe;
  }, [navigation, submitting, isDirty, activeBusinessId, draftId, idempotencyKey, docType, partyId, date, paymentMode, notes, lines]);

  const editingInvoice = useMemo(
    () => (params.editInvoiceId ? (data?.invoices || []).find((i) => i.id === params.editInvoiceId) : undefined),
    [params.editInvoiceId, data?.invoices]
  );

  const duplicateSourceInvoice = useMemo(
    () =>
      !params.editInvoiceId && params.duplicateInvoiceId
        ? (data?.invoices || []).find((i) => i.id === params.duplicateInvoiceId)
        : undefined,
    [params.editInvoiceId, params.duplicateInvoiceId, data?.invoices]
  );

  const returnSourceInvoice = useMemo(
    () =>
      !params.editInvoiceId && !params.duplicateInvoiceId && params.returnFromInvoiceId
        ? (data?.invoices || []).find((i) => i.id === params.returnFromInvoiceId)
        : undefined,
    [params.editInvoiceId, params.duplicateInvoiceId, params.returnFromInvoiceId, data?.invoices]
  );

  useEffect(() => {
    if (!returnSourceInvoice) return;
    const isPurchaseSrc =
      returnSourceInvoice.type === 'Purchase Invoice' ||
      returnSourceInvoice.type === 'Import Invoice' ||
      returnSourceInvoice.type === 'Reverse Charge';
    setDocType(isPurchaseSrc ? 'Debit Note' : 'Credit Note');
    setInvoiceMode(returnSourceInvoice.invoiceMode || 'non_inventory');
    if (returnSourceInvoice.warehouseId) {
      setWarehouseId(returnSourceInvoice.warehouseId);
    }
    setPartyId(returnSourceInvoice.partyId);
    if (returnSourceInvoice.branchId) {
      setBranchId(returnSourceInvoice.branchId);
    }
    if (returnSourceInvoice.placeOfSupply) {
      setPlaceOfSupplyState(returnSourceInvoice.placeOfSupply);
    }
    setDate(new Date().toISOString().slice(0, 10));
    setPaymentMode('Credit');
    setAmountReceived('0');
    setNotes(`Return against ${returnSourceInvoice.invoiceNumber}`);
    setLines(
      (returnSourceInvoice.items || []).map((l) => ({
        itemId: String(l.itemId || ''),
        name: l.name,
        itemType: l.itemType === 'service' ? 'service' : 'goods',
        hsnCode: l.hsnCode || '',
        sacCode: l.sacCode,
        qty: l.qty,
        unit: l.unit || 'PCS',
        entryMode: l.entryMode === 'line_total' ? 'line_total' : 'rate',
        enteredLineTotal: l.enteredLineTotal,
        rate: Number((l as { rate?: number }).rate ?? l.unitPrice ?? 0),
        gstRate: l.gstRate,
        batchNumber: (l as any).batchNumber,
      }))
    );
  }, [returnSourceInvoice?.id]);

  useEffect(() => {
    const warehouses = data?.warehouses || [];
    if (!warehouseId && warehouses.length > 0) {
      setWarehouseId(resolveEffectiveWarehouse(warehouses).id);
    }
  }, [data?.warehouses, warehouseId]);

  // Restore existing server document when launched in Edit mode
  useEffect(() => {
    if (!editingInvoice) return;
    setDocType(editingInvoice.type);
    setInvoiceMode(editingInvoice.invoiceMode || 'non_inventory');
    if (editingInvoice.warehouseId) {
      setWarehouseId(editingInvoice.warehouseId);
    }
    setPartyId(editingInvoice.partyId);
    setDate(editingInvoice.date);
    setPaymentMode((editingInvoice.paymentMode as any) || 'Credit');
    setAmountReceived(String(editingInvoice.amountReceived ?? 0));
    setNotes(editingInvoice.notes || '');
    setLines(
      (editingInvoice.items || []).map((l) => ({
        itemId: String(l.itemId || ''),
        name: l.name,
        itemType: l.itemType === 'service' ? 'service' : 'goods',
        hsnCode: l.hsnCode || '',
        sacCode: l.sacCode,
        qty: l.qty,
        unit: l.unit || 'PCS',
        entryMode: l.entryMode === 'line_total' ? 'line_total' : 'rate',
        enteredLineTotal: l.enteredLineTotal,
        rate: Number((l as { rate?: number }).rate ?? l.unitPrice ?? 0),
        gstRate: l.gstRate,
        batchNumber: (l as any).batchNumber,
      }))
    );
  }, [editingInvoice?.id]);

  // Pre-fill when launched via Duplicate action from 3-dot invoice menu
  useEffect(() => {
    if (!duplicateSourceInvoice) return;
    setDocType(duplicateSourceInvoice.type);
    setInvoiceMode(duplicateSourceInvoice.invoiceMode || 'non_inventory');
    if (duplicateSourceInvoice.warehouseId) {
      setWarehouseId(duplicateSourceInvoice.warehouseId);
    }
    setPartyId(duplicateSourceInvoice.partyId);
    setDate(new Date().toISOString().slice(0, 10));
    setPaymentMode('Credit');
    setAmountReceived('');
    setNotes(duplicateSourceInvoice.notes || '');
    setLines(
      (duplicateSourceInvoice.items || []).map((l) => ({
        itemId: String(l.itemId || ''),
        name: l.name,
        itemType: l.itemType === 'service' ? 'service' : 'goods',
        hsnCode: l.hsnCode || '',
        sacCode: l.sacCode,
        qty: l.qty,
        unit: l.unit || 'PCS',
        entryMode: l.entryMode === 'line_total' ? 'line_total' : 'rate',
        enteredLineTotal: l.enteredLineTotal,
        rate: Number((l as { rate?: number }).rate ?? l.unitPrice ?? 0),
        gstRate: l.gstRate,
        batchNumber: (l as any).batchNumber,
      }))
    );
  }, [duplicateSourceInvoice?.id]);

  // Restore unconfirmed local draft if opened from Drafts card
  useEffect(() => {
    if (!params.draftId || !activeBusinessId) return;
    loadUnconfirmedDrafts(activeBusinessId).then((all) => {
      const found = all.find((d) => d.draftId === params.draftId);
      if (found) {
        setDocType(found.type);
        setInvoiceMode(found.invoiceMode || 'non_inventory');
        if (found.warehouseId) setWarehouseId(found.warehouseId);
        setPartyId(found.partyId);
        setDate(found.date);
        setPaymentMode(found.paymentMode);
        setNotes(found.notes);
        setLines(found.items);
        setIdempotencyKey(found.idempotencyKey);
      }
    });
  }, [params.draftId, activeBusinessId]);

  // Pre-add scanned item when launched from Dashboard Barcode scan
  useEffect(() => {
    if (!params.scannedItemId || !data?.items) return;
    const item = data.items.find((i) => i.id === params.scannedItemId);
    if (!item) return;
    setLines((prev) =>
      prev.some((l) => l.itemId === item.id)
        ? prev
        : [
            ...prev,
            {
              itemId: item.id,
              name: item.name,
              itemType: item.itemType === 'service' ? 'service' : 'goods',
              hsnCode: item.hsnCode || '',
              sacCode: item.sacCode,
              qty: 1,
              unit: item.unit || 'PCS',
              rate: docType === 'Purchase Invoice' ? item.purchasePrice || item.unitPrice : item.unitPrice,
              gstRate: item.gstRate || 18,
            },
          ]
    );
  }, [params.scannedItemId, data?.items]);

  const isSupplierDoc =
    docType === 'Purchase Invoice' ||
    docType === 'Purchase Order' ||
    docType === 'Debit Note' ||
    docType === 'Purchase Return';

  useEffect(() => {
    if (!partyId) {
      setPartyBranches([]);
      setBranchId('');
      return;
    }
    mobileApi
      .getCustomerDetail(partyId)
      .then((res) => setPartyBranches(res.branches || []))
      .catch(() => setPartyBranches([]));
  }, [partyId]);

  const parties = useMemo(() => {
    const wantType = isSupplierDoc ? 'supplier' : 'customer';
    return (data?.parties || []).filter((p: any) => p.type === wantType || p.dualRole === true);
  }, [data?.parties, isSupplierDoc]);

  const selectedParty = parties.find((p) => p.id === partyId);
  const selectedBranch = partyBranches.find((b) => b.id === branchId);

  const isPostedLocked = Boolean(editingInvoice && !shouldRecalculateDocument(editingInvoice));

  const totals = useMemo(() => {
    if (isPostedLocked && editingInvoice) {
      const stored = calculationResultFromStoredInvoice(editingInvoice);
      return {
        items: stored.items,
        taxable: stored.taxableAmount,
        gst: stored.totalTax,
        cgst: stored.cgst,
        sgst: stored.sgst,
        utgst: stored.utgst,
        igst: stored.igst,
        cess: stored.cess,
        grand: stored.grandTotal,
        roundOff: stored.roundOff,
      };
    }
    const isPurchaseSide =
      docType.includes('Purchase') || docType === 'Debit Note' || docType === 'Import Invoice';
    const explicitPos = placeOfSupplyState.trim();
    const profState = data?.profile?.state || 'Maharashtra';
    const supplierState = isPurchaseSide ? selectedBranch?.state || selectedParty?.state || profState : profState;
    const supplierGstin = isPurchaseSide ? selectedParty?.gstin : data?.profile?.gstin;
    const resolvedPos = isPurchaseSide
      ? explicitPos || profState
      : explicitPos || selectedBranch?.state || selectedParty?.state || profState;
    const calc = calculateGstDocument(
      lines.map((l, idx) => ({
        id: `m_line_${idx}`,
        itemId: l.itemId,
        name: l.name,
        itemType: l.itemType,
        hsnCode: l.hsnCode,
        sacCode: l.sacCode,
        qty: l.qty,
        unit: l.unit,
        entryMode: l.entryMode === 'line_total' ? 'line_total' : 'rate',
        enteredLineTotal: l.enteredLineTotal,
        unitPrice: l.rate,
        discount: Number(l.discount || 0),
        discountType: 'percentage' as const,
        gstRate: l.gstRate,
        cessRate: Number(l.cessRate || 0),
        taxInclusive,
      })),
      {
        businessState: supplierState,
        businessGstin: supplierGstin,
        supplierState,
        supplierGstin,
        partyState: resolvedPos,
        partyGstin: explicitPos ? undefined : isPurchaseSide ? data?.profile?.gstin : selectedParty?.gstin,
        placeOfSupplyState: explicitPos || undefined,
        documentType: docType,
        businessRegime: data?.profile?.gstRegime || (data?.profile?.isComposition ? 'composition' : 'regular'),
        isReverseCharge,
        taxInclusiveDefault: taxInclusive,
        invoiceDiscount: Number(invoiceDiscount || 0),
        exportType: docType === 'Export Invoice' || docType === 'SEZ Invoice' ? exportType : undefined,
        roundOffTaxMode: data?.profile?.roundOffTaxMode || 'total',
      }
    );
    return {
      items: calc.items,
      taxable: calc.taxableAmount,
      gst: calc.totalTax,
      cgst: calc.cgst,
      sgst: calc.sgst,
      utgst: calc.utgst,
      igst: calc.igst,
      cess: calc.cess,
      grand: calc.grandTotal,
      roundOff: calc.roundOff,
    };
  }, [
    isPostedLocked,
    editingInvoice,
    lines,
    data?.profile,
    selectedParty,
    selectedBranch,
    placeOfSupplyState,
    docType,
    isReverseCharge,
    taxInclusive,
    invoiceDiscount,
    exportType,
  ]);

  const addCatalogItem = (itemId: string) => {
    const item = data?.items.find((i) => i.id === itemId);
    if (!item) return;
    const existingIdx = lines.findIndex((l) => l.itemId === item.id);
    if (existingIdx >= 0) {
      setLines((prev) =>
        prev.map((l, idx) => (idx === existingIdx ? { ...l, qty: l.qty + 1 } : l))
      );
      return;
    }
    setLines((prev) => [
      ...prev,
      {
        itemId: item.id,
        name: item.name,
        itemType: item.itemType === 'service' ? 'service' : 'goods',
        hsnCode: item.hsnCode || '',
        sacCode: item.sacCode,
        qty: 1,
        unit: item.unit || 'PCS',
        rate: docType === 'Purchase Invoice' ? item.purchasePrice || item.unitPrice : item.unitPrice,
        gstRate: item.gstRate || 18,
      },
    ]);
  };

  const handleBarcodeScan = async (code: string) => {
    setScannerOpen(false);
    try {
      const res = await mobileApi.lookupItemByBarcode(code);
      addCatalogItem(res.item.id);
    } catch (err: any) {
      Alert.alert(
        'Barcode Not Matched',
        `No catalog product matched "${code}". Create a new item now and add it to this document?`,
        [
          {
            text: 'Create Item',
            onPress: () => {
              setQuickBarcode(code);
              setQuickItemOpen(true);
            },
          },
          { text: 'Cancel', style: 'cancel' },
        ]
      );
    }
  };

  const handleQuickCodeSearch = async (val: string, targetType: 'goods' | 'service' = quickType) => {
    setQuickCode(val);
    if (val.trim().length < 2) {
      setQuickSuggestions([]);
      return;
    }
    try {
      const res =
        targetType === 'service'
          ? await mobileApi.searchSac(val.trim())
          : await mobileApi.searchHsn(val.trim());
      setQuickSuggestions((res.results || []).slice(0, 5));
    } catch {
      setQuickSuggestions([]);
    }
  };

  const handleQuickSaveItem = async () => {
    if (!quickName.trim() || !quickCode.trim()) {
      Alert.alert(
        'Validation',
        `Item name and exact ${quickType === 'service' ? 'SAC' : 'HSN'} code are required.`
      );
      return;
    }
    const parsedRate = Number(quickRate || 0);
    const parsedGst = Number(quickGst || 18);
    const parsedStock = quickType === 'service' ? 0 : Math.max(0, Number(quickStock || 0));
    setQuickSaving(true);
    try {
      const res = await mobileApi.saveItem({
        name: quickName.trim(),
        itemType: quickType,
        hsnCode: quickType === 'goods' ? quickCode.trim() : '',
        sacCode: quickType === 'service' ? quickCode.trim() : undefined,
        unit: quickUnit.trim().toUpperCase() || 'PCS',
        unitPrice: Number.isFinite(parsedRate) ? parsedRate : 0,
        purchasePrice: isSupplierDoc && Number.isFinite(parsedRate) ? parsedRate : 0,
        gstRate: Number.isFinite(parsedGst) ? parsedGst : 18,
        stockQty: Number.isFinite(parsedStock) ? parsedStock : 0,
        barcode: quickBarcode.trim() || undefined,
      });

      const created = res.item;
      if (created && activeBusinessId) {
        queryClient.setQueryData(['bootstrap', activeBusinessId], (prev: any) => {
          if (!prev) return prev;
          const rest = (prev.items || []).filter((i: any) => i.id !== created.id);
          return { ...prev, items: [created, ...rest] };
        });
        setLines((prev) => [
          ...prev,
          {
            itemId: created.id,
            name: created.name,
            itemType: created.itemType === 'service' ? 'service' : 'goods',
            hsnCode: created.hsnCode || '',
            sacCode: created.sacCode,
            qty: 1,
            unit: created.unit || 'PCS',
            rate: isSupplierDoc ? created.purchasePrice || created.unitPrice : created.unitPrice,
            gstRate: created.gstRate ?? 18,
          },
        ]);
      }

      setQuickName('');
      setQuickCode('');
      setQuickSuggestions([]);
      setQuickRate('');
      setQuickGst('18');
      setQuickStock('0');
      setQuickUnit('PCS');
      setQuickBarcode('');
      setQuickItemOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
    } catch (err: any) {
      Alert.alert('Save Item Failed', err?.message || 'Unable to create product or service.');
    } finally {
      setQuickSaving(false);
    }
  };

  const handleSaveDraftLocally = async () => {
    if (!activeBusinessId) return;
    await saveUnconfirmedDraft({
      draftId,
      businessId: activeBusinessId,
      idempotencyKey,
      type: docType as any,
      invoiceMode,
      warehouseId: invoiceMode === 'inventory_linked' ? warehouseId : undefined,
      partyId,
      partyName: selectedParty?.name || '',
      date,
      paymentMode,
      notes,
      items: lines,
      updatedAt: new Date().toISOString(),
      isUnconfirmedLocalDraft: true,
    });
    Alert.alert('Draft Saved on Device', 'Stored as an unconfirmed local draft until submitted to the server.');
  };

  const handleSubmitConfirmed = async () => {
    const requiredAction = editingInvoice ? 'edit' : 'create';
    const requiredScope = getDocumentPermissionScope(docType);
    if (!can(requiredAction, requiredScope)) {
      Alert.alert(
        'Permission Denied',
        `Your current role cannot ${requiredAction} ${requiredScope} documents.`
      );
      return;
    }
    if (!isOnline) {
      Alert.alert(
        'Offline',
        'Invoices cannot be issued offline. Save as a local draft and submit once back online.'
      );
      return;
    }
    if (!partyId) {
      Alert.alert('Select Party', `Choose a ${docType === 'Purchase Invoice' ? 'supplier' : 'customer'} first.`);
      return;
    }
    if (lines.length === 0) {
      Alert.alert('No Items', 'Add at least one product or service.');
      return;
    }

    setSubmitting(true);
    try {
      const parsedReceived = amountReceived.trim() !== '' ? Number(amountReceived) : 0;
      const received = Number.isFinite(parsedReceived) && parsedReceived > 0 ? parsedReceived : 0;

      const warehouses = data?.warehouses || [];
      const resolvedWh = resolveEffectiveWarehouse(warehouses, warehouseId);
      const payloadBody = {
        ...(returnSourceInvoice
          ? {
              originalInvoiceId: returnSourceInvoice.id,
              originalInvoiceNumber: returnSourceInvoice.invoiceNumber,
              originalInvoiceDate: returnSourceInvoice.date,
              referenceNumber: returnSourceInvoice.invoiceNumber,
            }
          : {}),
        type: docType,
        invoiceMode,
        warehouseId: invoiceMode === 'inventory_linked' ? resolvedWh.id : undefined,
        partyId,
        branchId: branchId || undefined,
        date,
        dueDate: dueDate.trim() || undefined,
        poNumber: poNumber.trim() || undefined,
        terms: terms.trim() || undefined,
        placeOfSupply: placeOfSupplyState.trim() || selectedBranch?.state || selectedParty?.state || undefined,
        discount: Number(invoiceDiscount || 0) || undefined,
        invoiceDiscount: Number(invoiceDiscount || 0) || undefined,
        exportType: docType === 'Export Invoice' || docType === 'SEZ Invoice' ? exportType : undefined,
        lutNumber: lutNumber.trim() || undefined,
        shippingBillNo: shippingBillNo.trim() || undefined,
        portCode: portCode.trim() || undefined,
        destinationCountry: destinationCountry.trim() || undefined,
        paymentMode,
        amountReceived: received,
        isReverseCharge,
        reverseChargeApplicable: isReverseCharge,
        taxInclusive,
        notes: notes.trim() || undefined,
        version: editingInvoice ? (editingInvoice as any).version : undefined,
        items: lines.map((l) => ({
          itemId: l.itemId,
          name: l.name,
          itemType: l.itemType,
          hsnCode: l.hsnCode,
          sacCode: l.sacCode,
          qty: l.qty,
          unit: l.unit,
          entryMode: (l.entryMode === 'line_total' ? 'line_total' : 'rate') as LineEntryMode,
          ...(l.entryMode === 'line_total' ? { enteredLineTotal: Number(l.enteredLineTotal || 0) } : {}),
          rate: l.rate,
          discount: Number(l.discount || 0),
          discountType: 'percentage' as const,
          gstRate: l.gstRate,
          cessRate: Number(l.cessRate || 0),
          ...(l.batchNumber ? { batchNumber: l.batchNumber } : {}),
        })),
      };

      const res = editingInvoice
        ? await mobileApi.updateDocument(editingInvoice.id, payloadBody)
        : await mobileApi.createDocument(payloadBody, idempotencyKey);

      if (activeBusinessId) {
        await removeUnconfirmedDraft(activeBusinessId, draftId);
      }
      await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });

      allowLeaveRef.current = true;
      router.replace({
        pathname: '/screens/invoice-detail',
        params: { invoiceId: res.invoice.id },
      });
    } catch (err: any) {
      Alert.alert('Submission Failed', err?.message || 'Unable to create document on server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: BG_COLORS.background }} edges={['left', 'right', 'bottom']}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 28, gap: 12 }} keyboardShouldPersistTaps="handled">
        <SectionHeader
          title={editingInvoice ? `Edit #${editingInvoice.invoiceNumber}` : `Create ${docType}`}
          subtitle="Server-numbered & HSN/SAC validated"
        />

        {/* Document Type Selector */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {(
            [
              { type: 'Tax Invoice', label: 'Sales Invoice' },
              { type: 'Bill of Supply', label: 'Bill of Supply' },
              { type: 'Non-GST Invoice', label: 'Non-GST' },
              { type: 'Export Invoice', label: 'Export Invoice' },
              { type: 'SEZ Invoice', label: 'SEZ Invoice' },
              { type: 'Proforma Invoice', label: 'Quotation' },
              { type: 'Delivery Challan', label: 'Challan' },
              { type: 'Credit Note', label: 'Credit Note' },
              { type: 'Sales Debit Note', label: 'Sales Debit Note' },
              { type: 'Purchase Invoice', label: 'Purchase Bill' },
              { type: 'Purchase Order', label: 'Purchase Order' },
              { type: 'Purchase Return', label: 'Purchase Return' },
              { type: 'Debit Note', label: 'Debit Note' },
            ] as const
          )
            .filter((entry) => {
              const action = editingInvoice ? 'edit' : 'create';
              return can(action, getDocumentPermissionScope(entry.type));
            })
            .map((entry) => (
            <TouchableOpacity
              key={entry.type}
              onPress={() => {
                setDocType(entry.type);
                setPartyId('');
                setHasEdited(true);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: docType === entry.type }}
              style={[styles.typeChip, { flex: undefined, paddingHorizontal: 12 }, docType === entry.type && styles.typeChipActive]}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: docType === entry.type ? '#FFFFFF' : BG_COLORS.muted }}>
                {entry.label}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* Invoice Mode Selector (Non-Inventory default vs Inventory-Linked with Godown) */}
        <BgCard style={{ gap: 8 }}>
          <Text style={styles.label}>Invoice Mode</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {INVOICE_MODE_OPTIONS.map((opt) => {
              const selected = invoiceMode === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  onPress={() => {
                    setInvoiceMode(opt.value);
                    setHasEdited(true);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={[
                    styles.modeChip,
                    {
                      flex: 1,
                      minHeight: 44,
                      justifyContent: 'center',
                      alignItems: 'center',
                      paddingVertical: 8,
                    },
                    selected && {
                      backgroundColor: opt.value === 'inventory_linked' ? BG_COLORS.blue : BG_COLORS.orange,
                      borderColor: opt.value === 'inventory_linked' ? BG_COLORS.blue : BG_COLORS.orange,
                    },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: '700',
                      color: selected ? '#FFFFFF' : BG_COLORS.navy,
                      textAlign: 'center',
                    }}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
            {INVOICE_MODE_OPTIONS.find((opt) => opt.value === invoiceMode)?.description}
          </Text>
          {invoiceMode === 'inventory_linked' ? (
            <SearchableSelectField
              label="Godown / Warehouse *"
              valueId={warehouseId || resolveEffectiveWarehouse(data?.warehouses || []).id}
              placeholder="Select Godown / Warehouse..."
              modalTitle="Select Godown / Warehouse"
              searchPlaceholder="Search godowns..."
              emptyText="No warehouses found."
              options={(data?.warehouses && data.warehouses.length > 0
                ? data.warehouses
                : [resolveEffectiveWarehouse([])]
              ).map((wh: any) => ({
                id: wh.id,
                label: wh.name,
                subtitle: `${wh.code || 'MAIN'}${wh.address ? ` • ${wh.address}` : ''}`,
                badge: wh.isDefault ? 'Default' : undefined,
                badgeTone: 'blue' as const,
              }))}
              onSelect={(id) => {
                setWarehouseId(id);
                setHasEdited(true);
              }}
            />
          ) : null}
        </BgCard>

        {/* Party Picker */}
        <BgCard style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 10, paddingBottom: 2 }}>
            <TouchableOpacity
              onPress={() => { setIsReverseCharge((v) => !v); setHasEdited(true); }}
              accessibilityRole="switch"
              accessibilityState={{ checked: isReverseCharge }}
              style={{ flex: 1, minHeight: 44, justifyContent: 'center', paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: isReverseCharge ? BG_COLORS.orange : BG_COLORS.border, backgroundColor: isReverseCharge ? BG_COLORS.orangeSoft : BG_COLORS.white }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: isReverseCharge ? BG_COLORS.orangeDark : BG_COLORS.muted, textAlign: 'center' }}>
                {isReverseCharge ? '✓ Reverse Charge (RCM)' : 'Reverse Charge (Off)'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setTaxInclusive((v) => !v); setHasEdited(true); }}
              accessibilityRole="switch"
              accessibilityState={{ checked: taxInclusive }}
              style={{ flex: 1, minHeight: 44, justifyContent: 'center', paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: taxInclusive ? BG_COLORS.blue : BG_COLORS.border, backgroundColor: taxInclusive ? BG_COLORS.blueSoft : BG_COLORS.white }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: taxInclusive ? BG_COLORS.blue : BG_COLORS.muted, textAlign: 'center' }}>
                {taxInclusive ? '✓ Tax Inclusive' : 'Tax Exclusive'}
              </Text>
            </TouchableOpacity>
          </View>
          <SearchableSelectField
            label={`Select ${isSupplierDoc ? 'Supplier' : 'Customer'} *`}
            valueId={partyId}
            placeholder={`Tap to search & select ${isSupplierDoc ? 'supplier' : 'customer'}...`}
            modalTitle={`Select ${isSupplierDoc ? 'Supplier' : 'Customer'}`}
            searchPlaceholder="Search by party name, GSTIN, state, phone..."
            emptyText={`No matching ${isSupplierDoc ? 'suppliers' : 'customers'} found.`}
            options={parties.map((p: any) => ({
              id: p.id,
              label: p.name,
              subtitle: `${p.gstin ? `GSTIN ${p.gstin}` : 'Unregistered'} • ${p.state || 'Maharashtra'}`,
              badge: p.dualRole ? 'Dual' : undefined,
              badgeTone: 'blue',
              keywords: `${p.phone || ''} ${p.email || ''} ${p.gstin || ''} ${p.state || ''}`,
            }))}
            onSelect={(id) => {
              setPartyId(id);
              setHasEdited(true);
            }}
          />
          {selectedParty ? (
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                State: {selectedParty.state} {selectedParty.gstin ? `• GSTIN: ${selectedParty.gstin}` : ''}
              </Text>
              {partyBranches.length > 0 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  <TouchableOpacity
                    onPress={() => setBranchId('')}
                    style={[styles.modeChip, !branchId && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
                  >
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: !branchId ? '#FFF' : BG_COLORS.muted }}>
                      Head Office
                    </Text>
                  </TouchableOpacity>
                  {partyBranches.map((br) => (
                    <TouchableOpacity
                      key={br.id}
                      onPress={() => setBranchId(br.id)}
                      style={[styles.modeChip, branchId === br.id && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
                    >
                      <Text style={{ fontSize: 10.5, fontWeight: '700', color: branchId === br.id ? '#FFF' : BG_COLORS.muted }}>
                        {br.branchName} ({br.state})
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              ) : null}
            </View>
          ) : null}
          <BgInput label="Place of Supply State (Override)" value={placeOfSupplyState} onChangeText={setPlaceOfSupplyState} placeholder={selectedParty?.state || 'Maharashtra'} />
          {(docType === 'Export Invoice' || docType === 'SEZ Invoice') ? (
            <View style={{ gap: 6, borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 8 }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {(['without_payment', 'with_payment'] as const).map((et) => (
                  <TouchableOpacity
                    key={et}
                    onPress={() => setExportType(et)}
                    style={[styles.modeChip, exportType === et && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
                  >
                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: exportType === et ? '#FFF' : BG_COLORS.muted }}>
                      {et === 'without_payment' ? 'Under LUT' : 'With IGST'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <BgInput label="LUT Number" value={lutNumber} onChangeText={setLutNumber} placeholder="AD27..." />
                </View>
                <View style={{ flex: 1 }}>
                  <BgInput label="Port Code" value={portCode} onChangeText={setPortCode} placeholder="INNSA1" />
                </View>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <BgInput label="Shipping Bill No" value={shippingBillNo} onChangeText={setShippingBillNo} />
                </View>
                <View style={{ flex: 1 }}>
                  <BgInput label="Destination Country" value={destinationCountry} onChangeText={setDestinationCountry} placeholder="USA / UAE" />
                </View>
              </View>
            </View>
          ) : null}
        </BgCard>

        {/* Add Items & Barcode Scan */}
        <BgCard style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Text style={styles.label}>Line Items ({lines.length})</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {invoiceMode === 'non_inventory' ? (
                <OutlineButton
                  title="Custom Line"
                  color={BG_COLORS.navy}
                  icon={<Plus size={14} color={BG_COLORS.navy} />}
                  onPress={() => {
                    setLines((prev) => [
                      ...prev,
                      {
                        itemId: '',
                        name: `Custom Line ${prev.length + 1}`,
                        itemType: 'service',
                        hsnCode: '',
                        sacCode: '998314',
                        qty: 1,
                        unit: 'NOS',
                        rate: 0,
                        gstRate: 18,
                      },
                    ]);
                    setHasEdited(true);
                  }}
                />
              ) : null}
              <OutlineButton
                title="New Item"
                color={BG_COLORS.orange}
                icon={<Plus size={14} color={BG_COLORS.orange} />}
                onPress={() => setQuickItemOpen(true)}
              />
              <OutlineButton
                title="Scan"
                color={BG_COLORS.blue}
                icon={<ScanBarcode size={14} color={BG_COLORS.blue} />}
                onPress={() => setScannerOpen(true)}
              />
            </View>
          </View>

          {(data?.items || []).length === 0 ? (
            <TouchableOpacity
              onPress={() => setQuickItemOpen(true)}
              style={styles.emptyCatalogBtn}
              accessibilityRole="button"
              accessibilityLabel="Add your first item directly"
            >
              <Plus size={14} color={BG_COLORS.orange} />
              <Text style={{ fontSize: 12, fontWeight: '700', color: BG_COLORS.orange }}>
                No catalog items yet — Tap to add your first item directly
              </Text>
            </TouchableOpacity>
          ) : (
            <SearchableSelectField
              valueId=""
              placeholder="+ Search & Add Product / Service..."
              modalTitle="Add Catalog Item to Document"
              searchPlaceholder="Search by item name, HSN/SAC, SKU, barcode..."
              emptyText="No matching products or services."
              options={(data?.items || []).map((item) => {
                const displayQty =
                  invoiceMode === 'inventory_linked'
                    ? computeGodownStockQty({
                        item,
                        warehouseId: warehouseId || resolveEffectiveWarehouse(data?.warehouses || []).id,
                        stockMovements: data?.stockMovements || [],
                        warehouses: data?.warehouses || [],
                      })
                    : item.stockQty;
                return {
                  id: item.id,
                  label: item.name,
                  subtitle: `${item.itemType === 'service' ? `SAC ${item.sacCode || item.hsnCode || '-'}` : `HSN ${item.hsnCode || '-'}`} • ${formatINRCurrency(docType === 'Purchase Invoice' ? item.purchasePrice || item.unitPrice : item.unitPrice)} • GST ${item.gstRate}%`,
                  badge:
                    item.itemType === 'service'
                      ? 'Service'
                      : invoiceMode === 'inventory_linked'
                        ? `Godown ${displayQty}`
                        : 'No Stock Check',
                  badgeTone:
                    item.itemType === 'service'
                      ? 'blue'
                      : invoiceMode === 'inventory_linked'
                        ? displayQty > 0
                          ? 'green'
                          : 'red'
                        : 'blue',
                  keywords: `${item.hsnCode || ''} ${item.sacCode || ''} ${item.barcode || ''} ${item.sku || ''}`,
                };
              })}
              onSelect={(id) => {
                if (id) {
                  addCatalogItem(id);
                  setHasEdited(true);
                }
              }}
            />
          )}

          {lines.map((line, idx) => (
            <View key={`${line.itemId}_${idx}`} style={styles.lineBox}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy, flex: 1 }}>
                  {line.name}
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    setLines((prev) => prev.filter((_, i) => i !== idx));
                    setHasEdited(true);
                  }}
                  style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove line item ${line.name}`}
                >
                  <Trash2 size={16} color={BG_COLORS.red} />
                </TouchableOpacity>
              </View>
              {!line.itemId ? (
                <BgInput
                  label="Custom Item / Service Name"
                  value={line.name}
                  onChangeText={(v) => {
                    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, name: v } : l)));
                    setHasEdited(true);
                  }}
                />
              ) : null}
              <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
                {line.itemType === 'service' ? `SAC ${line.sacCode}` : `HSN ${line.hsnCode}`} • GST {line.gstRate}%
              </Text>
              <View style={{ flexDirection: 'row', gap: 6, marginTop: 4 }}>
                {(['rate', 'line_total'] as const).map((m) => {
                  const active = (line.entryMode || 'rate') === m;
                  return (
                    <TouchableOpacity
                      key={m}
                      disabled={isPostedLocked}
                      onPress={() => {
                        const calcLine = totals.items?.[idx];
                        const initialTotal = taxInclusive
                          ? Number(calcLine?.total ?? 0)
                          : Number(calcLine?.taxableValue ?? 0);
                        setLines((prev) =>
                          prev.map((l, i) =>
                            i === idx
                              ? {
                                  ...l,
                                  entryMode: m,
                                  ...(m === 'line_total' ? { enteredLineTotal: l.enteredLineTotal ?? initialTotal } : {}),
                                }
                              : l
                          )
                        );
                        setHasEdited(true);
                      }}
                      style={[
                        styles.modeChip,
                        { flex: 1, paddingVertical: 6, minHeight: 36, justifyContent: 'center', alignItems: 'center' },
                        active && {
                          backgroundColor: m === 'line_total' ? BG_COLORS.blue : BG_COLORS.orange,
                          borderColor: m === 'line_total' ? BG_COLORS.blue : BG_COLORS.orange,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: 10.5, fontWeight: '700', color: active ? '#FFF' : BG_COLORS.muted }}>
                        {m === 'rate' ? 'Qty × Rate' : 'Qty + Line Total'}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                <View style={{ flex: 1 }}>
                  <BgInput
                    label="Qty"
                    keyboardType="numeric"
                    editable={!isPostedLocked}
                    value={String(line.qty)}
                    onChangeText={(v) =>
                      setLines((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, qty: Math.max(1, Number(v) || 1) } : l))
                      )
                    }
                  />
                </View>
                <View style={{ flex: 1 }}>
                  {line.entryMode === 'line_total' ? (
                    <BgInput
                      label={taxInclusive ? 'Line Total (₹, Incl. GST)' : 'Taxable Total (₹, Excl. GST)'}
                      keyboardType="numeric"
                      editable={!isPostedLocked}
                      value={line.enteredLineTotal !== undefined ? String(line.enteredLineTotal) : ''}
                      onChangeText={(v) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, enteredLineTotal: Number(v) || 0 } : l))
                        )
                      }
                    />
                  ) : (
                    <BgInput
                      label={taxInclusive ? 'Rate (₹, Incl. GST)' : 'Rate (₹, Excl. GST)'}
                      keyboardType="numeric"
                      editable={!isPostedLocked}
                      value={String(line.rate)}
                      onChangeText={(v) =>
                        setLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, rate: Number(v) || 0 } : l))
                        )
                      }
                    />
                  )}
                </View>
              </View>
              {totals.items?.[idx] ? (
                <Text style={{ fontSize: 10.5, color: BG_COLORS.muted, marginTop: 2 }}>
                  Rate: {formatINRCurrency(totals.items[idx].unitPrice)} • Taxable: {formatINRCurrency(totals.items[idx].taxableValue)} • Line Total: {formatINRCurrency(totals.items[idx].total)}
                </Text>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                <View style={{ flex: 1 }}>
                  <BgInput
                    label="Disc %"
                    keyboardType="numeric"
                    value={String(line.discount || 0)}
                    onChangeText={(v) =>
                      setLines((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, discount: Math.max(0, Number(v) || 0) } : l))
                      )
                    }
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <BgInput
                    label="Cess %"
                    keyboardType="numeric"
                    value={String(line.cessRate || 0)}
                    onChangeText={(v) =>
                      setLines((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, cessRate: Math.max(0, Number(v) || 0) } : l))
                      )
                    }
                  />
                </View>
                <View style={{ flex: 1.3 }}>
                  <BgInput
                    label={line.itemType === 'service' ? 'SAC Code' : 'HSN Code'}
                    value={line.itemType === 'service' ? (line.sacCode || '') : (line.hsnCode || '')}
                    onChangeText={(v) =>
                      setLines((prev) =>
                        prev.map((l, i) =>
                          i === idx
                            ? line.itemType === 'service'
                              ? { ...l, sacCode: v.trim() }
                              : { ...l, hsnCode: v.trim() }
                            : l
                        )
                      )
                    }
                  />
                </View>
              </View>
              {batches.some((b) => b.productId === line.itemId) ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginTop: 4 }}>
                  {batches
                    .filter((b) => b.productId === line.itemId)
                    .map((b) => {
                      const blocked = !isSupplierDoc && (b.expiryStatus === 'expired' || Number(b.remainingQuantity) <= 0);
                      const chosen = line.batchNumber === b.batchNumber;
                      return (
                        <TouchableOpacity
                          key={b.id}
                          disabled={blocked}
                          onPress={() =>
                            setLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, batchNumber: chosen ? undefined : b.batchNumber } : l))
                            )
                          }
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            borderWidth: 1,
                            opacity: blocked ? 0.45 : 1,
                            borderColor: blocked ? BG_COLORS.red : chosen ? BG_COLORS.blue : BG_COLORS.border,
                            backgroundColor: chosen ? BG_COLORS.blueSoft : BG_COLORS.white,
                          }}
                        >
                          <Text style={{ fontSize: 10.5, fontWeight: '700', color: blocked ? BG_COLORS.red : BG_COLORS.navy }}>
                            #{b.batchNumber} ({b.expiryStatus === 'expired' ? 'EXPIRED' : `Exp ${b.expiryDate}`})
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                </ScrollView>
              ) : null}
            </View>
          ))}
        </BgCard>

        {/* Payment & Summary */}
        <BgCard style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <BgInput label="Document Date (YYYY-MM-DD)" value={date} onChangeText={setDate} />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="Due Date (Optional)" value={dueDate} onChangeText={setDueDate} placeholder="YYYY-MM-DD" />
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <BgInput label="PO / Reference No" value={poNumber} onChangeText={setPoNumber} placeholder="Optional" />
            </View>
            <View style={{ flex: 1 }}>
              <BgInput label="Extra Discount (₹)" keyboardType="numeric" value={invoiceDiscount} onChangeText={setInvoiceDiscount} placeholder="0" />
            </View>
          </View>
          <Text style={styles.label}>Payment Mode</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(['Cash', 'UPI', 'Bank Transfer', 'Credit'] as const).map((m) => (
              <TouchableOpacity
                key={m}
                onPress={() => setPaymentMode(m)}
                style={[styles.modeChip, paymentMode === m && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: paymentMode === m ? '#FFFFFF' : BG_COLORS.muted }}>
                  {m}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <BgInput
            label="Amount Paid / Received Now (₹)"
            keyboardType="numeric"
            value={amountReceived}
            onChangeText={setAmountReceived}
            placeholder="0 (Leave blank for Unpaid / Credit)"
          />
          <BgInput label="Notes" value={notes} onChangeText={setNotes} placeholder="Optional remarks" />
          <BgInput label="Terms & Conditions" value={terms} onChangeText={setTerms} placeholder="Leave blank for business default terms" />

          <View style={styles.summaryRow}>
            <Text style={{ color: BG_COLORS.muted, fontSize: 12 }}>Taxable + GST</Text>
            <Text style={{ color: BG_COLORS.navy, fontWeight: '700' }}>
              {formatINRCurrency(totals.taxable)} + {formatINRCurrency(totals.gst)}
            </Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={{ color: BG_COLORS.navy, fontSize: 15, fontWeight: '800' }}>Grand Total</Text>
            <Text style={{ color: BG_COLORS.orange, fontSize: 18, fontWeight: '800' }}>
              {formatINRCurrency(totals.grand)}
            </Text>
          </View>
        </BgCard>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <OutlineButton
              title="Save Local Draft"
              icon={<Save size={14} color={BG_COLORS.navy} />}
              onPress={handleSaveDraftLocally}
            />
          </View>
          <View style={{ flex: 1.4 }}>
            <PrimaryButton
              title={editingInvoice ? 'Update & Save' : 'Issue & Save'}
              loading={submitting}
              onPress={handleSubmitConfirmed}
            />
          </View>
        </View>
      </ScrollView>

      <BarcodeScannerModal
        visible={scannerOpen}
        onScanned={handleBarcodeScan}
        onClose={() => setScannerOpen(false)}
      />

      {/* Quick Add Product / Service Modal */}
      <ModalSheet
        visible={quickItemOpen}
        title="Quick Add Item to Invoice"
        onClose={() => setQuickItemOpen(false)}
        footer={
          <PrimaryButton
            title="Save & Add to Invoice"
            loading={quickSaving}
            onPress={handleQuickSaveItem}
          />
        }
      >
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(['goods', 'service'] as const).map((t) => (
            <TouchableOpacity
              key={t}
              onPress={() => {
                setQuickType(t);
                setQuickSuggestions([]);
                if (quickCode.trim().length >= 2) {
                  void handleQuickCodeSearch(quickCode, t);
                }
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: quickType === t }}
              style={[
                styles.typeChip,
                quickType === t && styles.typeChipActive,
              ]}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: '700',
                  color: quickType === t ? '#FFFFFF' : BG_COLORS.navy,
                }}
              >
                {t === 'goods' ? 'Goods (HSN)' : 'Service (SAC)'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <BgInput
          label="Item Name *"
          value={quickName}
          onChangeText={setQuickName}
          placeholder="e.g. Steel Mould, PVC Pipe"
        />

        <BgInput
          label={`${quickType === 'service' ? 'SAC' : 'HSN'} Code * (Search or Enter Exact Code)`}
          value={quickCode}
          onChangeText={(v) => void handleQuickCodeSearch(v)}
          placeholder={quickType === 'service' ? 'e.g. 998314 or design' : 'e.g. 84807900 or mould'}
        />

        {quickSuggestions.length > 0 ? (
          <View style={{ gap: 4 }}>
            {quickSuggestions.map((s) => (
              <TouchableOpacity
                key={s.code}
                onPress={() => {
                  setQuickCode(s.code);
                  setQuickSuggestions([]);
                }}
                style={styles.suggestionRow}
                accessibilityRole="button"
                accessibilityLabel={`Select code ${s.code}`}
              >
                <Text style={{ fontSize: 12, fontWeight: '800', color: BG_COLORS.blue }}>{s.code}</Text>
                <Text style={{ fontSize: 11, color: BG_COLORS.muted }} numberOfLines={2}>
                  {s.description || 'Verified master code'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput
              label={isSupplierDoc ? 'Purchase Rate (₹)' : 'Selling Rate (₹)'}
              keyboardType="numeric"
              value={quickRate}
              onChangeText={setQuickRate}
              placeholder="0"
            />
          </View>
          <View style={{ flex: 1 }}>
            <BgInput
              label="GST %"
              keyboardType="numeric"
              value={quickGst}
              onChangeText={setQuickGst}
              placeholder="18"
            />
          </View>
        </View>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <BgInput
              label="Unit"
              value={quickUnit}
              onChangeText={setQuickUnit}
              placeholder="PCS"
            />
          </View>
          {quickType === 'goods' ? (
            <View style={{ flex: 1 }}>
              <BgInput
                label="Opening Stock"
                keyboardType="numeric"
                value={quickStock}
                onChangeText={setQuickStock}
                placeholder="0"
              />
            </View>
          ) : null}
        </View>

        <BgInput
          label="Barcode / SKU (Optional)"
          value={quickBarcode}
          onChangeText={setQuickBarcode}
          placeholder="Optional barcode"
        />
      </ModalSheet>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 12, fontWeight: '700', color: BG_COLORS.muted },
  typeChip: {
    flex: 1,
    minHeight: 42,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.card,
    alignItems: 'center',
  },
  typeChipActive: { backgroundColor: BG_COLORS.navy, borderColor: BG_COLORS.navy },
  partyChip: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
  catalogChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
  lineBox: {
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
    borderRadius: 10,
    padding: 10,
  },
  modeChip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 6,
  },
  emptyCatalogBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: BG_COLORS.orange,
    backgroundColor: '#FFF7ED',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(18, 38, 58, 0.45)',
    justifyContent: 'flex-end',
    padding: 12,
  },
  modalSheet: {
    backgroundColor: BG_COLORS.card,
    borderRadius: 16,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
  },
  suggestionRow: {
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: BG_COLORS.surfaceSoft,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
  },
});
