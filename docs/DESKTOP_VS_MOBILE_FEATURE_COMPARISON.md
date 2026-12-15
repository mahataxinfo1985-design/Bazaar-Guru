# Bazaar-Guru: Desktop Web vs. Mobile App — Complete Feature, Workflow & Navigation Guide

This document compares every implemented feature, navigation menu structure, and user workflow across:
- **Desktop Web Application:** React 19 + Vite 6 (`src/`) hosted at `https://bazaar-guru.onrender.com`
- **Mobile Application (Android & iOS):** Expo SDK 58 + React Native 0.88 + Expo Router (`apps/mobile/`)

Both apps share the **exact same Express backend (`server/`) and Supabase PostgreSQL + Auth + Storage workspace**. Every business record is synchronized in real time across web and phone.

---

## 1. Navigation Panel Structure (Desktop vs. Mobile)

### A. Desktop Web Navigation (`src/components/Sidebar.tsx` + Top Header)

1. **Left Persistent Sidebar (Collapsible):**
   - **Dashboard** (`LayoutDashboard`) — KPI overview, quick actions, cashflow & recent bills
   - **Sales Invoices** (`Receipt`) — Sales Register + Create Sales Invoice
   - **Purchase Invoices** (`ShoppingCart`) — Purchase Register + Create Purchase Bill
   - **Payments & Banking** (`Landmark`) — Payment In/Out, Bank/Cash Accounts, Fund Transfers, Cheques, Reconciliation
   - **Customers & Suppliers** (`Users`) — Customer/Supplier list, Hierarchy, Groups, Branches, Multi-GST, Contacts, Party Ledgers
   - **Product Inventory** (`Boxes`) — Catalog, Valuation (Weighted Avg / FIFO), Movements, Godown Transfers, Stock Adjustments, Batches
   - **Accounting & Ledgers** (`BookOpen`) — Chart of Accounts, Journal Entries, Cash/Bank Books, Financial Periods, Migration
   - **GST & Sales Reports** (`BarChart3`) — P&L, Balance Sheet, Cash Flow, Daybook, Trial Balance, General Ledger, Profitability, Tax, Hierarchy Ageing, Registers
   - **Team Members** (`UserPlus`) — Email-only invitations via Brevo, Roles, Resend/Revoke
   - **Client Collaboration** (`FolderKanban`) — Document Requests, Staff Tasks, Internal vs Client Comments, External Client Portal Access
   - **Expenses** (`Wallet`) — Category expenses, GST input, vendor tracking, receipts
   - **Business Profile** (`Settings`) — Complete Settings Centre (Identity, Banking, Financial Year, Document Formatting, Numbering, Security, Backups, Sign Out)
2. **Desktop Top Bar:** View title, Global Search (`Ctrl+K`), Quick Action `+ New` dropdown, Notification Bell, User Profile dropdown (`Open Client Portal View`, `Sign Out`).

### B. Mobile App Navigation (`apps/mobile`)

1. **Public Entry (Signed Out):**
   - **Landing Screen (`/(auth)/landing`)** — Hero, features, 3-step guide, FAQ, **Sign In** button, **Get Started** button
   - **Sign In (`/(auth)/login`)**, **Register (`/(auth)/register`)** with password strength meter, **Forgot Password (`/(auth)/forgot-password`)**, **Accept Invite (`/invite`)**
2. **Bottom Tab Bar (5 Quick Tabs):**
   - **Dashboard** (`LayoutDashboard`) — Active Business Switcher, Quick Actions, 6 Live KPIs, Recent Bills & Payments
   - **Sales** (`BadgeIndianRupee`) — All Sales Invoices, Quotations, Delivery Challans, Purchases, Credit/Debit Notes + Unconfirmed Local Drafts
   - **Parties** (`Users`) — Customers & Suppliers toggle, Search, Balances, Quick Add Party, Tap into Hierarchy/Branches/Ledger
   - **Inventory** (`Boxes`) — Product Catalog, Low Stock Alerts, Stock Movement Ledger, Barcode Camera Scan, Add Product (HSN/SAC Search), Adjust Stock
   - **Menu** (`Landmark`) — Opens the **Left Slide-Out Navigation Drawer**
