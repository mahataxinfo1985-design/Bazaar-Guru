# Bazaar-Guru GST Preparation Notes & Official Rule Citations (`docs/GST_NOTES.md`)

> **Scope & Compliance Boundary (Preparation Only):**
> Bazaar-Guru is an **offline-first GST return preparation and reconciliation workspace only**.
> - **NO** direct filing to GSTN / IRP / GSP APIs.
> - **NO** generated government identifiers (IRN, Ack No., Signed QR, E-Way Bill No., ARN, or CPIN).
> - **NO** auto-granting of Input Tax Credit (ITC) or silent mutation of supplier invoices on GSTR-2B match.
> - Every report is flagged `preparationOnly: true` and `governmentVerified: false` and traces figures back to source documents.
> - Final filing must be reviewed by a qualified Chartered Accountant (CA) / tax practitioner and submitted directly by the taxpayer on the official GST Portal (`https://www.gst.gov.in`).

---

## 1. Official Sources & Notifications Cited

| Topic | Official Source / Notification | Key Rule Applied in Bazaar-Guru |
|---|---|---|
| **B2CL / CDNUR Threshold Reduction (₹2.5L → ₹1L)** | CBIC **Notification No. 12/2024 – Central Tax** (dated 10 July 2024), amending Rule 59(4) of the CGST Rules, 2017 (`https://cbic-gst.gov.in` / `https://www.gst.gov.in`) | Inter-state taxable outward supplies and inter-state unregistered credit/debit notes exceeding **₹1,00,000** total invoice value report invoice-wise in **Table 5 (B2CL)** / **Table 9B (CDNUR)** effective **1 August 2024**. Historical dates prior to `2024-08-01` preserve the legacy **₹2,50,000** threshold so past records are never silently altered. |
| **GSTR-1 Table 12 HSN Phase 3 (B2B/B2C Bifurcation)** | GSTN Advisory on **Phase-III Reporting of HSN Codes in Table 12 of GSTR-1/1A** (effective **May 2025** tax period, `https://www.gst.gov.in`) | Table 12 is bifurcated into **`hsn_b2b`** (registered buyers) and **`hsn_b2c`** (unregistered buyers), alongside legacy combined `hsn` for backward compatibility. Digit mandate: **4 digits** for preceding-FY AATO ≤ ₹5 crore; **6 digits** for AATO > ₹5 crore. Free-text HSN entry is discouraged in favour of HSN Master validation; cross-table values reconcile against Tables 4, 5, 6, 7, and 9. |
| **GSTR-1 Table 13 (Documents Issued)** | CGST Rules Form GSTR-1, Table 13 & GSTN Phase-III Advisory | Tracks serial ranges (`fromSerial` → `toSerial`), `totalIssued`, `cancelled`, and `netIssued` per document type (excluding Drafts). |
| **GSTR-2B & Invoice Management System (IMS)** | GSTN **GSTR-2B** & **IMS** Advisories (`https://www.gst.gov.in`) | GSTR-2B is a **static auto-drafted ITC statement** generated from suppliers' filed GSTR-1/IFF/GSTR-1A and ICEGATE imports. Under IMS, recipients explicitly **Accept / Reject / Keep Pending**. Bazaar-Guru imports GSTR-2B JSON/CSV/XLSX **read-only**, defaults **all** reconciliation matches (even exact matches) to `itc_decision = 'review_required'`, sets `autoGrantedItc: false`, and **never** modifies supplier purchase bills or expenses. |
| **GSTR-3B Tables & Rule 88A ITC Set-Off** | CGST Act s.49 / **Rule 88A CGST Rules, 2017** & Form GSTR-3B | Table **3.1** summarizes outward taxable (a), zero-rated exports/SEZ (b), nil/exempt (c), inward reverse charge (d), and non-GST (e). Table **3.2** summarizes inter-state supplies to unregistered buyers. Table **4** computes ITC available, reversed, net eligible, and ineligible (e.g., s.17(5)). Table **6** applies Rule 88A set-off (exhaust IGST credit before CGST/SGST/UTGST; RCM payable in cash) and cross-checks outward taxable & tax totals directly against GSTR-1 (`crossCheckWithGstr1`). |

---

## 2. Source-Document Traceability & Code Mapping

| Return / Module | Source Engine | Traceability Guarantees |
|---|---|---|
| **GSTR-1** | `src/services/gst/gstr1Engine.ts` | Every B2B, B2CL, CDNR, CDNUR, Export, and SEZ entry carries `invoiceId`, `invoiceNumber`, and `invoiceDate`. Every `hsn` / `hsnB2b` / `hsnB2c` row tracks `sourceInvoiceIds`. Drafts, cancelled invoices, quotations, proformas, and delivery challans are excluded from tax liability (cancelled docs tracked only in Table 13). |
| **GSTR-2B Recon** | `src/services/gst/gstr2bReconEngine.ts`, `server/services/gstComplianceService.ts` | Every match links `line2b` (supplier GSTIN, doc no., date, tax) to `bookDocId` (`purchase` or `expense`) with exact `taxableDifference`, `taxDifference`, and `reasons[]`. Defaults `itc_decision` to `'review_required'` — never auto-grants ITC (`autoGrantedItc: false`) and never edits supplier invoices (`editsSupplierInvoices: false`). |
| **GSTR-3B** | `src/services/gst/gstr3bEngine.ts` | Reconciles outward taxable and total tax directly against `buildGstr1Report` via `crossCheckWithGstr1` (`aligned: true/false`, `taxableDifference`, `taxDifference`) and reconciles GST ledger balances against posted journals via `reconcileGstLedgersWithJournals`. |

---

## 3. Sample-Period Verification Checklist (CA Gate)

Before relying on prepared returns for filing:
1. Verify seller GSTIN, state code, and registration regime (Regular vs Composition) match the GST Portal.
2. Confirm inter-state unregistered invoices **> ₹1,00,000** (post `2024-08-01`) appear in **Table 5 (B2CL)** and **≤ ₹1,00,000** appear in **Table 7 (B2CS)**.
3. Review **Table 12 (`hsn_b2b` vs `hsn_b2c`)** sums match outward tables and satisfy 4-digit (≤ ₹5 Cr) / 6-digit (> ₹5 Cr) HSN rules.
4. Confirm **Table 13** serial ranges account for all issued and cancelled invoices with zero unexpected gaps.
5. Check **GSTR-2B** matches and manually review every `'review_required'` item (including blocked credit under **Section 17(5)**, Rule 37/42/43 reversals, and supplier RCM entries) before recording ITC in GSTR-3B Table 4.
6. Confirm **GSTR-3B `crossCheckWithGstr1.aligned === true`** and verify Rule 88A set-off + cash challans match the Electronic Credit/Cash Ledgers on `gst.gov.in`.
7. Check any **Credit Note / Debit Note** links to its original invoice number and date.
