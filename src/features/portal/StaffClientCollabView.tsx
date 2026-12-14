import React, { useEffect, useState } from 'react';
import {
  FolderKanban,
  FileUp,
  CheckCircle2,
  XCircle,
  Lock,
  MessageSquare,
  UserPlus,
  ShieldAlert,
  Download,
  Plus,
  Send,
  RefreshCw,
} from 'lucide-react';
import LucidTabBar from '../../components/shared/LucidTabBar';
import {
  ClientBusinessAccess,
  ClientDocumentRecord,
  ClientPortalRole,
  DocumentRequestRecord,
  PortalCommentRecord,
  PortalTaskRecord,
  StaffClientAssignment,
} from '../../types/portal';
import {
  addStaffPortalComment,
  assignStaffToClient,
  createPortalTask,
  createStaffDocumentRequest,
  fetchStaffCollaborationOverview,
  getStaffDocumentSignedUrl,
  grantClientPortalAccess,
  reviewDocumentRequest,
  revokeClientPortalAccess,
  updatePortalTaskStatus,
} from '../../services/portal/portalClientService';
import { subscribeToBusinessPortalUpdates } from '../../services/portal/portalRealtime';
import { fetchTeamOverview, TeamMemberDTO } from '../../services/team/teamClientService';

function formatFriendlyCollabError(raw: string): string {
  const lower = (raw || '').toLowerCase();
  if (
    lower.includes('schema_not_ready') ||
    lower.includes('pgrst205') ||
    lower.includes('could not find the table') ||
    lower.includes('permission denied') ||
    lower.includes('permissions or schema')
  ) {
    return 'Workspace database setup is incomplete. Run the latest SQL migration & privilege script once in Supabase SQL Editor to enable Client Collaboration.';
  }
  if (lower.includes('no_active_membership') || lower.includes('active business membership')) {
    return 'Your workspace profile is being set up or has no active business selected. Switch or create a business workspace first.';
  }
  return raw || 'Failed to load client collaboration desk.';
}

interface StaffClientCollabViewProps {
  businessId: string | null;
  onSwitchToClientPortalView?: () => void;
}

