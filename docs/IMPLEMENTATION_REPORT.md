# Bazaar-Guru Implementation Report: `.vyb` Backup Interoperability & HSN Master Validation

**Date:** December 13, 2026  
**Scope:** Parts 1–10 (Repository Audit, Genuine Vyapar `.vyb` Import/Export, Unified Multi-Format Backup Manager, Backend-Enforced HSN Master Validation, Documentation & Tests)

---

## 1. Summary of Changes by Component

### Database Migrations
- `supabase/migrations/20261213_hsn_master_and_vyb.sql`:
  - `public.hsn_master`: Authoritative classification master with hierarchy (`chapter`, `heading`, `subheading`, `tariff_item`, `parent_code`), lifecycle dates (`effective_from`, `effective_to`), `is_active`, `source`, `dataset_version`, indexes, and RLS.
  - `public.vyb_id_mappings`: Persistent tenant-isolated source-to-destination ID map (`source_system + source_schema_version + source_table + source_record_id -> destination_table + destination_record_id`).
  - `public.backup_history`: Multi-format export/import/pre-restore audit log (`.invbak`, `.json`, `.vyb`).

### Backend Services & REST APIs (`server/` & `server.ts`)
- `server/auth/authMiddleware.ts`: Bearer JWT authentication verifier + active business membership check (`401` / `403`).
- `server/hsn/hsnDataset.ts`: Verified `222` WCO/CBIC entries (all 98 WCO Chapters + SAC Chapter 99 + core commercial headings/tariffs), tagged `CBIC-GST-CORE-2026.1`.
- `server/hsn/hsnRepository.ts`: `node:sqlite` (`DatabaseSync`) authoritative HSN database (`data/hsn_master.db`), enforcing existence, format, `is_active`, and `effective_from`/`effective_to` boundaries.
- `server/hsn/hsnDatasetLoader.ts` & `scripts/import_hsn_dataset.ts`: Bulk CSV/JSON CBIC tariff loader.
- `server/routes/hsnRoutes.ts`: `/api/hsn/stats`, `/api/hsn/search`, `/api/hsn/validate/:code`, `/api/hsn/:code`, `/api/hsn/import`.
- `server/routes/entityRoutes.ts`: Server-side HSN enforcement on `POST /api/products`, `PUT /api/products/:id`, `POST /api/products/bulk-import`, `POST /api/invoices`, `POST /api/purchases`.
- `server/vyb/vybArchiveParser.ts`: Secure binary ZIP parser with pre-decompression Central Directory inspection (ZIP bomb protection `<= 50:1` & `<= 200 MB`, entry cap `<= 100`, `<= 50 MB` compressed cap), path traversal prevention, `"SQLite format 3\0"` magic header check, isolated read-only SQLite workspace, `PRAGMA integrity_check`, and `finally` directory cleanup.
- `server/vyb/adapters/vyaparV111Adapter.ts` & `adapterRegistry.ts`: Version-aware `.vyb` schema `111` importer preserving historical invoice totals/taxes, mapping IDs cleanly, auditing historical HSN without blocking historical imports, and reporting unmapped tables/fields transparently.
- `server/vyb/vybExporter.ts`: Genuine SQLite `.vyp` generator packaged as `Html/` + `<name>.vyp` inside compressed `.vyb` ZIP, verified with `PRAGMA foreign_key_check` (`0` violations) and `PRAGMA integrity_check` (`ok`), labeled `best_effort_v111_compatible`.
- `server/routes/backupRoutes.ts`: `/api/backup/vyb/inspect`, `/api/backup/vyb/import`, `/api/backup/vyb/export`.
- `server.ts`: Exports `createApp()` cleanly for integration tests and mounts all `/api/*` routers cleanly before Vite/static fallback.

### Frontend Services & Components (`src/`)
- `src/services/backup/`: Modular `BackupManager`, `InvBakAdapter`, `JsonBackupAdapter`, `VybImportAdapter`, `VybExportAdapter`, `BackupValidator`, `BackupRestorer`, `BackupMigrationService`.
- `src/services/hsn/hsnClientService.ts`: Client wrapper for `/api/hsn/*` validation, search, and document/product pre-save backend enforcement.
- `src/components/shared/HsnSelector.tsx`: Debounced searchable HSN/SAC selector showing official description and hierarchy or rejecting unverified codes.
- Updated `ProductModal.tsx`, `ItemModal.tsx`, `CreateSalesInvoiceView.tsx`, `CreatePurchaseBillView.tsx`, `App.tsx`, and `SettingsView.tsx` (Tab 10 Unified Export/Import + Safe Modes + Rollback Snapshot).
- Updated `package.json` to declare `"fflate": "^0.8.3"` explicitly.

---

## 2. Architecture Status Summary

| Workstream | Status |
|---|---|
| Complete Feature & Engine Audit | **COMPLETE AND TESTED** |
| Genuine `.vyb` Import & Reference Fixture Parsing | **COMPLETE AND TESTED** |
| Genuine `.vyb` Export (SQLite `.vyp` in ZIP) | **IMPLEMENTED BUT NOT FULLY TESTED** *(Passes Bazaar-Guru round-trip & SQLite integrity; external Vyapar executable unavailable)* |
| Unified Multi-Format Backup Manager (`.invbak`, `.json`, `.vyb`) | **COMPLETE AND TESTED** |
| Authoritative Backend HSN Master & API Validation | **COMPLETE AND TESTED** *(Curated core dataset loaded; full 8-digit CSV loader implemented)* |
