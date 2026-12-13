# Unified Multi-Format Backup & Restore Architecture

Bazaar-Guru supports three unified backup formats through a clean adapter pipeline located in `src/services/backup/`:

- **`.invbak`** (`InvBakAdapter`): Native Bazaar-Guru v3.0 JSON snapshot with full 22-dataset export and SHA-256 integrity verification (`checksum`).
- **`.json`** (`JsonBackupAdapter`): Human-readable structured v3.0 JSON export/import and automatic upgrade migration from legacy v2.0 backups (`BackupMigrationService`).
- **`.vyb`** (`VybImportAdapter` & `VybExportAdapter`): Binary PKZIP archive containing `Html/` + SQLite `.vyp` database processed securely server-side (`server/routes/backupRoutes.ts`).

---

## Modular Components

```text
src/services/backup/
├── BackupManager.ts          # Orchestrator exposed to SettingsView UI
├── BackupTypes.ts            # Unified preview, mode & report interfaces
├── InvBakAdapter.ts          # .invbak v3.0 adapter wrapping storage/backupRestore.ts
├── JsonBackupAdapter.ts      # .json v3.0 adapter
├── VybImportAdapter.ts       # Uploads binary .vyb to /api/backup/vyb/import
├── VybExportAdapter.ts       # Requests genuine .vyb binary from /api/backup/vyb/export
├── BackupValidator.ts        # Format magic-byte sniffing & conflict detection
├── BackupRestorer.ts         # Pre-restore snapshot, restore modes, rollback & cloud push
└── BackupMigrationService.ts # Upgrades legacy v2.0 -> v3.0 backup structure
```

---

## Restore Modes & Safety Guarantees

1. **`empty_business` (Clean Workspace Replace):** Clears current stores and replaces cleanly after creating a pre-restore safety snapshot.
2. **`safe_merge` (Non-Destructive Merge):** Inspects existing record IDs and skips duplicates (`conflicts`) so posted accounting journals and invoices are never duplicated.
3. **`new_business` (Isolated Import):** Isolates imported records under a newly generated `businessId`.
4. **`validate_only` (Dry Run):** Runs ZIP/SQLite/SHA-256 checks, HSN review, and conflict counting without mutating any records.
5. **Pre-Restore Safety Snapshot & Rollback:** `BackupRestorer` captures a full session rollback state (`createPreRestoreSnapshot` + `ROLLBACK_STORAGE_KEY`) before mutation; failed restores roll back automatically, and users can trigger manual rollback from the Settings UI restore banner.
6. **Secret Exclusion:** Auth tokens, passwords, Supabase `service_role` keys, and OAuth secrets are never included in any backup format.
