# Phase 7 Storage Security (`client-portal-documents`)

- Bucket `client-portal-documents` is provisioned with `public = FALSE` (`2026121505_phase7_client_portal.sql`), denying all anonymous/public access.
- Enforces 25 MB maximum file size (`MAX_CLIENT_DOCUMENT_BYTES`), strict MIME allowlist (`PDF`, `PNG`, `JPEG`, `CSV`, `XLSX`, `XLS`, `DOCX`, `TXT`), SHA-256 checksums, and traversal-safe object paths (`<business_id>/requests/<request_id>/<docId>_v<n>_<safeName>`).
- Storage RLS inspects `storage.foldername(name)[1]` against `is_portal_authorized_staff()` and `is_active_client_for_business()`. Downloads use short-lived (`120s`) server-generated signed URLs.
- **Malware Scan Honesty**: No third-party AV daemon is connected locally; records report `virusScanStatus: 'not_configured'` unless a scanner integration is configured.
