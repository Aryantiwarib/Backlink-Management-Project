import React from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  AlertCircle
} from 'lucide-react';

function scoreToneClass(score) {
  if (score >= 80) return 'text-emerald-400';
  if (score >= 60) return 'text-amber-400';
  return 'text-red-400';
}

function progressToneClass(status) {
  if (status === 'pass') return 'bg-emerald-500';
  if (status === 'warning') return 'bg-amber-400';
  return 'bg-red-400';
}

export const ArticleQualityPanel = ({
  qualityReport = null,
  validating = false,
  validationError = null,
  isOutdated = false,
  onRunQualityCheck
}) => {
  const showSuccessReport = Boolean(qualityReport && !validationError);

  return (
    <div className="space-y-5">
      <div className="surface-card p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-text-primary">Article Quality Checker</h2>
          <p className="text-xs text-text-muted mt-0.5">
            Evaluates your latest draft content across depth, structure, readability, keyword usage,
            repetition, formatting, and metadata.
          </p>
        </div>
        <button
          type="button"
          onClick={onRunQualityCheck}
          disabled={validating}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium disabled:opacity-50 shrink-0"
        >
          {validating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Checking Quality...
            </>
          ) : (
            <>
              <ShieldCheck className="w-4 h-4" />
              Check Quality
            </>
          )}
        </button>
      </div>

      {validationError && (
        <div
          role="alert"
          className="surface-card p-5 border border-red-500/30 bg-red-500/[0.06] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-semibold text-red-300">
                Quality analysis failed
              </div>
              <p className="text-xs text-red-200/80 mt-0.5">{validationError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRunQualityCheck}
            disabled={validating}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-400/30 text-xs font-medium text-red-200 hover:bg-red-500/10 shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry Check
          </button>
        </div>
      )}

      {showSuccessReport && isOutdated && (
        <div
          role="status"
          className="surface-card p-4 border border-amber-500/30 bg-amber-500/[0.06] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-200">
              <span className="font-semibold">Previous quality result may be outdated:</span> You
              have edited this article since the last check. Click{' '}
              <span className="font-semibold">Check Quality</span> to analyze your latest content.
            </div>
          </div>
          <button
            type="button"
            onClick={onRunQualityCheck}
            disabled={validating}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 text-amber-200 text-xs font-medium shrink-0"
          >
            Re-check Now
          </button>
        </div>
      )}

      {!validationError && !qualityReport && (
        <div className="surface-card p-8 text-center text-sm text-text-secondary">
          No quality report generated yet. Click Check Quality above to evaluate this article.
        </div>
      )}

      {showSuccessReport && (
        <div className={`space-y-5 ${isOutdated ? 'opacity-90' : ''}`}>
          {/* Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="surface-card p-4">
              <div className="text-xs text-text-muted">Quality Score</div>
              <div className={`text-2xl font-bold mt-1 ${scoreToneClass(qualityReport.overallScore)}`}>
                {qualityReport.overallScore}%
              </div>
              {qualityReport.checkedAt && (
                <div className="text-[11px] text-text-muted mt-1">
                  Checked {new Date(qualityReport.checkedAt).toLocaleTimeString()}
                </div>
              )}
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-text-muted">Passed</div>
              <div className="text-2xl font-bold text-text-primary mt-1">
                {qualityReport.summary?.passedCount ?? 0}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-text-muted">Warnings</div>
              <div className="text-2xl font-bold text-amber-400 mt-1">
                {qualityReport.summary?.warningCount ?? 0}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-text-muted">Failed</div>
              <div className="text-2xl font-bold text-red-400 mt-1">
                {qualityReport.summary?.failedCount ?? 0}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-text-muted">Words</div>
              <div className="text-2xl font-bold text-text-primary mt-1">
                {(qualityReport.summary?.wordCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-text-muted">Avg Sentence</div>
              <div className="text-2xl font-bold text-text-primary mt-1">
                {qualityReport.summary?.avgWordsPerSentence ?? 0} w
              </div>
            </div>
          </div>

          {/* Individual Criterion Score Breakdown */}
          {Array.isArray(qualityReport.criteriaBreakdown) &&
            qualityReport.criteriaBreakdown.length > 0 && (
              <div className="surface-card p-5 space-y-3">
                <h3 className="text-sm font-semibold text-text-primary">
                  Criterion Score Breakdown
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {qualityReport.criteriaBreakdown.map((item) => (
                    <div
                      key={item.criterion}
                      className="p-3 rounded-lg bg-[#0B0D10]/50 border border-white/[0.06] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-text-primary">{item.criterion}</span>
                        <span className="text-text-secondary tabular-nums">
                          {item.score}/{item.maxScore} ({item.percentage}%)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${progressToneClass(item.status)}`}
                          style={{ width: `${Math.max(4, Math.min(100, item.percentage))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

          {/* Measured Keyword Data (from Phase 2) */}
          {qualityReport.measuredKeywordData && (
            <div className="surface-card p-5 space-y-2 border border-emerald-500/20">
              <div className="text-xs font-semibold text-emerald-400 uppercase tracking-wider">
                Measured Phase 2 Keyword Metrics ({qualityReport.measuredKeywordData.source})
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div>
                  <span className="text-text-muted block">Keyword</span>
                  <span className="text-text-primary font-medium">
                    {qualityReport.measuredKeywordData.keyword}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted block">Search Volume</span>
                  <span className="text-text-primary font-medium">
                    {qualityReport.measuredKeywordData.searchVolume ?? 'N/A'}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted block">Difficulty</span>
                  <span className="text-text-primary font-medium">
                    {qualityReport.measuredKeywordData.keywordDifficulty ?? 'N/A'}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted block">CPC</span>
                  <span className="text-text-primary font-medium">
                    {qualityReport.measuredKeywordData.cpc ?? 'N/A'}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted block">Intent</span>
                  <span className="text-text-primary font-medium capitalize">
                    {qualityReport.measuredKeywordData.searchIntent || 'N/A'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Checklist */}
          <div className="surface-card p-5 space-y-3">
            <h3 className="text-sm font-semibold text-text-primary">Detailed Quality Checks</h3>
            <div className="divide-y divide-white/[0.06]">
              {(qualityReport.checks || []).map((chk) => (
                <div key={chk.key} className="py-3 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    {chk.status === 'pass' && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    )}
                    {chk.status === 'warning' && (
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    )}
                    {chk.status === 'fail' && (
                      <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-text-primary">{chk.label}</div>
                      <div className="text-xs text-text-secondary">{chk.message}</div>
                    </div>
                  </div>
                  {typeof chk.score === 'number' && typeof chk.maxScore === 'number' && (
                    <span className="text-[11px] font-medium text-text-muted tabular-nums shrink-0 px-2 py-0.5 rounded bg-white/[0.04]">
                      {chk.score}/{chk.maxScore}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Warnings, Actionable Suggestions & Internal Linking */}
          {(qualityReport.warnings?.length > 0 ||
            qualityReport.suggestions?.length > 0 ||
            qualityReport.internalLinkOpportunities?.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {qualityReport.warnings?.length > 0 && (
                <div className="surface-card p-5 space-y-2 border border-red-500/20">
                  <h3 className="text-sm font-semibold text-red-300">Priority Warnings</h3>
                  <ul className="list-disc pl-4 space-y-1.5 text-xs text-text-secondary">
                    {qualityReport.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {qualityReport.suggestions?.length > 0 && (
                <div className="surface-card p-5 space-y-2">
                  <h3 className="text-sm font-semibold text-text-primary">
                    Actionable Improvement Suggestions
                  </h3>
                  <ul className="list-disc pl-4 space-y-1.5 text-xs text-text-secondary">
                    {qualityReport.suggestions.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}

              {qualityReport.internalLinkOpportunities?.length > 0 && (
                <div className="surface-card p-5 space-y-2">
                  <h3 className="text-sm font-semibold text-text-primary">
                    Internal Link Opportunities
                  </h3>
                  <ul className="space-y-2 text-xs">
                    {qualityReport.internalLinkOpportunities.map((opp, i) => (
                      <li
                        key={i}
                        className="p-2.5 rounded-lg bg-[#0B0D10]/60 border border-white/[0.06]"
                      >
                        <div className="font-medium text-text-primary">{opp.title}</div>
                        <div className="text-text-muted">
                          Anchor suggestion: {opp.anchorSuggestion}
                          {opp.slug ? ` • Slug: ${opp.slug}` : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {qualityReport.disclaimer && (
            <p className="text-xs text-text-muted italic">{qualityReport.disclaimer}</p>
          )}
        </div>
      )}
    </div>
  );
};
