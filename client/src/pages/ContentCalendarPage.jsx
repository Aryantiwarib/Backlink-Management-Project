import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Globe,
  Code2,
  Plus,
  RefreshCw,
  Edit3,
  ExternalLink,
  XCircle,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Filter,
  Sparkles,
  FileText
} from 'lucide-react';
import { articleService } from '../api/articleService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/common/Modal';
import {
  SchedulePublicationModal,
  SCHEDULE_STATUS_META,
  COMMON_TIMEZONES,
  detectBrowserTimeZone,
  formatUtcDateInTimeZone
} from '../components/content/SchedulePublicationModal';
import { sanitizeSafeHttpUrl } from '../utils/urlSanitizer';

export const CALENDAR_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Extract YYYY-MM-DD key for a Date/ISO timestamp in an explicit IANA timezone.
 */
export function formatDateKeyInTimeZone(dateInput, timeZone = 'UTC') {
  if (!dateInput) return '';
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = {};
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    for (const p of fmt.formatToParts(date)) {
      if (p.type !== 'literal') parts[p.type] = p.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatTimeInTimeZone(dateInput, timeZone = 'UTC') {
  if (!dateInput) return '';
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

/**
 * Build a calendar day key from year, 0-based month, day.
 */
export function buildDayKey(year, monthIndex, day) {
  const d = new Date(Date.UTC(year, monthIndex, day));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
}

/**
 * Parse a local/anchor Date into calendar cells for either Month or Week view.
 */
export function getCalendarGrid(anchorDate, viewMode = 'month') {
  const base = anchorDate instanceof Date ? anchorDate : new Date(anchorDate || Date.now());
  const anchorYear = base.getFullYear();
  const anchorMonth = base.getMonth();
  const anchorDay = base.getDate();

  if (viewMode === 'week') {
    const startOfWeek = new Date(anchorYear, anchorMonth, anchorDay - base.getDay());
    const days = [];
    for (let i = 0; i < 7; i++) {
      const cellDate = new Date(
        startOfWeek.getFullYear(),
        startOfWeek.getMonth(),
        startOfWeek.getDate() + i
      );
      days.push({
        key: buildDayKey(cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate()),
        date: cellDate,
        dayNumber: cellDate.getDate(),
        inCurrentMonth: cellDate.getMonth() === anchorMonth,
        monthNameShort: cellDate.toLocaleDateString('en-US', { month: 'short' })
      });
    }

    const firstDay = days[0].date;
    const lastDay = days[6].date;
    // Expand query window by +-1 day to accommodate UTC timezone shifts safely
    const fetchStart = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() - 1, 0, 0, 0, 0);
    const fetchEnd = new Date(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() + 1, 23, 59, 59, 999);

    const sameMonth = firstDay.getMonth() === lastDay.getMonth();
    const heading = sameMonth
      ? `${firstDay.toLocaleDateString('en-US', { month: 'long' })} ${firstDay.getDate()}–${lastDay.getDate()}, ${lastDay.getFullYear()}`
      : `${firstDay.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${lastDay.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;

    return {
      days,
      heading,
      startDateIso: fetchStart.toISOString(),
      endDateIso: fetchEnd.toISOString()
    };
  }

  // Month grid (padded to full Sunday..Saturday weeks, 35 or 42 cells)
  const firstOfMonth = new Date(anchorYear, anchorMonth, 1);
  const lastOfMonth = new Date(anchorYear, anchorMonth + 1, 0);
  const startOffset = firstOfMonth.getDay();
  const totalDaysInMonth = lastOfMonth.getDate();
  const totalCells = Math.ceil((startOffset + totalDaysInMonth) / 7) * 7;

  const days = [];
  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(anchorYear, anchorMonth, 1 - startOffset + i);
    days.push({
      key: buildDayKey(cellDate.getFullYear(), cellDate.getMonth(), cellDate.getDate()),
      date: cellDate,
      dayNumber: cellDate.getDate(),
      inCurrentMonth: cellDate.getMonth() === anchorMonth,
      monthNameShort: cellDate.toLocaleDateString('en-US', { month: 'short' })
    });
  }

  const gridStart = days[0].date;
  const gridEnd = days[days.length - 1].date;
  const fetchStart = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() - 1, 0, 0, 0, 0);
  const fetchEnd = new Date(gridEnd.getFullYear(), gridEnd.getMonth(), gridEnd.getDate() + 1, 23, 59, 59, 999);

  const heading = firstOfMonth.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric'
  });

  return {
    days,
    heading,
    startDateIso: fetchStart.toISOString(),
    endDateIso: fetchEnd.toISOString()
  };
}

export function navigateCalendarDate(anchorDate, viewMode = 'month', direction = 'next') {
  const base = anchorDate instanceof Date ? anchorDate : new Date(anchorDate || Date.now());
  const delta = direction === 'prev' ? -1 : 1;
  if (viewMode === 'week') {
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta * 7);
  }
  return new Date(base.getFullYear(), base.getMonth() + delta, 1);
}

export function filterCalendarEvents(
  events = [],
  { platformFilter = 'all', statusFilter = 'all', showCancelled = false } = {}
) {
  return (events || []).filter((item) => {
    if (!item) return false;
    if (!showCancelled && statusFilter !== 'cancelled' && item.status === 'cancelled') {
      return false;
    }
    if (platformFilter !== 'all' && item.platform !== platformFilter) {
      return false;
    }
    if (statusFilter !== 'all' && item.status !== statusFilter) {
      return false;
    }
    return true;
  });
}

const CARD_ACCENT_MAP = {
  scheduled: 'border-emerald-500/30 bg-emerald-500/[0.08] hover:border-emerald-400/50',
  publishing: 'border-amber-500/35 bg-amber-500/[0.10] hover:border-amber-400/60',
  published: 'border-emerald-600/35 bg-emerald-600/[0.12] hover:border-emerald-400/50',
  failed: 'border-rose-500/35 bg-rose-500/[0.10] hover:border-rose-400/60',
  cancelled: 'border-white/10 bg-white/[0.03] opacity-70 hover:border-white/25'
};

export const ContentCalendarPage = ({
  initialEvents = null, // optional test prop
  initialViewMode = 'month',
  initialAnchorDate = null,
  initialLoading = null,
  initialError = ''
}) => {
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const detectedTz = useMemo(() => detectBrowserTimeZone(), []);
  const [displayTimeZone, setDisplayTimeZone] = useState(detectedTz);
  const availableTimezones = useMemo(
    () => Array.from(new Set([detectedTz, ...COMMON_TIMEZONES])).filter(Boolean),
    [detectedTz]
  );

  const [viewMode, setViewMode] = useState(initialViewMode);
  const [anchorDate, setAnchorDate] = useState(() =>
    initialAnchorDate ? new Date(initialAnchorDate) : new Date()
  );

  const [platformFilter, setPlatformFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showCancelled, setShowCancelled] = useState(false);

  const [schedules, setSchedules] = useState(initialEvents || []);
  const [loading, setLoading] = useState(
    initialLoading !== null ? initialLoading : !initialEvents
  );
  const [errorMsg, setErrorMsg] = useState(initialError || '');

  // Detail & Reschedule Modals
  const [selectedSchedule, setSelectedSchedule] = useState(null);
  const [detailActionBusy, setDetailActionBusy] = useState(false);
  const [scheduleModalTarget, setScheduleModalTarget] = useState(null); // { article, scheduleState }

  // Quick-pick modal when clicking "Schedule Article" from Calendar
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerArticles, setPickerArticles] = useState([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');

  const grid = useMemo(() => getCalendarGrid(anchorDate, viewMode), [anchorDate, viewMode]);
  const todayKey = useMemo(
    () => formatDateKeyInTimeZone(new Date(), displayTimeZone),
    [displayTimeZone]
  );

  const loadCalendar = useCallback(async () => {
    if (initialEvents) {
      setLoading(false);
      return;
    }
    if (!websiteId) {
      setSchedules([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setErrorMsg('');
      const res = await articleService.listWebsiteSchedules(websiteId, {
        startDate: grid.startDateIso,
        endDate: grid.endDateIso,
        platform: platformFilter,
        status: statusFilter,
        includeCancelled: showCancelled || statusFilter === 'cancelled',
        limit: 200
      });
      setSchedules(res?.schedules || []);
    } catch (err) {
      const msg = err?.data?.message || err?.message || 'Failed to load Content Calendar.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [
    initialEvents,
    websiteId,
    grid.startDateIso,
    grid.endDateIso,
    platformFilter,
    statusFilter,
    showCancelled
  ]);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  const filteredEvents = useMemo(
    () =>
      filterCalendarEvents(schedules, {
        platformFilter,
        statusFilter,
        showCancelled
      }),
    [schedules, platformFilter, statusFilter, showCancelled]
  );

  const eventsByDay = useMemo(() => {
    const map = new Map();
    for (const ev of filteredEvents) {
      const tz = displayTimeZone || ev.timezone || 'UTC';
      const dayKey = formatDateKeyInTimeZone(ev.scheduledFor, tz);
      if (!dayKey) continue;
      if (!map.has(dayKey)) map.set(dayKey, []);
      map.get(dayKey).push(ev);
    }
    for (const [, list] of map) {
      list.sort((a, b) => new Date(a.scheduledFor) - new Date(b.scheduledFor));
    }
    return map;
  }, [filteredEvents, displayTimeZone]);

  const handleOpenPicker = async () => {
    setPickerOpen(true);
    if (!websiteId) return;
    try {
      setPickerLoading(true);
      const res = await articleService.listArticles(websiteId, { limit: 50 });
      setPickerArticles(res?.articles || []);
    } catch (err) {
      addToast(err?.message || 'Failed to load articles for scheduling.', 'error');
    } finally {
      setPickerLoading(false);
    }
  };

  const handleSelectArticleToSchedule = (art) => {
    setPickerOpen(false);
    setScheduleModalTarget({
      article: art,
      scheduleState: null
    });
  };

  const handleOpenEditFromDetail = (sched) => {
    if (!sched) return;
    setSelectedSchedule(null);
    setScheduleModalTarget({
      article: {
        _id: sched.articleId,
        title: sched.articleTitle,
        slug: sched.articleSlug,
        metadata: {
          seoTitle: sched.publishOptions?.seoTitle || sched.articleTitle,
          metaDescription: sched.publishOptions?.metaDescription || ''
        },
        scheduledPublishing: sched
      },
      scheduleState: {
        activeSchedule: ['scheduled', 'publishing'].includes(sched.status) ? sched : null,
        latestSchedule: sched,
        schedules: [sched]
      }
    });
  };

  const handleCancelFromDetail = async (sched) => {
    if (!websiteId || !sched?._id || detailActionBusy) return;
    try {
      setDetailActionBusy(true);
      const res = await articleService.cancelSchedule(websiteId, sched.articleId, sched._id);
      if (res?.schedule) {
        setSelectedSchedule(res.schedule);
      }
      addToast('Scheduled publication cancelled.', 'info');
      await loadCalendar();
    } catch (err) {
      addToast(err?.data?.message || err?.message || 'Failed cancelling schedule.', 'error');
    } finally {
      setDetailActionBusy(false);
    }
  };

  const handleRetryFromDetail = async (sched) => {
    if (!websiteId || !sched?._id || detailActionBusy) return;
    try {
      setDetailActionBusy(true);
      const res = await articleService.retrySchedule(websiteId, sched.articleId, sched._id);
      if (res?.schedule) {
        setSelectedSchedule(res.schedule);
      }
      if (res?.success) {
        addToast('Scheduled article published successfully!', 'success');
      } else {
        addToast(res?.error?.message || 'Retry attempt failed.', 'error');
      }
      await loadCalendar();
    } catch (err) {
      addToast(err?.data?.message || err?.message || 'Retry failed.', 'error');
    } finally {
      setDetailActionBusy(false);
    }
  };

  const handleScheduleModalUpdated = async (_updatedArticle, nextSched) => {
    if (nextSched && initialEvents) {
      setSchedules((prev) => {
        const exists = prev.some((s) => s._id === nextSched._id);
        return exists ? prev.map((s) => (s._id === nextSched._id ? nextSched : s)) : [...prev, nextSched];
      });
    } else {
      await loadCalendar();
    }
  };

  const summaryCounts = useMemo(() => {
    const counts = { scheduled: 0, published: 0, failed: 0 };
    for (const ev of filteredEvents) {
      if (ev.status === 'scheduled' || ev.status === 'publishing') counts.scheduled += 1;
      if (ev.status === 'published') counts.published += 1;
      if (ev.status === 'failed') counts.failed += 1;
    }
    return counts;
  }, [filteredEvents]);

  const filteredPickerArticles = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return pickerArticles;
    return pickerArticles.filter(
      (a) =>
        a.title?.toLowerCase().includes(q) || a.primaryKeyword?.toLowerCase().includes(q)
    );
  }, [pickerArticles, pickerSearch]);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-text-muted mb-1">
            <Link to="/content-studio" className="hover:text-emerald-400 transition-colors">
              AI Content Studio
            </Link>
            <span>/</span>
            <span className="text-text-secondary">Content Calendar</span>
          </div>
          <h1 className="text-2xl font-bold text-text-primary tracking-tight flex items-center gap-2.5">
            <Calendar className="w-6 h-6 text-emerald-400" />
            Content Calendar
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            Plan, monitor, reschedule, and manage automated WordPress &amp; Custom API publications.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeWebsite && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-medium text-emerald-400">
              <Globe className="w-3.5 h-3.5" />
              <span>{activeWebsite.domain}</span>
            </div>
          )}
          <Link
            to="/content-studio"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-white/10 text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.04]"
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            Content Studio
          </Link>
          <button
            type="button"
            disabled={!websiteId}
            onClick={handleOpenPicker}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black transition-colors disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            Schedule Article
          </button>
        </div>
      </div>

      {/* Summary & Controls Toolbar */}
      <div className="surface-card rounded-2xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {/* Navigation Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-white/10 bg-[#0B0D10] p-0.5">
              <button
                type="button"
                onClick={() => setAnchorDate((d) => navigateCalendarDate(d, viewMode, 'prev'))}
                aria-label="Previous period"
                className="p-2 rounded-lg text-text-secondary hover:text-text-primary hover:bg-white/[0.05]"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate(new Date())}
                className="px-3 py-1.5 text-xs font-semibold text-emerald-400 hover:bg-white/[0.05] rounded-lg"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate((d) => navigateCalendarDate(d, viewMode, 'next'))}
                aria-label="Next period"
                className="p-2 rounded-lg text-text-secondary hover:text-text-primary hover:bg-white/[0.05]"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <h2 className="text-base sm:text-lg font-bold text-text-primary px-2">
              {grid.heading}
            </h2>
          </div>

          {/* View Mode & Timezone */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-2 text-xs text-text-muted">
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                {summaryCounts.scheduled} Scheduled
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-600/15 text-emerald-400 border border-emerald-500/25">
                {summaryCounts.published} Published
              </span>
              {summaryCounts.failed > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/25">
                  {summaryCounts.failed} Failed
                </span>
              )}
            </div>

            <select
              value={displayTimeZone}
              onChange={(e) => setDisplayTimeZone(e.target.value)}
              aria-label="Calendar Display Timezone"
              className="bg-[#0B0D10] border border-white/10 rounded-xl px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
            >
              {availableTimezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>

            <div
              className="inline-flex rounded-xl border border-white/10 bg-[#0B0D10] p-0.5"
              role="group"
              aria-label="Calendar View Mode"
            >
              <button
                type="button"
                onClick={() => setViewMode('month')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  viewMode === 'month'
                    ? 'bg-emerald-500 text-black font-semibold'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Month
              </button>
              <button
                type="button"
                onClick={() => setViewMode('week')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  viewMode === 'week'
                    ? 'bg-emerald-500 text-black font-semibold'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                Week
              </button>
            </div>
          </div>
        </div>

        {/* Filters Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs text-text-muted">
              <Filter className="w-3.5 h-3.5 text-emerald-400" />
              Filters:
            </span>

            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              aria-label="Filter by platform"
              className="bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-1.5 text-xs text-text-primary"
            >
              <option value="all">All Platforms</option>
              <option value="wordpress">WordPress</option>
              <option value="custom_api">Custom API</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              className="bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-1.5 text-xs text-text-primary"
            >
              <option value="all">All Statuses</option>
              <option value="scheduled">Scheduled</option>
              <option value="publishing">Publishing</option>
              <option value="published">Published</option>
              <option value="failed">Failed</option>
              {showCancelled && <option value="cancelled">Cancelled</option>}
            </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer px-2">
              <input
                type="checkbox"
                checked={showCancelled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setShowCancelled(checked);
                  if (!checked && statusFilter === 'cancelled') {
                    setStatusFilter('all');
                  }
                }}
                className="rounded border-white/20 bg-[#0B0D10] text-emerald-500 focus:ring-emerald-500"
              />
              Show cancelled schedules
            </label>
          </div>

          <button
            type="button"
            onClick={loadCalendar}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-white/10 text-xs text-text-secondary hover:text-text-primary hover:bg-white/[0.04]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-emerald-400' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Main Calendar Body */}
      {!websiteId && !initialEvents ? (
        <div className="surface-card rounded-2xl p-12 text-center space-y-2">
          <Globe className="w-8 h-8 text-text-muted mx-auto" />
          <p className="text-sm font-semibold text-text-primary">No active website selected</p>
          <p className="text-xs text-text-muted">
            Select or connect a website workspace to view and schedule your Content Calendar.
          </p>
        </div>
      ) : errorMsg ? (
        <div className="surface-card rounded-2xl p-8 text-center space-y-3 border border-rose-500/30 bg-rose-500/[0.05]">
          <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" />
          <p className="text-sm font-semibold text-rose-200">{errorMsg}</p>
          <button
            type="button"
            onClick={loadCalendar}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 text-xs font-semibold text-rose-200"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Try Again
          </button>
        </div>
      ) : loading ? (
        <div className="surface-card rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-xs text-text-muted">
          <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
          <span>Loading scheduled publications...</span>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredEvents.length === 0 && (
            <div className="surface-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border border-emerald-500/20 bg-emerald-500/[0.03]">
              <div className="flex items-start gap-3">
                <CalendarClock className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-text-primary">
                    No scheduled articles in this {viewMode} view
                  </p>
                  <p className="text-xs text-text-muted mt-0.5">
                    Schedule any article for automatic WordPress or Custom API publishing, or adjust your active filters.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={!websiteId}
                onClick={handleOpenPicker}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black self-start sm:self-center disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                Schedule an Article
              </button>
            </div>
          )}

          {/* Desktop & Responsive Calendar Grid */}
          <div className="surface-card rounded-2xl overflow-hidden border border-white/[0.08]">
            {/* Weekday Header Row (Desktop) */}
            <div className="hidden md:grid grid-cols-7 border-b border-white/[0.08] bg-[#111419]/80">
              {CALENDAR_WEEKDAYS.map((dayName) => (
                <div
                  key={dayName}
                  className="py-2.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-text-muted text-center border-r last:border-r-0 border-white/[0.06]"
                >
                  {dayName}
                </div>
              ))}
            </div>

            {/* Day Cells */}
            <div className="grid grid-cols-1 md:grid-cols-7 divide-y md:divide-y-0">
              {grid.days.map((dayCell) => {
                const dayEvents = eventsByDay.get(dayCell.key) || [];
                const isToday = dayCell.key === todayKey;

                return (
                  <div
                    key={dayCell.key}
                    data-day-key={dayCell.key}
                    className={`min-h-[120px] ${viewMode === 'week' ? 'md:min-h-[260px]' : 'md:min-h-[140px]'} p-2.5 border-b border-r border-white/[0.06] flex flex-col gap-2 ${
                      dayCell.inCurrentMonth ? 'bg-[#111419]/40' : 'bg-[#0B0D10]/70'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`inline-flex items-center justify-center text-xs font-semibold rounded-full ${
                          isToday
                            ? 'bg-emerald-500 text-black px-2 py-0.5'
                            : dayCell.inCurrentMonth
                              ? 'text-text-primary'
                              : 'text-text-muted/60'
                        }`}
                      >
                        <span className="md:hidden mr-1 text-[11px] font-normal">
                          {dayCell.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short' })}
                        </span>
                        {dayCell.dayNumber}
                        {dayCell.dayNumber === 1 && viewMode === 'month' && (
                          <span className="hidden md:inline ml-1 text-[10px] font-normal opacity-80">
                            {dayCell.monthNameShort}
                          </span>
                        )}
                      </span>
                      {dayEvents.length > 0 && (
                        <span className="text-[10px] text-text-muted font-mono">
                          {dayEvents.length}
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5 flex-1">
                      {dayEvents.map((ev) => {
                        const statusMeta =
                          SCHEDULE_STATUS_META[ev.status] || SCHEDULE_STATUS_META.scheduled;
                        const cardStyle =
                          CARD_ACCENT_MAP[ev.status] || CARD_ACCENT_MAP.scheduled;
                        const titleText = ev.articleTitle || ev.publishOptions?.title || 'Article';
                        const destLabel =
                          ev.destinationName ||
                          (ev.platform === 'wordpress' ? 'WordPress' : 'Custom API');

                        return (
                          <button
                            key={ev._id}
                            type="button"
                            onClick={() => setSelectedSchedule(ev)}
                            className={`w-full text-left p-2 rounded-xl border transition-all space-y-1 ${cardStyle}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] font-mono text-text-secondary">
                                {formatTimeInTimeZone(ev.scheduledFor, displayTimeZone)}
                              </span>
                              <span
                                className={`inline-flex items-center px-1.5 py-0.2 rounded-full text-[9px] font-semibold border ${statusMeta.badgeClass}`}
                              >
                                {statusMeta.label}
                              </span>
                            </div>

                            <p className="text-xs font-semibold text-text-primary line-clamp-2 leading-snug">
                              {titleText}
                            </p>

                            <div className="flex items-center gap-1 text-[10px] text-text-muted truncate">
                              {ev.platform === 'wordpress' ? (
                                <Globe className="w-3 h-3 text-emerald-400 flex-shrink-0" />
                              ) : (
                                <Code2 className="w-3 h-3 text-emerald-400 flex-shrink-0" />
                              )}
                              <span className="truncate">
                                {ev.platform === 'wordpress' ? 'WordPress' : 'Custom API'} ·{' '}
                                {destLabel}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Selected Event Detail Modal */}
      <Modal
        isOpen={Boolean(selectedSchedule)}
        onClose={() => !detailActionBusy && setSelectedSchedule(null)}
        title="Scheduled Publication Details"
        subtitle="Inspect status, edit schedule, cancel, retry, or open the article editor."
        size="md"
      >
        {selectedSchedule && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[#0B0D10] border border-white/10 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-text-primary">
                    {selectedSchedule.articleTitle ||
                      selectedSchedule.publishOptions?.title ||
                      'Untitled Article'}
                  </h3>
                  <p className="text-xs text-text-muted mt-0.5">
                    {selectedSchedule.platform === 'wordpress' ? 'WordPress' : 'Custom API'} ·{' '}
                    {selectedSchedule.destinationName || 'Connected Destination'}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                    (
                      SCHEDULE_STATUS_META[selectedSchedule.status] ||
                      SCHEDULE_STATUS_META.scheduled
                    ).badgeClass
                  }`}
                >
                  {(
                    SCHEDULE_STATUS_META[selectedSchedule.status] ||
                    SCHEDULE_STATUS_META.scheduled
                  ).label}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs pt-2 border-t border-white/[0.06]">
                <div>
                  <span className="text-text-muted block text-[11px]">Scheduled Time ({displayTimeZone})</span>
                  <span className="text-text-primary font-medium">
                    {formatUtcDateInTimeZone(selectedSchedule.scheduledFor, displayTimeZone)}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted block text-[11px]">Destination Status</span>
                  <span className="text-text-primary font-medium capitalize">
                    {selectedSchedule.targetPublishStatus || 'publish'}
                  </span>
                </div>
              </div>

              {selectedSchedule.status === 'failed' && selectedSchedule.lastErrorMessage && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 space-y-1">
                  <div className="font-semibold">
                    Publication failed ({selectedSchedule.failureType || 'error'} ·{' '}
                    {selectedSchedule.lastErrorCode || 'ERROR'})
                  </div>
                  <div>{selectedSchedule.lastErrorMessage}</div>
                </div>
              )}

              {selectedSchedule.status === 'published' &&
                sanitizeSafeHttpUrl(selectedSchedule.publishedUrl) && (
                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-300">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      Published successfully
                    </span>
                    <a
                      href={sanitizeSafeHttpUrl(selectedSchedule.publishedUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold underline hover:text-emerald-200"
                    >
                      Open Published Article
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.08]">
              <Link
                to={`/content-studio/${selectedSchedule.articleId}/edit`}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-white/10 text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.04]"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Open Article Editor
              </Link>

              <div className="flex flex-wrap items-center gap-2">
                {(selectedSchedule.status === 'scheduled' ||
                  selectedSchedule.status === 'failed') && (
                  <>
                    <button
                      type="button"
                      disabled={detailActionBusy}
                      onClick={() => handleCancelFromDetail(selectedSchedule)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-medium text-rose-300 disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Cancel Schedule
                    </button>
                    <button
                      type="button"
                      disabled={detailActionBusy}
                      onClick={() => handleOpenEditFromDetail(selectedSchedule)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-500/35 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-semibold text-emerald-300 disabled:opacity-50"
                    >
                      <CalendarClock className="w-3.5 h-3.5" />
                      Reschedule / Edit
                    </button>
                  </>
                )}
                {selectedSchedule.status === 'failed' && (
                  <button
                    type="button"
                    disabled={detailActionBusy}
                    onClick={() => handleRetryFromDetail(selectedSchedule)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${detailActionBusy ? 'animate-spin' : ''}`}
                    />
                    Retry Now
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Pick Article Modal for Quick Scheduling from Calendar */}
      <Modal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="Select Article to Schedule"
        subtitle="Choose an article from your workspace to schedule automatic publication."
        size="md"
      >
        <div className="space-y-4">
          <input
            type="text"
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
            placeholder="Filter articles by title or keyword..."
            className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-emerald-500"
          />

          {pickerLoading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-text-muted">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              <span>Loading workspace articles...</span>
            </div>
          ) : filteredPickerArticles.length === 0 ? (
            <div className="py-8 text-center space-y-2">
              <FileText className="w-7 h-7 text-text-muted mx-auto" />
              <p className="text-xs text-text-secondary">
                No matching articles found. Create an article in Content Studio first.
              </p>
              <Link
                to="/content-studio/create"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 text-xs font-semibold text-black"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Article
              </Link>
            </div>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {filteredPickerArticles.map((art) => (
                <button
                  key={art._id}
                  type="button"
                  onClick={() => handleSelectArticleToSchedule(art)}
                  className="w-full text-left p-3 rounded-xl bg-[#0B0D10] hover:bg-white/[0.04] border border-white/[0.08] hover:border-emerald-500/40 transition-colors flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-text-primary truncate">{art.title}</p>
                    <p className="text-[11px] text-text-muted truncate">
                      Keyword: {art.primaryKeyword} · Status: {art.status}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400 flex-shrink-0">
                    <CalendarClock className="w-3.5 h-3.5" />
                    Schedule
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Reuse existing SchedulePublicationModal for creating/editing schedules */}
      {scheduleModalTarget && (
        <SchedulePublicationModal
          isOpen={Boolean(scheduleModalTarget)}
          websiteId={websiteId}
          article={scheduleModalTarget.article}
          initialScheduleState={scheduleModalTarget.scheduleState}
          onClose={() => setScheduleModalTarget(null)}
          onScheduleUpdated={handleScheduleModalUpdated}
        />
      )}
    </div>
  );
};