export default function StaffClientCollabView({
  businessId,
  onSwitchToClientPortalView,
}: StaffClientCollabViewProps) {
  const [subTab, setSubTab] = useState<'requests' | 'tasks' | 'access'>('requests');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [clientAccess, setClientAccess] = useState<ClientBusinessAccess[]>([]);
  const [staffAssignments, setStaffAssignments] = useState<StaffClientAssignment[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMemberDTO[]>([]);
  const [requests, setRequests] = useState<DocumentRequestRecord[]>([]);
  const [documents, setDocuments] = useState<ClientDocumentRecord[]>([]);
  const [tasks, setTasks] = useState<PortalTaskRecord[]>([]);
  const [comments, setComments] = useState<PortalCommentRecord[]>([]);

  // Form states
  const [reqTitle, setReqTitle] = useState('');
  const [reqCategory, setReqCategory] = useState('GST / Tax Returns');
  const [reqPeriod, setReqPeriod] = useState('');
  const [reqDueDate, setReqDueDate] = useState('');
  const [reqDesc, setReqDesc] = useState('');
  const [reviewNotesByReq, setReviewNotesByReq] = useState<Record<string, string>>({});

  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [taskInternalOnly, setTaskInternalOnly] = useState(false);

  const [commentTextByEntity, setCommentTextByEntity] = useState<Record<string, string>>({});
  const [commentVisByEntity, setCommentVisByEntity] = useState<Record<string, 'client_visible' | 'internal_only'>>({});

  const [clientEmail, setClientEmail] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientRole, setClientRole] = useState<ClientPortalRole>('client_uploader');

  const [selectedStaffUserId, setSelectedStaffUserId] = useState('');
  const [staffRole, setStaffRole] = useState<'lead_ca' | 'reviewer' | 'preparer'>('preparer');

  const loadOverview = async () => {
    if (!businessId) return;
    setLoading(true);
    setError('');
    try {
      const [data, teamData] = await Promise.all([
        fetchStaffCollaborationOverview(),
        fetchTeamOverview(businessId).catch(() => null),
      ]);
      setClientAccess(data.clientAccess || []);
      setStaffAssignments(data.staffAssignments || []);
      setRequests(data.requests || []);
      setDocuments(data.documents || []);
      setTasks(data.tasks || []);
      setComments(data.comments || []);
      if (teamData?.members) {
        setTeamMembers(teamData.members.filter((m) => m.isActive));
      }
    } catch (err: any) {
      setError(formatFriendlyCollabError(err?.message || ''));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
    if (!businessId) return;
    const unsub = subscribeToBusinessPortalUpdates(businessId, () => {
      loadOverview();
    });
    return unsub;
  }, [businessId]);

  const runAction = async (fn: () => Promise<void>, okMessage: string) => {
    setError('');
    setNotice('');
    try {
      await fn();
      await loadOverview();
      setNotice(okMessage);
    } catch (err: any) {
      setError(err?.message || 'Collaboration action failed.');
    }
  };

  const handleOpenDownload = async (docId: string) => {
    try {
      const signedUrl = await getStaffDocumentSignedUrl(docId);
      window.open(signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setError(err?.message || 'Unable to generate secure signed download link.');
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#12263A] tracking-tight flex items-center gap-2">
            <FolderKanban size={20} className="text-[#1F86CC]" />
            Client Collaboration & Document Desk
          </h2>
          <p className="text-xs text-[#3E5368] mt-0.5">
            Request compliance documents, track client-visible or internal CA tasks, and manage isolated external client portal access.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadOverview}
            className="flex items-center gap-1.5 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFFBF3] px-3 py-2 text-xs font-semibold text-[#12263A] cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          {onSwitchToClientPortalView && (
            <button
              type="button"
              onClick={onSwitchToClientPortalView}
              className="rounded-lg border border-[#3BA0E6]/40 bg-[#EAF5FD] hover:bg-[#DCEEFB] px-3.5 py-2 text-xs font-semibold text-[#1F86CC] cursor-pointer"
            >
              Open Client Portal View
            </button>
          )}
        </div>
      </div>

      <LucidTabBar
        layoutId="staff-client-collab-tabs"
        activeTab={subTab}
        onChange={(id) => setSubTab(id as any)}
        tabs={[
          { id: 'requests', label: `Document Requests (${requests.length})` },
          { id: 'tasks', label: `Tasks & Internal Notes (${tasks.length})` },
          { id: 'access', label: `Client Access (${clientAccess.filter((a) => a.accessStatus === 'active').length})` },
        ]}
      />

      {error && (
        <div className="rounded-xl border border-[#C23B3B]/30 bg-[#FDECEC] px-4 py-3 text-xs text-[#C23B3B] font-medium">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#1E8E5A]/30 bg-[#E6F6EE] px-4 py-3 text-xs text-[#1E8E5A] font-medium">
          {notice}
        </div>
      )}

      {/* SUBTAB 1: DOCUMENT REQUESTS & UPLOAD REVIEW */}
      {subTab === 'requests' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs space-y-3">
            <h3 className="text-sm font-bold text-[#12263A]">Create Document Request</h3>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
              <input
                placeholder="Request Title * (e.g. GSTR-2B Purchase Register)"
                value={reqTitle}
                onChange={(e) => setReqTitle(e.target.value)}
                className="sm:col-span-2 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-[#12263A]"
              />
              <input
                placeholder="Category (e.g. Bank Statements)"
                value={reqCategory}
                onChange={(e) => setReqCategory(e.target.value)}
                className="rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-[#12263A]"
              />
              <input
                type="date"
                value={reqDueDate}
                onChange={(e) => setReqDueDate(e.target.value)}
                className="rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-[#12263A]"
              />
              <input
                placeholder="Period (e.g. Q1 FY 2026-27)"
                value={reqPeriod}
                onChange={(e) => setReqPeriod(e.target.value)}
                className="rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-[#12263A]"
              />
              <input
                placeholder="Instructions for client..."
                value={reqDesc}
                onChange={(e) => setReqDesc(e.target.value)}
                className="sm:col-span-2 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-[#12263A]"
              />
              <button
                type="button"
                onClick={() =>
                  runAction(async () => {
                    await createStaffDocumentRequest({
                      title: reqTitle,
                      category: reqCategory,
                      periodLabel: reqPeriod,
                      dueDate: reqDueDate || null,
                      description: reqDesc,
                    });
                    setReqTitle('');
                    setReqPeriod('');
                    setReqDesc('');
                  }, 'Document request issued to client portal.')
                }
                className="flex items-center justify-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-4 py-2 font-semibold text-white cursor-pointer"
              >
                <Plus size={14} /> Request Document
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {requests.length === 0 ? (
              <div className="rounded-xl border border-[#E8DFCF] bg-white p-8 text-center text-xs text-[#3E5368]">
                No document requests created for this business yet.
              </div>
            ) : (
              requests.map((req) => {
                const reqDocs = documents.filter((d) => d.requestId === req.id);
                const reqComments = comments.filter((c) => c.entityType === 'request' && c.entityId === req.id);
                return (
                  <div key={req.id} className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="font-bold text-sm text-[#12263A]">{req.title}</h4>
                          <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold uppercase bg-[#EAF5FD] text-[#1F86CC]">
                            {req.status.replace('_', ' ')}
                          </span>
                          <span className="text-[11px] text-[#3E5368]">
                            {req.category}{req.periodLabel ? ` • ${req.periodLabel}` : ''}
                            {req.dueDate ? ` • Due: ${req.dueDate}` : ''}
                          </span>
                        </div>
                        {req.description && <p className="text-xs text-[#3E5368] mt-1">{req.description}</p>}
                        {req.reviewNotes && (
                          <p className="text-[11px] text-[#E0771A] font-medium mt-1">Review Note: {req.reviewNotes}</p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          placeholder="Review notes..."
                          value={reviewNotesByReq[req.id] || ''}
                          onChange={(e) => setReviewNotesByReq((s) => ({ ...s, [req.id]: e.target.value }))}
                          className="rounded-lg border border-[#E8DFCF] px-2.5 py-1.5 text-xs w-40"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            runAction(async () => {
                              await reviewDocumentRequest(req.id, {
                                status: 'approved',
                                reviewNotes: reviewNotesByReq[req.id],
                              });
                            }, 'Document approved.')
                          }
                          className="flex items-center gap-1 rounded-lg bg-[#E6F6EE] text-[#1E8E5A] border border-[#1E8E5A]/30 px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                        >
                          <CheckCircle2 size={13} /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(async () => {
                              await reviewDocumentRequest(req.id, {
                                status: 'rejected',
                                reviewNotes: reviewNotesByReq[req.id],
                              });
                            }, 'Document rejected; client notified to resubmit.')
                          }
                          className="flex items-center gap-1 rounded-lg bg-[#FDECEC] text-[#C23B3B] border border-[#C23B3B]/30 px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                        >
                          <XCircle size={13} /> Reject
                        </button>
                      </div>
                    </div>

                    {/* Uploaded File Versions */}
                    {reqDocs.length > 0 && (
                      <div className="rounded-lg bg-[#FFFBF3] border border-[#E8DFCF] p-3 space-y-1.5">
                        <p className="text-[11px] font-bold text-[#12263A] uppercase tracking-wider">Uploaded Files</p>
                        {reqDocs.map((doc) => (
                          <div key={doc.id} className="flex items-center justify-between text-xs gap-2">
                            <div className="min-w-0 truncate">
                              <span className="font-semibold text-[#12263A]">{doc.fileName}</span>
                              <span className="ml-2 text-[10px] font-mono text-[#3E5368]">
                                v{doc.versionNumber} • {(doc.fileSizeBytes / 1024).toFixed(1)} KB • SHA256:{doc.sha256Checksum.slice(0, 10)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleOpenDownload(doc.id)}
                              className="flex items-center gap-1 text-[#1F86CC] font-semibold hover:underline shrink-0 cursor-pointer"
                            >
                              <Download size={12} /> Signed Download
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Comments Thread with Explicit Client vs Internal-Only Visibility */}
                    <div className="pt-2 border-t border-[#E8DFCF] space-y-2">
                      {reqComments.map((c) => (
                        <div
                          key={c.id}
                          className={`rounded-lg px-3 py-2 text-xs ${
                            c.visibility === 'internal_only'
                              ? 'bg-[#FFF3E0] border border-[#E0771A]/30 text-[#12263A]'
                              : 'bg-[#FFFBF3] border border-[#E8DFCF] text-[#12263A]'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[10px] font-semibold mb-0.5">
                            <span>{c.authorType === 'client' ? 'Client' : 'Staff'}</span>
                            <span className={c.visibility === 'internal_only' ? 'text-[#E0771A]' : 'text-[#1F86CC]'}>
                              {c.visibility === 'internal_only' ? 'Internal Staff Note (Hidden from Client)' : 'Client Visible'}
                            </span>
                          </div>
                          <p>{c.body}</p>
                        </div>
                      ))}

                      <div className="flex flex-wrap gap-2 text-xs">
                        <select
                          value={commentVisByEntity[req.id] || 'client_visible'}
                          onChange={(e) =>
                            setCommentVisByEntity((s) => ({ ...s, [req.id]: e.target.value as any }))
                          }
                          className="rounded-lg border border-[#E8DFCF] bg-white px-2.5 py-1.5"
                        >
                          <option value="client_visible">Client Visible Reply</option>
                          <option value="internal_only">Internal Staff Only Note</option>
                        </select>
                        <input
                          placeholder="Add comment or internal audit note..."
                          value={commentTextByEntity[req.id] || ''}
                          onChange={(e) =>
                            setCommentTextByEntity((s) => ({ ...s, [req.id]: e.target.value }))
                          }
                          className="flex-1 rounded-lg border border-[#E8DFCF] px-3 py-1.5"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            runAction(async () => {
                              await addStaffPortalComment({
                                entityType: 'request',
                                entityId: req.id,
                                visibility: commentVisByEntity[req.id] || 'client_visible',
                                body: commentTextByEntity[req.id] || '',
                              });
                              setCommentTextByEntity((s) => ({ ...s, [req.id]: '' }));
                            }, 'Comment posted.')
                          }
                          className="flex items-center gap-1 rounded-lg bg-[#1F86CC] text-white px-3 py-1.5 font-semibold cursor-pointer"
                        >
                          <Send size={12} /> Post
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 2: TASKS & INTERNAL NOTES */}
      {subTab === 'tasks' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs space-y-3">
            <h3 className="text-sm font-bold text-[#12263A]">Create Collaboration Task</h3>
            <div className="flex flex-col sm:flex-row gap-2.5 text-xs">
              <input
                placeholder="Task title (e.g. Confirm HSN mapping for Q3 import)"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                className="flex-1 rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2"
              />
              <input
                type="date"
                value={taskDue}
                onChange={(e) => setTaskDue(e.target.value)}
                className="rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2"
              />
              <label className="flex items-center gap-1.5 px-2 text-xs text-[#3E5368] cursor-pointer">
                <input
                  type="checkbox"
                  checked={taskInternalOnly}
                  onChange={(e) => setTaskInternalOnly(e.target.checked)}
                />
                Internal Staff Only
              </label>
              <button
                type="button"
                onClick={() =>
                  runAction(async () => {
                    await createPortalTask({
                      title: taskTitle,
                      dueDate: taskDue || null,
                      isInternalOnly: taskInternalOnly,
                    });
                    setTaskTitle('');
                  }, 'Task added.')
                }
                className="rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-4 py-2 font-semibold text-white cursor-pointer"
              >
                Add Task
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#E8DFCF] rounded-xl border border-[#E8DFCF] bg-white">
            {tasks.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#3E5368]">No portal tasks created yet.</div>
            ) : (
              tasks.map((t) => (
                <div key={t.id} className="p-4 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-[#12263A]">{t.title}</span>
                      {t.isInternalOnly ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[10px] font-semibold bg-[#FFF3E0] text-[#E0771A]">
                          <Lock size={10} /> Internal Only
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold bg-[#EAF5FD] text-[#1F86CC]">
                          Client Visible
                        </span>
                      )}
                    </div>
                    {t.dueDate && <p className="text-[11px] text-[#3E5368] mt-0.5">Due: {t.dueDate}</p>}
                  </div>
                  <select
                    value={t.status}
                    onChange={(e) =>
                      runAction(async () => {
                        await updatePortalTaskStatus(t.id, e.target.value as any);
                      }, 'Task status updated.')
                    }
                    className="rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-2.5 py-1.5 text-xs"
                  >
                    <option value="open">Open</option>
                    <option value="waiting_on_client">Waiting on Client</option>
                    <option value="in_review">In Review</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 3: EXTERNAL CLIENT ACCESS & STAFF ASSIGNMENTS */}
      {subTab === 'access' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs space-y-3">
            <div className="flex items-center gap-2">
              <UserPlus size={16} className="text-[#1F86CC]" />
              <h3 className="text-sm font-bold text-[#12263A]">Grant External Client Portal Access</h3>
            </div>
            <p className="text-[11px] text-[#3E5368]">
              External clients receive portal-only access to upload requested files and track compliance tasks without accessing staff accounting or banking.
            </p>
            <div className="space-y-2 text-xs">
              <input
                placeholder="Client Full Name *"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                className="w-full rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2"
              />
              <input
                type="email"
                placeholder="Client Email Address *"
                value={clientEmail}
                onChange={(e) => setClientEmail(e.target.value)}
                className="w-full rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2"
              />
              <select
                value={clientRole}
                onChange={(e) => setClientRole(e.target.value as ClientPortalRole)}
                className="w-full rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
              >
                <option value="client_viewer">Client Viewer (Read & Download Only)</option>
                <option value="client_uploader">Client Uploader (Upload & Comment)</option>
                <option value="client_approver">Client Approver (Upload, Comment & Sign-off)</option>
              </select>
              <button
                type="button"
                onClick={() =>
                  runAction(async () => {
                    await grantClientPortalAccess({
                      clientName,
                      clientEmail,
                      accessRole: clientRole,
                    });
                    setClientName('');
                    setClientEmail('');
                  }, 'External client portal access granted.')
                }
                className="w-full rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] py-2 font-semibold text-white cursor-pointer"
              >
                Grant Client Access
              </button>
            </div>

            <div className="divide-y divide-[#E8DFCF] pt-2">
              {clientAccess.map((acc) => (
                <div key={acc.id} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-bold text-[#12263A]">{acc.clientName}</div>
                    <div className="text-[11px] text-[#3E5368]">
                      {acc.clientEmail} • {acc.accessRole} • <span className="uppercase font-semibold">{acc.accessStatus}</span>
                    </div>
                  </div>
                  {acc.accessStatus === 'active' && (
                    <button
                      type="button"
                      onClick={() =>
                        runAction(async () => {
                          await revokeClientPortalAccess(acc.id);
                        }, 'Client portal access revoked immediately.')
                      }
                      className="rounded-md border border-[#E8DFCF] px-2.5 py-1 text-[#C23B3B] hover:bg-[#FDECEC] cursor-pointer"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[#E8DFCF] bg-white p-4 shadow-2xs space-y-3">
            <div className="flex items-center gap-2">
              <ShieldAlert size={16} className="text-[#E0771A]" />
              <h3 className="text-sm font-bold text-[#12263A]">CA Staff Client Assignments</h3>
            </div>
            <p className="text-[11px] text-[#3E5368]">
              Once explicit staff assignments exist for this business, non-admin staff members can view portal threads only if assigned here.
            </p>
            <div className="space-y-2 text-xs">
              <select
                value={selectedStaffUserId}
                onChange={(e) => setSelectedStaffUserId(e.target.value)}
                className="w-full rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-[#12263A]"
              >
                <option value="">Select a Team Member *</option>
                {teamMembers.map((member) => (
                  <option key={member.id} value={member.userId}>
                    {member.name || member.email || 'Team Member'} {member.email ? `(${member.email})` : ''}
                  </option>
                ))}
              </select>
              <select
                value={staffRole}
                onChange={(e) => setStaffRole(e.target.value as any)}
                className="w-full rounded-lg border border-[#E8DFCF] bg-white px-3 py-2"
              >
                <option value="lead_ca">Lead CA</option>
                <option value="reviewer">Reviewer</option>
                <option value="preparer">Preparer</option>
              </select>
              <button
                type="button"
                disabled={!selectedStaffUserId}
                onClick={() =>
                  runAction(async () => {
                    const chosen = teamMembers.find((m) => m.userId === selectedStaffUserId);
                    await assignStaffToClient({
                      userId: selectedStaffUserId,
                      staffName: chosen?.name,
                      staffEmail: chosen?.email,
                      assignmentRole: staffRole,
                    });
                    setSelectedStaffUserId('');
                  }, 'Staff member assigned to client collaboration desk.')
                }
                className="w-full rounded-lg bg-[#1F86CC] hover:bg-[#166EA8] disabled:opacity-50 py-2 font-semibold text-white cursor-pointer"
              >
                Assign Staff Member
              </button>
            </div>

            <div className="divide-y divide-[#E8DFCF] pt-2">
              {staffAssignments.length === 0 ? (
                <p className="text-xs text-[#3E5368]">No restrictive staff assignments (all business staff permitted).</p>
              ) : (
                staffAssignments.map((sa) => {
                  const matchedMember = teamMembers.find((m) => m.userId === sa.userId);
                  return (
                    <div key={sa.id} className="py-2 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-semibold text-[#12263A]">
                          {sa.staffName || matchedMember?.name || sa.staffEmail || matchedMember?.email || 'Team Member'}
                        </div>
                        {(sa.staffEmail || matchedMember?.email) && (
                          <div className="text-[11px] text-[#3E5368]">
                            {sa.staffEmail || matchedMember?.email}
                          </div>
                        )}
                      </div>
                      <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold bg-[#EAF5FD] text-[#1F86CC] uppercase">
                        {sa.assignmentRole.replace('_', ' ')}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
