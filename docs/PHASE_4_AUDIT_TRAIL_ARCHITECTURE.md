# Phase 4 Audit Trail & Deployment Guide

- **Server-Side Actor Authority**: `auditRoutes.ts` continues deriving `user_id` & `business_id` strictly from verified JWTs; `computeObjectDiff()` produces clean field-level before/after diffs without timestamp noise.
- **Automatic SQL Audit Trigger**: `audit_business_membership_changes()` captures `business_members` inserts, role changes, and revocations directly into immutable `public.audit_events`.
- **App Integration**: `App.tsx` dispatches `logAuditEvent` across invoice, party, product, payment, and settings updates; `SettingsView.tsx` provides a live refresh button on `I2. Recent Business Audit Trail`.
- **Deployment Order**: Apply migrations sequentially through `20261215025_phase4_concurrency_numbering_and_audit.sql` after Phases 1–3 (`0` executed automatically against remote production).
