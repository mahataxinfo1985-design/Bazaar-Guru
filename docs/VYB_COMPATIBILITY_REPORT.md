# Vyapar `.vyb` Compatibility Report

**Reference Fixture Tested:** Supplied read-only `.vyb` file (`dkindiarubberworks1696772582090_13-12-2026_17.04.41.vyb`)  
**Schema Target:** SQLite `user_version = 111` (`app_version = 33.0.0`)

---

## 1. Compatibility Matrix

| Capability | Status | Evidence | Notes |
|---|---|---|---|
| **Import `.vyb` ZIP Container & `.vyp` SQLite Inspection** | **COMPLETE AND TESTED** | Verified against actual supplied `.vyb` fixture | Extracts `Html/` check, SQLite `user_version=111`, `integrity_check=ok`, `91` tables, `1` view, `37` indexes |
| **Import Business Firm, Parties, Items, Invoices, Taxes, Units & ID Mappings** | **COMPLETE AND TESTED** | Verified all `280` `kb_transactions` + `280` `kb_lineitems` + parties + items extracted with relational FK preservation | Historical invoice totals, round-off, CGST/SGST/IGST splits & HSN codes preserved verbatim |
| **Security & Malformed Archive Rejection** | **COMPLETE AND TESTED** | Automated tests for non-ZIP, bad SQLite header, path traversal `../`, oversized `>50MB`, unknown version `999`, cross-tenant HTTP `403` | — |
| **Export `.vyb` Archive (`Html/` + SQLite `.vyp`)** | **IMPLEMENTED (BEST-EFFORT)** | Generates SQLite database passing `PRAGMA integrity_check=ok`, `foreign_key_check=0` violations, and passes round-trip re-import into Bazaar-Guru | **Not tested in live Vyapar app** |
| **Live Restoration inside Official Vyapar App** | **BLOCKED (External Environment Unavailable)** | No proprietary Vyapar desktop/mobile installation or test runtime is available in this environment | Export is explicitly labeled `best_effort_v111_compatible` in metadata & UI |

---

## 2. Known Differences & Export Scope Boundaries

1. **Subset of Schema Tables Generated on Export:** Export generates the core 20 business/accounting/tax/lookup SQLite tables rather than Vyapar-internal runtime tables (`kb_fts_vtable*` FTS3 full-text shadow index, `urp_activity`, `recycle_bin`, `kb_txn_message_config`, `van_trips`, `loyalty_txn`).
2. **Views:** `app_txn_reconciliation_view` is inspected during import/audit; export relies on canonical relational tables (`kb_transactions`, `txn_payment_mapping`, `kb_paymentTypes`).
3. **Binary Image Blobs (`kb_images`):** Business logos/signatures stored as remote URLs in Bazaar-Guru are not embedded as SQLite `BLOB` rows in `.vyb` export.
4. **Honest Compatibility Disclosure:** Until an exported `.vyb` file is restored directly inside an official Vyapar test environment, Bazaar-Guru strictly describes `.vyb` export as **Best-Effort Schema v111 Compatible**, never claiming full proprietary certification.
