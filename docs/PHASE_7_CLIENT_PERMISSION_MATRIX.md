# Phase 7 Client Permission Matrix

| Capability | `client_viewer` | `client_uploader` | `client_approver` | Assigned Staff | Owner / Admin |
|---|---|---|---|---|---|
| View client-visible requests & tasks | Yes | Yes | Yes | Yes | Yes |
| Download documents via signed URL | Yes | Yes | Yes | Yes | Yes |
| Upload documents / resubmit files | No (403) | Yes | Yes | Yes | Yes |
| Post `client_visible` comments | Yes | Yes | Yes | Yes | Yes |
| Post `internal_only` notes / tasks | No (403) | No (403) | No (403) | Yes | Yes |
| Approve / reject requests | No (403) | No (403) | Yes (Client Sign-off) | Yes | Yes |
| Grant / revoke client access | No | No | No | No | Yes |
