import React, { useState, useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Edit3, Clock, FileText, Globe, Tag } from 'lucide-react';
import { articleService } from '../api/articleService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';

export const ArticlePreviewPage = () => {
  const { articleId } = useParams();
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);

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
          addToast(err.response?.data?.message || 'Failed to load article preview.', 'error');
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, [websiteId, articleId, addToast]);

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="h-12 surface-card animate-pulse" />
        <div className="h-96 surface-card animate-pulse" />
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

  const orderedSections = [...(preview.sections || [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0)
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/content-studio"
          className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-text-primary"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Content Studio
        </Link>

        <Link
          to={`/content-studio/${preview._id}/edit`}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium"
        >
          <Edit3 className="w-3.5 h-3.5" />
          Edit Article
        </Link>
      </div>

      {/* Article Preview Card */}
      <article className="surface-card p-6 sm:p-10 space-y-8">
        <header className="space-y-4 border-b border-white/[0.08] pb-6">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 capitalize">
              {preview.articleType} article
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-white/[0.06] text-text-secondary capitalize">
              {String(preview.status || '').replace(/_/g, ' ')}
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold text-text-primary tracking-tight leading-snug">
            {preview.title}
          </h1>

          <div className="flex flex-wrap items-center gap-4 text-xs text-text-muted">
            <span className="inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-emerald-400" />
              {(preview.wordCount || 0).toLocaleString()} words
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              {preview.readingTimeMinutes || 1} min read
            </span>
            {activeWebsite?.domain && (
              <span className="inline-flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-emerald-400" />
                {activeWebsite.domain}/{preview.slug}
              </span>
            )}
          </div>

          {(preview.primaryKeyword || preview.secondaryKeywords?.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Tag className="w-3.5 h-3.5 text-text-muted" />
              {preview.primaryKeyword && (
                <span className="text-xs px-2.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                  {preview.primaryKeyword}
                </span>
              )}
              {(preview.secondaryKeywords || []).map((kw, i) => (
                <span
                  key={i}
                  className="text-xs px-2 py-0.5 rounded bg-white/[0.04] text-text-secondary"
                >
                  {kw}
                </span>
              ))}
            </div>
          )}
        </header>

        {/* Featured Image */}
        {preview.featuredImage?.imageUrl && (
          <figure className="space-y-2">
            <img
              src={preview.featuredImage.imageUrl}
              alt={preview.featuredImage.altText || preview.title}
              className="w-full max-h-96 object-cover rounded-xl border border-white/10"
            />
            {preview.featuredImage.altText && (
              <figcaption className="text-xs text-text-muted text-center">
                {preview.featuredImage.altText}
              </figcaption>
            )}
          </figure>
        )}

        {/* Introduction */}
        {preview.introduction && (
          <div className="text-sm sm:text-base text-text-secondary leading-relaxed whitespace-pre-line">
            {preview.introduction}
          </div>
        )}

        {/* Sections */}
        <div className="space-y-8">
          {orderedSections.map((sec, idx) => (
            <section key={sec._id || idx} className="space-y-4">
              <h2 className="text-xl font-semibold text-text-primary">{sec.heading}</h2>

              {sec.imageUrl && (
                <figure className="space-y-1.5">
                  <img
                    src={sec.imageUrl}
                    alt={sec.imageAltText || sec.heading}
                    className="w-full max-h-80 object-cover rounded-xl border border-white/10"
                  />
                  {sec.imageAltText && (
                    <figcaption className="text-xs text-text-muted">{sec.imageAltText}</figcaption>
                  )}
                </figure>
              )}

              {sec.content && (
                <div className="text-sm sm:text-base text-text-secondary leading-relaxed whitespace-pre-line">
                  {sec.content}
                </div>
              )}

              {(sec.subsections || []).length > 0 && (
                <div className="space-y-4 pt-2 pl-4 border-l border-emerald-500/20">
                  {sec.subsections.map((sub, sIdx) => (
                    <div key={sub._id || sIdx} className="space-y-1.5">
                      <h3 className="text-base font-medium text-text-primary">{sub.title}</h3>
                      <div className="text-sm text-text-secondary leading-relaxed whitespace-pre-line">
                        {sub.content}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>

        {/* Conclusion */}
        {preview.conclusion && (
          <section className="space-y-2 pt-4 border-t border-white/[0.08]">
            <h2 className="text-xl font-semibold text-text-primary">Conclusion</h2>
            <div className="text-sm sm:text-base text-text-secondary leading-relaxed whitespace-pre-line">
              {preview.conclusion}
            </div>
          </section>
        )}

        {/* FAQs */}
        {(preview.faqs || []).length > 0 && (
          <section className="space-y-4 pt-4 border-t border-white/[0.08]">
            <h2 className="text-xl font-semibold text-text-primary">Frequently Asked Questions</h2>
            <div className="space-y-3">
              {preview.faqs.map((faq, idx) => (
                <div
                  key={faq._id || idx}
                  className="p-4 rounded-xl bg-[#0B0D10]/70 border border-white/10 space-y-1.5"
                >
                  <h3 className="text-sm font-semibold text-text-primary">{faq.question}</h3>
                  <p className="text-xs sm:text-sm text-text-secondary leading-relaxed">
                    {faq.answer}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}
      </article>

      {/* Search Snippet Preview */}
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
    </div>
  );
};
