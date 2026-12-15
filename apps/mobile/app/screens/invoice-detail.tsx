import React, { useMemo, useState } from 'react';
import {
  Alert,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { SvgXml } from 'react-native-svg';
import {
  Download,
  Pencil,
  Printer,
  Share2,
  Trash2,
  Wallet,
  XCircle,
} from 'lucide-react-native';
import {
  buildUpiPaymentUri,
  formatINRCurrency,
  hasConfiguredBankDetails,
  resolveEffectiveBusinessProfile,
  type InvoiceTheme,
} from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import {
  buildUpiQrSvg,
  generateInvoicePdfFile,
  printInvoiceDocument,
  shareInvoicePdfFile,
} from '../../services/invoicePdf';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, OutlineButton, PrimaryButton, ScreenShell } from '../../components/ui';

const THEMES: Array<{ key: InvoiceTheme; label: string }> = [
  { key: 'classic', label: 'Classic' },
  { key: 'modern', label: 'Modern' },
  { key: 'compact', label: '80mm' },
  { key: 'elegant', label: 'Elegant' },
  { key: 'bold', label: 'Bold' },
  { key: 'monochrome', label: 'Mono' },
];

const PREVIEW_PALETTES: Record<
  InvoiceTheme,
  { headerBg: string; headerFg: string; accent: string; softBg: string; border: string }
> = {
  classic: { headerBg: '#FFFFFF', headerFg: '#12263A', accent: '#14689F', softBg: '#F8FAFC', border: '#CBD5E1' },
  modern: { headerBg: '#14689F', headerFg: '#FFFFFF', accent: '#1F86CC', softBg: '#F0F8FD', border: '#D4EBFA' },
  compact: { headerBg: '#FFFFFF', headerFg: '#12263A', accent: '#12263A', softBg: '#FFFBF3', border: '#94A3B8' },
  elegant: { headerBg: '#FFFFFF', headerFg: '#3B0764', accent: '#581C87', softBg: '#FAF5FF', border: '#E9D5FF' },
  bold: { headerBg: '#12263A', headerFg: '#FFFFFF', accent: '#E0771A', softBg: '#FFFBF3', border: '#E8DFCF' },
  monochrome: { headerBg: '#FFFFFF', headerFg: '#000000', accent: '#000000', softBg: '#FFFFFF', border: '#000000' },
};

