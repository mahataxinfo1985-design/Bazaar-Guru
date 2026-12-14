# Phase 7 Task Workflows & Comment Visibility

- `public.portal_tasks` supports statuses `open | waiting_on_client | in_review | completed | cancelled` and flag `is_internal_only`.
- `public.portal_comments` separates `visibility`: `'client_visible'` vs `'internal_only'`.
- SQL constraint `chk_client_cannot_post_internal`, RLS policies, and `ClientPortalService` ensure external clients NEVER see internal-only tasks or notes and receive `403 INTERNAL_VISIBILITY_FORBIDDEN` if attempting to forge internal visibility.
