import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Save,
  Eye,
  Sparkles,
  Image as ImageIcon,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Coins,
  FileText,
  Tag,
  ShieldCheck,
  ExternalLink,
  Send,
  Code2,
  CalendarClock
} from 'lucide-react';
import { articleService } from '../api/articleService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/common/Modal';
import { BuyImageCreditsModal } from '../components/credits/BuyImageCreditsModal';
import { sanitizeSafeHttpUrl, sanitizeImageUrl } from '../utils/urlSanitizer';
import { ArticlePreviewOverlayModal } from '../components/content/ArticlePreviewOverlayModal';
import { ArticleExportDropdown } from '../components/content/ArticleExportDropdown';
import { ArticleQualityPanel } from '../components/content/ArticleQualityPanel';
import {
  WordPressPublishModal,
  buildWordPressPublishToastPayload
} from '../components/content/WordPressPublishModal';
import {
  CustomApiPublishModal,
  buildCustomApiPublishToastPayload
} from '../components/content/CustomApiPublishModal';
import {
  SchedulePublicationModal,
  SCHEDULE_STATUS_META,
  formatUtcDateInTimeZone
} from '../components/content/SchedulePublicationModal';
import {
  buildFeaturedImagePromptClient,
  buildSectionImagePromptClient
} from '../utils/articleImagePrompts';

const TABS = [
  { id: 'content', label: 'Content Editor', icon: FileText },
  { id: 'images', label: 'Visual Images & Credits', icon: ImageIcon },
  { id: 'metadata', label: 'SEO Metadata', icon: Tag },
  { id: 'quality', label: 'Quality Check', icon: ShieldCheck }
];

const EDITABLE_STATUSES = [
  { value: 'draft', label: 'Draft' },
  { value: 'generated', label: 'Generated' },
  { value: 'ready_for_review', label: 'Ready for Review' }
];

const countWordsLocal = (text) => {
  if (typeof text !== 'string' || !text.trim()) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
};

const computeWordCountLocal = ({ title, introduction, sections, conclusion, faqs }) => {
  let total = countWordsLocal(title) + countWordsLocal(introduction) + countWordsLocal(conclusion);
  for (const sec of sections || []) {
    total += countWordsLocal(sec.heading) + countWordsLocal(sec.content);
    for (const sub of sec.subsections || []) {
      total += countWordsLocal(sub.title) + countWordsLocal(sub.content);
    }
  }
  for (const faq of faqs || []) {
    total += countWordsLocal(faq.question) + countWordsLocal(faq.answer);
  }
  return total;
};

const makeIdempotencyKey = (prefix) => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

