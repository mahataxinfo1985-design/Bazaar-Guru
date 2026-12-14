# Phase 6 Deployment Guide

## Prerequisites & Order of Rollout

1. Ensure Phases 1–5 migrations (`20261212*` through `2026121503_phase5_customer_hierarchy.sql`) are deployed to staging before applying `supabase/migrations/2026121504_phase6_hierarchical_accounting.sql`.
2. Verify `v_party_receivable_canonical`, `v_parent_consolidated_receivables`, and `check_hierarchical_credit_with_lock` in staging before production rollout.
3. Note: As of current repository state, migrations are **prepared locally only** (`0` deployed remotely against production). Do not deploy without staging validation and explicit operator authorization.
