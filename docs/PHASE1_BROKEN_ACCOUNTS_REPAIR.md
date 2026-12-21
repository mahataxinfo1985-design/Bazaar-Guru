# Phase 1 Broken Accounts Diagnostic & Proposed Safe Repair (`docs/PHASE1_BROKEN_ACCOUNTS_REPAIR.md`)

> **CRITICAL SAFETY NOTICE:**
> Per `docs/MASTER_SPEC.md` (Phase 1): *"Check for accounts already broken by this bug and propose a safe repair; do not run it without my approval."*
> - Local workspace does not contain live staging/production Supabase credentials (`.env` absent), so live row counts are unconfirmed (**Hypothesis**).
> - **Do NOT execute any `UPDATE` / `DELETE` / data repair SQL automatically.** Run Section 1 (read-only diagnostics) on staging first, review exact returned rows with the project owner, back up the database, and apply only the approved non-destructive steps in Section 2.

---

## 1. Read-Only Diagnostic Queries (Safe to Run on Staging/Production)

Run these `SELECT` queries in the Supabase SQL Editor to identify accounts impacted by pre-Phase-1 registration, normalization, trigger race, or invite bugs:

```sql
-- A. Users with un-normalized emails (whitespace or uppercase) in auth.users or public.profiles
SELECT
  au.id AS user_id,
  au.email AS auth_email,
  p.email AS profile_email,
  LOWER(BTRIM(au.email)) AS normalized_email,
  au.email_confirmed_at,
  au.created_at
FROM auth.users au
LEFT JOIN public.profiles p ON p.id = au.id
WHERE au.email <> LOWER(BTRIM(au.email))
   OR (p.email IS NOT NULL AND p.email <> LOWER(BTRIM(au.email)));

-- B. Users missing a profile, missing any active business membership, or pointing to a stale active_business_id
SELECT
  au.id AS user_id,
  au.email,
  au.email_confirmed_at,
  p.id AS profile_id,
  p.active_business_id,
  COUNT(bm.id) FILTER (WHERE bm.is_active = TRUE AND bm.revoked_at IS NULL) AS active_memberships
FROM auth.users au
LEFT JOIN public.profiles p ON p.id = au.id
LEFT JOIN public.business_members bm ON bm.user_id = au.id
GROUP BY au.id, au.email, au.email_confirmed_at, p.id, p.active_business_id
HAVING p.id IS NULL
    OR COUNT(bm.id) FILTER (WHERE bm.is_active = TRUE AND bm.revoked_at IS NULL) = 0
    OR (
      p.active_business_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.business_members bm2
        WHERE bm2.user_id = au.id
          AND bm2.business_id = p.active_business_id
          AND bm2.is_active = TRUE
          AND bm2.revoked_at IS NULL
      )
    );

-- C. Invited employees or client-portal users who mistakenly received a blank auto-created owner business
SELECT
  au.id AS user_id,
  au.email,
  b.id AS owned_business_id,
  b.name AS owned_business_name,
  b.created_at AS biz_created_at,
  COALESCE(bi_pending.cnt, 0) AS pending_or_accepted_invites,
  COALESCE(cba.cnt, 0) AS client_access_grants,
  (SELECT COUNT(*) FROM public.invoices i WHERE i.business_id = b.id) AS invoice_count,
  (SELECT COUNT(*) FROM public.parties pt WHERE pt.business_id = b.id) AS party_count,
  (SELECT COUNT(*) FROM public.items it WHERE it.business_id = b.id) AS item_count,
  (SELECT COUNT(*) FROM public.expenses ex WHERE ex.business_id = b.id) AS expense_count,
  (SELECT COUNT(*) FROM public.journal_entries je WHERE je.business_id = b.id) AS journal_count,
  (SELECT COUNT(*) FROM public.payment_vouchers pv WHERE pv.business_id = b.id) AS voucher_count
FROM auth.users au
JOIN public.business_members bm ON bm.user_id = au.id AND bm.role = 'owner' AND bm.is_active = TRUE
JOIN public.businesses b ON b.id = bm.business_id
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS cnt
  FROM public.business_invitations bi
  WHERE bi.invited_email IS NOT NULL
    AND LOWER(BTRIM(bi.invited_email)) = LOWER(BTRIM(au.email))
    AND bi.status IN ('pending', 'accepted')
) bi_pending ON TRUE
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS cnt
  FROM public.client_business_access c
  WHERE (c.user_id = au.id OR LOWER(BTRIM(c.client_email)) = LOWER(BTRIM(au.email)))
    AND c.access_status IN ('active', 'pending')
) cba ON TRUE
WHERE COALESCE(bi_pending.cnt, 0) > 0 OR COALESCE(cba.cnt, 0) > 0
ORDER BY b.created_at DESC;
```

---

## 2. Proposed Safe, Non-Destructive Repair Plan (Requires Explicit Approval)

Once diagnostic output is reviewed on staging/production:

1. **Backfill Missing Profiles & Repair Stale `active_business_id` (Non-destructive):**
   - For users in Query B who already have `>= 1` active `business_members` row but `profiles.id IS NULL` or invalid `active_business_id`, upsert `profiles` setting `active_business_id` to their earliest valid membership and `email = LOWER(BTRIM(au.email))`.
2. **Provision One Owner Workspace for Confirmed Standalone Owners Stuck Without Any Business (Non-destructive):**
   - Only for users in Query B who have `0` active memberships AND `0` pending/accepted `business_invitations` AND `0` `client_business_access` rows: call the same owner provisioning logic (1 `businesses` row + 1 `business_members(role='owner')` row + `profiles.active_business_id`).
3. **Preserve First, Isolate Safely for Invited Employees With Stray Empty Businesses (Never Drop Unchecked Data):**
   - For rows returned by Query C where ALL 6 transaction counts (`invoice_count`, `party_count`, `item_count`, `expense_count`, `journal_count`, `voucher_count`) AND `bank_accounts` / `cash_accounts` / other sub-tables are strictly `0`, AND the user also holds an accepted team membership (or client portal grant):
     - **Option 1 (Safest / Non-destructive default):** Repoint `profiles.active_business_id` to their invited employer business so they land directly in the right workspace, leaving the empty shell dormant or marking it archived after owner sign-off.
     - **Option 2 (Cleanup upon explicit approval):** Only after confirming 0 records across all dependent tables, deactivate the stray `business_members` row and archive/remove the empty auto-generated business IDs explicitly listed by ID.
4. **Prevent Re-login Lockouts (`Email not confirmed` / Case mismatch):**
   - Note: With `2026122101` + updated Web/Mobile clients, both `signUp` and `signIn` normalize `LOWER(BTRIM(email))`, and `/api/auth/ensure-workspace` automatically recovers race conditions safely on next login. Never auto-confirm unverified emails in SQL (`auth.users.email_confirmed_at`) without explicit admin review.
