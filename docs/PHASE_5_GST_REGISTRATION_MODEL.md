# Phase 5 GST Registration Model

## Multi-GSTIN Architecture (`party_gst_registrations`)

- Stored in `public.party_gst_registrations` as `TEXT`, completely separate from product HSN/SAC codes and tax slabs.
- Uniqueness scoped per business (`UNIQUE (business_id, gstin)`) so two distinct businesses in Bazaar-Guru can track the same enterprise customer independently without cross-tenant collision.
- Validates 15-character syntax (`^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`) and verifies prefix against Indian GST state codes (`GST_STATE_CODE_MAP`).
- **Verification Honesty**: `validateGstinFormat()` explicitly returns `governmentVerified: false`. Bazaar-Guru does not claim government GSTN portal verification unless an external GSTN verification API is integrated.
- Supports `status`: `active | inactive | cancelled | historical` with optional `effective_from` / `effective_to` and optional `branch_id` binding. Updating or marking a registration historical never mutates old invoice GSTIN snapshots.
