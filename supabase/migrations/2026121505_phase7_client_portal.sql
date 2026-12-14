-- ============================================================================
-- BAZAAR-GURU MIGRATION: PHASE 7 CLIENT COLLABORATION & SECURE CLIENT PORTAL
-- Migration: 2026121505_phase7_client_portal.sql
-- Purpose:
--   1. Establish STRICT separation between internal staff (`business_members`)
--      and external clients (`client_business_access`).
--   2. Add `staff_client_assignments` so firm staff can be explicitly scoped
--      to assigned client businesses.
--   3. Create `document_requests`, `client_documents` (metadata only; binaries
--      stay in private storage bucket `'client-portal-documents'`),
--      `portal_tasks`, `portal_comments` (with `visibility`), and
--      deduplicated `portal_notifications`.
--   4. Enforce zero internal-note leakage & private storage isolation via RLS.
-- Rollback Guidance:
--   - Drop portal RLS policies, helper functions, and tables only in staging;
--     empty private bucket objects before dropping bucket in test resets.
-- ============================================================================

-- 1. External Client Business Access (NEVER mixes into business_members!)
CREATE TABLE IF NOT EXISTS public.client_business_access (
  id TEXT PRIMARY KEY DEFAULT ('cba_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  party_id TEXT REFERENCES public.parties(id) ON DELETE SET NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_email TEXT NOT NULL,
  client_name TEXT NOT NULL,
  access_role TEXT NOT NULL CHECK (access_role IN ('client_viewer', 'client_uploader', 'client_approver')) DEFAULT 'client_uploader',
  access_status TEXT NOT NULL CHECK (access_status IN ('active', 'revoked', 'pending')) DEFAULT 'active',
  granted_by UUID NOT NULL REFERENCES auth.users(id),
  revoked_by UUID REFERENCES auth.users(id),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_client_biz_user UNIQUE (business_id, user_id)
);

-- 2. Internal Staff-to-Client-Business Assignments
CREATE TABLE IF NOT EXISTS public.staff_client_assignments (
  id TEXT PRIMARY KEY DEFAULT ('sca_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  assignment_role TEXT NOT NULL CHECK (assignment_role IN ('lead_ca', 'reviewer', 'preparer')) DEFAULT 'preparer',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  assigned_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_staff_client_assignment UNIQUE (business_id, user_id)
);

-- 3. Document Requests
CREATE TABLE IF NOT EXISTS public.document_requests (
  id TEXT PRIMARY KEY DEFAULT ('dreq_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES auth.users(id),
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'General Compliance',
  period_label TEXT,
  due_date DATE,
  status TEXT NOT NULL CHECK (status IN ('requested', 'uploaded', 'under_review', 'approved', 'rejected', 'resubmitted')) DEFAULT 'requested',
  review_notes TEXT,
  reviewed_by UUID REFERENCES auth.users(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 4. Client Documents Metadata (Actual binaries live strictly in private Storage bucket)
CREATE TABLE IF NOT EXISTS public.client_documents (
  id TEXT PRIMARY KEY DEFAULT ('cdoc_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  request_id TEXT REFERENCES public.document_requests(id) ON DELETE SET NULL,
  uploaded_by UUID NOT NULL REFERENCES auth.users(id),
  uploader_role TEXT NOT NULL CHECK (uploader_role IN ('staff', 'client')),
  bucket_id TEXT NOT NULL DEFAULT 'client-portal-documents' CHECK (bucket_id = 'client-portal-documents'),
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 26214400),
  sha256_checksum TEXT NOT NULL,
  version_number INTEGER NOT NULL DEFAULT 1,
  parent_document_id TEXT REFERENCES public.client_documents(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('uploaded', 'approved', 'rejected', 'superseded')) DEFAULT 'uploaded',
  virus_scan_status TEXT NOT NULL CHECK (virus_scan_status IN ('not_configured', 'clean', 'quarantined')) DEFAULT 'not_configured',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_storage_path_biz_prefix CHECK (storage_path LIKE (business_id::text || '/%'))
);

-- 5. Portal Collaboration Tasks
CREATE TABLE IF NOT EXISTS public.portal_tasks (
  id TEXT PRIMARY KEY DEFAULT ('ptsk_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'waiting_on_client', 'in_review', 'completed', 'cancelled')) DEFAULT 'open',
  due_date DATE,
  assigned_to_user_id UUID REFERENCES auth.users(id),
  created_by UUID NOT NULL REFERENCES auth.users(id),
  is_internal_only BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 6. Threaded Portal Comments with Explicit Visibility Isolation
CREATE TABLE IF NOT EXISTS public.portal_comments (
  id TEXT PRIMARY KEY DEFAULT ('pcmt_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('request', 'document', 'task')),
  entity_id TEXT NOT NULL,
  author_user_id UUID NOT NULL REFERENCES auth.users(id),
  author_type TEXT NOT NULL CHECK (author_type IN ('staff', 'client')),
  visibility TEXT NOT NULL CHECK (visibility IN ('client_visible', 'internal_only')) DEFAULT 'client_visible',
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_client_cannot_post_internal CHECK (
    author_type = 'staff' OR visibility = 'client_visible'
  )
);

-- 7. Deduplicated Portal Notifications
CREATE TABLE IF NOT EXISTS public.portal_notifications (
  id TEXT PRIMARY KEY DEFAULT ('pnot_' || gen_random_uuid()::text),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  email_delivery_status TEXT NOT NULL CHECK (email_delivery_status IN ('not_requested', 'sent', 'skipped_unconfigured', 'failed')) DEFAULT 'not_requested',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_portal_notif_dedupe UNIQUE (recipient_user_id, dedupe_key)
);

-- Helper Security-Definer Boundary Functions
CREATE OR REPLACE FUNCTION public.is_active_client_for_business(
  p_business_id UUID,
  p_required_roles TEXT[] DEFAULT ARRAY['client_viewer', 'client_uploader', 'client_approver']
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.client_business_access cba
    WHERE cba.business_id = p_business_id
      AND cba.user_id = auth.uid()
      AND cba.access_status = 'active'
      AND cba.access_role = ANY(p_required_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_portal_authorized_staff(p_business_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = auth.uid()
      AND bm.is_active = TRUE
      AND bm.revoked_at IS NULL
      AND (
        bm.role IN ('owner', 'admin')
        OR NOT EXISTS (
          SELECT 1 FROM public.staff_client_assignments sca
          WHERE sca.business_id = p_business_id AND sca.is_active = TRUE
        )
        OR EXISTS (
          SELECT 1 FROM public.staff_client_assignments sca
          WHERE sca.business_id = p_business_id
            AND sca.user_id = auth.uid()
            AND sca.is_active = TRUE
        )
      )
  );
$$;

-- Enable Row Level Security on all Phase 7 tables
ALTER TABLE public.client_business_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_client_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_notifications ENABLE ROW LEVEL SECURITY;

-- Policies: client_business_access
DROP POLICY IF EXISTS cba_select_policy ON public.client_business_access;
CREATE POLICY cba_select_policy ON public.client_business_access
  FOR SELECT USING (
    user_id = auth.uid() OR public.is_business_admin_or_owner(business_id)
  );
DROP POLICY IF EXISTS cba_manage_policy ON public.client_business_access;
CREATE POLICY cba_manage_policy ON public.client_business_access
  FOR ALL USING (public.is_business_admin_or_owner(business_id))
  WITH CHECK (public.is_business_admin_or_owner(business_id));

-- Policies: staff_client_assignments
DROP POLICY IF EXISTS sca_select_policy ON public.staff_client_assignments;
CREATE POLICY sca_select_policy ON public.staff_client_assignments
  FOR SELECT USING (user_id = auth.uid() OR public.is_business_admin_or_owner(business_id));
DROP POLICY IF EXISTS sca_manage_policy ON public.staff_client_assignments;
CREATE POLICY sca_manage_policy ON public.staff_client_assignments
  FOR ALL USING (public.is_business_admin_or_owner(business_id))
  WITH CHECK (public.is_business_admin_or_owner(business_id));

-- Policies: document_requests
DROP POLICY IF EXISTS dreq_select_policy ON public.document_requests;
CREATE POLICY dreq_select_policy ON public.document_requests
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR public.is_active_client_for_business(business_id)
  );
DROP POLICY IF EXISTS dreq_staff_write_policy ON public.document_requests;
CREATE POLICY dreq_staff_write_policy ON public.document_requests
  FOR ALL USING (public.is_portal_authorized_staff(business_id))
  WITH CHECK (public.is_portal_authorized_staff(business_id));

-- Policies: client_documents (Staff + Active Clients for reads; Uploaders/Approvers + Staff for inserts)
DROP POLICY IF EXISTS cdoc_select_policy ON public.client_documents;
CREATE POLICY cdoc_select_policy ON public.client_documents
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR public.is_active_client_for_business(business_id)
  );
DROP POLICY IF EXISTS cdoc_insert_policy ON public.client_documents;
CREATE POLICY cdoc_insert_policy ON public.client_documents
  FOR INSERT WITH CHECK (
    uploaded_by = auth.uid()
    AND (
      (uploader_role = 'staff' AND public.is_portal_authorized_staff(business_id))
      OR (uploader_role = 'client' AND public.is_active_client_for_business(business_id, ARRAY['client_uploader', 'client_approver']))
    )
  );

-- Policies: portal_tasks (Clients CANNOT read is_internal_only = true!)
DROP POLICY IF EXISTS ptsk_select_policy ON public.portal_tasks;
CREATE POLICY ptsk_select_policy ON public.portal_tasks
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR (is_internal_only = FALSE AND public.is_active_client_for_business(business_id))
  );
DROP POLICY IF EXISTS ptsk_staff_write_policy ON public.portal_tasks;
CREATE POLICY ptsk_staff_write_policy ON public.portal_tasks
  FOR ALL USING (public.is_portal_authorized_staff(business_id))
  WITH CHECK (public.is_portal_authorized_staff(business_id));

-- Policies: portal_comments (Clients NEVER see visibility = 'internal_only'!)
DROP POLICY IF EXISTS pcmt_select_policy ON public.portal_comments;
CREATE POLICY pcmt_select_policy ON public.portal_comments
  FOR SELECT USING (
    public.is_portal_authorized_staff(business_id)
    OR (visibility = 'client_visible' AND public.is_active_client_for_business(business_id))
  );
DROP POLICY IF EXISTS pcmt_insert_policy ON public.portal_comments;
CREATE POLICY pcmt_insert_policy ON public.portal_comments
  FOR INSERT WITH CHECK (
    author_user_id = auth.uid()
    AND (
      (author_type = 'staff' AND public.is_portal_authorized_staff(business_id))
      OR (author_type = 'client' AND visibility = 'client_visible' AND public.is_active_client_for_business(business_id))
    )
  );

-- Policies: portal_notifications (Users only see/mark their own notifications)
DROP POLICY IF EXISTS pnot_select_update_policy ON public.portal_notifications;
CREATE POLICY pnot_select_update_policy ON public.portal_notifications
  FOR SELECT USING (recipient_user_id = auth.uid());
DROP POLICY IF EXISTS pnot_update_own_policy ON public.portal_notifications;
CREATE POLICY pnot_update_own_policy ON public.portal_notifications
  FOR UPDATE USING (recipient_user_id = auth.uid())
  WITH CHECK (recipient_user_id = auth.uid());

-- Private Storage Bucket provisioning (`client-portal-documents`)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'client-portal-documents',
  'client-portal-documents',
  FALSE,
  26214400,
  ARRAY[
    'application/pdf',
    'image/png',
    'image/jpeg',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain'
  ]
)
ON CONFLICT (id) DO NOTHING;

-- Storage RLS Policies: strict first-segment `business_id` check; NO anon public access!
DROP POLICY IF EXISTS portal_storage_read_policy ON storage.objects;
CREATE POLICY portal_storage_read_policy ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'client-portal-documents'
    AND (
      public.is_portal_authorized_staff(((storage.foldername(name))[1])::uuid)
      OR public.is_active_client_for_business(((storage.foldername(name))[1])::uuid)
    )
  );

DROP POLICY IF EXISTS portal_storage_upload_policy ON storage.objects;
CREATE POLICY portal_storage_upload_policy ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'client-portal-documents'
    AND (
      public.is_portal_authorized_staff(((storage.foldername(name))[1])::uuid)
      OR public.is_active_client_for_business(((storage.foldername(name))[1])::uuid, ARRAY['client_uploader', 'client_approver'])
    )
  );
