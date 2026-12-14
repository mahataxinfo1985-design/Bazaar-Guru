# Phase 2 & 3 Production Deployment Guide

**Project:** Bazaar-Guru (`invoicepro`)  
**Remote Supabase Status:** Migrations prepared locally (`supabase/migrations/20261212`..`2026121502`), **NOT executed against remote production**.

---

## 1. Deployment Sequence

1. **Apply Ordered SQL Migrations (Staging First, Then Production):**
   - `20261212_phase1_base_schema.sql`
   - `20261213_hsn_master_and_vyb.sql`
   - `20261214_hsn_sac_master_tables.sql`
   - `2026121401_phase1_roles_and_actor_columns.sql`
   - `2026121402_phase1_security_definer_helpers_and_membership_rls.sql`
   - `2026121403_phase1_business_ownership_and_provisioning.sql`
   - `2026121404_phase1_tenant_and_audit_rls.sql`
   - `2026121501_phase2_organizations_and_multi_business.sql`
   - `2026121502_phase3_team_invitations_and_otp.sql`
2. **Backfill Pre-Existing Production Users (3 accounts in `auth.users`):**
   - Ensure each existing user has a `businesses`, `business_members (role='owner', is_active=TRUE)`, and `profiles.active_business_id` row.
   - Seed `hsn_master` & `sac_master` (`server/hsn/supabaseHsnImporter.ts`).
3. **Configure Server Environment Variables:**
   - Set `APP_URL` to deployed web origin (`https://bazaar-guru.onrender.com` or custom domain).
   - Set `RESEND_API_KEY` + verified `EMAIL_FROM` for live Email Invitations.
   - Set `TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN` + `TWILIO_FROM_NUMBER` for live SMS OTP Invitations.
4. **Live Smoke Verification Checklist:**
   - Sign in as Owner -> create Business #2 -> switch Business #1 <-> #2 -> confirm isolated records.
   - Open Settings -> Team & RBAC -> invite colleague via email -> verify Resend delivery -> open `/?invite=...` in Incognito with recipient account -> verify acceptance + immediate access.
   - Revoke colleague in Settings -> verify next colleague API call returns `403`.