export const ArticleEditorPage = () => {
  const { articleId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const initialTab = TABS.some((t) => t.id === searchParams.get('tab'))
    ? searchParams.get('tab')
    : 'content';

  const [activeTab, setActiveTab] = useState(initialTab);
  const [loading, setLoading] = useState(true);
  const [article, setArticle] = useState(null);
  const [creditBalance, setCreditBalance] = useState(null);

  // Editable article state
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [status, setStatus] = useState('draft');
  const [primaryKeyword, setPrimaryKeyword] = useState('');
  const [secondaryKeywordsText, setSecondaryKeywordsText] = useState('');
  const [introduction, setIntroduction] = useState('');
  const [sections, setSections] = useState([]);
  const [conclusion, setConclusion] = useState('');
  const [faqs, setFaqs] = useState([]);
  const [featuredImage, setFeaturedImage] = useState(null);
  const [metadata, setMetadata] = useState({
    seoTitle: '',
    metaDescription: '',
    slug: '',
    primaryKeyword: '',
    secondaryKeywords: [],
    suggestedHeadings: [],
    ogTitle: '',
    ogDescription: '',
    featuredImageAltText: ''
  });
  const [qualityReport, setQualityReport] = useState(null);
  const [validationError, setValidationError] = useState(null);
  const [savedContentFingerprint, setSavedContentFingerprint] = useState('');
  const [lastCheckedFingerprint, setLastCheckedFingerprint] = useState('');

  const [saving, setSaving] = useState(false);
  const [regeneratingMetadata, setRegeneratingMetadata] = useState(false);
  const [validating, setValidating] = useState(false);

  // Image generation controls
  const [includeFeatured, setIncludeFeatured] = useState(false);
  const [featuredPrompt, setFeaturedPrompt] = useState('');
  const [featuredAltText, setFeaturedAltText] = useState('');
  const [selectedSections, setSelectedSections] = useState({});
  const [confirmImageModal, setConfirmImageModal] = useState(false);
  const [buyCreditsModalOpen, setBuyCreditsModalOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [wpPublishOpen, setWpPublishOpen] = useState(false);
  const [customApiPublishOpen, setCustomApiPublishOpen] = useState(false);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [generatingImages, setGeneratingImages] = useState(false);
  const [lastImageOutcome, setLastImageOutcome] = useState(null);
  const [pendingBatchKey, setPendingBatchKey] = useState(null);

  const hydrateFromArticle = useCallback((doc) => {
    setArticle(doc);
    setTitle(doc.title || '');
    setSlug(doc.slug || doc.metadata?.slug || '');
    setStatus(doc.status || 'draft');
    setPrimaryKeyword(doc.primaryKeyword || '');
    setSecondaryKeywordsText((doc.secondaryKeywords || []).join(', '));
    setIntroduction(doc.introduction || '');
    setSections(
      [...(doc.sections || [])]
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map((sec, idx) => ({
          _id: sec._id || undefined,
          heading: sec.heading || '',
          content: sec.content || '',
          order: idx,
          subsections: (sec.subsections || []).map((sub) => ({
            _id: sub._id || undefined,
            title: sub.title || '',
            content: sub.content || ''
          })),
          mediaAssetId: sec.mediaAssetId || null,
          imageUrl: sec.imageUrl || null,
          imageAltText: sec.imageAltText || ''
        }))
    );
    setConclusion(doc.conclusion || '');
    setFaqs(
      (doc.faqs || []).map((f) => ({
        _id: f._id || undefined,
        question: f.question || '',
        answer: f.answer || ''
      }))
    );
    setFeaturedImage(doc.featuredImage || null);
    setFeaturedAltText(doc.featuredImage?.altText || doc.metadata?.featuredImageAltText || '');
    setFeaturedPrompt(
      buildFeaturedImagePromptClient({
        title: doc.title,
        primaryKeyword: doc.primaryKeyword,
        introduction: doc.introduction
      })
    );
    const normalizedMeta = {
      seoTitle: doc.metadata?.seoTitle || '',
      metaDescription: doc.metadata?.metaDescription || '',
      slug: doc.metadata?.slug || doc.slug || '',
      primaryKeyword: doc.metadata?.primaryKeyword || doc.primaryKeyword || '',
      secondaryKeywords: doc.metadata?.secondaryKeywords || doc.secondaryKeywords || [],
      suggestedHeadings: doc.metadata?.suggestedHeadings || [],
      ogTitle: doc.metadata?.ogTitle || '',
      ogDescription: doc.metadata?.ogDescription || '',
      featuredImageAltText: doc.metadata?.featuredImageAltText || ''
    };
    const normalizedSec = [...(doc.sections || [])]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((sec, idx) => ({
        _id: sec._id || undefined,
        heading: sec.heading || '',
        content: sec.content || '',
        order: idx,
        subsections: (sec.subsections || []).map((sub) => ({
          _id: sub._id || undefined,
          title: sub.title || '',
          content: sub.content || ''
        })),
        mediaAssetId: sec.mediaAssetId || null,
        imageUrl: sec.imageUrl || null,
        imageAltText: sec.imageAltText || ''
      }));
    const normalizedFaqs = (doc.faqs || []).map((f) => ({
      _id: f._id || undefined,
      question: f.question || '',
      answer: f.answer || ''
    }));
    const secondaryStr = (doc.secondaryKeywords || []).join(', ');
    const fp = JSON.stringify({
      title: doc.title || '',
      slug: doc.slug || doc.metadata?.slug || '',
      primaryKeyword: doc.primaryKeyword || '',
      secondaryKeywordsText: secondaryStr,
      introduction: doc.introduction || '',
      sections: normalizedSec,
      conclusion: doc.conclusion || '',
      faqs: normalizedFaqs,
      featuredImage: doc.featuredImage || null,
      metadata: normalizedMeta
    });

    setMetadata(normalizedMeta);
    setQualityReport(doc.qualityReport || null);
    setValidationError(null);
    setSavedContentFingerprint(fp);
    if (doc.qualityReport) {
      setLastCheckedFingerprint(fp);
    }
  }, []);

  const loadData = useCallback(async () => {
    if (!websiteId || !articleId) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const [artRes, balRes] = await Promise.all([
        articleService.getArticle(websiteId, articleId),
        articleService.getImageCreditsBalance().catch(() => null)
      ]);
      if (artRes?.article) hydrateFromArticle(artRes.article);
      if (balRes?.balance) setCreditBalance(balRes.balance);
    } catch (err) {
      addToast(err.response?.data?.message || 'Failed to load article.', 'error');
    } finally {
      setLoading(false);
    }
  }, [websiteId, articleId, hydrateFromArticle, addToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    setSearchParams({ tab: tabId }, { replace: true });
  };

  const publishModalArticle = useMemo(() => {
    if (!article) return null;
    return {
      ...article,
      title,
      slug,
      featuredImage,
      metadata
    };
  }, [article, title, slug, featuredImage, metadata]);

  const handleCloseWpModal = useCallback(() => {
    setWpPublishOpen(false);
  }, []);

  const handleCloseCustomApiModal = useCallback(() => {
    setCustomApiPublishOpen(false);
  }, []);

  const handleCloseScheduleModal = useCallback(() => {
    setScheduleModalOpen(false);
  }, []);

  const handleScheduleUpdated = useCallback(
    (updatedArticle, schedule) => {
      if (updatedArticle) {
        setArticle((prev) => ({
          ...(prev || {}),
          status: updatedArticle.status || prev?.status,
          wordpressPublishing: updatedArticle.wordpressPublishing || prev?.wordpressPublishing,
          customApiPublishing: updatedArticle.customApiPublishing || prev?.customApiPublishing,
          scheduledPublishing:
            updatedArticle.scheduledPublishing ?? prev?.scheduledPublishing ?? null
        }));
        if (updatedArticle.status) {
          setStatus(updatedArticle.status);
        }
      }
      if (schedule) {
        const msgMap = {
          scheduled: 'Article scheduled for automatic publication.',
          published: 'Scheduled article published successfully!',
          cancelled: 'Scheduled publication cancelled.',
          failed: schedule.lastErrorMessage || 'Scheduled publication failed.'
        };
        const level =
          schedule.status === 'failed'
            ? 'error'
            : schedule.status === 'cancelled'
              ? 'info'
              : 'success';
        addToast(msgMap[schedule.status] || 'Schedule updated.', level, 6000, {
          details: `${schedule.destinationName || schedule.platform} · ${formatUtcDateInTimeZone(schedule.scheduledFor, schedule.timezone)}`
        });
      }
    },
    [addToast]
  );

  const handleWordPressPublished = useCallback(
    (updatedArticle, pubRes) => {
      if (updatedArticle) {
        setArticle((prev) => ({
          ...(prev || {}),
          status: updatedArticle.status || prev?.status,
          wordpressPublishing: updatedArticle.wordpressPublishing || prev?.wordpressPublishing
        }));
        if (updatedArticle.status) {
          setStatus(updatedArticle.status);
        }
      }

      const toastPayload = buildWordPressPublishToastPayload(pubRes);
      if (toastPayload) {
        addToast(toastPayload.message, 'success', 7000, {
          details: toastPayload.details,
          action: toastPayload.action
        });
      }
    },
    [addToast]
  );

  const handleCustomApiPublished = useCallback(
    (updatedArticle, pubRes) => {
      if (updatedArticle) {
        setArticle((prev) => ({
          ...(prev || {}),
          status: updatedArticle.status || prev?.status,
          customApiPublishing: updatedArticle.customApiPublishing || prev?.customApiPublishing
        }));
        if (updatedArticle.status) {
          setStatus(updatedArticle.status);
        }
      }

      const toastPayload = buildCustomApiPublishToastPayload(pubRes);
      if (toastPayload) {
        addToast(toastPayload.message, 'success', 7000, {
          details: toastPayload.details,
          action: toastPayload.action
        });
      }
    },
    [addToast]
  );

  const liveWordCount = useMemo(
    () => computeWordCountLocal({ title, introduction, sections, conclusion, faqs }),
    [title, introduction, sections, conclusion, faqs]
  );

  const handleSaveChanges = async (overrideUpdates = null) => {
    if (!websiteId || !articleId) return;
    setSaving(true);
    try {
      const parsedSecondary = secondaryKeywordsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const normalizedSections = sections.map((sec, idx) => ({
        ...(sec._id ? { _id: sec._id } : {}),
        heading: sec.heading.trim() || `Section ${idx + 1}`,
        content: sec.content,
        order: idx,
        subsections: (sec.subsections || []).map((sub) => ({
          ...(sub._id ? { _id: sub._id } : {}),
          title: sub.title.trim() || 'Subsection',
          content: sub.content
        })),
        mediaAssetId: sec.mediaAssetId || null,
        imageUrl: sec.imageUrl || null,
        imageAltText: sec.imageAltText || ''
      }));

      const payload = overrideUpdates || {
        title: title.trim(),
        slug: slug.trim(),
        status: status === 'published' && !article?.wordpressPublishing?.postId ? 'ready_for_review' : status,
        primaryKeyword: primaryKeyword.trim(),
        secondaryKeywords: parsedSecondary,
        introduction,
        sections: normalizedSections,
        conclusion,
        faqs: faqs
          .filter((f) => f.question.trim() || f.answer.trim())
          .map((f) => ({
            ...(f._id ? { _id: f._id } : {}),
            question: f.question.trim() || 'Question',
            answer: f.answer
          })),
        featuredImage,
        metadata: {
          ...metadata,
          slug: metadata.slug || slug.trim(),
          primaryKeyword: metadata.primaryKeyword || primaryKeyword.trim(),
          secondaryKeywords:
            Array.isArray(metadata.secondaryKeywords) && metadata.secondaryKeywords.length > 0
              ? metadata.secondaryKeywords
              : parsedSecondary
        }
      };

      const res = await articleService.updateArticle(websiteId, articleId, payload);
      if (res?.article) {
        hydrateFromArticle(res.article);
        addToast('Article saved (0 image credits used).', 'success');
      }
    } catch (err) {
      addToast(err.response?.data?.message || 'Failed to save changes.', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Section handlers
  const handleAddSection = () => {
    setSections((prev) => [
      ...prev,
      {
        heading: `New Section ${prev.length + 1}`,
        content: '',
        order: prev.length,
        subsections: [],
        mediaAssetId: null,
        imageUrl: null,
        imageAltText: ''
      }
    ]);
  };

  const handleMoveSection = (index, direction) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= sections.length) return;
    setSections((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIdx, 0, moved);
      return next.map((s, idx) => ({ ...s, order: idx }));
    });
  };

  const handleRemoveSection = (index) => {
    setSections((prev) => prev.filter((_, idx) => idx !== index).map((s, idx) => ({ ...s, order: idx })));
  };

  const handleAddSubsection = (sectionIdx) => {
    setSections((prev) =>
      prev.map((sec, idx) =>
        idx === sectionIdx
          ? {
              ...sec,
              subsections: [...(sec.subsections || []), { title: 'New Subsection', content: '' }]
            }
          : sec
      )
    );
  };

  const handleRemoveSubsection = (sectionIdx, subIdx) => {
    setSections((prev) =>
      prev.map((sec, idx) =>
        idx === sectionIdx
          ? { ...sec, subsections: (sec.subsections || []).filter((_, sIdx) => sIdx !== subIdx) }
          : sec
      )
    );
  };

  const handleAddFaq = () => {
    setFaqs((prev) => [...prev, { question: '', answer: '' }]);
  };

  const handleRemoveFaq = (faqIdx) => {
    setFaqs((prev) => prev.filter((_, idx) => idx !== faqIdx));
  };

  // Image request calculation
  const selectedSectionRequests = useMemo(() => {
    return Object.entries(selectedSections)
      .filter(([, cfg]) => cfg?.selected)
      .map(([sectionId, cfg]) => ({
        sectionId,
        prompt: cfg.prompt || '',
        altText: cfg.altText || ''
      }));
  }, [selectedSections]);

  const requestedImageCount = (includeFeatured ? 1 : 0) + selectedSectionRequests.length;
  const remainingCredits = creditBalance?.totalRemaining ?? null;
  const hasUnsavedSections = sections.some((s) => !s._id);

  const toggleSectionImageChoice = (sec) => {
    if (!sec._id) return;
    setSelectedSections((prev) => {
      const current = prev[sec._id];
      if (current?.selected) {
        const next = { ...prev };
        delete next[sec._id];
        return next;
      }
      const sectionIndex = sections.findIndex((s) => String(s._id) === String(sec._id));
      return {
        ...prev,
        [sec._id]: {
          selected: true,
          prompt: buildSectionImagePromptClient({
            title,
            primaryKeyword,
            section: sec,
            sectionIndex: sectionIndex >= 0 ? sectionIndex : 0,
            allSections: sections
          }),
          altText: `${sec.heading} illustration`
        }
      };
    });
  };

  const handleOpenImageConfirm = () => {
    if (requestedImageCount === 0) {
      addToast('Select the featured image and/or at least one section image first.', 'error');
      return;
    }
    setPendingBatchKey(makeIdempotencyKey('article-img'));
    setConfirmImageModal(true);
  };

  const handleConfirmGenerateImages = async () => {
    if (!websiteId || !articleId || requestedImageCount === 0) return;
    setGeneratingImages(true);
    setLastImageOutcome(null);
    try {
      const res = await articleService.generateImages(websiteId, articleId, {
        includeFeatured,
        featuredPrompt,
        featuredAltText,
        sectionRequests: selectedSectionRequests,
        idempotencyKey: pendingBatchKey || makeIdempotencyKey('article-img')
      });

      if (res?.article) {
        hydrateFromArticle(res.article);
      }
      if (res?.imageResult?.balance) {
        setCreditBalance(res.imageResult.balance);
      } else {
        const bal = await articleService.getImageCreditsBalance().catch(() => null);
        if (bal?.balance) setCreditBalance(bal.balance);
      }

      setLastImageOutcome(res?.imageResult || null);
      setIncludeFeatured(false);
      setSelectedSections({});
      setConfirmImageModal(false);

      const charged = res?.imageResult?.creditsCharged ?? 0;
      const refunded = res?.imageResult?.creditsRefunded ?? 0;
      if (res?.imageResult?.partialSuccess) {
        addToast(
          `Partial image generation: ${charged} credit(s) charged, ${refunded} refunded for failed slots.`,
          'warning'
        );
      } else {
        addToast(`Generated and stored image(s) successfully (${charged} credit(s) used).`, 'success');
      }
    } catch (err) {
      const errData = err.response?.data;
      if (errData?.balance) {
        setCreditBalance(errData.balance);
      }
      addToast(errData?.message || 'Image generation failed. Any unused reserved credits were released.', 'error');
    } finally {
      setGeneratingImages(false);
    }
  };

  const handleDetachFeaturedImage = () => {
    setFeaturedImage(null);
    addToast('Featured image detached locally. Click Save Changes to persist.', 'success');
  };

  const handleDetachSectionImage = (index) => {
    setSections((prev) =>
      prev.map((sec, idx) =>
        idx === index ? { ...sec, mediaAssetId: null, imageUrl: null, imageAltText: '' } : sec
      )
    );
    addToast('Section image detached locally. Click Save Changes to persist.', 'success');
  };

  const handleRegenerateMetadata = async () => {
    if (!websiteId || !articleId) return;
    setRegeneratingMetadata(true);
    try {
      const res = await articleService.generateMetadata(websiteId, articleId);
      if (res?.article) hydrateFromArticle(res.article);
      addToast('SEO metadata regenerated (0 image credits used).', 'success');
    } catch (err) {
      addToast(err.response?.data?.message || 'Failed to regenerate SEO metadata.', 'error');
    } finally {
      setRegeneratingMetadata(false);
    }
  };

  const currentContentFingerprint = useMemo(
    () =>
      JSON.stringify({
        title,
        slug,
        primaryKeyword,
        secondaryKeywordsText,
        introduction,
        sections,
        conclusion,
        faqs,
        featuredImage,
        metadata
      }),
    [
      title,
      slug,
      primaryKeyword,
      secondaryKeywordsText,
      introduction,
      sections,
      conclusion,
      faqs,
      featuredImage,
      metadata
    ]
  );

  const isQualityReportOutdated = Boolean(
    qualityReport && lastCheckedFingerprint && currentContentFingerprint !== lastCheckedFingerprint
  );
  const hasUnsavedEdits = Boolean(
    savedContentFingerprint && currentContentFingerprint !== savedContentFingerprint
  );

  const handleRunQualityCheck = async () => {
    if (!websiteId || !articleId) return;
    setValidating(true);
    setValidationError(null);
    const snapshotFingerprint = currentContentFingerprint;
    const parsedSecondary = secondaryKeywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const draftSnapshot = {
        title,
        slug,
        primaryKeyword,
        secondaryKeywords: parsedSecondary,
        introduction,
        sections,
        conclusion,
        faqs,
        featuredImage,
        metadata
      };
      const res = await articleService.validateArticle(websiteId, articleId, draftSnapshot);
      if (res?.article && !res.validatedUnsavedDraft) {
        hydrateFromArticle(res.article);
      }
      if (res?.qualityReport) {
        setQualityReport(res.qualityReport);
        setLastCheckedFingerprint(snapshotFingerprint);
      }
      addToast('Quality analysis updated for your current article.', 'success');
    } catch (err) {
      const msg = err?.message || err?.response?.data?.message || 'Quality validation failed.';
      setValidationError(msg);
      addToast(msg, 'error');
    } finally {
      setValidating(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-16 surface-card animate-pulse" />
        <div className="h-96 surface-card animate-pulse" />
      </div>
    );
  }

  if (!article) {
    return (
      <div className="surface-card p-10 text-center space-y-3">
        <p className="text-sm text-text-secondary">
          Article could not be loaded for the active website. Ensure the matching website is selected.
        </p>
        <Link
          to="/content-studio"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 text-white text-sm font-medium"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Content Studio
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <Link
            to="/content-studio"
            className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-text-primary transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Content Studio
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold text-text-primary tracking-tight">
              {title || article.title}
            </h1>
            <span className="text-xs px-2 py-0.5 rounded-md bg-white/[0.06] text-text-secondary capitalize">
              {article.articleType}
            </span>
          </div>
          <div className="text-xs text-text-muted flex flex-wrap items-center gap-3">
            <span>{liveWordCount.toLocaleString()} words</span>
            <span>Primary keyword: {primaryKeyword}</span>
            {activeWebsite?.domain && <span>Website: {activeWebsite.domain}</span>}
            {article.wordpressPublishing?.postId && (
              <span className="inline-flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                    article.wordpressPublishing.wpStatus === 'publish'
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {article.wordpressPublishing.wpStatus === 'publish'
                    ? `WP Published · #${article.wordpressPublishing.postId}`
                    : `WP Draft · #${article.wordpressPublishing.postId}`}
                </span>
                {(article.wordpressPublishing.lastUpdatedAt ||
                  article.wordpressPublishing.lastPublishedAt) && (
                  <span className="text-[11px] text-text-muted">
                    Synced{' '}
                    {new Date(
                      article.wordpressPublishing.lastUpdatedAt ||
                        article.wordpressPublishing.lastPublishedAt
                    ).toLocaleString()}
                  </span>
                )}
                {sanitizeSafeHttpUrl(article.wordpressPublishing.publishedUrl) && (
                  <a
                    href={sanitizeSafeHttpUrl(article.wordpressPublishing.publishedUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-medium"
                  >
                    {article.wordpressPublishing.wpStatus === 'publish'
                      ? 'View Article'
                      : 'View Draft'}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </span>
            )}
            {article.customApiPublishing?.destinationArticleId && (
              <span className="inline-flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                    article.customApiPublishing.publishStatus === 'publish'
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {article.customApiPublishing.publishStatus === 'publish'
                    ? `API Published · ${article.customApiPublishing.destinationArticleId}`
                    : `API Draft · ${article.customApiPublishing.destinationArticleId}`}
                </span>
                {(article.customApiPublishing.lastUpdatedAt ||
                  article.customApiPublishing.lastPublishedAt) && (
                  <span className="text-[11px] text-text-muted">
                    Synced{' '}
                    {new Date(
                      article.customApiPublishing.lastUpdatedAt ||
                        article.customApiPublishing.lastPublishedAt
                    ).toLocaleString()}
                  </span>
                )}
                {sanitizeSafeHttpUrl(article.customApiPublishing.destinationUrl) && (
                  <a
                    href={sanitizeSafeHttpUrl(article.customApiPublishing.destinationUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-medium"
                  >
                    {article.customApiPublishing.publishStatus === 'publish'
                      ? 'View Live Article'
                      : 'View Draft'}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </span>
            )}
            {article.scheduledPublishing?.status && (
              <span className="inline-flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                    (
                      SCHEDULE_STATUS_META[article.scheduledPublishing.status] ||
                      SCHEDULE_STATUS_META.scheduled
                    ).badgeClass
                  }`}
                >
                  <CalendarClock className="w-3 h-3" />
                  {(
                    SCHEDULE_STATUS_META[article.scheduledPublishing.status] ||
                    SCHEDULE_STATUS_META.scheduled
                  ).label}
                  {article.scheduledPublishing.destinationName
                    ? ` · ${article.scheduledPublishing.destinationName}`
                    : ''}
                </span>
                {article.scheduledPublishing.scheduledFor && (
                  <span className="text-[11px] text-text-muted">
                    {formatUtcDateInTimeZone(
                      article.scheduledPublishing.scheduledFor,
                      article.scheduledPublishing.timezone
                    )}
                  </span>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Article Status"
            className="bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
          >
            {EDITABLE_STATUSES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                LINKORA: {opt.label}
              </option>
            ))}
            {status === 'published' && (
              <option value="published">LINKORA: Published</option>
            )}
          </select>

          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/10 text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.04]"
          >
            <Eye className="w-4 h-4" />
            Preview Article
          </button>

          <ArticleExportDropdown
            websiteId={websiteId}
            articleId={article?._id}
            articleSlug={slug}
            articleTitle={title}
            hasUnsavedEdits={hasUnsavedEdits}
          />

          <button
            type="button"
            onClick={() => setWpPublishOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-medium text-emerald-400 transition-colors"
          >
            <Send className="w-4 h-4" />
            {article.wordpressPublishing?.postId ? 'Update WordPress' : 'Publish to WordPress'}
          </button>

          <button
            type="button"
            onClick={() => setCustomApiPublishOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-medium text-emerald-400 transition-colors"
          >
            <Code2 className="w-4 h-4" />
            {article.customApiPublishing?.destinationArticleId
              ? 'Update Custom API'
              : 'Publish via API'}
          </button>

          <button
            type="button"
            onClick={() => setScheduleModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-medium text-emerald-400 transition-colors"
          >
            <CalendarClock className="w-4 h-4" />
            {['scheduled', 'failed'].includes(article.scheduledPublishing?.status)
              ? 'Manage Schedule'
              : 'Schedule'}
          </button>

          <button
            type="button"
            onClick={() => handleSaveChanges()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium transition-colors disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {/* Tabs + Image Credit Pill */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-white/[0.08] pb-3">
        <div className="flex flex-wrap gap-2">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => handleTabChange(t.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors border ${
                  active
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-transparent border-white/10 text-text-secondary hover:text-text-primary'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {creditBalance && (
          <div className="inline-flex flex-wrap items-center gap-2.5 text-xs px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-text-secondary">
            <Coins className="w-3.5 h-3.5 text-emerald-400" />
            <span>
              Credits:{' '}
              <strong className="text-text-primary">{creditBalance.totalRemaining}</strong>
              <span className="text-text-muted ml-1">
                ({creditBalance.included?.remaining ?? 0} incl. / {creditBalance.purchased?.remaining ?? 0} purch.)
              </span>
            </span>
            <button
              type="button"
              onClick={() => setBuyCreditsModalOpen(true)}
              className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 font-medium"
            >
              Buy More Image Credits
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: CONTENT EDITOR */}
      {activeTab === 'content' && (
        <div className="space-y-6">
          <div className="surface-card p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  Article Title
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  URL Slug
                </label>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  Primary Keyword
                </label>
                <input
                  type="text"
                  value={primaryKeyword}
                  onChange={(e) => setPrimaryKeyword(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  Secondary Keywords (comma-separated)
                </label>
                <input
                  type="text"
                  value={secondaryKeywordsText}
                  onChange={(e) => setSecondaryKeywordsText(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {sanitizeImageUrl(featuredImage?.imageUrl) && (
              <div className="surface-elevated p-4 rounded-xl border border-white/10 flex flex-col sm:flex-row sm:items-center gap-4">
                <img
                  src={sanitizeImageUrl(featuredImage.imageUrl)}
                  alt={featuredImage.altText || title}
                  className="w-32 h-20 object-cover rounded-lg border border-white/10 shrink-0"
                />
                <div className="flex-1 space-y-2">
                  <div className="text-xs font-medium text-text-primary">Featured Image Attached</div>
                  <input
                    type="text"
                    value={featuredImage.altText || ''}
                    onChange={(e) =>
                      setFeaturedImage((prev) => ({ ...(prev || {}), altText: e.target.value }))
                    }
                    placeholder="Featured image alt text..."
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleDetachFeaturedImage}
                  className="px-3 py-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 text-xs"
                >
                  Remove Image
                </button>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Introduction
              </label>
              <textarea
                rows={4}
                value={introduction}
                onChange={(e) => setIntroduction(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Sections */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text-primary">
                Article Sections ({sections.length})
              </h2>
              <button
                type="button"
                onClick={handleAddSection}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-xs font-medium hover:bg-emerald-500/20"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Section
              </button>
            </div>

            {sections.map((sec, idx) => (
              <div key={sec._id || `sec-${idx}`} className="surface-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider">
                    Section {idx + 1}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveSection(idx, -1)}
                      aria-label={`Move section ${idx + 1} up`}
                      className="p-1.5 rounded-lg border border-white/10 text-text-secondary hover:text-text-primary disabled:opacity-30"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === sections.length - 1}
                      onClick={() => handleMoveSection(idx, 1)}
                      aria-label={`Move section ${idx + 1} down`}
                      className="p-1.5 rounded-lg border border-white/10 text-text-secondary hover:text-text-primary disabled:opacity-30"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveSection(idx)}
                      aria-label={`Delete section ${idx + 1}`}
                      className="p-1.5 rounded-lg border border-white/10 text-text-secondary hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    Section Heading (H2)
                  </label>
                  <input
                    type="text"
                    value={sec.heading}
                    onChange={(e) =>
                      setSections((prev) =>
                        prev.map((s, sIdx) => (sIdx === idx ? { ...s, heading: e.target.value } : s))
                      )
                    }
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    Section Body
                  </label>
                  <textarea
                    rows={5}
                    value={sec.content}
                    onChange={(e) =>
                      setSections((prev) =>
                        prev.map((s, sIdx) => (sIdx === idx ? { ...s, content: e.target.value } : s))
                      )
                    }
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>

                {sanitizeImageUrl(sec.imageUrl) && (
                  <div className="surface-elevated p-3 rounded-lg border border-white/10 flex flex-col sm:flex-row sm:items-center gap-3">
                    <img
                      src={sanitizeImageUrl(sec.imageUrl)}
                      alt={sec.imageAltText || sec.heading}
                      className="w-24 h-16 object-cover rounded border border-white/10 shrink-0"
                    />
                    <div className="flex-1">
                      <input
                        type="text"
                        value={sec.imageAltText || ''}
                        onChange={(e) =>
                          setSections((prev) =>
                            prev.map((s, sIdx) =>
                              sIdx === idx ? { ...s, imageAltText: e.target.value } : s
                            )
                          )
                        }
                        placeholder="Section image alt text..."
                        className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDetachSectionImage(idx)}
                      className="px-2.5 py-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 text-xs"
                    >
                      Detach
                    </button>
                  </div>
                )}

                {/* Subsections */}
                <div className="pl-3 border-l border-white/10 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-text-muted">
                      Subsections (H3) ({(sec.subsections || []).length})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleAddSubsection(idx)}
                      className="text-xs text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" />
                      Add Subsection
                    </button>
                  </div>

                  {(sec.subsections || []).map((sub, subIdx) => (
                    <div key={sub._id || `sub-${idx}-${subIdx}`} className="bg-[#0B0D10]/70 p-3 rounded-lg border border-white/[0.06] space-y-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={sub.title}
                          onChange={(e) =>
                            setSections((prev) =>
                              prev.map((s, sIdx) =>
                                sIdx === idx
                                  ? {
                                      ...s,
                                      subsections: s.subsections.map((sb, sbIdx) =>
                                        sbIdx === subIdx ? { ...sb, title: e.target.value } : sb
                                      )
                                    }
                                  : s
                              )
                            )
                          }
                          placeholder="Subsection heading"
                          className="flex-1 bg-[#0B0D10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveSubsection(idx, subIdx)}
                          className="text-text-muted hover:text-red-400 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <textarea
                        rows={3}
                        value={sub.content}
                        onChange={(e) =>
                          setSections((prev) =>
                            prev.map((s, sIdx) =>
                              sIdx === idx
                                ? {
                                    ...s,
                                    subsections: s.subsections.map((sb, sbIdx) =>
                                      sbIdx === subIdx ? { ...sb, content: e.target.value } : sb
                                    )
                                  }
                                : s
                            )
                          )
                        }
                        placeholder="Subsection content..."
                        className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Conclusion + FAQs */}
          <div className="surface-card p-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">Conclusion</label>
              <textarea
                rows={4}
                value={conclusion}
                onChange={(e) => setConclusion(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="space-y-3 pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-text-primary">FAQs ({faqs.length})</span>
                <button
                  type="button"
                  onClick={handleAddFaq}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs text-emerald-400 hover:bg-white/[0.04]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add FAQ
                </button>
              </div>
              {faqs.map((faq, fIdx) => (
                <div key={faq._id || `faq-${fIdx}`} className="bg-[#0B0D10]/70 p-3 rounded-lg border border-white/10 space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={faq.question}
                      onChange={(e) =>
                        setFaqs((prev) =>
                          prev.map((f, i) => (i === fIdx ? { ...f, question: e.target.value } : f))
                        )
                      }
                      placeholder="FAQ Question"
                      className="flex-1 bg-[#0B0D10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveFaq(fIdx)}
                      className="text-text-muted hover:text-red-400 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={faq.answer}
                    onChange={(e) =>
                      setFaqs((prev) =>
                        prev.map((f, i) => (i === fIdx ? { ...f, answer: e.target.value } : f))
                      )
                    }
                    placeholder="FAQ Answer"
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: VISUAL IMAGES & CREDITS */}
      {activeTab === 'images' && (
        <div className="space-y-5">
          {article.articleType === 'standard' && (
            <div className="surface-card p-5 border border-amber-500/20 bg-amber-500/5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="space-y-1">
                <div className="text-sm font-semibold text-amber-300">
                  Standard Article (Text-Only Mode)
                </div>
                <p className="text-xs text-text-secondary">
                  Standard articles consume 0 image credits. Switch this article to Visual Article mode
                  and save if you want to generate Featured + Section images.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSaveChanges({ articleType: 'visual' })}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium shrink-0"
              >
                Convert to Visual Article
              </button>
            </div>
          )}

          {/* Credit Summary */}
          <div className="surface-card p-5 grid grid-cols-1 md:grid-cols-4 gap-4 items-center">
            <div>
              <div className="text-xs text-text-muted">Monthly Included Remaining</div>
              <div className="text-2xl font-bold text-emerald-400 mt-1">
                {creditBalance ? creditBalance.included?.remaining ?? 0 : '--'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-muted">Purchased Credits Remaining</div>
              <div className="text-2xl font-bold text-text-primary mt-1">
                {creditBalance ? creditBalance.purchased?.remaining ?? 0 : '--'}
              </div>
            </div>
            <div>
              <div className="text-xs text-text-muted">Total Available / Batch Cost</div>
              <div className="text-sm font-medium text-text-secondary mt-1">
                <strong className="text-text-primary text-lg mr-2">
                  {creditBalance ? creditBalance.totalRemaining : '--'}
                </strong>
                <span>• Selecting {requestedImageCount} credit{requestedImageCount === 1 ? '' : 's'}</span>
              </div>
            </div>
            <div className="flex md:justify-end">
              <button
                type="button"
                onClick={() => setBuyCreditsModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-semibold transition-colors"
              >
                <Coins className="w-4 h-4" />
                Buy More Image Credits
              </button>
            </div>
          </div>

          {hasUnsavedSections && (
            <div className="surface-card p-4 border border-amber-500/20 bg-amber-500/5 text-xs text-amber-200 flex items-center justify-between gap-3">
              <span>
                You have newly added unsaved sections. Save changes first so those sections receive IDs before generating section images.
              </span>
              <button
                type="button"
                onClick={() => handleSaveChanges()}
                className="px-3 py-1.5 rounded-lg bg-emerald-500 text-white font-medium shrink-0"
              >
                Save Now
              </button>
            </div>
          )}

          {lastImageOutcome && (
            <div className="surface-card p-4 border border-emerald-500/20 space-y-2">
              <div className="text-sm font-medium text-text-primary">
                Latest Generation Summary: {lastImageOutcome.creditsCharged} credit(s) charged
                {lastImageOutcome.creditsRefunded > 0
                  ? `, ${lastImageOutcome.creditsRefunded} credit(s) refunded`
                  : ''}
              </div>
              {lastImageOutcome.failures?.length > 0 && (
                <ul className="text-xs text-amber-300 list-disc pl-4 space-y-1">
                  {lastImageOutcome.failures.map((f, i) => (
                    <li key={i}>
                      Slot {f.slot}: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Featured Image Slot */}
          <div className="surface-card p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <label className="inline-flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={article.articleType !== 'visual'}
                  checked={includeFeatured}
                  onChange={(e) => setIncludeFeatured(e.target.checked)}
                  className="accent-emerald-500 w-4 h-4"
                />
                <div>
                  <span className="text-sm font-semibold text-text-primary">
                    Featured Image (1 credit)
                  </span>
                  <div className="text-xs text-text-muted">
                    {featuredImage?.imageUrl ? 'Currently attached — generating replaces it.' : 'No featured image attached yet.'}
                  </div>
                </div>
              </label>

              {sanitizeSafeHttpUrl(featuredImage?.imageUrl) && (
                <a
                  href={sanitizeSafeHttpUrl(featuredImage.imageUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:underline"
                >
                  Open Stored Image <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            {sanitizeImageUrl(featuredImage?.imageUrl) && (
              <img
                src={sanitizeImageUrl(featuredImage.imageUrl)}
                alt={featuredImage.altText || title}
                className="w-full max-w-md h-48 object-cover rounded-lg border border-white/10"
              />
            )}

            {includeFeatured && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                <div>
                  <label className="block text-xs text-text-secondary mb-1">Featured Image Prompt</label>
                  <input
                    type="text"
                    value={featuredPrompt}
                    onChange={(e) => setFeaturedPrompt(e.target.value)}
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-text-secondary mb-1">Alt Text</label>
                  <input
                    type="text"
                    value={featuredAltText}
                    onChange={(e) => setFeaturedAltText(e.target.value)}
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Section Image Slots */}
          <div className="surface-card p-5 space-y-4">
            <h3 className="text-sm font-semibold text-text-primary">
              Section Image Slots (1 credit per selected section)
            </h3>
            <div className="space-y-3">
              {sections.map((sec, idx) => {
                const chosen = sec._id ? selectedSections[sec._id] : null;
                return (
                  <div
                    key={sec._id || `img-sec-${idx}`}
                    className="p-4 rounded-xl bg-[#0B0D10]/70 border border-white/10 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <label className="inline-flex items-center gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={article.articleType !== 'visual' || !sec._id}
                          checked={Boolean(chosen?.selected)}
                          onChange={() => toggleSectionImageChoice(sec)}
                          className="accent-emerald-500 w-4 h-4"
                        />
                        <div>
                          <div className="text-sm font-medium text-text-primary">
                            Section {idx + 1}: {sec.heading}
                          </div>
                          <div className="text-xs text-text-muted">
                            {sec.imageUrl ? 'Image attached' : sec._id ? 'Ready for image generation' : 'Save article before generating image'}
                          </div>
                        </div>
                      </label>

                      {sanitizeImageUrl(sec.imageUrl) && (
                        <img
                          src={sanitizeImageUrl(sec.imageUrl)}
                          alt={sec.imageAltText || sec.heading}
                          className="w-24 h-16 object-cover rounded border border-white/10"
                        />
                      )}
                    </div>

                    {chosen?.selected && sec._id && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs text-text-secondary mb-1">Prompt</label>
                          <input
                            type="text"
                            value={chosen.prompt}
                            onChange={(e) =>
                              setSelectedSections((prev) => ({
                                ...prev,
                                [sec._id]: { ...prev[sec._id], prompt: e.target.value }
                              }))
                            }
                            className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-text-secondary mb-1">Alt Text</label>
                          <input
                            type="text"
                            value={chosen.altText}
                            onChange={(e) =>
                              setSelectedSections((prev) => ({
                                ...prev,
                                [sec._id]: { ...prev[sec._id], altText: e.target.value }
                              }))
                            }
                            className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
              <div className="text-xs text-text-secondary">
                {remainingCredits !== null && requestedImageCount > remainingCredits ? (
                  <span className="text-red-400">
                    Insufficient credits: requested {requestedImageCount}, available {remainingCredits}.
                  </span>
                ) : (
                  <span>
                    Selected {requestedImageCount} image slot(s). Credit confirmation will appear before generation.
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={
                  article.articleType !== 'visual' ||
                  requestedImageCount === 0 ||
                  (remainingCredits !== null && requestedImageCount > remainingCredits)
                }
                onClick={handleOpenImageConfirm}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                Generate Selected Images ({requestedImageCount} Credit{requestedImageCount === 1 ? '' : 's'})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: SEO METADATA */}
      {activeTab === 'metadata' && (
        <div className="surface-card p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-text-primary">SEO & Social Metadata</h2>
              <p className="text-xs text-text-muted mt-0.5">
                Text metadata regeneration uses 0 image credits. Save Changes stores your manual edits.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRegenerateMetadata}
              disabled={regeneratingMetadata}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-xs font-medium hover:bg-emerald-500/20 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {regeneratingMetadata ? 'Generating Metadata...' : 'Regenerate with AI'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <div className="flex justify-between text-xs mb-1">
                <label className="text-text-secondary font-medium">SEO Title</label>
                <span className={metadata.seoTitle.length > 65 ? 'text-amber-400' : 'text-text-muted'}>
                  {metadata.seoTitle.length} chars (recommended 30–60)
                </span>
              </div>
              <input
                type="text"
                value={metadata.seoTitle}
                onChange={(e) => setMetadata((m) => ({ ...m, seoTitle: e.target.value }))}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="md:col-span-2">
              <div className="flex justify-between text-xs mb-1">
                <label className="text-text-secondary font-medium">Meta Description</label>
                <span className={metadata.metaDescription.length > 165 ? 'text-amber-400' : 'text-text-muted'}>
                  {metadata.metaDescription.length} chars (recommended 120–160)
                </span>
              </div>
              <textarea
                rows={3}
                value={metadata.metaDescription}
                onChange={(e) => setMetadata((m) => ({ ...m, metaDescription: e.target.value }))}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">Metadata Slug</label>
              <input
                type="text"
                value={metadata.slug}
                onChange={(e) => {
                  setMetadata((m) => ({ ...m, slug: e.target.value }));
                  setSlug(e.target.value);
                }}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Featured Image Alt Text
              </label>
              <input
                type="text"
                value={metadata.featuredImageAltText}
                onChange={(e) =>
                  setMetadata((m) => ({ ...m, featuredImageAltText: e.target.value }))
                }
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">Open Graph Title</label>
              <input
                type="text"
                value={metadata.ogTitle}
                onChange={(e) => setMetadata((m) => ({ ...m, ogTitle: e.target.value }))}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Open Graph Description
              </label>
              <input
                type="text"
                value={metadata.ogDescription}
                onChange={(e) => setMetadata((m) => ({ ...m, ogDescription: e.target.value }))}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {metadata.suggestedHeadings?.length > 0 && (
            <div className="pt-3 border-t border-white/[0.06]">
              <div className="text-xs font-medium text-text-secondary mb-2">Suggested Headings</div>
              <div className="flex flex-wrap gap-2">
                {metadata.suggestedHeadings.map((h, i) => (
                  <span
                    key={i}
                    className="text-xs px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10 text-text-secondary"
                  >
                    {h}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: QUALITY CHECK */}
      {activeTab === 'quality' && (
        <ArticleQualityPanel
          qualityReport={qualityReport}
          validating={validating}
          validationError={validationError}
          isOutdated={isQualityReportOutdated}
          onRunQualityCheck={handleRunQualityCheck}
        />
      )}

      {/* Credit Confirmation Modal */}
      <Modal
        isOpen={confirmImageModal}
        onClose={() => !generatingImages && setConfirmImageModal(false)}
        title="Confirm Image Credit Usage"
        size="sm"
      >
        <div className="space-y-4">
          <div className="surface-elevated p-4 rounded-xl border border-white/10 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-text-muted">Images Requested</span>
              <span className="font-semibold text-text-primary">{requestedImageCount}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">Credits to Deduct</span>
              <span className="font-semibold text-emerald-400">
                {requestedImageCount} credit{requestedImageCount === 1 ? '' : 's'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-text-muted">Current Credit Balance</span>
              <span className="font-semibold text-text-primary">
                {creditBalance?.totalRemaining ?? '--'}
              </span>
            </div>
          </div>

          <p className="text-xs text-text-secondary leading-relaxed">
            Credits are reserved before generation and settled strictly per successfully generated
            and stored image. Any failed slot is automatically refunded.
          </p>

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={generatingImages}
              onClick={() => setConfirmImageModal(false)}
              className="px-4 py-2 rounded-lg border border-white/10 text-xs text-text-secondary hover:text-text-primary"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={generatingImages}
              onClick={handleConfirmGenerateImages}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium disabled:opacity-50"
            >
              <Coins className="w-3.5 h-3.5" />
              {generatingImages
                ? 'Generating Images...'
                : `Confirm & Spend ${requestedImageCount} Credit${requestedImageCount === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </Modal>

      <BuyImageCreditsModal
        isOpen={buyCreditsModalOpen}
        onClose={() => setBuyCreditsModalOpen(false)}
        currentBalance={creditBalance}
        onBalanceUpdated={(nextBal) => setCreditBalance(nextBal)}
      />

      <ArticlePreviewOverlayModal
        isOpen={previewOpen}
        articleId={article?._id}
        websiteId={websiteId}
        hasUnsavedEdits={hasUnsavedEdits}
        onClose={() => setPreviewOpen(false)}
      />

      <WordPressPublishModal
        isOpen={wpPublishOpen}
        websiteId={websiteId}
        article={publishModalArticle}
        onClose={handleCloseWpModal}
        onPublished={handleWordPressPublished}
      />

      <CustomApiPublishModal
        isOpen={customApiPublishOpen}
        websiteId={websiteId}
        article={publishModalArticle}
        onClose={handleCloseCustomApiModal}
        onPublished={handleCustomApiPublished}
      />

      <SchedulePublicationModal
        isOpen={scheduleModalOpen}
        websiteId={websiteId}
        article={publishModalArticle}
        onClose={handleCloseScheduleModal}
        onScheduleUpdated={handleScheduleUpdated}
      />
    </div>
  );
};
