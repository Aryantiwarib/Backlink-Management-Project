import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Download,
  ChevronDown,
  Loader2,
  FileCode2,
  FileText,
  FileType,
  FileSpreadsheet
} from 'lucide-react';
import { articleService } from '../../api/articleService';
import { useToast } from '../../context/ToastContext';

export const EXPORT_FORMAT_OPTIONS = Object.freeze([
  {
    id: 'html',
    label: 'Download HTML',
    extension: 'html',
    description: 'Standalone responsive webpage',
    icon: FileCode2
  },
  {
    id: 'markdown',
    label: 'Download Markdown',
    extension: 'md',
    description: 'Clean editable .md document',
    icon: FileType
  },
  {
    id: 'docx',
    label: 'Download DOCX',
    extension: 'docx',
    description: 'Editable Microsoft Word file',
    icon: FileSpreadsheet
  },
  {
    id: 'pdf',
    label: 'Download PDF',
    extension: 'pdf',
    description: 'Print-ready formatted document',
    icon: FileText
  }
]);

export function buildArticleExportFilename(slug, title, extension) {
  const cleanBase =
    String(slug || title || 'article')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'article';
  return `${cleanBase}.${extension}`;
}

export const ArticleExportDropdown = ({
  websiteId,
  articleId,
  articleSlug = '',
  articleTitle = '',
  hasUnsavedEdits = false,
  disabled = false,
  defaultOpen = false
}) => {
  const { addToast } = useToast();
  const [menuOpen, setMenuOpen] = useState(Boolean(defaultOpen));
  const [exportingFormat, setExportingFormat] = useState(null);

  const containerRef = useRef(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!menuOpen || typeof document === 'undefined') return undefined;

    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    };

    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  const handleExport = useCallback(
    async (option) => {
      if (!websiteId || !articleId || inFlightRef.current || disabled) return;

      inFlightRef.current = true;
      setExportingFormat(option.id);
      try {
        const filename = buildArticleExportFilename(articleSlug, articleTitle, option.extension);
        await articleService.exportArticle(websiteId, articleId, option.id, filename);
        addToast(
          hasUnsavedEdits
            ? `Exported saved article as ${option.extension.toUpperCase()} (${filename}). Save edits first to include recent changes.`
            : `Exported article as ${option.extension.toUpperCase()} (${filename}).`,
          'success'
        );
        setMenuOpen(false);
      } catch (err) {
        addToast(
          err?.message || `Failed to export article as ${option.extension.toUpperCase()}.`,
          'error'
        );
      } finally {
        inFlightRef.current = false;
        setExportingFormat(null);
      }
    },
    [websiteId, articleId, articleSlug, articleTitle, hasUnsavedEdits, disabled, addToast]
  );

  const isBusy = Boolean(exportingFormat);

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={disabled || isBusy || !websiteId || !articleId}
        onClick={() => setMenuOpen((prev) => !prev)}
        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-medium text-emerald-400 transition-colors disabled:opacity-50"
      >
        {isBusy ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Exporting {String(exportingFormat).toUpperCase()}...</span>
          </>
        ) : (
          <>
            <Download className="w-4 h-4" />
            <span>Export</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
          </>
        )}
      </button>

      {menuOpen && (
        <div
          role="menu"
          aria-label="Article export formats"
          className="absolute right-0 mt-2 w-64 rounded-xl bg-[#15191E] border border-white/10 shadow-2xl py-1.5 z-40"
        >
          {hasUnsavedEdits && (
            <div className="px-3.5 py-2 border-b border-white/[0.06] text-[11px] text-amber-300 leading-snug">
              Exports the last saved version. Save changes first to include unsaved edits.
            </div>
          )}

          {EXPORT_FORMAT_OPTIONS.map((option) => {
            const Icon = option.icon;
            const isGeneratingThis = exportingFormat === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="menuitem"
                disabled={isBusy}
                onClick={() => handleExport(option)}
                className="w-full px-3.5 py-2.5 text-left flex items-start gap-2.5 hover:bg-emerald-500/10 transition-colors disabled:opacity-50"
              >
                {isGeneratingThis ? (
                  <Loader2 className="w-4 h-4 text-emerald-400 animate-spin shrink-0 mt-0.5" />
                ) : (
                  <Icon className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-text-primary flex items-center gap-2">
                    <span>{option.label}</span>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                      .{option.extension}
                    </span>
                  </div>
                  <p className="text-[11px] text-text-muted mt-0.5">
                    {isGeneratingThis ? `Generating .${option.extension}...` : option.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
