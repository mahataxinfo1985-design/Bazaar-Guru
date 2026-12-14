# Phase 5 Legacy Data Migration Plan

## Non-Destructive Backfill & Preview Rules

1. **Preserve Existing Parties**: All existing `parties` rows retain their IDs, invoices, payment vouchers, and balances (`standalone` by default).
2. **Never Auto-Create Branches from Shipping Addresses**: `previewLegacyMigration()` enforces `branchesAutoCreated: 0`; users explicitly create operational branches when needed.
3. **Never Guess Parent-Child Relationships**: Vyapar `kb_party_groups` and legacy names do not automatically synthesize parent entities.
4. **GSTIN & Contact Extraction**: Valid 15-char `parties.gstin` values are idempotently registered in `party_gst_registrations` (`is_primary = true`), and duplicate GSTINs or malformed legacy GSTINs are surfaced in `previewLegacyMigration()` for review rather than silently discarded or overwritten.
5. **Pre-Validation on Import**: `importCustomersHierarchy()` validates every row and child GSTIN upfront (`IMPORT_VALIDATION_FAILED`) before persisting records.
