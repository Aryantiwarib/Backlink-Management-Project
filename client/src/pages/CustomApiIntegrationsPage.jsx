import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Code2,
  Plus,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Clock,
  Globe,
  Edit2,
  Trash2,
  Lock,
  Loader2
} from 'lucide-react';
import { customApiService } from '../api/customApiService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/common/Modal';
import { CustomApiConnectionModal } from '../components/integrations/CustomApiConnectionModal';

const STATUS_STYLE = {
  connected: {
    label: 'Connected',
    badgeClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    icon: CheckCircle2
  },
  failed: {
    label: 'Test Failed',
    badgeClass: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    icon: AlertCircle
  },
  pending: {
    label: 'Not Tested Yet',
    badgeClass: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    icon: Clock
  },
  disconnected: {
    label: 'Disconnected',
    badgeClass: 'bg-white/[0.06] text-text-muted border-white/10',
    icon: AlertCircle
  }
};

export const CustomApiIntegrationsPage = () => {
  const { websites, activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const activeWebsiteId = activeWebsite?.id || activeWebsite?._id || null;

  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingConnection, setEditingConnection] = useState(null);
  const [disconnectTarget, setDisconnectTarget] = useState(null);

  const websiteMap = useMemo(() => {
    const map = new Map();
    for (const w of websites) {
      map.set(w.id || w._id, w);
    }
    return map;
  }, [websites]);

  const loadConnections = useCallback(async () => {
    try {
      setLoading(true);
      const res = await customApiService.listConnections();
      setConnections(res?.connections || []);
    } catch (err) {
      addToast(err.message || 'Failed to load Custom API connections.', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadConnections();
  }, [loadConnections]);

  const stats = useMemo(() => {
    const total = connections.length;
    const connected = connections.filter((c) => c.connectionStatus === 'connected').length;
    const issues = connections.filter((c) => c.connectionStatus === 'failed').length;
    return { total, connected, issues };
  }, [connections]);

  const handleOpenCreate = () => {
    setModalMode('create');
    setEditingConnection(null);
    setModalOpen(true);
  };

  const handleOpenEdit = (conn) => {
    setModalMode('edit');
    setEditingConnection(conn);
    setModalOpen(true);
  };

  const handleTestSaved = async (conn) => {
    const id = conn.id || conn._id;
    setTestingId(id);
    try {
      const res = await customApiService.testSavedConnection(id);
      if (res?.connection) {
        setConnections((prev) =>
          prev.map((item) => ((item.id || item._id) === id ? res.connection : item))
        );
      } else {
        await loadConnections();
      }
      addToast(
        `Custom API "${conn.connectionName}" responded HTTP ${res.httpStatus}.`,
        'success'
      );
    } catch (err) {
      await loadConnections();
      addToast(err.message || 'Custom API connection test failed.', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget) return;
    const id = disconnectTarget.id || disconnectTarget._id;
    setDeletingId(id);
    try {
      await customApiService.deleteConnection(id);
      setConnections((prev) => prev.filter((item) => (item.id || item._id) !== id));
      addToast(`Disconnected "${disconnectTarget.connectionName}".`, 'info');
      setDisconnectTarget(null);
    } catch (err) {
      addToast(err.message || 'Failed to disconnect Custom API connection.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-text-muted mb-1 font-mono">
            <span>INTEGRATIONS</span>
            <span>/</span>
            <span className="text-emerald-400">CUSTOM REST APIs</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-text-primary flex items-center gap-2.5">
            <Code2 className="w-6 h-6 text-emerald-400" />
            Custom API Publishing Connections
          </h1>
          <p className="text-xs sm:text-sm text-text-secondary mt-1">
            Publish LINKORA articles directly to custom CMS or headless REST APIs with configurable
            auth and JSON field mappings.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={loadConnections}
            disabled={loading}
            className="p-2.5 rounded-xl bg-[#15191E] border border-white/[0.08] text-text-secondary hover:text-text-primary hover:border-white/[0.14] transition-colors"
            title="Refresh connections"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-emerald-400' : ''}`} />
          </button>

          <button
            type="button"
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-black font-semibold text-xs shadow-glow-brand transition-all"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>Add Custom API</span>
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="surface-card p-4 rounded-2xl border border-white/[0.06]">
          <div className="text-xs text-text-muted">Configured APIs</div>
          <div className="text-2xl font-extrabold text-text-primary mt-1">{stats.total}</div>
        </div>
        <div className="surface-card p-4 rounded-2xl border border-white/[0.06]">
          <div className="text-xs text-text-muted">Verified Endpoints</div>
          <div className="text-2xl font-extrabold text-emerald-400 mt-1">{stats.connected}</div>
        </div>
        <div className="surface-card p-4 rounded-2xl border border-white/[0.06]">
          <div className="text-xs text-text-muted">Failed Checks</div>
          <div className="text-2xl font-extrabold text-rose-400 mt-1">{stats.issues}</div>
        </div>
      </div>

      <div className="surface-card p-4 sm:p-5 rounded-2xl border border-emerald-500/20 flex items-start gap-3 text-xs text-text-secondary">
        <Lock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          All Custom API keys and Bearer tokens are encrypted at rest using AES-256-GCM and never
          exposed in API responses or logs. Endpoints must use HTTPS and pass private-network SSRF
          validation.
        </p>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="h-48 surface-card rounded-2xl animate-pulse" />
          <div className="h-48 surface-card rounded-2xl animate-pulse" />
        </div>
      ) : connections.length === 0 ? (
        <div className="surface-card p-10 rounded-2xl border border-white/[0.06] text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto text-emerald-400">
            <Code2 className="w-6 h-6" />
          </div>
          <h2 className="text-base font-semibold text-text-primary">
            No Custom API Connections Yet
          </h2>
          <p className="text-xs text-text-muted max-w-md mx-auto leading-relaxed">
            Configure your website&apos;s REST endpoint, authentication header, JSON field mappings,
            and response extraction rules to publish articles directly from Content Studio.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={handleOpenCreate}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-black font-semibold text-xs shadow-glow-brand"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              Configure First Custom API
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {connections.map((conn) => {
            const id = conn.id || conn._id;
            const statusCfg = STATUS_STYLE[conn.connectionStatus] || STATUS_STYLE.pending;
            const StatusIcon = statusCfg.icon;
            const linkedSite = conn.websiteId ? websiteMap.get(conn.websiteId) : null;
            const isTesting = testingId === id;
            const enabledFieldCount = Object.values(conn.fieldMappings || {}).filter(
              (m) => m && m.enabled !== false
            ).length;

            return (
              <div
                key={id}
                className="surface-card p-5 rounded-2xl border border-white/[0.07] space-y-4 flex flex-col justify-between"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <h3 className="text-sm font-semibold text-text-primary truncate">
                        {conn.connectionName}
                      </h3>
                      <div className="flex items-center gap-1.5 text-xs text-emerald-400 font-mono truncate">
                        <Globe className="w-3 h-3 shrink-0" />
                        <span className="truncate">{conn.endpointUrl}</span>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border shrink-0 ${statusCfg.badgeClass}`}
                    >
                      <StatusIcon className="w-3.5 h-3.5" />
                      {statusCfg.label}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-[#0B0D10]/70 border border-white/[0.05] text-xs">
                    <div>
                      <span className="text-text-muted block text-[11px]">Auth</span>
                      <span className="text-text-primary font-medium block truncate">
                        {conn.authType === 'api_key' ? 'API Key' : 'Bearer Token'} (
                        {conn.authHeaderName})
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-[11px]">Methods</span>
                      <span className="text-text-primary font-mono block truncate">
                        Create: {conn.createMethod} · Update: {conn.updateMethod}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-[11px]">Workspace</span>
                      <span className="text-text-secondary block truncate">
                        {linkedSite ? linkedSite.domain : 'Standalone'}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-[11px]">Last Tested</span>
                      <span className="text-text-secondary block truncate">
                        {conn.lastTestedAt
                          ? `${new Date(conn.lastTestedAt).toLocaleString()}${
                              conn.lastTestHttpStatus ? ` (${conn.lastTestHttpStatus})` : ''
                            }`
                          : 'Never'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                      {enabledFieldCount} Mapped Fields
                    </span>
                    {conn.supportsDraftStatus && (
                      <span className="px-2 py-0.5 rounded bg-white/[0.05] text-text-secondary">
                        Draft Support
                      </span>
                    )}
                    {conn.supportsUpdate && (
                      <span className="px-2 py-0.5 rounded bg-white/[0.05] text-text-secondary">
                        Updates Supported
                      </span>
                    )}
                  </div>

                  {conn.connectionStatus === 'failed' && conn.lastErrorMessage && (
                    <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex items-start gap-2">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{conn.lastErrorMessage}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => handleTestSaved(conn)}
                    disabled={isTesting}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/25 text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    {isTesting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Testing...
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Test Connection
                      </>
                    )}
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(conn)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-text-secondary hover:text-text-primary hover:bg-white/[0.04] transition-colors"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDisconnectTarget(conn)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-text-secondary hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Disconnect</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <CustomApiConnectionModal
        isOpen={modalOpen}
        mode={modalMode}
        existingConnection={editingConnection}
        websites={websites}
        activeWebsiteId={activeWebsiteId}
        onClose={() => {
          setModalOpen(false);
          setEditingConnection(null);
        }}
        onSaved={(savedConn, action) => {
          setConnections((prev) => {
            const id = savedConn.id || savedConn._id;
            const exists = prev.some((c) => (c.id || c._id) === id);
            if (exists) {
              return prev.map((c) => ((c.id || c._id) === id ? savedConn : c));
            }
            return [savedConn, ...prev];
          });
          addToast(
            action === 'created'
              ? `Saved Custom API "${savedConn.connectionName}".`
              : `Updated Custom API "${savedConn.connectionName}".`,
            'success'
          );
        }}
      />

      <Modal
        isOpen={Boolean(disconnectTarget)}
        onClose={() => !deletingId && setDisconnectTarget(null)}
        title="Disconnect Custom API"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-xs text-text-secondary leading-relaxed">
            Disconnect <strong className="text-text-primary">{disconnectTarget?.connectionName}</strong>?
            Encrypted API credentials for this endpoint will be deleted from LINKORA.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={Boolean(deletingId)}
              onClick={() => setDisconnectTarget(null)}
              className="px-4 py-2 rounded-xl border border-white/10 text-xs text-text-secondary hover:text-text-primary"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={Boolean(deletingId)}
              onClick={handleConfirmDisconnect}
              className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold disabled:opacity-50"
            >
              {deletingId ? 'Disconnecting...' : 'Disconnect API'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
