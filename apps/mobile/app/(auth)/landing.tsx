import React, { useState } from 'react';
import {
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  ArrowRight,
  BadgeIndianRupee,
  BookOpen,
  Camera,
  ChevronDown,
  ChevronUp,
  Landmark,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
} from 'lucide-react-native';
import { BG_COLORS } from '../../theme/tokens';
import { BgCard, OutlineButton, PrimaryButton } from '../../components/ui';

const FEATURES = [
  {
    icon: BadgeIndianRupee,
    title: 'GST Invoicing & Sales',
    desc: 'Tax Invoices, Quotations, Delivery Challans, and Credit Notes with automated CGST, SGST, IGST & UPI QR PDFs.',
  },
  {
    icon: ShoppingCart,
    title: 'Purchase & Inventory',
    desc: 'Purchase Bills, Orders, Debit Notes, HSN/SAC master checks, barcode camera lookup, and live stock tracking.',
  },
  {
    icon: BookOpen,
    title: 'Double-Entry Accounting',
    desc: 'Automated Daybook, Trial Balance, P&L Statement, Party Ledgers, and Receivable/Payable Ageing.',
  },
  {
    icon: Landmark,
    title: 'Banking & UPI Collections',
    desc: 'Payment In/Out vouchers allocated to open invoices, multi-bank tracking, and embedded dynamic UPI QR codes.',
  },
  {
    icon: Camera,
    title: 'Receipt Capture & Barcode',
    desc: 'Scan supplier bills and product barcodes natively with device camera hardware—syncing directly to cloud storage.',
  },
  {
    icon: RefreshCw,
    title: 'Automatic Cloud Sync',
    desc: 'Every invoice, payment, customer, and stock change saves directly to your shared business cloud workspace.',
  },
];

const STEPS = [
  {
    num: '01',
    title: 'Configure Business Profile',
    desc: 'Set up your trade name, corporate GSTIN, state code, and bank/UPI details once across web & mobile.',
  },
  {
    num: '02',
    title: 'Create Bills & Track Stock',
    desc: 'Scan barcodes or pick HSN/SAC-verified items, compute GST automatically, and share themed A4 PDFs.',
  },
  {
    num: '03',
    title: 'Collaborate & Track Reports',
    desc: 'Invite staff via email with strict role permissions and prepare offline GSTR-1/3B, GSTR-2B recon, ledgers & cash flow.',
  },
];

const FAQS = [
  {
    q: 'Are mobile and web accounts connected?',
    a: 'Yes. Both Bazaar-Guru web and mobile sign in with the same account and access your exact same cloud business workspace in real time.',
  },
  {
    q: 'How is CGST, SGST/UTGST, or IGST calculated?',
    a: 'The shared GST engine compares your business state with the customer/supplier Place of Supply—splitting intrastate tax into CGST + SGST/UTGST and interstate tax into IGST.',
  },
  {
    q: 'Can employees have restricted permissions?',
    a: 'Yes. Business owners and admins can invite Accountants, Sales Staff, Purchase Managers, Inventory Managers, Cashiers, and Viewers via email.',
  },
  {
    q: 'Are dynamic UPI QR codes included on invoices?',
    a: 'Whenever your business UPI ID is configured, Bazaar-Guru generates and embeds an invoice-specific UPI payment QR code inside shared PDFs.',
  },
];

