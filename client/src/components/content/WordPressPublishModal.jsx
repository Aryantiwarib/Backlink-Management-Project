import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Send,
  Plug,
  Globe,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Image as ImageIcon,
  RefreshCw,
  Tag,
  History
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { wordpressService } from '../../api/wordpressService';
import { articleService } from '../../api/articleService';
import { sanitizeSafeHttpUrl, sanitizeImageUrl } from '../../utils/urlSanitizer';

function createPublishIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `wp-pub-${crypto.randomUUID()}`;
  }
  return `wp-pub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Maps verified WordPress publishResult payload to the exact toast title, status metadata,
 * and external view action required for Draft, Published, and Updated operations.
 */
export function buildWordPressPublishToastPayload(publishResult) {
  if (!publishResult || !publishResult.postId) return null;

  const isUpdate = publishResult.operationType === 'update';
  const isPublished = publishResult.wpStatus === 'publish';
  const statusLabel = isPublished ? 'Published' : 'Draft';

  let message = 'Article published successfully!';
  if (isUpdate) {
    message = 'WordPress article updated successfully!';
  } else if (!isPublished) {
    message = 'Draft saved successfully!';
  }

  const actionLabel = isPublished ? 'View Article' : 'View Draft';
  const detailsParts = [`WordPress Post #${publishResult.postId}`, `Status: ${statusLabel}`];
  if (publishResult.seoMetadataReport?.unavailable?.length > 0) {
    detailsParts.push('Note: Check SEO summary in history for plugin field support');
  }

  return {
    message,
    details: detailsParts.join(' · '),
    action: publishResult.publishedUrl
      ? {
          label: actionLabel,
          href: publishResult.publishedUrl
        }
      : null
  };
}

