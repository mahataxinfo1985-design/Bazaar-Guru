# Phase 6: Simple Encrypted `.invbak` Architecture & Operations Guide

## 1. Binary Container Format (`BGBAK` v2)

Exporting a `.invbak` backup downloads **one single binary file** (`<Business>_Backup_v2_YYYY-MM-DD.invbak`). No passphrase, keyfile, or `.sha256` sidecar is needed or downloaded.

```text
+--------+--------+------------+--------------------+------------------------+
| BGBAK  |  0x0002| hdrLen u32 | headerJson (UTF-8) | AES-256-GCM Ciphertext |
| 5 B    |  2 B   | 4 B        | N bytes            | gzip({metadata, data}) |
+--------+--------+------------+--------------------+------------------------+
```

- **Payload confidentiality:** `{ metadata, data }` is Gzip-compressed and encrypted using a fresh 256-bit CSPRNG Data Encryption Key (**DEK**) via `AES-256-GCM`. Financial records, party names, invoices, and GSTINs are completely unreadable in any text editor.
- **Metadata authentication (AAD):** `buildInvBakV2Aad` binds `magic`, `v=2`, `keyId`, `sourceBusinessId`, `createdByUserId`, `schemaVersion`, `exportedAt`, and `payloadSha256` as AES-256-GCM Additional Authenticated Data on **both** the wrapped DEK and the encrypted payload. Any bit flip in ciphertext or header metadata fails verification immediately.

## 2. Server-Side Master Key Wrapping, Key Rotation & Logging Hygiene

Implemented in [backupKeyProvider.ts](file:///c:/Users/shubham%20yadav/Desktop/baazarGuru/server/services/backupKeyProvider.ts):

1. **Managed KMS Mode** (`KmsWrapAdapter`): When wired to a cloud KMS, DEKs are wrapped/unwrapped inside the KMS HSM boundary without exposing KEK material to application memory.
2. **Protected Server Keyring Mode** (`ServerEnvBackupKeyProvider`): Configured strictly server-side via `BACKUP_MASTER_KEYS` JSON map (`{ "kek_v1": "...", "kek_v2": "..." }`) + `BACKUP_MASTER_KEY_CURRENT_ID` (never prefixed with `VITE_` or `EXPO_PUBLIC_`). Per-key wrapping subkeys are separated via `HKDF-SHA256` (`info: "bazaar-guru-invbak-v2-wrap"`) and DEKs are wrapped with `AES-256-GCM` + AAD.
3. **Key Rotation:** Adding a new entry (e.g. `kek_v2`) to `BACKUP_MASTER_KEYS` and switching `BACKUP_MASTER_KEY_CURRENT_ID=kek_v2` causes all new exports to wrap under `kek_v2`, while keeping `kek_v1` in `BACKUP_MASTER_KEYS` allows seamless restore of historical v2 backups.
4. **Fail-Closed & Never-Log Guarantees:** Unconfigured master keys fail closed (`503 BACKUP_MASTER_KEY_UNCONFIGURED`). Key buffers are zeroed (`.fill(0)`) in `finally` blocks, and audit/history logs record only `filename`, `encrypted`, `formatVersion`, `keyId`, `checksum`, and record counts.

## 3. Master Key Backup & Recovery

- Master keys are stored **outside PostgreSQL/Supabase** so neither a `.invbak` file nor a database dump alone can expose tenant records.
- **Recovery SOP:** Maintain `BACKUP_MASTER_KEYS` (all historical + current key IDs) across at least two independent vaults:
  1. Cloud Secret Manager / KMS with soft-delete recovery window (7–30 days).
  2. Encrypted offline vault copy under split owner custody.
- Verify `GET /api/backup/invbak/status` (`owner`/`admin` only) returns `configured: true` after secret changes. Permanent loss of every copy of a retired `keyId` renders archives wrapped exclusively under that `keyId` cryptographically unrecoverable.

## 4. Legacy v1 `.invbak` Compatibility

`BackupManager` ([BackupManager.ts](file:///c:/Users/shubham%20yadav/Desktop/baazarGuru/src/services/backup/BackupManager.ts)) and Mobile Backup Manager ([backup-manager.tsx](file:///c:/Users/shubham%20yadav/Desktop/baazarGuru/apps/mobile/app/screens/backup-manager.tsx)) inspect leading magic bytes (`isInvBakV2Bytes`):
- **`BGBAK` v2 files:** Immediately verified server-side cleanly with **one file + confirmation**.
- **Legacy v1 encrypted / legacy plain JSON `.invbak` files:** Routed automatically through the legacy client decryption prompt (`decryptInvBakAuto` requiring original passphrase + optional `backup.key` / `.sha256` sidecar) before preview & atomic restore.

## 5. Cross-Business & Cross-Account Restore Rules

- Only callers holding restore permission (`manage_settings` on `settings` — `owner` or `admin`) on the **target business** may preview or restore backups.
- When `header.sourceBusinessId !== targetBusinessId`:
  - The server verifies the authenticated caller is **also** an active `owner` or `admin` of `sourceBusinessId`. If not (e.g., another account or unrelated business uploading a leaked `.invbak`), decryption is blocked with HTTP `403 CROSS_BUSINESS_BACKUP_FORBIDDEN`.
  - If authorized on both businesses, preview surfaces an explicit cross-business warning and restoration re-scopes every imported record under `targetBusinessId`.
