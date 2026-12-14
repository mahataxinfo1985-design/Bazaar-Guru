# Bazaar-Guru Mobile Application — Environment, Deep Links & Build Guide

This guide covers configuring and building the native Android & iOS applications in `apps/mobile` while keeping the web app (`src/`), Express API (`server/`), and Supabase PostgreSQL project unchanged.

---

## 1. Environment Variables (`apps/mobile/.env`)

Copy `apps/mobile/.env.example` to `apps/mobile/.env` (never commit `.env` to Git):

```env
EXPO_PUBLIC_SUPABASE_URL=https://lftbzabnaxvnhbamyhot.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<your_supabase_publishable_anon_key>
EXPO_PUBLIC_API_URL=https://bazaar-guru.onrender.com
```

### Security Rules
- **NEVER** place `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `BREVO_API_KEY`, or Postgres connection strings inside `apps/mobile/.env` or any `EXPO_PUBLIC_*` variable. All `EXPO_PUBLIC_*` variables are embedded in client binaries.
- All mobile sessions are persisted encrypted via `expo-secure-store` (chunked safely under the 2048-byte Keychain/Keystore limit) rather than unencrypted `AsyncStorage`.

---

## 2. Supabase Authentication Redirect URIs

In **Supabase Dashboard → Authentication → URL Configuration → Redirect URLs**, add:

- `bazaarguru://auth/callback` (Native production & EAS build scheme)
- `bazaarguru://*` (Invitation & password recovery deep links)
- `exp://127.0.0.1:8081/--/auth/callback` (Local Expo Go LAN testing — replace IP when testing over Wi-Fi)

---

## 3. Database Migration & Render Backend Prerequisites

1. Execute the consolidated idempotent SQL repair/migration script in **Supabase SQL Editor**:
   `supabase/RUN_IN_SUPABASE_SQL_EDITOR.sql`
   This provisions:
   - `public.device_push_tokens` with `authenticated` + `service_role` RLS and GRANTs
   - `public.items` columns (`sku`, `barcode`, `category`, `reorder_level`, `is_active`) + barcode index
   - `public.businesses.settings_payload`
   - All Phase 1–7 workspace, invitation, customer hierarchy, and client portal RLS/functions.
2. Load the HSN/SAC workbook into Supabase PostgreSQL (from project root with `SUPABASE_SECRET_KEY` set):
   `npx tsx scripts/import_hsn_dataset.ts`
3. Verify Render Backend Environment Variables:
   - `SUPABASE_URL`
   - `SUPABASE_SECRET_KEY`
   - `APP_BASE_URL=https://bazaar-guru.onrender.com`
   - `BREVO_API_KEY`
   - `BREVO_SENDER_EMAIL`
   - `BREVO_SENDER_NAME`

---

## 4. Development & Store Build Commands (`apps/mobile`)

Run all commands inside `apps/mobile`:

### Local Typecheck & Metro Bundle Export Verification
```bash
npx tsc --noEmit
npx expo export --platform android --platform ios
```

### Local Simulator / Device Development Client
```bash
npm start
# Press 'a' for Android Emulator (requires Android Studio + SDK)
# Press 'i' for iOS Simulator (requires macOS + Xcode)
```

### EAS Cloud Builds (Android APK / Play Store AAB & iOS TestFlight IPA)
Ensure `eas-cli` is installed (`npm install -g eas-cli`) and signed in (`eas login`):

```bash
# Development client APK (internal testing)
eas build --profile development --platform android

# Internal preview APK (sideloadable Android APK)
eas build --profile preview --platform android

# Production Google Play AAB
eas build --profile production --platform android

# iOS Simulator / TestFlight IPA
eas build --profile development --platform ios
eas build --profile production --platform ios
```

---

## 5. Pre-Release Manual Store Checklist

1. Configure Apple Developer Team & APNs push key for iOS `eas build` (`com.bazaarguru.app`).
2. Configure Android Google Services / FCM push credentials for Expo Push Notifications (`com.bazaarguru.app`).
3. Verify Google OAuth round-trip on a physical Android device & iPhone via `bazaarguru://auth/callback`.
4. Verify Camera barcode scanning, receipt photo capture, Biometric Unlock, and Share Sheet PDF output on physical Android + iOS devices.
5. Verify cross-device live sync: create an invoice on mobile and confirm immediate appearance in web desktop dashboard, and vice versa.
