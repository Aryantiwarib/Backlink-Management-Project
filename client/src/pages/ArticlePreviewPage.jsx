import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Edit3,
  Clock,
  FileText,
  Globe,
  Tag,
  Download,
  Loader2,
  ZoomIn,
  HelpCircle
} from 'lucide-react';
import { articleService } from '../api/articleService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { ImageLightboxModal } from '../components/content/ImageLightboxModal';
import { FormattedProse } from '../components/content/FormattedProse';

const formatStatusBadge = (status) =>
  String(status || 'draft')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

export const ArticlePreviewPage = () => {
  const { articleId } = useParams();
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const addToastRef = useRef(addToast);
  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Lightbox state
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      if (!websiteId || !articleId) {
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        const res = await articleService.previewArticle(websiteId, articleId);
        if (mounted && res?.preview) {
          setPreview(res.preview);
        }
      } catch (err) {
        if (mounted) {
          addToastRef.current?.(
            err.response?.data?.message || err.message || 'Failed to load article preview.',
            'error'
          );
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, [websiteId, articleId]);

  const orderedSections = useMemo(
    () =>
      [...(preview?.sections || [])].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0)
      ),
    [preview]
  );

  // Collect all displayable images in reading order for lightbox navigation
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

  const openImageInLightbox = (key) => {
    const idx = galleryImages.findIndex((img) => img.key === key);
    setLightboxIndex(idx >= 0 ? idx : 0);
    setLightboxOpen(true);
  };

  const handleDownloadPdf = async () => {
    if (!websiteId || !preview?._id || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const slugBase =
        String(preview.slug || preview.metadata?.slug || preview.title || 'article')
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-|-$/g, '') || 'article';

      await articleService.downloadArticlePdf(websiteId, preview._id, `${slugBase}.pdf`);
      addToastRef.current?.('Article PDF downloaded successfully.', 'success');
    } catch (err) {
      addToastRef.current?.(
        err.message || 'Failed to generate PDF document for this article.',
        'error'
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="h-12 surface-card animate-pulse" />
        <div className="h-[520px] rounded-2xl bg-white/95 animate-pulse" />
      </div>
    );
  }

  if (!preview) {
    return (
      <div className="max-w-4xl mx-auto surface-card p-10 text-center space-y-3">
        <p className="text-sm text-text-secondary">
          Unable to load article preview. Ensure the matching website is selected.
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

  const subtitle =
    preview.metadata?.metaDescription && preview.metadata.metaDescription.trim()
      ? preview.metadata.metaDescription.trim()
      : null;

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-14">
      {/* Top Action Toolbar (Retains LINKORA Dark Chrome) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/content-studio"
          className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-text-primary transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Content Studio
        </Link>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={downloadingPdf}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] text-text-primary text-xs font-medium transition-colors disabled:opacity-60"
          >
            {downloadingPdf ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                Generating PDF...
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                Download PDF
              </>
            )}
          </button>

          <Link
            to={`/content-studio/${preview._id}/edit`}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-black text-xs font-semibold transition-colors"
          >
            <Edit3 className="w-3.5 h-3.5" />
            Edit Article
          </Link>
        </div>
      </div>

      {/* Pure White Editorial Article Reading Canvas */}
      <article className="bg-white text-slate-800 rounded-2xl shadow-xl border border-slate-200 px-5 sm:px-12 lg:px-16 py-9 sm:py-14">
        <div className="max-w-[720px] mx-auto space-y-8">
          {/* Header & Title Hierarchy */}
          <header className="space-y-4 border-b border-slate-200 pb-7">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 capitalize">
                {preview.articleType} article
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                {formatStatusBadge(preview.status)}
              </span>
            </div>

            <h1 className="text-3xl sm:text-4xl font-bold text-slate-950 tracking-tight leading-[1.2]">
              {preview.title}
            </h1>

            {subtitle && (
              <p className="text-base sm:text-lg text-slate-600 leading-relaxed font-normal">
                {subtitle}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs sm:text-sm text-slate-600 pt-1">
              <span className="inline-flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-emerald-600" />
                {(preview.wordCount || 0).toLocaleString()} words
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-emerald-600" />
                {preview.readingTimeMinutes || 1} min read
              </span>
              {activeWebsite?.domain && (
                <span className="inline-flex items-center gap-1.5 break-all">
                  <Globe className="w-4 h-4 text-emerald-600 shrink-0" />
                  {activeWebsite.domain}/{preview.slug}
                </span>
              )}
            </div>

            {(preview.primaryKeyword || preview.secondaryKeywords?.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Tag className="w-3.5 h-3.5 text-slate-400" />
                {preview.primaryKeyword && (
                  <span className="text-xs px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                    {preview.primaryKeyword}
                  </span>
                )}
                {(preview.secondaryKeywords || []).map((kw, i) => (
                  <span
                    key={i}
                    className="text-xs px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-700"
                  >
                    {kw}
                  </span>
                ))}
              </div>
            )}
          </header>

          {/* Featured Image — Full Original Image without Cropping */}
          {preview.featuredImage?.imageUrl && (
            <figure className="my-8 flex flex-col items-center space-y-2.5">
              <button
                type="button"
                onClick={() => openImageInLightbox('featured')}
                aria-label={`View full featured image: ${preview.featuredImage.altText || preview.title}`}
                className="group relative inline-flex justify-center max-w-full rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <img
                  src={preview.featuredImage.imageUrl}
                  alt={preview.featuredImage.altText || preview.title}
                  className="block max-w-full w-auto h-auto max-h-[75vh] object-contain rounded-xl border border-slate-200 bg-slate-50 shadow-sm cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.008]"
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

          {/* Introduction */}
          {preview.introduction && (
            <div className="pt-1">
              <FormattedProse text={preview.introduction} />
            </div>
          )}

          {/* Main Article Sections */}
          <div className="space-y-10 pt-2">
            {orderedSections.map((sec, idx) => (
              <section key={sec._id || idx} className="space-y-5">
                <h2 className="text-2xl sm:text-[26px] font-bold text-slate-950 leading-snug pt-2">
                  {sec.heading}
                </h2>

                {sec.imageUrl && (
                  <figure className="my-6 flex flex-col items-center space-y-2">
                    <button
                      type="button"
                      onClick={() => openImageInLightbox(`section-${sec._id || idx}`)}
                      aria-label={`View full section image: ${sec.imageAltText || sec.heading}`}
                      className="group relative inline-flex justify-center max-w-full rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    >
                      <img
                        src={sec.imageUrl}
                        alt={sec.imageAltText || sec.heading}
                        className="block max-w-full w-auto h-auto max-h-[75vh] object-contain rounded-xl border border-slate-200 bg-slate-50 shadow-sm cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.008]"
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
                  <div className="space-y-6 pt-2 pl-5 border-l-2 border-emerald-500/30">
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
              <h2 className="text-2xl sm:text-[26px] font-bold text-slate-950">Conclusion</h2>
              <FormattedProse text={preview.conclusion} />
            </section>
          )}

          {/* FAQs */}
          {(preview.faqs || []).length > 0 && (
            <section className="space-y-5 pt-8 border-t border-slate-200">
              <h2 className="text-2xl sm:text-[26px] font-bold text-slate-950 flex items-center gap-2">
                <HelpCircle className="w-6 h-6 text-emerald-600 shrink-0" />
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
        </div>
      </article>

      {/* Search Snippet Preview (Retains LINKORA Card Theme Below Article) */}
      {preview.metadata && (
        <div className="surface-card p-5 space-y-2">
          <div className="text-xs font-semibold text-text-muted uppercase tracking-wider">
            Search Result Preview
          </div>
          <div className="text-sm text-emerald-400 font-medium">
            {preview.metadata.seoTitle || preview.title}
          </div>
          <div className="text-xs text-text-muted">
            https://{activeWebsite?.domain || 'example.com'}/{preview.metadata.slug || preview.slug}
          </div>
          <div className="text-xs text-text-secondary">
            {preview.metadata.metaDescription || 'No meta description set.'}
          </div>
        </div>
      )}

      {/* Full Image Lightbox Modal */}
      <ImageLightboxModal
        isOpen={lightboxOpen}
        images={galleryImages}
        activeIndex={lightboxIndex}
        onClose={() => setLightboxOpen(false)}
        onSelectIndex={(idx) => setLightboxIndex(idx)}
      />
    </div>
  );
};
