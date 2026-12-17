import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  X,
  Download,
  Loader2,
  ZoomIn,
  HelpCircle,
  AlertCircle,
  FileText
} from 'lucide-react';
import { articleService } from '../../api/articleService';
import { useWebsite } from '../../context/WebsiteContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { ImageLightboxModal } from './ImageLightboxModal';
import { FormattedProse } from './FormattedProse';
import { sanitizeImageUrl } from '../../utils/urlSanitizer';

const EXIT_ANIMATION_MS = 230;

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Floating white editorial article popup modal with dark backdrop blur,
 * smooth entrance/exit animation, separated toolbar, and independent image lightbox.
 */
export const ArticlePreviewOverlayModal = ({
  isOpen,
  articleId,
  websiteId: websiteIdProp = null,
  initialPreview = null,
  hasUnsavedEdits = false,
  onClose
}) => {
  const { activeWebsite } = useWebsite();
  const { user } = useAuth();
  const { addToast } = useToast();
  const addToastRef = useRef(addToast);
  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  const websiteId = websiteIdProp || activeWebsite?.id || activeWebsite?._id || null;

  const [preview, setPreview] = useState(initialPreview);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  // Render & animation lifecycle so opening/closing animate smoothly and SSR renders open markup cleanly
  const isServer = typeof window === 'undefined';
  const [shouldRender, setShouldRender] = useState(Boolean(isOpen));
  const [isAnimatingOpen, setIsAnimatingOpen] = useState(Boolean(isOpen && isServer));
  const closeTimerRef = useRef(null);
  const closingRequestedRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      clearCloseTimer();
      closingRequestedRef.current = false;
      setShouldRender(true);
      if (prefersReducedMotion()) {
        setIsAnimatingOpen(true);
        return undefined;
      }
      setIsAnimatingOpen(false);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setIsAnimatingOpen(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }

    if (shouldRender) {
      setIsAnimatingOpen(false);
      clearCloseTimer();
      if (prefersReducedMotion()) {
        setShouldRender(false);
        return undefined;
      }
      closeTimerRef.current = setTimeout(() => {
        setShouldRender(false);
        closeTimerRef.current = null;
      }, EXIT_ANIMATION_MS);
    }

    return undefined;
  }, [isOpen, shouldRender, clearCloseTimer]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const handleRequestClose = useCallback(() => {
    if (lightboxOpen || closingRequestedRef.current) return;
    closingRequestedRef.current = true;
    clearCloseTimer();

    if (prefersReducedMotion()) {
      setIsAnimatingOpen(false);
      setShouldRender(false);
      onClose?.();
      return;
    }

    setIsAnimatingOpen(false);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setShouldRender(false);
      closingRequestedRef.current = false;
      onClose?.();
    }, EXIT_ANIMATION_MS);
  }, [lightboxOpen, clearCloseTimer, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    if (initialPreview) {
      setPreview(initialPreview);
      setLoadError(null);
      setLoading(false);
      return;
    }
    if (!websiteId || !articleId) {
      setLoadError('Select the matching website workspace to preview this article.');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    articleService
      .previewArticle(websiteId, articleId)
      .then((res) => {
        if (!cancelled && res?.preview) {
          setPreview(res.preview);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err?.message || 'Unable to load article preview.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, websiteId, articleId, initialPreview]);

  // Lock background page scroll and close smoothly on Escape (only when Lightbox is closed)
  useEffect(() => {
    if (!shouldRender) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKey = (e) => {
      if (e.key === 'Escape' && !lightboxOpen) {
        e.preventDefault();
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [shouldRender, lightboxOpen, handleRequestClose]);

  const orderedSections = useMemo(
    () =>
      [...(preview?.sections || [])].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0)
      ),
    [preview]
  );

  const galleryImages = useMemo(() => {
    if (!preview) return [];
    const list = [];
    if (preview.featuredImage?.imageUrl) {
      list.push({
        key: 'featured',
        url: preview.featuredImage.imageUrl,
        alt: preview.featuredImage.altText || preview.title,
        title: `${preview.title} — Featured Image`,
        caption: preview.featuredImage.altText || ''
      });
    }
    orderedSections.forEach((sec, idx) => {
      if (sec.imageUrl) {
        list.push({
          key: `section-${sec._id || idx}`,
          url: sec.imageUrl,
          alt: sec.imageAltText || sec.heading,
          title: sec.heading,
          caption: sec.imageAltText || ''
        });
      }
    });
    return list;
  }, [preview, orderedSections]);

  if (!shouldRender) return null;

  const openImageInLightbox = (key) => {
    const idx = galleryImages.findIndex((img) => img.key === key);
    setLightboxIndex(idx >= 0 ? idx : 0);
    setLightboxOpen(true);
  };

  const handleDownloadPdf = async () => {
    const targetId = preview?._id || articleId;
    if (!websiteId || !targetId || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const slugBase =
        String(preview?.slug || preview?.metadata?.slug || preview?.title || 'article')
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-|-$/g, '') || 'article';

      await articleService.downloadArticlePdf(websiteId, targetId, `${slugBase}.pdf`);
      addToastRef.current?.('Article PDF downloaded.', 'success');
    } catch (err) {
      addToastRef.current?.(
        err?.message || 'Failed to generate PDF for this article.',
        'error'
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  const subtitle =
    preview?.metadata?.metaDescription && preview.metadata.metaDescription.trim()
      ? preview.metadata.metaDescription.trim()
      : null;

  const publishedDate = preview?.updatedAt
    ? new Date(preview.updatedAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      })
    : null;

  const authorOrSite = user?.name || activeWebsite?.name || activeWebsite?.domain || null;

  return (
    <>
      {/* Dark translucent backdrop with subtle blur */}
      <div
        role="presentation"
        onClick={handleRequestClose}
        className={`fixed inset-0 z-40 flex items-center justify-center p-2.5 sm:p-6 md:p-8 bg-slate-950/75 backdrop-blur-sm article-preview-backdrop ${
          isAnimatingOpen ? 'article-preview-backdrop--open' : 'article-preview-backdrop--closed'
        }`}
      >
        {/* Centered floating editorial document popup (~860px desktop width, ~88vh height) */}
        <div
          role="dialog"
          aria-modal="true"
          aria-label={preview?.title ? `Article Preview: ${preview.title}` : 'Article Preview'}
          onClick={(e) => e.stopPropagation()}
          className={`w-full max-w-[860px] h-[92vh] sm:h-[88vh] max-h-[88vh] bg-white text-slate-900 rounded-xl sm:rounded-2xl shadow-[0_32px_90px_-16px_rgba(0,0,0,0.65)] ring-1 ring-black/10 flex flex-col overflow-hidden article-preview-card ${
            isAnimatingOpen ? 'article-preview-card--open' : 'article-preview-card--closed'
          }`}
        >
          {/* Visually separated minimal popup toolbar (excluded from PDF export) */}
          <header className="shrink-0 bg-slate-50/95 border-b border-slate-200 px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-800 shrink-0">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                Article Preview
              </span>
              {activeWebsite?.domain && (
                <>
                  <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                    ·
                  </span>
                  <span className="hidden sm:inline text-xs text-slate-500 truncate">
                    {activeWebsite.domain}
                  </span>
                </>
              )}
              {hasUnsavedEdits && (
                <span className="hidden md:inline-block text-[11px] px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 truncate">
                  Saved version — save edits first to update PDF
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={downloadingPdf || loading || !preview}
                className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-medium transition-colors disabled:opacity-50"
              >
                {downloadingPdf ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-600" />
                    Generating PDF...
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5 text-slate-700" />
                    Download PDF
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleRequestClose}
                aria-label="Close Preview"
                className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium transition-colors"
              >
                <X className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Close Preview</span>
              </button>
            </div>
          </header>

          {/* Independently Scrollable Pure White Blog Reading Surface */}
          <main className="flex-1 overflow-y-auto bg-white">
            {loading ? (
              <div className="max-w-[680px] mx-auto px-5 sm:px-10 py-12 space-y-6">
                <div className="h-5 w-32 bg-slate-100 rounded animate-pulse" />
                <div className="h-12 w-full bg-slate-100 rounded animate-pulse" />
                <div className="h-6 w-3/4 bg-slate-100 rounded animate-pulse" />
                <div className="h-72 w-full bg-slate-100 rounded-xl animate-pulse" />
                <div className="space-y-3">
                  <div className="h-4 w-full bg-slate-100 rounded animate-pulse" />
                  <div className="h-4 w-5/6 bg-slate-100 rounded animate-pulse" />
                </div>
              </div>
            ) : loadError || !preview ? (
              <div className="max-w-lg mx-auto px-6 py-24 text-center space-y-4">
                <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
                <p className="text-sm text-slate-700">
                  {loadError || 'Unable to load article preview.'}
                </p>
                <button
                  type="button"
                  onClick={handleRequestClose}
                  className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium"
                >
                  Close Preview
                </button>
              </div>
            ) : (
              <article className="max-w-[680px] mx-auto px-5 sm:px-10 py-8 sm:py-12 space-y-8">
            {/* Editorial Blog Header */}
            <header className="space-y-4 border-b border-slate-200 pb-8">
              {preview.primaryKeyword && (
                <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                  {preview.primaryKeyword}
                </div>
              )}

              <h1 className="text-3xl sm:text-[42px] font-bold text-slate-950 tracking-tight leading-[1.16]">
                {preview.title}
              </h1>

              {subtitle && (
                <p className="text-lg sm:text-xl text-slate-600 leading-relaxed font-normal">
                  {subtitle}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-500 pt-2">
                {authorOrSite && (
                  <span className="font-medium text-slate-800">{authorOrSite}</span>
                )}
                {authorOrSite && publishedDate && <span aria-hidden="true">·</span>}
                {publishedDate && <span>{publishedDate}</span>}
                {(authorOrSite || publishedDate) && <span aria-hidden="true">·</span>}
                <span>{preview.readingTimeMinutes || 1} min read</span>
                <span aria-hidden="true">·</span>
                <span>{(preview.wordCount || 0).toLocaleString()} words</span>
              </div>
            </header>

            {/* Featured Image (100% Uncropped) */}
            {sanitizeImageUrl(preview.featuredImage?.imageUrl) && (
              <figure className="my-10 flex flex-col items-center space-y-3">
                <button
                  type="button"
                  onClick={() => openImageInLightbox('featured')}
                  aria-label={`View full featured image: ${preview.featuredImage.altText || preview.title}`}
                  className="group relative inline-flex justify-center max-w-full rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-400"
                >
                  <img
                    src={sanitizeImageUrl(preview.featuredImage.imageUrl)}
                    alt={preview.featuredImage.altText || preview.title}
                    className="block max-w-full w-auto h-auto max-h-[75vh] object-contain rounded-xl border border-slate-200 bg-slate-50 cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.006]"
                  />
                  <span className="opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-3 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900/80 text-white text-[11px] font-medium pointer-events-none">
                    <ZoomIn className="w-3.5 h-3.5" />
                    Full view
                  </span>
                </button>
                {preview.featuredImage.altText && (
                  <figcaption className="text-xs sm:text-sm text-slate-500 text-center max-w-xl">
                    {preview.featuredImage.altText}
                  </figcaption>
                )}
              </figure>
            )}

            {/* Article Introduction */}
            {preview.introduction && (
              <div className="pt-1">
                <FormattedProse text={preview.introduction} />
              </div>
            )}

            {/* Main Article Sections */}
            <div className="space-y-12 pt-2">
              {orderedSections.map((sec, idx) => (
                <section key={sec._id || idx} className="space-y-5">
                  <h2 className="text-2xl sm:text-[28px] font-bold text-slate-950 leading-snug pt-2">
                    {sec.heading}
                  </h2>

                  {sanitizeImageUrl(sec.imageUrl) && (
                    <figure className="my-7 flex flex-col items-center space-y-2.5">
                      <button
                        type="button"
                        onClick={() => openImageInLightbox(`section-${sec._id || idx}`)}
                        aria-label={`View full section image: ${sec.imageAltText || sec.heading}`}
                        className="group relative inline-flex justify-center max-w-full rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-400"
                      >
                        <img
                          src={sanitizeImageUrl(sec.imageUrl)}
                          alt={sec.imageAltText || sec.heading}
                          className="block max-w-full w-auto h-auto max-h-[75vh] object-contain rounded-xl border border-slate-200 bg-slate-50 cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.006]"
                        />
                        <span className="opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-3 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900/80 text-white text-[11px] font-medium pointer-events-none">
                          <ZoomIn className="w-3.5 h-3.5" />
                          Full view
                        </span>
                      </button>
                      {sec.imageAltText && (
                        <figcaption className="text-xs sm:text-sm text-slate-500 text-center max-w-xl">
                          {sec.imageAltText}
                        </figcaption>
                      )}
                    </figure>
                  )}

                  {sec.content && <FormattedProse text={sec.content} />}

                  {(sec.subsections || []).length > 0 && (
                    <div className="space-y-6 pt-2 pl-5 border-l-2 border-slate-200">
                      {sec.subsections.map((sub, sIdx) => (
                        <div key={sub._id || sIdx} className="space-y-2">
                          <h3 className="text-lg sm:text-xl font-semibold text-slate-900">
                            {sub.title}
                          </h3>
                          {sub.content && <FormattedProse text={sub.content} />}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </div>

            {/* Conclusion */}
            {preview.conclusion && (
              <section className="space-y-4 pt-8 border-t border-slate-200">
                <h2 className="text-2xl sm:text-[28px] font-bold text-slate-950">Conclusion</h2>
                <FormattedProse text={preview.conclusion} />
              </section>
            )}

            {/* Frequently Asked Questions */}
            {(preview.faqs || []).length > 0 && (
              <section className="space-y-5 pt-8 border-t border-slate-200">
                <h2 className="text-2xl sm:text-[28px] font-bold text-slate-950 flex items-center gap-2">
                  <HelpCircle className="w-6 h-6 text-slate-700 shrink-0" />
                  Frequently Asked Questions
                </h2>
                <div className="space-y-4">
                  {preview.faqs.map((faq, idx) => (
                    <div
                      key={faq._id || idx}
                      className="p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-2"
                    >
                      <h3 className="text-base sm:text-lg font-semibold text-slate-950">
                        {faq.question}
                      </h3>
                      <FormattedProse text={faq.answer} />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Editorial Topic Tags Footer */}
            {(preview.primaryKeyword || preview.secondaryKeywords?.length > 0) && (
              <footer className="pt-8 border-t border-slate-200 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-500 mr-1">Topics:</span>
                {preview.primaryKeyword && (
                  <span className="text-xs px-3 py-1 rounded-full bg-slate-100 text-slate-800 font-medium">
                    {preview.primaryKeyword}
                  </span>
                )}
                {(preview.secondaryKeywords || []).map((kw, i) => (
                  <span
                    key={i}
                    className="text-xs px-3 py-1 rounded-full bg-slate-100 text-slate-600"
                  >
                    {kw}
                  </span>
                ))}
              </footer>
            )}
          </article>
            )}
          </main>
        </div>
      </div>

      {/* Full Image Lightbox rendered outside transformed popup so viewport positioning & Escape remain independent */}
      <ImageLightboxModal
        isOpen={lightboxOpen}
        images={galleryImages}
        activeIndex={lightboxIndex}
        onClose={() => setLightboxOpen(false)}
        onSelectIndex={(idx) => setLightboxIndex(idx)}
      />
    </>
  );
};
