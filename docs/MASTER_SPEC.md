# Bazaar-Guru: Antigravity phase prompts

## Setup (once)

1. Save your full master spec in the repo as `docs/MASTER_SPEC.md`. Each prompt points to its sections, so no detail is lost.
2. Work on a new git branch and a **staging copy** of Supabase. Do not give the agent production credentials.
3. Add the Rules block below as a workspace rule in Antigravity.
4. Use Planning mode. Review the implementation plan before approving it.
5. Run one phase per conversation. Commit only after you have checked the gate yourself.

## Rules (workspace rule)

```text
Project: Bazaar-Guru / Invoice Pro, an existing app. Never rebuild it. Full spec: docs/MASTER_SPEC.md. Sections 2 and 19 always apply.

Data safety
- Never reset a database, drop tables, delete or mock records, or do destructive restores.
- Migrations must be backward compatible, reviewed for effect on existing data, and tested on staging first.
- Never silently change historical invoices, numbers, references or accounting entries.
- Use database transactions for multi-record writes. No duplicate journal entries.

Security
- Never bypass RLS. Never put service-role or encryption keys in web or mobile code.
- The backend checks authentication, business membership and permission on every operation.

Architecture
- Desktop + mobile -> shared backend and business logic -> Supabase (single source of truth).
- One GST engine, decimal-safe money maths. No calculation copies in UI components.
- No new AI APIs, government APIs, paid services or infrastructure. If one seems necessary, stop and ask.
- Keep design: background #FFF8EC, orange #E0771A, blue #1F86CC, current logo, layout and navigation.

Working method
- Verify the real code and schema before assuming anything.
- Stay inside the current phase. Do not deploy.
- Fix root causes in backend/database, not only the UI.
- If a new table or field is added, update backup export, restore and the coverage matrix in docs/BACKUP_COVERAGE.md.
- Never mark a test passed unless it ran. End each phase by appending to docs/PROGRESS.md: files changed, migrations, tests run with output, what is not done. Then stop.
```

## Phase 0: Audit (no code changes)

```text
Read docs/MASTER_SPEC.md fully. Do NOT change application code.
1. Run existing tests, TypeScript checks and production builds. Record results.
2. Inspect migrations, the actual Supabase schema, RLS policies and triggers.
3. Trace each workflow in section 2.1 from UI to database.
4. Find broken API contracts, duplicate business logic and data compatibility risks.
Write docs/AUDIT.md with the table from section 2.2, exact files responsible, and a root cause for each issue. Label anything unconfirmed as a hypothesis.
Create docs/BACKUP_COVERAGE.md using the matrix in section 7B plus any extra tables in the real schema.
Stop and wait for my review.
```
**Gate:** every issue names files and a root cause.

## Phase 1: Registration and login

```text
Implement section 3 of the spec, using docs/AUDIT.md.
Investigate email normalisation, username-to-email mapping, Supabase Auth settings, session persistence, token refresh, auth listeners and the race between user creation and business creation.
Required: register once -> one business, user is owner, lands in workspace; later login works with the same password. If email confirmation is on, show a clear confirmation flow. Invited employees must not get an empty business. Never store passwords yourself.
Check for accounts already broken by this bug and propose a safe repair; do not run it without my approval.
Test every case in section 3E, including mobile and Expo Web.
```
**Gate:** new account logs in again without a password reset.

## Phase 2: Permissions and business isolation

```text
Implement section 15. Audit RLS and backend authorization for customers, invoices, payments, attachments, reports and backups.
Write tests where a Business A user changes IDs in API requests to reach Business B data. All must fail. Also test role permissions.
```
**Gate:** all cross-business tests are refused.

## Phase 3: Two invoice modes

```text
Implement section 4. Add a selector: "Non-Inventory Invoice" (default) and "Inventory-Linked Invoice". Store the mode on the invoice; never infer it.
Non-inventory: catalogue or custom items, no stock check, no stock change, no purchase invoice needed.
Inventory-linked: validate stock by godown, deduct on posting, record movements and valuation entries, block overselling unless the business enables negative stock.
Both: correct GST, sales journals, customer outstanding, payments, returns, audit history, desktop and mobile. Editing, duplicating, cancelling or reversing must not duplicate journals.
Propose how existing invoices get a mode without changing their stock or accounting history, and ask me before migrating.
```
**Gate:** one invoice of each mode, with stock and journal entries checked.

## Phase 4: Rate, line total and GST

```text
Implement section 10 in the shared GST engine.
Two entry modes: Quantity + Unit Rate, or Quantity + Line Total. Only the user's chosen input drives the calculation (no update loop).
Tax-exclusive: the entered total is the taxable value. Tax-inclusive: it is the final value and taxable value is back-calculated. Label the field accordingly.
Choose CGST+SGST/UTGST or IGST from supplier registration, place of supply and transaction type, not from "customer is outside Maharashtra". Support cess, discount and round-off.
Store the tax breakdown. Recalculate drafts only; never recalculate posted invoices.
Add unit tests for every edge case in section 10, including 10 qty, Rs 5,000 taxable, 18% -> rate 500, GST 900, total 5,900.
```
**Gate:** tests pass; web and mobile give identical figures.