export const WordPressPublishModal = ({
  isOpen,
  websiteId,
  article,
  initialConnections = null, // optional test prop
  onClose,
  onPublished
}) => {
  const [connections, setConnections] = useState(initialConnections || []);
  const [loadingConnections, setLoadingConnections] = useState(!initialConnections);
  const [history, setHistory] = useState([]);

  const [selectedConnectionId, setSelectedConnectionId] = useState(() => {
    if (initialConnections?.length) {
      return (
        article?.wordpressPublishing?.connectionId ||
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
  const [wpStatus, setWpStatus] = useState(() =>
    article?.wordpressPublishing?.wpStatus === 'publish' ? 'publish' : 'draft'
  );
  const [includeFeaturedImage, setIncludeFeaturedImage] = useState(() =>
    Boolean(article?.featuredImage?.imageUrl || article?.featuredImage?.mediaAssetId)
  );
  const [publishAsNewPost, setPublishAsNewPost] = useState(false);

  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState(null);
  const [publishSuccess, setPublishSuccess] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const submittingRef = useRef(false);
  const articleSnapshotRef = useRef(article);
  articleSnapshotRef.current = article;
  const initialConnectionsRef = useRef(initialConnections);
  initialConnectionsRef.current = initialConnections;
  const articleId = article?._id || article?.id || null;
  const hasInitialConnections = Boolean(initialConnections);

  // Initialize form fields & load connections ONLY when opening the modal (never on parent re-renders)
  useEffect(() => {
    if (!isOpen || !articleId) return undefined;

    const currentArticle = articleSnapshotRef.current;
    const presetConnections = initialConnectionsRef.current;

    setTitle(currentArticle?.title || '');
    setSlug(currentArticle?.slug || currentArticle?.metadata?.slug || '');
    setSeoTitle(currentArticle?.metadata?.seoTitle || currentArticle?.title || '');
    setMetaDescription(currentArticle?.metadata?.metaDescription || '');
    setWpStatus(currentArticle?.wordpressPublishing?.wpStatus === 'publish' ? 'publish' : 'draft');
    setIncludeFeaturedImage(
      Boolean(currentArticle?.featuredImage?.imageUrl || currentArticle?.featuredImage?.mediaAssetId)
    );
    setPublishAsNewPost(false);
    setPublishError(null);
    setPublishSuccess(null);
    setIdempotencyKey(createPublishIdempotencyKey());
    submittingRef.current = false;

    if (presetConnections) {
      setConnections(presetConnections);
      setLoadingConnections(false);
      const preferred =
        currentArticle?.wordpressPublishing?.connectionId ||
        presetConnections[0]?.id ||
        presetConnections[0]?._id ||
        '';
      setSelectedConnectionId(preferred);
      return undefined;
    }

    let cancelled = false;
    setLoadingConnections(true);

    Promise.all([
      wordpressService.listConnections().catch(() => ({ connections: [] })),
      websiteId && articleId
        ? articleService
            .getWordPressPublishHistory(websiteId, articleId)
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

        const prevConnId = currentArticle?.wordpressPublishing?.connectionId;
        const matchingLinked = activeList.find((c) => c.websiteId === websiteId);
        const matchingPrev = activeList.find((c) => (c.id || c._id) === prevConnId);
        const fallbackFirst = activeList[0];
        const chosen = matchingPrev || matchingLinked || fallbackFirst || null;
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

  const existingPostForSelectedSite = useMemo(() => {
    const wp = article?.wordpressPublishing;
    if (!wp?.postId || !selectedConnectionId) return null;
    if (String(wp.connectionId) === String(selectedConnectionId)) {
      return wp;
    }
    return null;
  }, [article, selectedConnectionId]);

  const isUpdateMode = Boolean(existingPostForSelectedSite && !publishAsNewPost);

  const handlePublishSubmit = async (e) => {
    e.preventDefault();
    // Synchronous ref lock prevents duplicate requests even if double-clicked in same React frame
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
    setPublishSuccess(null);

    try {
      const res = await articleService.publishToWordPress(websiteId, articleId, {
        connectionId: selectedConnectionId,
        title: title.trim(),
        slug: slug.trim(),
        seoTitle: seoTitle.trim(),
        metaDescription: metaDescription.trim(),
        wpStatus,
        includeFeaturedImage: Boolean(
          includeFeaturedImage && (article?.featuredImage?.imageUrl || article?.featuredImage?.mediaAssetId)
        ),
        mode: isUpdateMode ? 'update' : 'create',
        publishAsNewPost,
        idempotencyKey
      });

      if (res.log) {
        setHistory((prev) => [res.log, ...prev.filter((h) => h._id !== res.log._id)]);
      }
      setPublishSuccess(res.publishResult);
      onPublished?.(res.article, res.publishResult);
      // Close modal smoothly after backend confirmation; toast displays actionable success feedback
      onClose?.();
    } catch (err) {
      setPublishError(err?.message || 'Failed to publish article to WordPress.');
      if (err?.code !== 'WP_PUBLISH_IN_PROGRESS') {
        setIdempotencyKey(createPublishIdempotencyKey());
      }
    } finally {
      submittingRef.current = false;
      setPublishing(false);
    }
  };

  if (!article) return null;

  const hasFeaturedImage = Boolean(
    article.featuredImage?.imageUrl || article.featuredImage?.mediaAssetId
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !publishing && onClose?.()}
      title="Publish to WordPress"
      size="lg"
    >
      {loadingConnections ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-text-secondary">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          <span>Loading connected WordPress websites...</span>
        </div>
      ) : connections.length === 0 ? (
        <div className="py-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto text-emerald-400">
            <Plug className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-text-primary">
              No WordPress Website Connected
            </h3>
            <p className="text-xs text-text-muted max-w-md mx-auto leading-relaxed">
              Connect a verified WordPress website using an Application Password first before
              publishing articles from Content Studio.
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
              to="/integrations/wordpress"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 text-black font-semibold text-xs shadow-glow-brand"
            >
              <Plug className="w-3.5 h-3.5" />
              Connect WordPress Site
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handlePublishSubmit} className="space-y-4">
          {/* Destination WordPress Website Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Target WordPress Website *
              </label>
              <select
                value={selectedConnectionId}
                onChange={(e) => {
                  setSelectedConnectionId(e.target.value);
                  setPublishAsNewPost(false);
                  setPublishSuccess(null);
                  setPublishError(null);
                }}
                required
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              >
                {connections.map((conn) => {
                  const id = conn.id || conn._id;
                  return (
                    <option key={id} value={id}>
                      {conn.connectionName || conn.siteMetadata?.siteName || conn.websiteUrl} (
                      {conn.websiteUrl})
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                WordPress Post Status *
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setWpStatus('draft')}
                  className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                    wpStatus === 'draft'
                      ? 'bg-emerald-500/15 border-emerald-500 text-emerald-400'
                      : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
                  }`}
                >
                  Save as Draft
                </button>
                <button
                  type="button"
                  onClick={() => setWpStatus('publish')}
                  className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                    wpStatus === 'publish'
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
                <span className="text-text-primary font-medium truncate">
                  {selectedConnection.siteMetadata?.siteName || selectedConnection.websiteUrl}
                </span>
                <span className="text-text-muted truncate">
                  as {selectedConnection.wordpressUsername}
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

          {/* Existing Published Post Update vs Create New Choice */}
          {existingPostForSelectedSite && (
            <div className="p-3.5 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/20 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-400 flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5" />
                  Already linked to WordPress Post #{existingPostForSelectedSite.postId}
                </span>
                {sanitizeSafeHttpUrl(existingPostForSelectedSite.publishedUrl) && (
                  <a
                    href={sanitizeSafeHttpUrl(existingPostForSelectedSite.publishedUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-300 hover:underline"
                  >
                    View Existing Post
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              <div className="flex flex-wrap gap-3 pt-0.5">
                <label className="inline-flex items-center gap-2 cursor-pointer text-text-primary">
                  <input
                    type="radio"
                    name="wpPublishMode"
                    checked={!publishAsNewPost}
                    onChange={() => setPublishAsNewPost(false)}
                    className="accent-emerald-500"
                  />
                  <span>Update Existing Post (#{existingPostForSelectedSite.postId})</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer text-text-secondary">
                  <input
                    type="radio"
                    name="wpPublishMode"
                    checked={publishAsNewPost}
                    onChange={() => setPublishAsNewPost(true)}
                    className="accent-emerald-500"
                  />
                  <span>Publish as New Post</span>
                </label>
              </div>
            </div>
          )}

          {/* Editable Article & SEO Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                WordPress Post Title *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                URL Slug *
              </label>
              <input
                type="text"
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-sm text-text-primary font-mono focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* SEO Metadata Preview & Editor */}
          <div className="p-3.5 rounded-xl bg-[#0B0D10]/60 border border-white/[0.06] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-emerald-400" />
                SEO Metadata Preview
              </span>
              <span className="text-[11px] text-text-muted">
                Slug &amp; excerpt sync natively; plugin fields checked on publish
              </span>
            </div>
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
              <label className="block text-[11px] text-text-muted mb-1">
                Meta Description (also populates WordPress excerpt)
              </label>
              <textarea
                rows={2}
                value={metaDescription}
                onChange={(e) => setMetaDescription(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Featured Image Preview & Selection (0 extra credits) */}
          <div className="p-3.5 rounded-xl bg-[#0B0D10]/60 border border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {hasFeaturedImage && sanitizeImageUrl(article.featuredImage.imageUrl) ? (
                <img
                  src={sanitizeImageUrl(article.featuredImage.imageUrl)}
                  alt={article.featuredImage.altText || title}
                  className="w-16 h-16 object-contain rounded-lg border border-white/10 bg-black/40 shrink-0"
                />
              ) : (
                <div className="w-16 h-16 rounded-lg border border-white/10 bg-black/30 flex items-center justify-center text-text-muted shrink-0">
                  <ImageIcon className="w-5 h-5" />
                </div>
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-text-primary">Featured Image</div>
                <p className="text-[11px] text-text-muted mt-0.5">
                  {hasFeaturedImage
                    ? 'Uploads existing stored image to WordPress Media Library (0 image credits).'
                    : 'This article does not have a featured image attached.'}
                </p>
              </div>
            </div>

            {hasFeaturedImage && (
              <label className="inline-flex items-center gap-2 text-xs text-text-primary shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeFeaturedImage}
                  onChange={(e) => setIncludeFeaturedImage(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Upload &amp; Assign</span>
              </label>
            )}
          </div>

          {publishError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-start gap-2 text-xs text-rose-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{publishError}</span>
            </div>
          )}

          {publishSuccess && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  {publishSuccess.operationType === 'update'
                    ? `Updated WordPress Post #${publishSuccess.postId}`
                    : `Published to WordPress (Post #${publishSuccess.postId})`}{' '}
                  ({publishSuccess.wpStatus})
                </span>
                {sanitizeSafeHttpUrl(publishSuccess.publishedUrl) && (
                  <a
                    href={sanitizeSafeHttpUrl(publishSuccess.publishedUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500 text-black font-semibold text-[11px]"
                  >
                    Open in WordPress
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              {publishSuccess.seoMetadataReport && (
                <div className="space-y-1 text-[11px] text-text-secondary pt-1 border-t border-emerald-500/20">
                  {publishSuccess.seoMetadataReport.transferred?.length > 0 && (
                    <div>
                      <span className="text-emerald-300 font-medium">Transferred: </span>
                      {publishSuccess.seoMetadataReport.transferred.join(', ')}
                    </div>
                  )}
                  {publishSuccess.seoMetadataReport.unavailable?.length > 0 && (
                    <div className="text-amber-300">
                      <span className="font-medium">Not transferred by WP REST API: </span>
                      {publishSuccess.seoMetadataReport.unavailable.join('; ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Compact Recent Publish History */}
          {history.length > 0 && (
            <div className="text-[11px] text-text-muted flex items-center justify-between pt-1">
              <span className="inline-flex items-center gap-1">
                <History className="w-3 h-3" />
                Last WordPress sync: {new Date(history[0].createdAt).toLocaleString()} (
                {history[0].operationType} · {history[0].resultStatus})
              </span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              disabled={publishing}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-white/10 text-xs text-text-secondary hover:text-text-primary"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={publishing || !selectedConnectionId}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-black font-semibold text-xs shadow-glow-brand disabled:opacity-50"
            >
              {publishing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {isUpdateMode ? 'Updating WordPress Post...' : 'Publishing to WordPress...'}
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  {isUpdateMode ? 'Update WordPress Post' : 'Publish to WordPress'}
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};
