# Phase 7 Deployment Guide

1. Deploy Phases 1–6 migrations (`20261212*` through `2026121504_phase6_hierarchical_accounting.sql`) cleanly to staging first.
2. Apply `supabase/migrations/2026121505_phase7_client_portal.sql` to provision the 7 portal tables, RLS helper functions, and private `'client-portal-documents'` storage bucket.
3. Optional environment configuration for outbound email alerts: `RESEND_API_KEY` / SMTP settings per `docs/PHASE_3_*`.
4. Note: Migrations remain **prepared locally only** (`0` remote production changes executed automatically).