3. **Top-Left Hamburger Menu (`Menu`) -> Left Slide-Out Navigation Drawer (`LeftNavigationDrawer.tsx`):**
   Available on every tab screen and slides in from the left with the Bazaar-Guru logo, Business Switcher banner, quick `+ New Sales Invoice` CTA, RBAC-gated modules, and Sign Out:
   - **Dashboard** → `/(tabs)/dashboard`
   - **Sales & Invoices** (`BadgeIndianRupee`) → `/(tabs)/invoices?filter=SALES`
   - **Purchase Invoices & Orders** (`ShoppingCart`) → `/(tabs)/invoices?filter=PURCHASE`
   - **Customers & Suppliers** (`Users`) → `/(tabs)/parties`
   - **Product Inventory** (`Boxes`) → `/(tabs)/inventory`
   - **Payments & Banking** (`Landmark`) → `/screens/payments-expenses?section=payment`
   - **Expenses** (`Wallet`) → `/screens/payments-expenses?section=expense`
   - **Accounting & Ledgers** (`BookOpen`) → `/screens/accounting-reports?tab=journals`
   - **GST & Financial Reports** (`BarChart3`) → `/screens/accounting-reports?tab=tax`
   - **Team Members** (`UserPlus`) → `/screens/team-members`
   - **Client Collaboration** (`FolderKanban`) → `/screens/client-collaboration`
   - **Settings Centre** (`Settings`) → `/screens/settings`
   - **Sign Out** (`LogOut`)

---

## 2. Complete Feature Comparison Matrix

| Module / Feature | Desktop Web (`src/`) | Mobile App (`apps/mobile/`) | Working Status & Notes |
|---|---|---|---|
| **Public Landing Page & FAQ** | Yes (`LandingPage.tsx`) | Yes (`app/(auth)/landing.tsx`) | Desktop includes interactive WebGL Ribbons banner; Mobile uses native cards & accordion |
| **Email/Password Auth & Register** | Yes (`AuthScreen.tsx`) | Yes (`login.tsx`, `register.tsx`, `forgot-password.tsx`) | Shared Supabase Auth; mobile stores tokens encrypted via `expo-secure-store` |
| **Google OAuth Sign-In** | Yes | Yes | Requires `bazaarguru://auth/callback` in Supabase Auth Redirect URLs for native mobile |
| **Biometric App Lock (Face ID / Fingerprint)** | No | **Mobile Only** (`biometrics.ts`) | Protects reopened mobile app sessions natively |
| **Business Switcher & Multi-Business RBAC** | Yes | Yes | Both query `/api/businesses` and enforce server RBAC on every call |
| **Dashboard KPIs & Quick Actions** | Yes | Yes | Server-computed Today Sales, Total Sales, Receivables, Payables, Cash & Bank, Low Stock |
| **Sales & Purchase Documents** | Yes (`SalesRegisterView`, `PurchaseRegisterView`, Create views) | Yes (`invoices.tsx`, `create-invoice.tsx`) | Both create server-numbered CGST/SGST/IGST docs (Tax Invoice, Quotation, Challan, Credit/Debit Note, Purchase Bill/Order) |
| **Idempotency & Concurrency Protection** | Yes | Yes | `Idempotency-Key` prevents double submission / stock deduction on flaky mobile networks |
| **PDF Generation & 6 Print Themes** | Yes (`pdfGenerator.ts` + Print Preview) | Yes (`invoicePdf.ts` via `expo-print`) | Both render 6 themes, hide empty bank sections cleanly, and embed invoice-specific **UPI QR codes** |
| **Native Share Sheet (WhatsApp / Mail / PDF)** | Browser download/print | **Native on Mobile** (`expo-sharing`) | Direct one-tap PDF / JSON backup sharing to WhatsApp, Gmail, or Files |
| **Barcode Camera Scanner** | No (keyboard/search) | **Mobile Only** (`BarcodeScannerModal.tsx`) | Native rear camera barcode/QR lookup (`GET /api/mobile/items/barcode/:code`) without deducting stock |
| **HSN / SAC Master Validation (22,616 codes)** | Yes | Yes | Both enforce exact authoritative server HSN/SAC validation via `/api/hsn` and `/api/sac` |
| **Multi-Godown Transfers & Batch/Expiry Tracking** | **Desktop Only** (`StockTransferModal`, `Batches` tab) | View stock qty & Stock Movement Ledger | Full batch/expiry & multi-warehouse transfer modals are currently Desktop Web only |
| **Customers & Suppliers + Hierarchy** | Yes (`PartiesView` + Parent/Child/Groups/Branches/Multi-GST/Contacts) | Yes (`parties.tsx` + `party-detail.tsx`) | Mobile supports Customer/Supplier CRUD, Parent/Child hierarchy view, Branches & Party Ledger |
| **Payments In/Out & Invoice Allocation** | Yes | Yes (`payments-expenses.tsx`) | Both allocate vouchers to open invoices idempotently |
| **Full Cheque Lifecycle, Fund Transfers & Bank Statement CSV Reconciliation** | **Desktop Only** (`BankingView`) | Bank accounts list & Payment In/Out | Statement CSV auto-matching & cheque bounce workflows live in Desktop Web |
| **Expenses & Camera Receipt Capture** | File upload on Desktop (`ExpensesView`) | Camera photo + Document Picker on Mobile (`DocumentCaptureButton.tsx`) | Both upload privately into signed Supabase Storage |
| **Accounting (Chart of Accounts, Daybook, Journals)** | Yes (`AccountingView` incl. Manual Journal Voucher creation & Period Locking) | Read P&L, Trial Balance, Chart of Accounts, Daybook & Journal Entries (`accounting-reports.tsx`) | Creating manual journals and locking financial periods are Desktop Web only |
| **Financial & GST Reports** | Yes (`ReportsView`: 10 tabs + Excel `.xlsx`/CSV export) | Yes (`accounting-reports.tsx`: 4 tabs — P&L & Accounts, Daybook, GST/ITC, Ageing) | Excel `.xlsx` & CSV export workbooks are Desktop Web only |
| **Team Members (Email-Only via Brevo)** | Yes (`TeamMembersView`, `InviteAcceptancePage`) | Yes (`team-members.tsx`, `invite.tsx`) | Full invite, role update, resend, revoke & accept flow works on both |
| **Client Collaboration & External Client Portal** | Yes (`StaffClientCollabView` + isolated `ClientPortalView`) | Yes (`client-collaboration.tsx`) | Staff requests, tasks, internal/client notes & client portal access |
| **Backups (`.invbak`, `.json`, Vyapar `.vyb` SQLite Import/Export)** | **Desktop Only** (`SettingsView` + `BackupManager` + `/api/backup/vyb`) | JSON Backup Export (`settings.tsx`) | Vyapar `.vyb` SQLite import/export and SHA-256 `.invbak` restore are Desktop Web only |
| **Offline Handling** | Cloud-first session state (no local DB business writes) | Live cached read-only view + **Unconfirmed Local Drafts** (`draftStorage.ts`) | Mobile warns on offline banner and isolates unconfirmed drafts on-device until submitted |
| **Live Cross-Device Sync & Push Alerts** | Supabase Realtime (`useWorkspaceData` / polling) | Supabase Realtime (10 tables) + Privacy-Safe Push Notifications | Changes made on phone appear automatically on desktop and vice versa |

