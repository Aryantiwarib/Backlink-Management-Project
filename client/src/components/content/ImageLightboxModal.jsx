import React, { useEffect } from 'react';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';
import { sanitizeImageUrl } from '../../utils/urlSanitizer';

export const ImageLightboxModal = ({
  isOpen,
  images = [],
  activeIndex = 0,
  onClose,
  onSelectIndex
}) => {
  const total = images.length;
  const safeIndex = total > 0 ? Math.max(0, Math.min(activeIndex, total - 1)) : 0;
  const current = total > 0 ? images[safeIndex] : null;
  const hasMultiple = total > 1;

  useEffect(() => {
    if (!isOpen) return undefined;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (hasMultiple && e.key === 'ArrowLeft') {
        e.preventDefault();
        onSelectIndex((safeIndex - 1 + total) % total);
      } else if (hasMultiple && e.key === 'ArrowRight') {
        e.preventDefault();
        onSelectIndex((safeIndex + 1) % total);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, hasMultiple, safeIndex, total, onClose, onSelectIndex]);

  if (!isOpen || !current) return null;

  const handlePrev = (e) => {
    e.stopPropagation();
    if (!hasMultiple) return;
    onSelectIndex((safeIndex - 1 + total) % total);
  };

  const handleNext = (e) => {
    e.stopPropagation();
    if (!hasMultiple) return;
    onSelectIndex((safeIndex + 1) % total);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={current.alt || current.title || 'Full image view'}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4 sm:p-8"
    >
      {/* Top Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-6xl flex items-center justify-between gap-4 mb-3 text-white"
      >
        <div className="min-w-0">
          {current.title && (
            <p className="text-sm font-medium text-white truncate">{current.title}</p>
          )}
          {hasMultiple && (
            <p className="text-xs text-slate-300">
              Image {safeIndex + 1} of {total}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close full image view"
          className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors shrink-0"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Main Image Stage */}
      <div className="relative flex-1 w-full max-w-6xl flex items-center justify-center min-h-0">
        {hasMultiple && (
          <button
            type="button"
            onClick={handlePrev}
            aria-label="Previous image"
            className="absolute left-1 sm:left-3 z-10 p-2.5 rounded-full bg-black/60 hover:bg-black/80 border border-white/20 text-white transition-colors"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {sanitizeImageUrl(current.url) ? (
          <img
            src={sanitizeImageUrl(current.url)}
            alt={current.alt || current.title || 'Article image'}
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[78vh] w-auto h-auto object-contain rounded-lg shadow-2xl select-none"
          />
        ) : (
          <div className="px-4 py-3 rounded-lg bg-black/70 text-xs text-rose-300 border border-rose-500/30">
            Blocked unsafe image URL.
          </div>
        )}

        {hasMultiple && (
          <button
            type="button"
            onClick={handleNext}
            aria-label="Next image"
            className="absolute right-1 sm:right-3 z-10 p-2.5 rounded-full bg-black/60 hover:bg-black/80 border border-white/20 text-white transition-colors"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Caption */}
      {(current.caption || current.alt) && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-3 max-w-3xl text-center text-xs sm:text-sm text-slate-200 px-4"
        >
          {current.caption || current.alt}
        </div>
      )}
    </div>
  );
};
