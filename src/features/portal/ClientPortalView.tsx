import React, { useEffect, useState } from 'react';
import {
  FileText,
  UploadCloud,
  Download,
  Bell,
  CheckCircle2,
  MessageSquare,
  Send,
  ArrowLeft,
  ShieldCheck,
} from 'lucide-react';
import {
  ClientBusinessAccess,
  ClientDocumentRecord,
  DocumentRequestRecord,
  PortalCommentRecord,
  PortalNotificationRecord,
  PortalTaskRecord,
} from '../../types/portal';
import {
  addClientPortalComment,
  fetchClientPortalWorkspace,
  getClientDocumentSignedUrl,
  listClientPortalBusinesses,
  markClientNotificationRead,
  uploadClientPortalDocument,
} from '../../services/portal/portalClientService';
import { subscribeToBusinessPortalUpdates } from '../../services/portal/portalRealtime';

interface ClientPortalViewProps {
  onExitPortalMode?: () => void;
}

export default function ClientPortalView({ onExitPortalMode }: ClientPortalViewProps) {
  const [accessibleBusinesses, setAccessibleBusinesses] = useState<ClientBusinessAccess[]>([]);
  const [selectedBusinessId, setSelectedBusinessId] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [currentAccess, setCurrentAccess] = useState<ClientBusinessAccess | null>(null);
  const [requests, setRequests] = useState<DocumentRequestRecord[]>([]);
  const [documents, setDocuments] = useState<ClientDocumentRecord[]>([]);
  const [tasks, setTasks] = useState<PortalTaskRecord[]>([]);
  const [comments, setComments] = useState<PortalCommentRecord[]>([]);
  const [notifications, setNotifications] = useState<PortalNotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [replyText, setReplyText] = useState<Record<string, string>>({});

  useEffect(() => {
    setLoading(true);
    listClientPortalBusinesses()
      .then((list) => {
        setAccessibleBusinesses(list);
        if (list.length > 0 && !selectedBusinessId) {
          setSelectedBusinessId(list[0].businessId);
        }
      })
      .catch((err: any) => setError(err?.message || 'Unable to load client portal access.'))
      .finally(() => setLoading(false));
  }, []);

  const loadWorkspace = async (bizId: string) => {
    if (!bizId) return;
    setLoading(true);
    setError('');
    try {
      const ws = await fetchClientPortalWorkspace(bizId);
      setCurrentAccess(ws.access);
      setBusinessName(ws.businessName);
      setRequests(ws.requests || []);
      setDocuments(ws.documents || []);
      setTasks(ws.tasks || []);
      setComments(ws.comments || []);
      setNotifications(ws.notifications || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load client portal workspace.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedBusinessId) return;
    loadWorkspace(selectedBusinessId);
    const unsub = subscribeToBusinessPortalUpdates(selectedBusinessId, () => {
      loadWorkspace(selectedBusinessId);
    });
    return unsub;
  }, [selectedBusinessId]);

  const canUpload =
    currentAccess?.accessRole === 'client_uploader' ||
    currentAccess?.accessRole === 'client_approver';

  const handleFileUpload = async (requestId: string, file: File | null) => {
    if (!file || !selectedBusinessId) return;
    setError('');
    setNotice('');
    try {
      await uploadClientPortalDocument(selectedBusinessId, { requestId, file });
      await loadWorkspace(selectedBusinessId);
      setNotice(`Uploaded ${file.name} securely.`);
    } catch (err: any) {
      setError(err?.message || 'Document upload failed.');
    }
  };

  const handleDownload = async (docId: string) => {
    if (!selectedBusinessId) return;
    try {
      const url = await getClientDocumentSignedUrl(selectedBusinessId, docId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setError(err?.message || 'Unable to download document.');
    }
  };

  return (
    <div className="min-h-screen bg-[#FFF8EC] p-6 space-y-6">
      {/* Isolated Client Portal Header */}
      <div className="max-w-5xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white rounded-xl border border-[#E8DFCF] p-4 shadow-2xs">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-[#EAF5FD] text-[#1F86CC] border border-[#3BA0E6]/30">
            <ShieldCheck size={20} />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#12263A]">
              Bazaar-Guru Client Portal {businessName ? `— ${businessName}` : ''}
            </h1>
            <p className="text-xs text-[#3E5368]">
              Isolated Client Workspace • Upload compliance documents, track tasks & communicate with your accounting team.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {accessibleBusinesses.length > 0 && (
            <select
              value={selectedBusinessId}
              onChange={(e) => setSelectedBusinessId(e.target.value)}
              className="rounded-lg border border-[#E8DFCF] bg-[#FFFBF3] px-3 py-2 text-xs font-semibold text-[#12263A]"
            >
              {accessibleBusinesses.map((b) => (
                <option key={b.id} value={b.businessId}>
                  {b.businessName || b.businessId} ({b.accessRole})
                </option>
              ))}
            </select>
          )}
          {onExitPortalMode && (
            <button
              type="button"
              onClick={onExitPortalMode}
              className="flex items-center gap-1 rounded-lg border border-[#E8DFCF] bg-white hover:bg-[#FFFBF3] px-3 py-2 text-xs font-semibold text-[#12263A] cursor-pointer"
            >
              <ArrowLeft size={14} /> Exit Portal
            </button>
          )}
        </div>
      </div>

      <div className="max-w-5xl mx-auto space-y-4">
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

        {accessibleBusinesses.length === 0 && !loading ? (
          <div className="rounded-xl border border-[#E8DFCF] bg-white p-8 text-center text-xs text-[#3E5368]">
            You do not have active external Client Portal invitations right now.
          </div>
        ) : (
          <>
            {/* Notifications Strip */}
            {notifications.some((n) => !n.isRead) && (
              <div className="rounded-xl border border-[#3BA0E6]/30 bg-[#EAF5FD] p-3.5 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#1F86CC]">
                  <Bell size={14} /> Unread Portal Notifications
                </div>
                {notifications
                  .filter((n) => !n.isRead)
                  .map((n) => (
                    <div key={n.id} className="flex items-center justify-between text-xs text-[#12263A]">
                      <span>{n.title} — {n.message}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          await markClientNotificationRead(selectedBusinessId, n.id);
                          await loadWorkspace(selectedBusinessId);
                        }}
                        className="text-[11px] font-semibold text-[#1F86CC] hover:underline cursor-pointer"
                      >
                        Mark Read
                      </button>
                    </div>
                  ))}
              </div>
            )}

            {/* Document Requests */}
            <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-2xs space-y-4">
              <h2 className="text-sm font-bold text-[#12263A] flex items-center gap-2">
                <FileText size={16} className="text-[#1F86CC]" /> Requested Documents ({requests.length})
              </h2>

              {requests.length === 0 ? (
                <p className="text-xs text-[#3E5368]">No pending document requests.</p>
              ) : (
                <div className="space-y-3">
                  {requests.map((req) => {
                    const reqDocs = documents.filter((d) => d.requestId === req.id);
                    const reqComments = comments.filter(
                      (c) => c.entityType === 'request' && c.entityId === req.id && c.visibility === 'client_visible'
                    );
                    return (
                      <div key={req.id} className="rounded-xl border border-[#E8DFCF] bg-[#FFFBF3] p-4 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="font-bold text-sm text-[#12263A]">{req.title}</h3>
                              <span className="px-2 py-0.5 rounded-sm text-[10px] font-semibold uppercase bg-white border border-[#E8DFCF] text-[#1F86CC]">
                                {req.status.replace('_', ' ')}
                              </span>
                            </div>
                            {req.description && <p className="text-xs text-[#3E5368] mt-0.5">{req.description}</p>}
                            {req.reviewNotes && (
                              <p className="text-[11px] text-[#E0771A] font-medium mt-1">
                                Reviewer Note: {req.reviewNotes}
                              </p>
                            )}
                          </div>

                          {canUpload && (
                            <label className="inline-flex items-center gap-1.5 rounded-lg bg-[#E0771A] hover:bg-[#B85D0F] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer shrink-0">
                              <UploadCloud size={14} /> Upload File (Max 25MB)
                              <input
                                type="file"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0] || null;
                                  handleFileUpload(req.id, f);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          )}
                        </div>

                        {reqDocs.length > 0 && (
                          <div className="space-y-1 bg-white rounded-lg border border-[#E8DFCF] p-2.5">
                            {reqDocs.map((doc) => (
                              <div key={doc.id} className="flex items-center justify-between text-xs">
                                <span className="font-medium text-[#12263A]">
                                  {doc.fileName} <span className="text-[10px] text-[#3E5368]">(v{doc.versionNumber})</span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleDownload(doc.id)}
                                  className="flex items-center gap-1 text-[#1F86CC] font-semibold hover:underline cursor-pointer"
                                >
                                  <Download size={12} /> Download
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="space-y-2 pt-1">
                          {reqComments.map((c) => (
                            <div key={c.id} className="rounded-lg bg-white border border-[#E8DFCF] px-3 py-2 text-xs">
                              <span className="font-semibold text-[#1F86CC]">
                                {c.authorType === 'client' ? 'You' : 'Accountant'}:{' '}
                              </span>
                              <span className="text-[#12263A]">{c.body}</span>
                            </div>
                          ))}
                          <div className="flex gap-2 text-xs">
                            <input
                              placeholder="Reply to your accounting team..."
                              value={replyText[req.id] || ''}
                              onChange={(e) => setReplyText((s) => ({ ...s, [req.id]: e.target.value }))}
                              className="flex-1 rounded-lg border border-[#E8DFCF] bg-white px-3 py-1.5"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                const msg = (replyText[req.id] || '').trim();
                                if (!msg) return;
                                await addClientPortalComment(selectedBusinessId, {
                                  entityType: 'request',
                                  entityId: req.id,
                                  body: msg,
                                });
                                setReplyText((s) => ({ ...s, [req.id]: '' }));
                                await loadWorkspace(selectedBusinessId);
                              }}
                              className="flex items-center gap-1 rounded-lg bg-[#1F86CC] text-white px-3 py-1.5 font-semibold cursor-pointer"
                            >
                              <Send size={12} /> Send
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Client-Visible Tasks (Internal Staff Tasks strictly hidden!) */}
            <div className="rounded-xl border border-[#E8DFCF] bg-white p-5 shadow-2xs space-y-3">
              <h2 className="text-sm font-bold text-[#12263A] flex items-center gap-2">
                <CheckCircle2 size={16} className="text-[#1E8E5A]" /> Action Items ({tasks.length})
              </h2>
              {tasks.length === 0 ? (
                <p className="text-xs text-[#3E5368]">No open client action items.</p>
              ) : (
                <div className="divide-y divide-[#E8DFCF]">
                  {tasks.map((t) => (
                    <div key={t.id} className="py-2.5 flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#12263A]">{t.title}</span>
                      <span className="px-2 py-0.5 rounded-sm bg-[#EAF5FD] text-[#1F86CC] text-[10px] font-semibold uppercase">
                        {t.status.replace('_', ' ')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