---

## 3. Core End-to-End Workflows

1. **Creating & Sharing a GST Invoice (Desktop & Mobile):**
   - Pick document type (`Tax Invoice`, `Proforma Invoice`, `Delivery Challan`, `Purchase Bill`, etc.) and customer/supplier.
   - Add HSN/SAC-validated items (Desktop: search modal; Mobile: catalog picker or **Barcode Camera Scan**).
   - Server validates stock (`409 INSUFFICIENT_STOCK` if disallowed), allocates gapless sequential number (`INV-YYYY-...`), calculates CGST/SGST (intrastate) or IGST (interstate), records stock movement, and stores idempotently.
   - Generate themed A4 PDF with embedded UPI QR code (if UPI ID configured) and print/download/share via WhatsApp.
2. **Inviting & Onboarding a Team Member (Email-Only via Brevo):**
   - Owner/Admin opens **Team Members**, clicks **+ Add Member**, enters Name, Email, Role -> `POST /api/businesses/:id/invitations`.
   - Backend hashes cryptographic single-use token, sends Brevo HTML email linking to `https://bazaar-guru.onrender.com/?invite=<token>` (or `bazaarguru://invite?token=<token>` on mobile).
   - Recipient signs in or registers with that email and accepts -> atomic membership insertion (`business_members`).
3. **Client Collaboration & Isolated Client Portal:**
   - Staff creates Document Requests & Tasks in **Client Collaboration** and grants External Client Access by email.
   - Internal comments (`is_internal_only`) stay hidden from external clients; external clients see only **Client Portal View** where they upload compliance documents privately and reply to requests.
4. **Recording Payments, Expenses & Tracking Reports:**
   - Receipt/Payout voucher updates open invoice `balanceDue` and `paymentStatus`.
   - Expense receipt photo (Mobile camera or Desktop file picker) uploads via signed URL to private `business-documents` storage.
   - Dashboard KPIs, Daybook, GST Output vs ITC summary, and Ageing update immediately across all devices.
