# Phase 7 Document Management

- Compliance document requests follow audited status transitions: `requested -> uploaded -> under_review -> approved | rejected -> resubmitted`.
- Rejecting a request mandates explicit `reviewNotes` (`REVIEW_NOTES_REQUIRED`).
- Re-uploading to an existing or rejected request creates a new document version (`version_number = N + 1`, linked via `parent_document_id`), marks the prior version `superseded`, and moves the request to `resubmitted`.
- Metadata (`file_name`, `mime_type`, `file_size_bytes`, `sha256_checksum`, `virus_scan_status`) is stored in `public.client_documents`; binary files live exclusively in private Supabase Storage.
