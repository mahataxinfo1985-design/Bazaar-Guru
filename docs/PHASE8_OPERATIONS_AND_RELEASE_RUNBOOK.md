# Bazaar-Guru Phase 8 — System Inventory, Environment Separation & Operations Runbook

## 1. System Inventory & Integration Boundaries (`8.1`)

| Layer | Implementation | Key Paths |
|---|---|---|
| **Desktop Web Client** | React 19 + Vite 6 + Tailwind 4 web application sharing TypeScript types and calculators | `src/`, `index.html`, `vite.config.ts` |
| **Mobile Client** | Expo ~58.1 (`expo-router`, React Native 0.88, React Query v5, Zustand, Reanimated) supporting Android, iOS, and Expo Web | `apps/mobile/app/`, `apps/mobile/components/`, `apps/mobile/providers/` |
| **Shared Packages** | Single source of truth for GST math, accounting/inventory/banking rules, AES-256-GCM backup crypto, GSTIN/HSN validation, RBAC permissions, and API client | `packages/business-rules/`, `packages/backup-crypto/`, `packages/validation/`, `packages/permissions/`, `packages/api-client/` |
| **Express Backend** | Authoritative transaction, sequence allocation, RBAC enforcement, HSN/SAC validation, GST compliance, backup/restore, and OAuth bridge layer | `server.ts`, `server/routes/`, `server/services/`, `server/auth/` |
| **Database, Auth, Storage, Realtime** | Supabase PostgreSQL (authoritative business store with RLS), Supabase Auth (JWT), private Supabase Storage (client portal attachments), Supabase Realtime | `server/lib/supabaseAdmin.ts`, `src/lib/supabase.ts`, `apps/mobile/lib/supabase.ts`, `supabase/migrations/` |
| **External Transactional Email** | Brevo HTTP v3 email API (server-side only) for branded email team invitations | `server/services/emailProvider.ts` |
| **Exports, PDF & Backups** | Desktop PDF (`jspdf`), Mobile PDF (`expo-print` + `expo-sharing`), Excel/CSV (`xlsx`), encrypted `.invbak` + `.sha256` sidecar, genuine SQLite `.vyb` ZIP | `packages/backup-crypto/`, `server/vyb/`, `apps/mobile/services/invoicePdf.ts` |
| **Client Beta Distribution** | Static staging beta landing page bundled into `dist/beta/index.html` and served at `/beta/` | `public/beta/index.html` |
| **CI/CD & EAS Profiles** | GitHub Actions workflows + EAS `development`, `preview`, `production` build profiles | `.github/workflows/ci.yml`, `mobile-preview.yml`, `production-release.yml`, `apps/mobile/eas.json` |

---

## 2. Environment Separation (`8.7`)

| Environment | Purpose | Backend / DB | Mobile `EXPO_PUBLIC_ENV` | Safety Guard |
|---|---|---|---|---|
| **Development** | Local developer testing (`npm run dev`, Expo Go / dev client) | Local Express + Dev/Sandbox Supabase | `development` | `.env` files ignored in `.gitignore`; never use prod admin keys locally |
| **Preview / Staging** | Internal QA & client beta testing (`development` / `staging` branches) | Isolated staging backend & staging Supabase project | `staging` | `resolveMobileEnvironment()` & `scripts/validate-env.mjs` reject localhost and reject `https://bazaar-guru.onrender.com` |
| **Production** | Live financial records (`main` branch, manual release gate only) | Production Render backend + Production Supabase | `production` | Rejects `localhost` / `127.0.0.1` / `staging` endpoints; `getSupabaseAdmin()` requires server env vars without hardcoded fallback |

Run pre-build hygiene verification anytime:

```powershell
npm run validate:env
# On server/production deploy hosts (requires SUPABASE_URL + SUPABASE_SECRET_KEY):
npm run validate:env -- --strict-server
```

---

## 3. OTA Updates vs. Native Binary Policy (`8.9`)