## Phase 5: Customer workspace

```text
Implement section 5. Build a customer workspace with the profile fields in 5A, sections in 5B and actions in 5F.
Link records by business ID and party ID (plus branch/GSTIN), never by name. Filter and authorise in the backend.
One party can be both customer and supplier; do not duplicate it. Products, HSN, GST rates, banks and settings stay shared.
If existing data has duplicate or name-linked parties, report them and propose a mapping; do not merge without approval.
Test that Customer A never sees Customer B's records, including branch switching and direct API calls.
```
**Gate:** ledger reconciles for two test customers.

## Phase 6: Simple encrypted .invbak

```text
Implement section 6. Export downloads ONE .invbak file; import needs only that file plus confirmation. No passphrase or secret file.
AES-256-GCM, a random data key per backup, wrapped by a server-side master key (managed KMS if available, otherwise a protected server secret). Authenticate metadata, version the format, support key rotation.
Only authorised members with restore permission can decrypt. Never log keys or decrypted data.
Keep a legacy import path for old .invbak files (these may still need their passphrase and secret file).
Before coding, show me the design, including master key backup and recovery, and what happens when restoring into a different business or account.
```
**Gate:** one file exports; it is unreadable in a text editor; an unauthorised user cannot restore it.

## Phase 7: Complete restore and Vyapar import

```text
Implement section 7. First find why a Vyapar restore brought in only customers, and show me the root cause.
Fill docs/BACKUP_COVERAGE.md for .invbak, .json, .csv and .vyb separately.
Restore in foreign-key order with old-to-new ID mapping. Validate first and show a summary. Restore into a new business, or an existing one with an explicit merge/replace choice. Use a transaction or staged import with rollback.
Report every unsupported or skipped record.
Run the round-trip test in 7G: compare counts, relationships, totals, stock, GST, balances, allocations, ledgers and attachments. Test .vyb with a sample file I provide.
```
**Gate:** round trip matches; a forced failure leaves no partial data.

## Phase 8: Registers and returns

```text
Implement sections 8 and 9.
Sales Register columns: Invoice Number, Customer, Date, Taxable Value, GST/Grand Total, Status, Actions. Remove Due Date and Balance Due from the table only; keep the data. Show tax split compactly. Keep search, filters and export. Put secondary actions in a menu.
Purchase Register: equivalent actions. Keep "accept/post" separate from "return".
Sales return = credit note, purchase return = debit note. Link the original, block over-returns, adjust GST, balances and journals, and move stock only if the original was inventory-linked.
```
**Gate:** duplicate, edit draft, return and cancel all behave correctly.

## Phase 9: Payments and banking

```text
Implement section 11. Audit first. Cover receipts, supplier payments, partial, advance and multi-invoice allocation, reversal, cheque bounce, transfers, statement import, reconciliation, bank and cash ledgers.
Block duplicate payments/journals, negative or excess allocation, and allocation across businesses.
```
**Gate:** party balances and ledgers reconcile after partial, advance and reversed payments.

## Phase 10: Financial and sales reports

```text
Implement section 12 A, B and C. Build Balance Sheet and Profit and Loss from ledger entries, not invoice totals. Assets must equal Liabilities + Equity for any as-of date. Add drill-down. If it does not balance, report the source entries; never force a balancing figure.
```
**Gate:** reports match a hand-checked test dataset.

## Phase 11: GST reports

```text
Implement section 12D. First verify current GSTR-1, GSTR-2B and GSTR-3B formats and rules from official sources, and cite them in docs/GST_NOTES.md.
Reconcile every figure to source documents and show the source. A GSTR-2B match must not auto-grant ITC or edit supplier invoices. This is preparation only: no filing, no GSTN/IRP/GSP integration, no generated government identifiers.
```
**Gate:** have a CA check a sample period.

## Phase 12: Mobile parity and UI

```text
Implement sections 13 and 14. Check every workflow in section 13 on desktop, Android and Expo Web. Remove calculation copies from React Native. Improve loading, validation and error messages and mobile layouts. Do not redesign unrelated screens.
```
**Gate:** same inputs give same results on both.

## Phase 13: Final regression

```text
Run all tests, type checks, builds, migration checks, backup round trips and financial reconciliations. Go through every checkbox in section 16 with evidence.
Write docs/FINAL_REPORT.md as in section 18. Mark items Fixed, Partially fixed, Not fixed, Blocked or Not tested. State readiness only as far as evidence supports. Do not deploy.
```
**Gate:** you verify the key flows yourself before any release.
