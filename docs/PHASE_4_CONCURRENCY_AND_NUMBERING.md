# Phase 4 Concurrency, Atomic Numbering & Optimistic Locking

- **SQL Sequences (`20261215025_phase4_concurrency_numbering_and_audit.sql`)**: `public.document_number_sequences` locks counters per `(business_id, doc_type, financial_year)` via `SELECT ... FOR UPDATE` inside `next_document_number()`, preventing duplicate invoice numbers across parallel users.
- **No Sequence Rewind**: `ConcurrencyService.updateSequenceRule()` rejects lowering `currentNumber` below already issued numbers (`409 SEQUENCE_REWIND_FORBIDDEN`).
- **Optimistic Version Control**: `version INTEGER` triggers (`bump_record_version()`) on `invoices`, `parties`, `items`, `expenses`, `payment_vouchers`; stale updates fail `409 CONFLICT_STALE_VERSION`.
- **Idempotency Keys**: `idempotency_keys` + `runIdempotent()` return cached responses cleanly on retried writes and reject key reuse across mismatched operations (`409 IDEMPOTENCY_OPERATION_MISMATCH`).
- **Atomic Sales Posting**: `create_invoice_atomic` allocates a locked sequence number (when omitted), deducts item stock under `FOR UPDATE`, inserts the invoice, and logs an immutable `audit_events` row in one Postgres transaction.
