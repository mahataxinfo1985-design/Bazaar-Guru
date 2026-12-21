-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 2 PERMISSIONS, STORAGE & PORTAL RLS HARDENING
-- Migration: 2026122102_phase2_permissions_and_rls_hardening.sql
-- Purpose:
--   1. Guard `(storage.foldername(name))[1]` with UUID regex in `bg_storage_select_private`
--      so non-UUID prefixes (e.g. `workspace-snapshots`) never trigger `22P02` cast errors
--      and never bypass tenant folder isolation.
--   2. Restrict client portal staff mutations (`document_requests`, `portal_tasks`,
--      `client_documents`, `portal_comments`) away from read-only `viewer` members
--      while preserving read access for assigned/authorized staff.
-- Rollback Guidance:
--   - Recreate prior policies from 2026121404 and 2026121505 if needed.
--     Never drops tables or mutates business data.
-- ============================================================================

-- 1. Safe UUID check on storage.objects private bucket SELECT policy
DROP POLICY IF EXISTS "bg_storage_select_private" ON storage.objects;
CREATE POLICY "bg_storage_select_private"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id IN ('business-logos', 'business-documents', 'invoice-attachments', 'expense-receipts')
    AND (
      (
        (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.is_business_member((storage.foldername(name))[1]::uuid)
      )
      OR (storage.foldername(name))[1] = auth.uid()::text
    )
  );

-- 2. Exclude read-only `viewer` role from mutating client portal tables directly via PostgREST RLS
DO $$
BEGIN
  IF to_regclass('public.document_requests') IS NOT NULL THEN
    DROP POLICY IF EXISTS dreq_staff_write_policy ON public.document_requests;
    CREATE POLICY dreq_staff_write_policy ON public.document_requests
      FOR ALL TO authenticated
      USING (
        public.is_portal_authorized_staff(business_id)
        AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
      )
      WITH CHECK (
        public.is_portal_authorized_staff(business_id)
        AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
      );
  END IF;

  IF to_regclass('public.portal_tasks') IS NOT NULL THEN
    DROP POLICY IF EXISTS ptsk_staff_write_policy ON public.portal_tasks;
    CREATE POLICY ptsk_staff_write_policy ON public.portal_tasks
      FOR ALL TO authenticated
      USING (
        public.is_portal_authorized_staff(business_id)
        AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
      )
      WITH CHECK (
        public.is_portal_authorized_staff(business_id)
        AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
      );
  END IF;

  IF to_regclass('public.client_documents') IS NOT NULL THEN
    DROP POLICY IF EXISTS cdoc_insert_policy ON public.client_documents;
    CREATE POLICY cdoc_insert_policy ON public.client_documents
      FOR INSERT TO authenticated
      WITH CHECK (
        uploaded_by = auth.uid()
        AND (
          (
            uploader_role = 'staff'
            AND public.is_portal_authorized_staff(business_id)
            AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
          )
          OR (
            uploader_role = 'client'
            AND public.is_active_client_for_business(business_id, ARRAY['client_uploader', 'client_approver'])
          )
        )
      );
  END IF;

  IF to_regclass('public.portal_comments') IS NOT NULL THEN
    DROP POLICY IF EXISTS pcmt_insert_policy ON public.portal_comments;
    CREATE POLICY pcmt_insert_policy ON public.portal_comments
      FOR INSERT TO authenticated
      WITH CHECK (
        author_user_id = auth.uid()
        AND (
          (
            author_type = 'staff'
            AND public.is_portal_authorized_staff(business_id)
            AND public.has_business_role(business_id, ARRAY['owner', 'admin', 'accountant', 'sales_manager', 'purchase_manager'])
          )
          OR (
            author_type = 'client'
            AND visibility = 'client_visible'
            AND public.is_active_client_for_business(business_id)
          )
        )
      );
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