- `apps/mobile/app.json` configures `"runtimeVersion": { "policy": "appVersion" }`, and `apps/mobile/eas.json` defines separate `"channel"` values (`development`, `preview`, `production`).
- **Current status:** `expo-updates` is **not** installed in `apps/mobile/package.json`. Therefore OTA updates are **not active**, and every client beta or production release requires an EAS APK/AAB build (`preview` or `production`).
- **When `expo-updates` is added later:**
  - Pure JS/TS UI and asset fixes on the same `version` (`runtimeVersion`) may target only the matching channel (`eas update --channel preview` for staging; never push unverified updates straight to `production`).
  - **New native binary ALWAYS required for:** `expo` SDK upgrades, adding/removing native plugins or permissions in `app.json` (`expo-camera`, `expo-local-authentication`, `expo-secure-store`, `expo-splash-screen`, `expo-notifications`, etc.), icon/splash native changes, or `package.json` native dependency updates.

---

## 4. Operational Runbooks (`8.11`)

### 4.1 Backend Restart, Monitoring & Health Verification
1. Restart backend service cleanly (`npm start` runs `node dist/server.cjs`, or trigger Render service restart).
2. Every Express response carries an `x-request-id` correlation header; unhandled errors and malformed JSON payloads emit structured `[Bazaar-Guru API Error]` JSON logs with `Bearer` tokens redacted (`server.ts`), and Mobile screen render crashes are caught by the root `ErrorBoundary` in `apps/mobile/app/_layout.tsx`.
3. Verify core health and master data availability:
   - `GET /api/health` -> HTTP `200` `{ status: "ok", ... }`
   - `GET /api/hsn/status` -> HTTP `200` confirming HSN/SAC SQLite master counts
   - `GET /beta/` -> HTTP `200` serving the staging client beta information page

### 4.2 Safe Database Migration Verification
1. Back up target Supabase PostgreSQL database before applying SQL migrations from `supabase/migrations/`.
2. Never run `TRUNCATE`, `DROP TABLE`, or table-reset scripts against production business tables.
3. Verify RLS policies remain enabled on every tenant-scoped table (`parties`, `items`, `invoices`, `expenses`, `journal_entries`, `business_members`, `client_documents`, etc.).

### 4.3 Preview APK Generation & Client Beta Distribution (`8.10`)
1. Confirm GitHub repository secrets for staging (`EXPO_TOKEN`, `STAGING_API_URL`, `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_ANON_KEY`) are populated.
2. Push to `staging` (or run GitHub Actions **Mobile Staging Preview Build** manually with changelog notes).
3. Verify the workflow validates staging isolation (`npm run validate:env` with `EXPO_PUBLIC_ENV=staging`) and triggers `eas build --platform android --profile preview`.
4. Update the generated EAS internal APK URL in `public/beta/index.html` (or distribute the EAS internal share link/QR) and confirm no production URLs/keys appear.

### 4.4 Production Release (Manual Gate Only)
1. Merge verified changes into `main` after `Bazaar-Guru CI Pipeline` passes all checks (`validate:env`, `lint`, `test:gst`, `test`, `build`, mobile `lint`, `expo-doctor`, `expo export`).
2. Manually run `.github/workflows/production-release.yml` (`workflow_dispatch`).
3. Verify the `verify_release_candidate` job passes completely; then review and approve the `production` GitHub Environment deployment gate.
4. Build production bundles (`npm run build`, and optionally EAS `production` AAB). **Never enable `--auto-submit`**; perform Google Play Console / App Store Connect uploads only after device verification on release candidates.

### 4.5 Rollback Procedure
1. **Backend / Desktop Web:** Re-deploy the previous known-good commit or previous `bazaar-guru-release-<tag>` `dist/` artifact in Render/hosting. If a schema migration introduced an issue, apply a forward-safe compensating migration — never destroy live rows.
2. **Mobile:** Unpublish / hold the Play Console or App Store phased rollout, distribute the previous stable signed build, and advise staging beta users to reinstall the prior `preview` APK tag.