export default function MobileLandingScreen() {
  const router = useRouter();
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <SafeAreaView style={styles.safe}>
      {/* Sticky Top Header */}
      <View style={styles.topBar}>
        <Image
          source={require('../../assets/logo.png')}
          style={styles.logo}
        />
        <View style={styles.topActions}>
          <TouchableOpacity
            onPress={() => router.push('/(auth)/login')}
            style={styles.loginBtn}
            accessibilityRole="button"
            accessibilityLabel="Sign In"
          >
            <Text style={styles.loginBtnText}>Sign In</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => router.push('/(auth)/register')}
            style={styles.startBtn}
            accessibilityRole="button"
            accessibilityLabel="Get Started"
          >
            <Text style={styles.startBtnText}>Get Started</Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Hero Card */}
        <View style={styles.heroBox}>
          <View style={styles.trustPill}>
            <ShieldCheck size={14} color={BG_COLORS.blueDark} />
            <Text style={styles.trustPillText}>GST Compliant • Cloud-First • Web + Mobile</Text>
          </View>

          <Text style={styles.heroTitle}>
            GST Billing, Inventory & Cloud Accounting Built for Indian Businesses
          </Text>
          <Text style={styles.heroDesc}>
            Create GST invoices with UPI QR PDFs, scan barcodes, capture expense receipts, manage multi-branch customers, and stay synced with your desktop office.
          </Text>

          <View style={styles.ctaStack}>
            <PrimaryButton
              title="Get Started Free"
              icon={<ArrowRight size={16} color="#FFFFFF" />}
              onPress={() => router.push('/(auth)/register')}
            />
            <OutlineButton
              title="Sign In to Existing Business"
              onPress={() => router.push('/(auth)/login')}
            />
          </View>
        </View>

        {/* Core Modules */}
        <Text style={styles.sectionTitle}>Everything Inside Bazaar-Guru Mobile</Text>
        <View style={{ gap: 10 }}>
          {FEATURES.map((f) => {
            const Icon = f.icon;
            return (
              <BgCard key={f.title} style={styles.featureCard}>
                <View style={styles.featureIconWrap}>
                  <Icon size={20} color={BG_COLORS.blue} />
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={styles.featureTitle}>{f.title}</Text>
                  <Text style={styles.featureDesc}>{f.desc}</Text>
                </View>
              </BgCard>
            );
          })}
        </View>

        {/* How It Works */}
        <Text style={[styles.sectionTitle, { marginTop: 8 }]}>Simple 3-Step Workflow</Text>
        <BgCard style={{ gap: 12 }}>
          {STEPS.map((s) => (
            <View key={s.num} style={styles.stepRow}>
              <View style={styles.stepBadge}>
                <Text style={styles.stepNum}>{s.num}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.featureTitle}>{s.title}</Text>
                <Text style={styles.featureDesc}>{s.desc}</Text>
              </View>
            </View>
          ))}
        </BgCard>

        {/* FAQ */}
        <Text style={[styles.sectionTitle, { marginTop: 8 }]}>Frequently Asked Questions</Text>
        <View style={{ gap: 8 }}>
          {FAQS.map((item, idx) => {
            const expanded = openFaq === idx;
            return (
              <BgCard key={item.q}>
                <TouchableOpacity
                  onPress={() => setOpenFaq(expanded ? null : idx)}
                  style={styles.faqHeader}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  accessibilityLabel={item.q}
                >
                  <Text style={styles.faqQ}>{item.q}</Text>
                  {expanded ? (
                    <ChevronUp size={16} color={BG_COLORS.muted} />
                  ) : (
                    <ChevronDown size={16} color={BG_COLORS.muted} />
                  )}
                </TouchableOpacity>
                {expanded ? <Text style={styles.faqA}>{item.a}</Text> : null}
              </BgCard>
            );
          })}
        </View>

        {/* Bottom CTA Footer */}
        <BgCard style={styles.footerCard}>
          <Text style={styles.footerTitle}>Ready to simplify GST billing & accounting?</Text>
          <Text style={styles.footerSub}>
            Sign in with your Bazaar-Guru account or register a new business in seconds.
          </Text>
          <PrimaryButton
            title="Create Free Account"
            onPress={() => router.push('/(auth)/register')}
          />
          <TouchableOpacity
            onPress={() => router.push('/(auth)/login')}
            style={{ alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingVertical: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Already registered? Sign In"
          >
            <Text style={{ fontSize: 13, fontWeight: '700', color: BG_COLORS.blue }}>
              Already registered? Sign In →
            </Text>
          </TouchableOpacity>
        </BgCard>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: BG_COLORS.background },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: BG_COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: BG_COLORS.border,
  },
  logo: { width: 132, height: 42, resizeMode: 'contain' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  loginBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    backgroundColor: BG_COLORS.surface,
    justifyContent: 'center',
  },
  loginBtnText: { fontSize: 12, fontWeight: '700', color: BG_COLORS.navy },
  startBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: BG_COLORS.orange,
    justifyContent: 'center',
  },
  startBtnText: { fontSize: 12, fontWeight: '700', color: BG_COLORS.white },
  scrollContent: { padding: 16, gap: 14, paddingBottom: 32 },
  heroBox: {
    backgroundColor: BG_COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BG_COLORS.border,
    padding: 18,
    gap: 12,
  },
  trustPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    backgroundColor: BG_COLORS.blueSoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  trustPillText: { fontSize: 11, fontWeight: '700', color: BG_COLORS.blueDark },
  heroTitle: { fontSize: 22, lineHeight: 28, fontWeight: '800', color: BG_COLORS.navy },
  heroDesc: { fontSize: 13, lineHeight: 19, color: BG_COLORS.muted },
  ctaStack: { gap: 10, marginTop: 4 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: BG_COLORS.navy },
  featureCard: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  featureIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: BG_COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  featureTitle: { fontSize: 14, fontWeight: '800', color: BG_COLORS.navy },
  featureDesc: { fontSize: 12, lineHeight: 17, color: BG_COLORS.muted },
  stepRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  stepBadge: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#FFF0DD',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNum: { fontSize: 12, fontWeight: '800', color: BG_COLORS.orange },
  faqHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, minHeight: 44 },
  faqQ: { flex: 1, fontSize: 13, fontWeight: '700', color: BG_COLORS.navy },
  faqA: { fontSize: 12, lineHeight: 18, color: BG_COLORS.muted, marginTop: 8 },
  footerCard: { backgroundColor: '#FFFBF3', gap: 10, marginTop: 6 },
  footerTitle: { fontSize: 16, fontWeight: '800', color: BG_COLORS.navy },
  footerSub: { fontSize: 12, color: BG_COLORS.muted, lineHeight: 17 },
});
