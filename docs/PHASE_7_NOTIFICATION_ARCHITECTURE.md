# Phase 7 Notification Architecture

- `public.portal_notifications` logs event notifications (`document_requested`, `document_uploaded`, `document_resubmitted`, `document_approved`, `document_rejected`) with `UNIQUE (recipient_user_id, dedupe_key)` preventing duplicate notification spam.
- Optional email delivery reuses `EmailProvider`; when SMTP/Resend credentials are unconfigured, delivery honestly records `email_delivery_status = 'skipped_unconfigured'` rather than faking outbound emails.
