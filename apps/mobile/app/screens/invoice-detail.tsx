import React, { useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Share2, XCircle } from 'lucide-react-native';
import {
  buildUpiPaymentUri,
  formatINRCurrency,
  resolveEffectiveBusinessProfile,
  type InvoiceTheme,
} from '@business-rules';
import { useAuthBusiness } from '../../providers/AuthBusinessProvider';
import { useWorkspaceData } from '../../hooks/useWorkspaceData';
import { mobileApi } from '../../lib/api';
import { generateAndShareInvoicePdf } from '../../services/invoicePdf';
import { BG_COLORS } from '../../theme/tokens';
import { Badge, BgCard, OutlineButton, PrimaryButton, ScreenShell } from '../../components/ui';

const THEMES: InvoiceTheme[] = ['classic', 'modern', 'compact', 'elegant', 'bold', 'monochrome'];

export default function InvoiceDetailScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { invoiceId } = useLocalSearchParams<{ invoiceId: string }>();
  const { activeBusinessId, isOnline, can } = useAuthBusiness();
  const { data } = useWorkspaceData();

  const [theme, setTheme] = useState<InvoiceTheme>('classic');
  const [busy, setBusy] = useState(false);

  const invoice = data?.invoices.find((i) => i.id === invoiceId);
  const party = invoice ? data?.parties.find((p) => p.id === invoice.partyId) : undefined;

  if (!invoice || !data) {
    return (
      <ScreenShell isOnline={isOnline}>
        <BgCard>
          <Text style={{ fontSize: 14, color: BG_COLORS.muted }}>Document not found.</Text>
        </BgCard>
      </ScreenShell>
    );
  }

  const effBiz = resolveEffectiveBusinessProfile(data.profile, data.bankAccounts);
  const upiUri = buildUpiPaymentUri(effBiz, invoice);

  const handleSharePdf = async () => {
    setBusy(true);
    try {
      await generateAndShareInvoicePdf({
        invoice,
        party,
        business: data.profile,
        bankAccounts: data.bankAccounts,
        theme,
      });
    } catch (err: any) {
      Alert.alert('PDF Failed', err?.message || 'Unable to generate PDF.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = () => {
    Alert.alert('Cancel Document?', 'This reverses inventory stock and marks the invoice Cancelled.', [
      { text: 'Keep Active', style: 'cancel' },
      {
        text: 'Cancel Invoice',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            await mobileApi.cancelDocument(invoice.id, 'Cancelled from mobile', (invoice as { version?: number }).version);
            await queryClient.invalidateQueries({ queryKey: ['bootstrap', activeBusinessId] });
            router.back();
          } catch (err: any) {
            Alert.alert('Cancel Failed', err?.message || 'Unable to cancel document.');
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  return (
    <ScreenShell isOnline={isOnline}>
      <BgCard style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.navy }}>
            #{invoice.invoiceNumber}
          </Text>
          <Badge
            label={invoice.status === 'Cancelled' ? 'Cancelled' : invoice.paymentStatus}
            tone={invoice.status === 'Cancelled' ? 'red' : invoice.paymentStatus === 'Paid' ? 'green' : 'orange'}
          />
        </View>
        <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>
          {party?.name || 'Walk-in Customer'}
        </Text>
        <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>
          {invoice.type} • Date: {invoice.date}
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingTop: 8, borderTopWidth: 1, borderTopColor: BG_COLORS.border }}>
          <Text style={{ fontSize: 13, color: BG_COLORS.muted }}>Grand Total</Text>
          <Text style={{ fontSize: 18, fontWeight: '800', color: BG_COLORS.orange }}>
            {formatINRCurrency(invoice.grandTotal)}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 12, color: BG_COLORS.muted }}>Balance Due</Text>
          <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.red }}>
            {formatINRCurrency(invoice.balanceDue)}
          </Text>
        </View>
      </BgCard>

      {/* Items Breakdown */}
      <BgCard style={{ gap: 8 }}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: BG_COLORS.navy }}>Items</Text>
        {invoice.items.map((line, i) => (
          <View key={line.id || i} style={{ borderTopWidth: 1, borderTopColor: BG_COLORS.border, paddingTop: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{line.name}</Text>
              <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.navy }}>{formatINRCurrency(line.total)}</Text>
            </View>
            <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
              {line.qty} {line.unit} × {formatINRCurrency((line as { rate?: number }).rate ?? line.unitPrice)} • {line.itemType === 'service' ? `SAC ${line.sacCode}` : `HSN ${line.hsnCode}`} • GST {line.gstRate}%
            </Text>
          </View>
        ))}
      </BgCard>

      {/* PDF Theme Selector & UPI QR status */}
      <BgCard style={{ gap: 10 }}>
        <Text style={{ fontSize: 13, fontWeight: '800', color: BG_COLORS.navy }}>PDF Theme & Share</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {THEMES.map((t) => (
            <TouchableOpacity
              key={t}
              onPress={() => setTheme(t)}
              style={[styles.themeChip, theme === t && { backgroundColor: BG_COLORS.blue, borderColor: BG_COLORS.blue }]}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: theme === t ? '#FFFFFF' : BG_COLORS.muted, textTransform: 'capitalize' }}>
                {t}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        {upiUri ? (
          <Text style={{ fontSize: 11, color: BG_COLORS.green, fontWeight: '600' }}>
            Embedded UPI Payment QR active ({effBiz.upiId})
          </Text>
        ) : (
          <Text style={{ fontSize: 11, color: BG_COLORS.muted }}>
            Add your UPI ID in Settings to automatically embed a payment QR on generated PDFs.
          </Text>
        )}

        <PrimaryButton
          title="Generate & Share PDF"
          loading={busy}
          icon={<Share2 size={15} color="#FFFFFF" />}
          onPress={handleSharePdf}
        />

        {invoice.status === 'Active' && can('cancel', 'sales') ? (
          <OutlineButton
            title="Cancel Document"
            color={BG_COLORS.red}
            icon={<XCircle size={15} color={BG_COLORS.red} />}
            onPress={handleCancel}
          />
        ) : null}
      </BgCard>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  themeChip: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surfaceSoft,
  },
});