export default function InvoiceDetailScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { invoiceId } = useLocalSearchParams<{ invoiceId: string }>();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [theme, setTheme] = useState<InvoiceTheme>('classic');
  const [generating, setGenerating] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [generatedPdf, setGeneratedPdf] = useState<{ uri: string; fileName: string; theme: InvoiceTheme } | null>(null);

  const invoice = data?.invoices.find((i) => i.id === invoiceId);
  const party = invoice ? data?.parties.find((p) => p.id === invoice.partyId) : undefined;

  const effBiz = useMemo(
    () => (data ? resolveEffectiveBusinessProfile(data.profile, data.bankAccounts) : null),
    [data]
  );
  const upiUri = useMemo(
    () => (effBiz && invoice ? buildUpiPaymentUri(effBiz, invoice) : null),
    [effBiz, invoice]
  );
  const qrXml = useMemo(() => buildUpiQrSvg(upiUri, 84), [upiUri]);

  if (!invoice || !data || !effBiz) {
    return (
      <ScreenShell isOnline={isOnline}>
        <BgCard>
          <Text style={{ fontSize: 14, color: BG_COLORS.muted }}>Document not found.</Text>
        </BgCard>
      </ScreenShell>
    );
  }

  const palette = PREVIEW_PALETTES[theme];
  const darkHeader = theme === 'modern' || theme === 'bold';
  const showBank = hasConfiguredBankDetails(effBiz);
  const subtotalVal = invoice.subtotal ?? invoice.taxableAmount;
  const discountVal = invoice.discount ?? 0;
  const refNo = invoice.poNumber || invoice.referenceNumber || 'N/A';
  const termsText = invoice.terms || effBiz.termsTemplate || 'Thank you for doing business with us.';

  const handleGeneratePdf = async () => {
    setGenerating(true);
    try {
      const result = await generateInvoicePdfFile({
        invoice,
        party,
        business: data.profile,
        bankAccounts: data.bankAccounts,
        theme,
      });
      setGeneratedPdf({ uri: result.uri, fileName: result.fileName, theme });
      Alert.alert(
        'PDF Generated',
        `${result.fileName} (${result.numberOfPages} page${result.numberOfPages > 1 ? 's' : ''}) is ready. Tap Share PDF to send or Print to save to Downloads.`,
        [
          { text: 'Print / Save', onPress: () => void handlePrint() },
          { text: 'OK', style: 'cancel' },
        ]
      );
    } catch (err: any) {
      Alert.alert('PDF Generation Failed', err?.message || 'Unable to generate PDF.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSharePdf = async () => {
    setSharing(true);
    try {
      let targetUri = generatedPdf && generatedPdf.theme === theme ? generatedPdf.uri : null;
      if (!targetUri) {
        const result = await generateInvoicePdfFile({
          invoice,
          party,
          business: data.profile,
          bankAccounts: data.bankAccounts,
          theme,
        });
        setGeneratedPdf({ uri: result.uri, fileName: result.fileName, theme });
        targetUri = result.uri;
      }
      await shareInvoicePdfFile(targetUri, invoice);
    } catch (err: any) {
      Alert.alert('Share PDF Failed', err?.message || 'Unable to share PDF.');
    } finally {
      setSharing(false);
    }
  };

  const handlePrint = async () => {
    setPrinting(true);
    try {
      await printInvoiceDocument({
        invoice,
        party,
        business: data.profile,
        bankAccounts: data.bankAccounts,
        theme,
      });
    } catch (err: any) {
      Alert.alert('Print Failed', err?.message || 'Unable to open print preview.');
    } finally {
      setPrinting(false);
    }
  };

  const handleCancel = () => {
    Alert.alert('Cancel Document?', 'This reverses inventory stock and marks the document Cancelled.', [
      { text: 'Keep Active', style: 'cancel' },
      {
        text: 'Cancel Document',
        style: 'destructive',
        onPress: async () => {
          setMutating(true);
          try {
            await mobileApi.cancelDocument(
              invoice.id,
              'Cancelled from mobile',
              (invoice as { version?: number }).version
            );
            await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
            router.back();
          } catch (err: any) {
            Alert.alert('Cancel Failed', err?.message || 'Unable to cancel document.');
          } finally {
            setMutating(false);
          }
        },
      },
    ]);
  };

  const handleDelete = () => {
    Alert.alert(
      'Delete Document?',
      `Permanently remove #${invoice.invoiceNumber}? Stock and party balance changes from this document will be reversed cleanly.`,
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Delete Permanently',
          style: 'destructive',
          onPress: async () => {
            setMutating(true);
            try {
              await mobileApi.deleteDocument(invoice.id);
              await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
              router.back();
            } catch (err: any) {
              Alert.alert('Delete Failed', err?.message || 'Unable to delete document.');
            } finally {
              setMutating(false);
            }
          },
        },
      ]
    );
  };

  return (
    <ScreenShell isOnline={isOnline}>
      {/* Theme Selector Toolbar */}
      <BgCard style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>Invoice Preview Theme</Text>
          <Badge
            label={invoice.status === 'Cancelled' ? 'Cancelled' : invoice.paymentStatus}
            tone={invoice.status === 'Cancelled' ? 'red' : invoice.paymentStatus === 'Paid' ? 'green' : 'orange'}
          />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {THEMES.map((t) => (
            <TouchableOpacity
              key={t.key}
              onPress={() => setTheme(t.key)}
              style={[
                styles.themeChip,
                theme === t.key && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue },
              ]}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: '700',
                  color: theme === t.key ? '#FFFFFF' : BG_COLORS.muted,
                }}
              >
                {t.label}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </BgCard>

      {/* Desktop-Parity Live Paper Preview */}
      <View style={[styles.paperCard, { borderColor: palette.border }]}>
        {theme === 'classic' ? <View style={styles.classicStripe} /> : null}

        {/* Business & Invoice Header */}
        <View
          style={[
            styles.paperHeader,
            {
              backgroundColor: palette.headerBg,
              borderBottomColor: theme === 'bold' ? '#E0771A' : palette.accent,
              borderBottomWidth: theme === 'bold' ? 3 : darkHeader ? 0 : 2,
              padding: darkHeader ? 14 : 0,
              paddingBottom: darkHeader ? 14 : 12,
              borderRadius: darkHeader ? 10 : 0,
            },
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, flex: 1 }}>
            {effBiz.logoUrl ? (
              <Image
                source={{ uri: effBiz.logoUrl }}
                style={styles.logoImg}
                resizeMode="contain"
              />
            ) : null}
            <View style={{ flex: 1 }}>
              <Text style={[styles.bizTitle, { color: palette.headerFg }]} numberOfLines={2}>
                {effBiz.name || 'Bazaar-Guru Business'}
              </Text>
              {effBiz.gstin ? (
                <Text style={[styles.headerMeta, { color: darkHeader ? '#E2E8F0' : palette.headerFg, fontWeight: '700' }]}>
                  GSTIN: {effBiz.gstin}
                </Text>
              ) : null}
              {effBiz.phone || effBiz.email ? (
                <Text style={[styles.headerMeta, { color: darkHeader ? '#DBEAFE' : BG_COLORS.muted }]}>
                  {[effBiz.phone ? `Ph: ${effBiz.phone}` : '', effBiz.email].filter(Boolean).join(' | ')}
                </Text>
              ) : null}
              {effBiz.address ? (
                <Text style={[styles.headerMeta, { color: darkHeader ? '#DBEAFE' : BG_COLORS.muted }]} numberOfLines={2}>
                  {effBiz.address}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={{ alignItems: 'flex-end', marginLeft: 8 }}>
            <View
              style={{
                backgroundColor: theme === 'bold' ? '#E0771A' : theme === 'modern' ? 'rgba(255,255,255,0.2)' : 'transparent',
                paddingHorizontal: darkHeader ? 8 : 0,
                paddingVertical: darkHeader ? 3 : 0,
                borderRadius: 6,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: '800',
                  textTransform: 'uppercase',
                  color: darkHeader ? '#FFFFFF' : palette.accent,
                }}
              >
                {invoice.type}
              </Text>
            </View>
            <Text style={[styles.invNum, { color: palette.headerFg }]}>#{invoice.invoiceNumber}</Text>
            <Text style={[styles.headerMeta, { color: darkHeader ? '#DBEAFE' : BG_COLORS.muted }]}>
              Date: {invoice.date}
            </Text>
            <Text style={[styles.headerMeta, { color: darkHeader ? '#DBEAFE' : BG_COLORS.muted }]}>
              Due: {invoice.dueDate || invoice.date}
            </Text>
            {refNo !== 'N/A' ? (
              <Text style={[styles.headerMeta, { color: darkHeader ? '#DBEAFE' : BG_COLORS.muted }]}>
                Ref: {refNo}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Bill To & Ship To */}
        <View style={{ flexDirection: theme === 'compact' ? 'column' : 'row', gap: 8, marginTop: 12 }}>
          <View style={[styles.infoBox, { flex: 1, backgroundColor: palette.softBg, borderColor: palette.border }]}>
            <Text style={[styles.boxTag, { color: palette.accent }]}>BILL TO (RECIPIENT)</Text>
            <Text style={styles.partyName}>{party?.name || 'Walk-in Customer'}</Text>
            <Text style={styles.boxLine}>
              {party?.gstin ? `GSTIN: ${party.gstin}` : 'Unregistered Consumer'}
            </Text>
            {party?.phone ? <Text style={styles.boxLine}>Phone: {party.phone}</Text> : null}
            {party?.state ? <Text style={styles.boxLine}>State: {party.state}</Text> : null}
            {party?.billingAddress ? <Text style={styles.boxLine}>{party.billingAddress}</Text> : null}
          </View>

          {theme !== 'compact' ? (
            <View style={[styles.infoBox, { flex: 1, backgroundColor: palette.softBg, borderColor: palette.border }]}>
              <Text style={[styles.boxTag, { color: palette.accent }]}>SHIP TO (DELIVERY)</Text>
              <Text style={styles.partyName}>{party?.name || 'Walk-in Customer'}</Text>
              <Text style={styles.boxLine}>
                {party?.shippingAddress?.trim() || party?.billingAddress || 'Same as billing address'}
              </Text>
              {party?.state ? <Text style={styles.boxLine}>Place of Supply: {party.state}</Text> : null}
            </View>
          ) : null}
        </View>

        {/* Line Items Table (Horizontally scrollable on narrow phones so all columns stay crisp) */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 12 }}>
          <View style={{ minWidth: '100%' }}>
            <View
              style={[
                styles.tblHead,
                {
                  backgroundColor: theme === 'bold' ? '#12263A' : palette.softBg,
                  borderBottomColor: palette.accent,
                  borderTopColor: palette.border,
                },
              ]}
            >
              <Text style={[styles.th, { width: 26, color: theme === 'bold' ? '#FFF' : palette.accent }]}>#</Text>
              <Text style={[styles.th, { width: 135, color: theme === 'bold' ? '#FFF' : palette.accent }]}>Item</Text>
              <Text style={[styles.th, { width: 70, color: theme === 'bold' ? '#FFF' : palette.accent }]}>HSN/SAC</Text>
              <Text style={[styles.th, { width: 55, textAlign: 'right', color: theme === 'bold' ? '#FFF' : palette.accent }]}>Qty</Text>
              <Text style={[styles.th, { width: 68, textAlign: 'right', color: theme === 'bold' ? '#FFF' : palette.accent }]}>Rate</Text>
              <Text style={[styles.th, { width: 46, textAlign: 'right', color: theme === 'bold' ? '#FFF' : palette.accent }]}>GST</Text>
              <Text style={[styles.th, { width: 76, textAlign: 'right', color: theme === 'bold' ? '#FFF' : palette.accent }]}>Total</Text>
            </View>
            {invoice.items.map((line, i) => {
              const rate = Number((line as { rate?: number }).rate ?? line.unitPrice ?? 0);
              const codeLabel = line.itemType === 'service' ? line.sacCode || line.hsnCode || '-' : line.hsnCode || '-';
              return (
                <View key={line.id || i} style={styles.tblRow}>
                  <Text style={[styles.td, { width: 26, color: BG_COLORS.muted }]}>{i + 1}</Text>
                  <Text style={[styles.td, { width: 135, fontWeight: '700', color: BG_COLORS.navy }]} numberOfLines={2}>
                    {line.name}
                  </Text>
                  <Text style={[styles.td, { width: 70, color: BG_COLORS.muted }]}>{codeLabel}</Text>
                  <Text style={[styles.td, { width: 55, textAlign: 'right' }]}>{line.qty} {line.unit}</Text>
                  <Text style={[styles.td, { width: 68, textAlign: 'right' }]}>{formatINRCurrency(rate)}</Text>
                  <Text style={[styles.td, { width: 46, textAlign: 'right' }]}>{line.gstRate}%</Text>
                  <Text style={[styles.td, { width: 76, textAlign: 'right', fontWeight: '800', color: BG_COLORS.navy }]}>
                    {formatINRCurrency(line.total)}
                  </Text>
                </View>
              );
            })}
          </View>
        </ScrollView>

        {/* Bank + Live UPI QR (left) & Tax Summary (right) */}
        <View style={{ marginTop: 12, gap: 10 }}>
          {(showBank || qrXml) ? (
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
              {showBank ? (
                <View style={[styles.infoBox, { flex: 1, backgroundColor: palette.softBg, borderColor: palette.border }]}>
                  <Text style={[styles.boxTag, { color: palette.accent }]}>BANK TRANSFER DETAILS</Text>
                  {effBiz.bankName ? <Text style={styles.boxLine}>Bank: {effBiz.bankName}</Text> : null}
                  {effBiz.bankAccount ? <Text style={styles.boxLine}>A/C No: {effBiz.bankAccount}</Text> : null}
                  {effBiz.bankIFSC ? <Text style={styles.boxLine}>IFSC: {effBiz.bankIFSC}</Text> : null}
                  {effBiz.bankBranch ? <Text style={styles.boxLine}>Branch: {effBiz.bankBranch}</Text> : null}
                  {effBiz.upiId ? <Text style={styles.boxLine}>UPI: {effBiz.upiId}</Text> : null}
                </View>
              ) : null}

              {qrXml ? (
                <View style={[styles.infoBox, { alignItems: 'center', backgroundColor: '#FFFFFF', borderColor: palette.border }]}>
                  <SvgXml xml={qrXml} width={84} height={84} />
                  <Text style={[styles.boxTag, { color: palette.accent, marginTop: 4 }]}>Scan to Pay</Text>
                  <Text style={{ fontSize: 9.5, color: BG_COLORS.muted }} numberOfLines={1}>
                    {effBiz.upiId}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={[styles.infoBox, { backgroundColor: palette.softBg, borderColor: palette.border, gap: 4 }]}>
            <View style={styles.sumRow}>
              <Text style={styles.sumLbl}>Subtotal (Pre-Tax)</Text>
              <Text style={styles.sumVal}>{formatINRCurrency(subtotalVal)}</Text>
            </View>
            {discountVal > 0 ? (
              <View style={styles.sumRow}>
                <Text style={styles.sumLbl}>Discount</Text>
                <Text style={styles.sumVal}>-{formatINRCurrency(discountVal)}</Text>
              </View>
            ) : null}
            <View style={styles.sumRow}>
              <Text style={styles.sumLbl}>Taxable Amount</Text>
              <Text style={styles.sumVal}>{formatINRCurrency(invoice.taxableAmount)}</Text>
            </View>
            {invoice.cgst > 0 ? (
              <View style={styles.sumRow}>
                <Text style={styles.sumLbl}>CGST (Centre Tax)</Text>
                <Text style={styles.sumVal}>{formatINRCurrency(invoice.cgst)}</Text>
              </View>
            ) : null}
            {invoice.sgst > 0 ? (
              <View style={styles.sumRow}>
                <Text style={styles.sumLbl}>SGST (State Tax)</Text>
                <Text style={styles.sumVal}>{formatINRCurrency(invoice.sgst)}</Text>
              </View>
            ) : null}
            {invoice.igst > 0 ? (
              <View style={styles.sumRow}>
                <Text style={styles.sumLbl}>IGST (Integrated Tax)</Text>
                <Text style={styles.sumVal}>{formatINRCurrency(invoice.igst)}</Text>
              </View>
            ) : null}
            {invoice.roundOff !== 0 ? (
              <View style={styles.sumRow}>
                <Text style={styles.sumLbl}>Round Off</Text>
                <Text style={styles.sumVal}>{formatINRCurrency(invoice.roundOff)}</Text>
              </View>
            ) : null}
            <View style={[styles.grandRow, { borderTopColor: palette.accent }]}>
              <Text style={[styles.grandLbl, { color: palette.accent }]}>GRAND TOTAL</Text>
              <Text style={[styles.grandVal, { color: palette.accent }]}>{formatINRCurrency(invoice.grandTotal)}</Text>
            </View>
            <View style={styles.sumRow}>
              <Text style={{ fontSize: 11, color: BG_COLORS.green, fontWeight: '700' }}>
                Received: {formatINRCurrency(invoice.amountReceived)}
              </Text>
              <Text style={{ fontSize: 11, color: BG_COLORS.red, fontWeight: '800' }}>
                Balance Due: {formatINRCurrency(invoice.balanceDue)}
              </Text>
            </View>
          </View>
        </View>

        {/* Amount in Words */}
        {invoice.amountInWords ? (
          <View style={styles.wordsBox}>
            <Text style={{ fontSize: 10.5, color: BG_COLORS.navy }}>
              <Text style={{ fontWeight: '800', color: palette.accent }}>AMOUNT IN WORDS: </Text>
              {invoice.amountInWords}
            </Text>
          </View>
        ) : null}

        {/* Terms & Authorized Signature */}
        <View style={styles.footerSignRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.boxTag, { color: palette.accent }]}>TERMS & CONDITIONS</Text>
            <Text style={styles.boxLine}>{termsText}</Text>
            {invoice.notes ? <Text style={[styles.boxLine, { marginTop: 2 }]}>Note: {invoice.notes}</Text> : null}
          </View>
          <View style={{ alignItems: 'flex-end', minWidth: 120 }}>
            <Text style={{ fontSize: 10.5, fontWeight: '800', color: BG_COLORS.navy }}>
              for {effBiz.name}
            </Text>
            {effBiz.signatureUrl ? (
              <Image source={{ uri: effBiz.signatureUrl }} style={styles.sigImg} resizeMode="contain" />
            ) : (
              <View style={{ height: 28 }} />
            )}
            <Text style={{ fontSize: 9.5, color: BG_COLORS.muted, borderTopWidth: 1, borderTopColor: '#94A3B8', paddingTop: 2 }}>
              Authorized Signatory
            </Text>
          </View>
        </View>
      </View>

      {/* Separate PDF Generation, Share & Print Controls */}
      <BgCard style={{ gap: 10 }}>
        <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>PDF, Print & Document Actions</Text>
        {generatedPdf ? (
          <Text style={{ fontSize: 11.5, color: BG_COLORS.green, fontWeight: '700' }}>
            Ready: {generatedPdf.fileName} ({generatedPdf.theme} theme)
          </Text>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <PrimaryButton
              title="Generate PDF"
              loading={generating}
              icon={<Download size={15} color="#FFFFFF" />}
              onPress={handleGeneratePdf}
            />
          </View>
          <View style={{ flex: 1 }}>
            <OutlineButton
              title={sharing ? 'Sharing...' : 'Share PDF'}
              color={BG_COLORS.blue}
              icon={<Share2 size={15} color={BG_COLORS.blue} />}
              onPress={handleSharePdf}
            />
          </View>
        </View>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <OutlineButton
              title={printing ? 'Opening...' : 'Print'}
              color={BG_COLORS.navy}
              icon={<Printer size={15} color={BG_COLORS.navy} />}
              onPress={handlePrint}
            />
          </View>
          {invoice.balanceDue > 0 && invoice.status === 'Active' && can('create', 'banking') ? (
            <View style={{ flex: 1 }}>
              <OutlineButton
                title="Record Payment"
                color={BG_COLORS.green}
                icon={<Wallet size={15} color={BG_COLORS.green} />}
                onPress={() =>
                  router.push({
                    pathname: '/screens/payments-expenses',
                    params: { section: 'payment' },
                  })
                }
              />
            </View>
          ) : null}
        </View>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          {invoice.status === 'Active' && can('edit', 'sales') ? (
            <View style={{ flex: 1 }}>
              <OutlineButton
                title="Edit Document"
                color={BG_COLORS.blue}
                icon={<Pencil size={14} color={BG_COLORS.blue} />}
                onPress={() =>
                  router.push({
                    pathname: '/screens/create-invoice',
                    params: { editInvoiceId: invoice.id },
                  })
                }
              />
            </View>
          ) : null}

          {invoice.status === 'Active' && can('cancel', 'sales') ? (
            <View style={{ flex: 1 }}>
              <OutlineButton
                title={mutating ? 'Working...' : 'Cancel'}
                color={BG_COLORS.orange}
                icon={<XCircle size={14} color={BG_COLORS.orange} />}
                onPress={handleCancel}
              />
            </View>
          ) : null}
        </View>

        {can('delete_draft', 'sales') || can('delete_draft', 'purchases') ? (
          <OutlineButton
            title="Delete Document"
            color={BG_COLORS.red}
            icon={<Trash2 size={14} color={BG_COLORS.red} />}
            onPress={handleDelete}
          />
        ) : null}
      </BgCard>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  themeChip: {
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
  paperCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
    overflow: 'hidden',
  },
  classicStripe: {
    height: 6,
    backgroundColor: '#14689F',
    marginHorizontal: -14,
    marginTop: -14,
    marginBottom: 12,
  },
  paperHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  logoImg: {
    width: 44,
    height: 44,
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
  },
  bizTitle: { fontSize: 15, fontWeight: '800' },
  headerMeta: { fontSize: 10.5, marginTop: 1.5 },
  invNum: { fontSize: 12.5, fontWeight: '800', marginTop: 4 },
  infoBox: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 9,
  },
  boxTag: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  partyName: { fontSize: 12.5, fontWeight: '800', color: BG_COLORS.navy },
  boxLine: { fontSize: 10.5, color: BG_COLORS.muted, marginTop: 1 },
  tblHead: {
    flexDirection: 'row',
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderTopWidth: 1,
    borderBottomWidth: 2,
  },
  th: { fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  tblRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    alignItems: 'center',
  },
  td: { fontSize: 11, color: BG_COLORS.navy },
  sumRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sumLbl: { fontSize: 11.5, color: BG_COLORS.muted },
  sumVal: { fontSize: 11.5, fontWeight: '700', color: BG_COLORS.navy },
  grandRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1.5,
    paddingTop: 6,
    marginTop: 4,
  },
  grandLbl: { fontSize: 13.5, fontWeight: '800' },
  grandVal: { fontSize: 16, fontWeight: '800' },
  wordsBox: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 7,
    marginTop: 10,
  },
  footerSignRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginTop: 12,
    gap: 12,
  },
  sigImg: { width: 90, height: 34, marginVertical: 4 },
});
