import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Send,
  Code2,
  Globe,
  ExternalLink,
  AlertCircle,
  Loader2,
  Image as ImageIcon,
  RefreshCw,
  Tag,
  History
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { customApiService } from '../../api/customApiService';
import { articleService } from '../../api/articleService';
import { sanitizeSafeHttpUrl, sanitizeImageUrl } from '../../utils/urlSanitizer';

function createPublishIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `capi-pub-${crypto.randomUUID()}`;
  }
  return `capi-pub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildCustomApiPublishToastPayload(publishResult) {
  if (!publishResult || (!publishResult.httpStatusCode && !publishResult.operationType)) {
    return null;
  }

  const isUpdate = publishResult.operationType === 'update';
  const isPublished = publishResult.publishStatus === 'published';
  const statusLabel = isPublished ? 'Published' : 'Draft';

  let message = 'Article published via Custom API successfully!';
  if (isUpdate) {
    message = 'Custom API article updated successfully!';
  } else if (!isPublished) {
    message = 'Draft saved via Custom API successfully!';
  }

  const detailsParts = [];
  if (publishResult.destinationArticleId) {
    detailsParts.push(`Destination ID: ${publishResult.destinationArticleId}`);
  }
  detailsParts.push(`Status: ${statusLabel}`);
  if (publishResult.httpStatusCode) {
    detailsParts.push(`HTTP ${publishResult.httpStatusCode}`);
  }

  return {
    message,
    details: detailsParts.join(' · '),
    action: publishResult.destinationUrl
      ? {
          label: isPublished ? 'View Article' : 'View Draft',
          href: publishResult.destinationUrl
        }
      : null
  };
}

export const CustomApiPublishModal = ({
  isOpen,
  websiteId,
  article,
  initialConnections = null,
  initialHistory = null,
  onClose,
  onPublished
}) => {
  const [connections, setConnections] = useState(initialConnections || []);
  const [loadingConnections, setLoadingConnections] = useState(!initialConnections);
  const [history, setHistory] = useState(initialHistory || []);

  const [selectedConnectionId, setSelectedConnectionId] = useState(() => {
    if (initialConnections?.length) {
      return (
        article?.customApiPublishing?.connectionId ||
        initialConnections[0]?.id ||
        initialConnections[0]?._id ||
        ''
      );
    }
    return '';
  });

  const [title, setTitle] = useState(() => article?.title || '');
  const [slug, setSlug] = useState(() => article?.slug || article?.metadata?.slug || '');
  const [seoTitle, setSeoTitle] = useState(
    () => article?.metadata?.seoTitle || article?.title || ''
  );
  const [metaDescription, setMetaDescription] = useState(
    () => article?.metadata?.metaDescription || ''
  );
  const [excerpt, setExcerpt] = useState(
    () => article?.metadata?.metaDescription || article?.introduction?.slice(0, 220) || ''
  );
  const [focusKeyword, setFocusKeyword] = useState(() => article?.primaryKeyword || '');
  const [featuredImageUrl, setFeaturedImageUrl] = useState(
    () => article?.featuredImage?.imageUrl || ''
  );
  const [publishStatus, setPublishStatus] = useState(() =>
    article?.customApiPublishing?.publishStatus === 'draft' ? 'draft' : 'published'
  );
  const [publishAsNewPost, setPublishAsNewPost] = useState(false);

  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const submittingRef = useRef(false);
  const articleSnapshotRef = useRef(article);
  articleSnapshotRef.current = article;
  const initialConnectionsRef = useRef(initialConnections);
  initialConnectionsRef.current = initialConnections;
  const initialHistoryRef = useRef(initialHistory);
  initialHistoryRef.current = initialHistory;

  const articleId = article?._id || article?.id || null;
  const hasInitialConnections = Boolean(initialConnections);

  useEffect(() => {
    if (!isOpen || !articleId) return undefined;

    const currentArticle = articleSnapshotRef.current;
    const presetConns = initialConnectionsRef.current;

    setTitle(currentArticle?.title || '');
    setSlug(currentArticle?.slug || currentArticle?.metadata?.slug || '');
    setSeoTitle(currentArticle?.metadata?.seoTitle || currentArticle?.title || '');
    setMetaDescription(currentArticle?.metadata?.metaDescription || '');
    setExcerpt(
      currentArticle?.metadata?.metaDescription || currentArticle?.introduction?.slice(0, 220) || ''
    );
    setFocusKeyword(currentArticle?.primaryKeyword || '');
    setFeaturedImageUrl(currentArticle?.featuredImage?.imageUrl || '');
    setPublishStatus(
      currentArticle?.customApiPublishing?.publishStatus === 'draft' ? 'draft' : 'published'
    );
    setPublishAsNewPost(false);
    setPublishError(null);
    setIdempotencyKey(createPublishIdempotencyKey());
    submittingRef.current = false;

    if (presetConns) {
      setConnections(presetConns);
      if (initialHistoryRef.current) setHistory(initialHistoryRef.current);
      setLoadingConnections(false);
      const preferred =
        currentArticle?.customApiPublishing?.connectionId ||
        presetConns[0]?.id ||
        presetConns[0]?._id ||
        '';
      setSelectedConnectionId(preferred);
      return undefined;
    }

    let cancelled = false;
    setLoadingConnections(true);

    Promise.all([
      customApiService.listConnections().catch(() => ({ connections: [] })),
      websiteId && articleId
        ? articleService
            .getCustomApiPublishHistory(websiteId, articleId)
            .catch(() => ({ history: [] }))
        : Promise.resolve({ history: [] })
    ])
      .then(([connRes, histRes]) => {
        if (cancelled) return;
        const activeList = (connRes?.connections || []).filter(
          (c) => c.connectionStatus !== 'disconnected'
        );
        setConnections(activeList);
        setHistory(histRes?.history || []);

        const prevConnId = currentArticle?.customApiPublishing?.connectionId;
        const matchingLinked = activeList.find((c) => c.websiteId === websiteId);
        const matchingPrev = activeList.find((c) => (c.id || c._id) === prevConnId);
        const chosen = matchingPrev || matchingLinked || activeList[0] || null;
        setSelectedConnectionId(chosen ? chosen.id || chosen._id : '');
      })
      .finally(() => {
        if (!cancelled) setLoadingConnections(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, websiteId, articleId, hasInitialConnections]);

  const selectedConnection = useMemo(
    () => connections.find((c) => (c.id || c._id) === selectedConnectionId) || null,
    [connections, selectedConnectionId]
  );

  useEffect(() => {
    if (selectedConnection && !selectedConnection.supportsDraftStatus && publishStatus === 'draft') {
      setPublishStatus('published');
    }
  }, [selectedConnection, publishStatus]);

  const existingDestForSelectedConn = useMemo(() => {
    const cap = article?.customApiPublishing;
    if (!cap?.destinationArticleId || !selectedConnectionId) return null;
    if (String(cap.connectionId) === String(selectedConnectionId)) {
      return cap;
    }
    return null;
  }, [article, selectedConnectionId]);

  const isUpdateMode = Boolean(
    existingDestForSelectedConn &&
      selectedConnection?.supportsUpdate !== false &&
      !publishAsNewPost
  );

  const mappedKeysSummary = useMemo(() => {
    if (!selectedConnection?.fieldMappings) return [];
    return Object.entries(selectedConnection.fieldMappings)
      .filter(([, cfg]) => cfg && cfg.enabled !== false && cfg.targetKey)
      .map(([logical, cfg]) => `${logical} -> ${cfg.targetKey}`);
  }, [selectedConnection]);

  const handlePublishSubmit = async (e) => {
    e.preventDefault();
    if (
      submittingRef.current ||
      publishing ||
      !websiteId ||
      !articleId ||
      !selectedConnectionId
    ) {
      return;
    }

    submittingRef.current = true;
    setPublishing(true);
    setPublishError(null);

    try {
      const res = await articleService.publishToCustomApi(websiteId, articleId, {
        connectionId: selectedConnectionId,
        title: title.trim(),
        slug: slug.trim(),
        excerpt: excerpt.trim(),
        seoTitle: seoTitle.trim(),
        metaDescription: metaDescription.trim(),
        focusKeyword: focusKeyword.trim(),
        featuredImageUrl: featuredImageUrl.trim(),
        publishStatus,
        mode: isUpdateMode ? 'update' : 'create',
        publishAsNewPost,
        idempotencyKey
      });

      if (res.log) {
        setHistory((prev) => [res.log, ...prev.filter((h) => h._id !== res.log._id)]);
      }
      onPublished?.(res.article, res.publishResult);
      onClose?.();
    } catch (err) {
      setPublishError(err?.message || 'Custom API publishing failed.');
      if (err?.code !== 'CUSTOM_API_PUBLISH_IN_PROGRESS') {
        setIdempotencyKey(createPublishIdempotencyKey());
      }
    } finally {
      submittingRef.current = false;
      setPublishing(false);
    }
  };

  if (!article) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !publishing && onClose?.()}
      title="Publish via Custom REST API"
      maxWidth="max-w-2xl"
    >
      {loadingConnections ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-text-secondary">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          <span>Loading Custom API connections...</span>
        </div>
      ) : connections.length === 0 ? (
        <div className="py-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto text-emerald-400">
            <Code2 className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-text-primary">
              No Custom API Connection Configured
            </h3>
            <p className="text-xs text-text-muted max-w-md mx-auto leading-relaxed">
              Add a Custom API connection with your REST endpoint, Bearer/API Key credentials, and
              field mappings before publishing articles.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-white/10 text-xs text-text-secondary"
            >
              Cancel
            </button>
            <Link
              to="/integrations/custom-api"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 text-black font-semibold text-xs shadow-glow-brand"
            >
              <Code2 className="w-3.5 h-3.5" />
              Configure Custom API
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handlePublishSubmit} className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Custom API Connection *
              </label>
              <select
                value={selectedConnectionId}
                onChange={(e) => {
                  setSelectedConnectionId(e.target.value);
                  setPublishAsNewPost(false);
                  setPublishError(null);
                }}
                required
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              >
                {connections.map((conn) => {
                  const id = conn.id || conn._id;
                  return (
                    <option key={id} value={id}>
                      {conn.connectionName} ({conn.endpointUrl})
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Target Publication Status
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={selectedConnection && !selectedConnection.supportsDraftStatus}
                  onClick={() => setPublishStatus('draft')}
                  className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40 ${
                    publishStatus === 'draft'
                      ? 'bg-emerald-500/15 border-emerald-500 text-emerald-400'
                      : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
                  }`}
                >
                  Save as Draft
                </button>
                <button
                  type="button"
                  onClick={() => setPublishStatus('published')}
                  className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                    publishStatus === 'published'
                      ? 'bg-emerald-500 border-emerald-500 text-black'
                      : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
                  }`}
                >
                  Publish Live
                </button>
              </div>
            </div>
          </div>

          {selectedConnection && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-[#0B0D10]/70 border border-white/[0.06] text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="text-text-primary font-mono truncate">
                  {isUpdateMode ? selectedConnection.updateMethod : selectedConnection.createMethod}{' '}
                  {selectedConnection.endpointUrl}
                </span>
              </div>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                  selectedConnection.connectionStatus === 'connected'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {selectedConnection.connectionStatus}
              </span>
            </div>
          )}

          {existingDestForSelectedConn && (
            <div className="p-3.5 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/20 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-400 flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5" />
                  Previously published (ID: {existingDestForSelectedConn.destinationArticleId})
                </span>
                {sanitizeSafeHttpUrl(existingDestForSelectedConn.destinationUrl) && (
                  <a
                    href={sanitizeSafeHttpUrl(existingDestForSelectedConn.destinationUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-300 hover:underline"
                  >
                    Open Published Article
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              <div className="flex flex-wrap gap-3">
                {selectedConnection?.supportsUpdate !== false && (
                  <label className="inline-flex items-center gap-2 cursor-pointer text-text-primary">
                    <input
                      type="radio"
                      name="customApiPublishMode"
                      checked={!publishAsNewPost}
                      onChange={() => setPublishAsNewPost(false)}
                      className="accent-emerald-500"
                    />
                    <span>Update Existing Article ({existingDestForSelectedConn.destinationArticleId})</span>
                  </label>
                )}
                <label className="inline-flex items-center gap-2 cursor-pointer text-text-secondary">
                  <input
                    type="radio"
                    name="customApiPublishMode"
                    checked={publishAsNewPost || selectedConnection?.supportsUpdate === false}
                    onChange={() => setPublishAsNewPost(true)}
                    className="accent-emerald-500"
                  />
                  <span>Publish as New Article</span>
                </label>
              </div>
            </div>
          )}

          {/* Review & Edit Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">Title *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">Slug *</label>
              <input
                type="text"
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-sm text-text-primary font-mono focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[11px] text-text-muted mb-1">SEO Title</label>
              <input
                type="text"
                value={seoTitle}
                onChange={(e) => setSeoTitle(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[11px] text-text-muted mb-1">Focus Keyword</label>
              <input
                type="text"
                value={focusKeyword}
                onChange={(e) => setFocusKeyword(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-text-muted mb-1">Meta Description</label>
            <textarea
              rows={2}
              value={metaDescription}
              onChange={(e) => setMetaDescription(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-[11px] text-text-muted mb-1">Excerpt</label>
            <textarea
              rows={2}
              value={excerpt}
              onChange={(e) => setExcerpt(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="p-3 rounded-xl bg-[#0B0D10]/60 border border-white/[0.06] flex items-center gap-3">
            {sanitizeImageUrl(featuredImageUrl) ? (
              <img
                src={sanitizeImageUrl(featuredImageUrl)}
                alt={title}
                className="w-12 h-12 object-contain rounded-lg border border-white/10 bg-black/40 shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-lg border border-white/10 bg-black/30 flex items-center justify-center text-text-muted shrink-0">
                <ImageIcon className="w-4 h-4" />
              </div>
            )}
            <div className="flex-1 min-w-0">
              <label className="block text-[11px] text-text-muted mb-1">
                Featured Image URL
              </label>
              <input
                type="text"
                placeholder="https://..."
                value={featuredImageUrl}
                onChange={(e) => setFeaturedImageUrl(e.target.value)}
                className="w-full bg-[#15191E] border border-white/10 rounded-lg px-2.5 py-1 text-xs font-mono text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {mappedKeysSummary.length > 0 && (
            <div className="p-3 rounded-xl bg-[#0B0D10]/60 border border-white/[0.06] space-y-1.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-text-primary">
                <Tag className="w-3.5 h-3.5 text-emerald-400" />
                <span>Configured Field Mappings</span>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px] font-mono text-text-secondary">
                {mappedKeysSummary.map((item) => (
                  <span key={item} className="px-2 py-0.5 rounded bg-white/[0.04]">
                    {item}
                  </span>
                ))}
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="p-3 rounded-xl bg-[#0B0D10]/50 border border-white/[0.06] space-y-1.5 text-[11px]">
              <div className="font-semibold text-text-secondary flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-emerald-400" />
                Recent Custom API History
              </div>
              {history.slice(0, 3).map((h, i) => (
                <div key={h._id || i} className="flex items-center justify-between gap-2 text-text-muted">
                  <span>
                    {new Date(h.createdAt).toLocaleString()} · {h.operationType} ·{' '}
                    <span className={h.resultStatus === 'succeeded' ? 'text-emerald-400' : 'text-rose-400'}>
                      {h.resultStatus}
                    </span>
                    {h.httpStatusCode ? ` (HTTP ${h.httpStatusCode})` : ''}
                  </span>
                  {sanitizeSafeHttpUrl(h.destinationUrl) && (
                    <a
                      href={sanitizeSafeHttpUrl(h.destinationUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-400 hover:underline shrink-0"
                    >
                      Open
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}

          {publishError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-start gap-2 text-xs text-rose-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{publishError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              disabled={publishing}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-white/10 text-xs text-text-secondary hover:text-text-primary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={publishing || !selectedConnectionId}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-black font-semibold text-xs shadow-glow-brand disabled:opacity-50"
            >
              {publishing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {isUpdateMode ? 'Updating via API...' : 'Publishing via API...'}
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  {isUpdateMode ? 'Update via Custom API' : 'Publish via Custom API'}
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};
