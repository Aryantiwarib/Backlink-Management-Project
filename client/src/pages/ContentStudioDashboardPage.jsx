import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  FileText,
  Plus,
  Search,
  Globe,
  Edit3,
  Eye,
  Trash2,
  Image as ImageIcon,
  Coins,
  AlertTriangle,
  Sparkles,
  Calendar
} from 'lucide-react';
import { articleService } from '../api/articleService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/common/Modal';
import { BuyImageCreditsModal } from '../components/credits/BuyImageCreditsModal';
import { ArticlePreviewOverlayModal } from '../components/content/ArticlePreviewOverlayModal';
import {
  SCHEDULE_STATUS_META,
  formatUtcDateInTimeZone
} from '../components/content/SchedulePublicationModal';
import { sanitizeSafeHttpUrl } from '../utils/urlSanitizer';

const STATUS_BADGE_MAP = {
  draft: 'bg-white/[0.06] text-text-secondary border-white/10',
  generating: 'bg-amber-500/10 text-amber-300 border-amber-500/20',
  generated: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  ready_for_review: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30',
  published: 'bg-emerald-600/20 text-emerald-300 border-emerald-500/30'
};

const formatStatusLabel = (status) =>
  String(status || 'draft')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

export const ContentStudioDashboardPage = () => {
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const [articles, setArticles] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [creditBalance, setCreditBalance] = useState(null);

  const [search, setSearch] = useState('');
  const [articleType, setArticleType] = useState('all');
  const [status, setStatus] = useState('all');

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [buyCreditsModalOpen, setBuyCreditsModalOpen] = useState(false);
  const [buyCreditsInitialTab, setBuyCreditsInitialTab] = useState('buy');
  const [previewArticleId, setPreviewArticleId] = useState(null);

  const loadDashboard = useCallback(async () => {
    try {
      setLoading(true);
      const balancePromise = articleService.getImageCreditsBalance().catch(() => null);
      const articlesPromise = websiteId
        ? articleService.listArticles(websiteId, { search, articleType, status })
        : Promise.resolve({ articles: [], total: 0 });

      const [balRes, artRes] = await Promise.all([balancePromise, articlesPromise]);
      if (balRes?.balance) setCreditBalance(balRes.balance);
      setArticles(artRes?.articles || []);
      setTotal(artRes?.total || 0);
    } catch (err) {
      addToast(err.message || 'Failed to load Content Studio articles.', 'error');
    } finally {
      setLoading(false);
    }
  }, [websiteId, search, articleType, status, addToast]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleConfirmDelete = async () => {
    if (!websiteId || !deleteTarget) return;
    try {
      setDeleting(true);
      await articleService.deleteArticle(websiteId, deleteTarget._id);
      addToast(`Deleted "${deleteTarget.title}".`, 'info');
      setDeleteTarget(null);
      await loadDashboard();
    } catch (err) {
      addToast(err.message || 'Failed deleting article.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text-primary tracking-tight flex items-center gap-2.5">
            <Sparkles className="w-6 h-6 text-emerald-400" />
            AI Content Studio
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            Create, edit, optimize, and validate Standard & Visual SEO articles for your active workspace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeWebsite && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-medium text-emerald-400">
              <Globe className="w-3.5 h-3.5" />
              <span>{activeWebsite.domain}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setBuyCreditsInitialTab('buy');
              setBuyCreditsModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-semibold text-emerald-300 transition-colors"
          >
            <Coins className="w-4 h-4" />
            Buy More Image Credits
          </button>
          <Link
            to="/content-studio/calendar"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-semibold text-emerald-300 transition-colors"
          >
            <Calendar className="w-4 h-4" />
            Content Calendar
          </Link>
          <Link
            to="/content-studio/create"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create New Article
          </Link>
        </div>
      </div>

      {/* Summary & Image Credits Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-card rounded-2xl p-4">
          <p className="text-xs text-text-muted">Total Articles</p>
          <p className="text-2xl font-bold text-text-primary mt-1">{total}</p>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <p className="text-xs text-text-muted flex items-center gap-1.5">
            <Coins className="w-3.5 h-3.5 text-emerald-400" />
            Included Monthly Image Credits
          </p>
          <p className="text-2xl font-bold text-emerald-400 mt-1">
            {creditBalance ? creditBalance.included?.remaining ?? 0 : '—'}
          </p>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <p className="text-xs text-text-muted">Purchased Image Credits</p>
          <p className="text-2xl font-bold text-text-primary mt-1">
            {creditBalance ? creditBalance.purchased?.remaining ?? 0 : '—'}
          </p>
        </div>
        <div className="surface-card rounded-2xl p-4 flex flex-col justify-between gap-2">
          <div>
            <p className="text-xs text-text-muted">Total Available Image Credits</p>
            <p className="text-2xl font-bold text-text-primary mt-1">
              {creditBalance ? creditBalance.totalRemaining ?? 0 : '—'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setBuyCreditsInitialTab('buy');
                setBuyCreditsModalOpen(true);
              }}
              className="text-[11px] font-semibold text-emerald-400 hover:underline"
            >
              Buy More Image Credits
            </button>
            <span className="text-text-muted text-[11px]">•</span>
            <button
              type="button"
              onClick={() => {
                setBuyCreditsInitialTab('history');
                setBuyCreditsModalOpen(true);
              }}
              className="text-[11px] text-text-secondary hover:text-text-primary hover:underline"
            >
              Purchase History
            </button>
          </div>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="surface-card rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by article title or primary keyword..."
            className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl pl-9 pr-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-emerald-500/40"
          />
        </div>
        <select
          value={articleType}
          onChange={(e) => setArticleType(e.target.value)}
          className="bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
        >
          <option value="all">All Article Types</option>
          <option value="standard">Standard (Text Only)</option>
          <option value="visual">Visual (Featured + Section Images)</option>
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
        >
          <option value="all">All Statuses</option>
          <option value="draft">Draft</option>
          <option value="generating">Generating</option>
          <option value="generated">Generated</option>
          <option value="ready_for_review">Ready for Review</option>
          <option value="published">Published (Reserved)</option>
        </select>
      </div>

      {/* Articles List */}
      <div className="surface-card rounded-2xl overflow-hidden">
        {!websiteId ? (
          <div className="p-12 text-center space-y-2">
            <Globe className="w-8 h-8 text-text-muted mx-auto" />
            <p className="text-sm font-semibold text-text-primary">No active website selected</p>
            <p className="text-xs text-text-muted">
              Add or select a website workspace to create and manage SEO articles.
            </p>
          </div>
        ) : loading ? (
          <div className="p-12 text-center text-xs text-text-muted">Loading articles...</div>
        ) : articles.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <FileText className="w-9 h-9 text-text-muted mx-auto" />
            <p className="text-sm font-semibold text-text-primary">No articles found</p>
            <p className="text-xs text-text-muted max-w-md mx-auto">
              Generate your first SEO article from scratch, researched keywords, or existing topic clusters.
            </p>
            <Link
              to="/content-studio/create"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
            >
              <Plus className="w-3.5 h-3.5" />
              Create New Article
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-text-muted bg-[#111419]/40">
                  <th className="py-3 px-4">Article</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Words</th>
                  <th className="py-3 px-4 text-right">Quality</th>
                  <th className="py-3 px-4">Created</th>
                  <th className="py-3 px-4">Last Updated</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] text-xs">
                {articles.map((art) => (
                  <tr key={art._id} className="hover:bg-white/[0.02] transition-colors">
                    <td className="py-3.5 px-4">
                      <Link
                        to={`/content-studio/${art._id}/edit`}
                        className="font-semibold text-sm text-text-primary hover:text-emerald-400 transition-colors block"
                      >
                        {art.title}
                      </Link>
                      <span className="text-[11px] text-text-muted">
                        Keyword: {art.primaryKeyword}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      {art.articleType === 'visual' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                          <ImageIcon className="w-3 h-3" />
                          Visual
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.05] text-text-secondary border border-white/10">
                          <FileText className="w-3 h-3" />
                          Standard
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full border ${
                          STATUS_BADGE_MAP[art.status] || STATUS_BADGE_MAP.draft
                        }`}
                      >
                        {formatStatusLabel(art.status)}
                      </span>
                      {art.generationStatus === 'failed' && (
                        <p className="text-[10px] text-rose-400 mt-1">Generation failed</p>
                      )}
                      {art.wordpressPublishing?.postId && (
                        sanitizeSafeHttpUrl(art.wordpressPublishing.publishedUrl) ? (
                          <a
                            href={sanitizeSafeHttpUrl(art.wordpressPublishing.publishedUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block text-[10px] text-emerald-400 hover:underline mt-1"
                          >
                            WP #{art.wordpressPublishing.postId} ·{' '}
                            {art.wordpressPublishing.wpStatus === 'publish' ? 'Published' : 'Draft'}
                          </a>
                        ) : (
                          <span className="block text-[10px] text-emerald-400 mt-1">
                            WP #{art.wordpressPublishing.postId} ·{' '}
                            {art.wordpressPublishing.wpStatus === 'publish' ? 'Published' : 'Draft'}
                          </span>
                        )
                      )}
                      {art.customApiPublishing?.destinationArticleId && (
                        sanitizeSafeHttpUrl(art.customApiPublishing.destinationUrl) ? (
                          <a
                            href={sanitizeSafeHttpUrl(art.customApiPublishing.destinationUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block text-[10px] text-emerald-400 hover:underline mt-1"
                          >
                            API #{art.customApiPublishing.destinationArticleId} ·{' '}
                            {art.customApiPublishing.publishStatus === 'publish' ? 'Published' : 'Draft'}
                          </a>
                        ) : (
                          <span className="block text-[10px] text-emerald-400 mt-1">
                            API #{art.customApiPublishing.destinationArticleId} ·{' '}
                            {art.customApiPublishing.publishStatus === 'publish' ? 'Published' : 'Draft'}
                          </span>
                        )
                      )}
                      {art.scheduledPublishing?.status && (
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] mt-1 ${
                            (
                              SCHEDULE_STATUS_META[art.scheduledPublishing.status] ||
                              SCHEDULE_STATUS_META.scheduled
                            ).badgeClass
                          }`}
                        >
                          {(
                            SCHEDULE_STATUS_META[art.scheduledPublishing.status] ||
                            SCHEDULE_STATUS_META.scheduled
                          ).label}
                          {art.scheduledPublishing.scheduledFor
                            ? ` · ${formatUtcDateInTimeZone(
                                art.scheduledPublishing.scheduledFor,
                                art.scheduledPublishing.timezone
                              )}`
                            : ''}
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-text-primary">
                      {(art.wordCount || 0).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-text-secondary">
                      {typeof art.qualityReport?.overallScore === 'number'
                        ? `${art.qualityReport.overallScore}%`
                        : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-text-muted">
                      {new Date(art.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3.5 px-4 text-text-muted">
                      {new Date(art.updatedAt).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <Link
                          to={`/content-studio/${art._id}/edit`}
                          className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-secondary hover:text-emerald-400"
                          title="Edit article"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </Link>
                        <button
                          type="button"
                          onClick={() => setPreviewArticleId(art._id)}
                          className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-secondary hover:text-emerald-400"
                          title="Preview article"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(art)}
                          className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-secondary hover:text-rose-400"
                          title="Delete article"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Article"
        subtitle="This removes the article draft and structure from your workspace."
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
              <p>
                Delete <strong>{deleteTarget.title}</strong>? Keyword research and topic clusters remain intact.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-xs font-semibold text-white"
              >
                {deleting ? 'Deleting...' : 'Delete Article'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <BuyImageCreditsModal
        isOpen={buyCreditsModalOpen}
        onClose={() => setBuyCreditsModalOpen(false)}
        initialTab={buyCreditsInitialTab}
        currentBalance={creditBalance}
        onBalanceUpdated={(nextBal) => setCreditBalance(nextBal)}
      />

      <ArticlePreviewOverlayModal
        isOpen={Boolean(previewArticleId)}
        articleId={previewArticleId}
        websiteId={websiteId}
        onClose={() => setPreviewArticleId(null)}
      />
    </div>
  );
};
