import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarClock,
  Clock,
  Globe,
  Code2,
  Plug,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  XCircle,
  Loader2,
  ExternalLink,
  History
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { wordpressService } from '../../api/wordpressService';
import { customApiService } from '../../api/customApiService';
import { articleService } from '../../api/articleService';
import { sanitizeSafeHttpUrl } from '../../utils/urlSanitizer';

export const COMMON_TIMEZONES = [
  'UTC',
  'Asia/Kolkata',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney'
];

export const SCHEDULE_STATUS_META = Object.freeze({
  scheduled: {
    label: 'Scheduled',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
  },
  publishing: {
    label: 'Publishing',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/35'
  },
  published: {
    label: 'Published',
    badgeClass: 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40'
  },
  failed: {
    label: 'Failed',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/35'
  },
  cancelled: {
    label: 'Cancelled',
    badgeClass: 'bg-white/[0.06] text-text-muted border-white/10'
  }
});

export function detectBrowserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function formatUtcDateInTimeZone(utcValue, timeZone = 'UTC') {
  if (!utcValue) return '';
  const date = new Date(utcValue);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short'
    }).format(date);
  } catch {
    return date.toUTCString();
  }
}

export function toDateTimeLocalInputInZone(utcValue, timeZone = 'UTC') {
  const date = utcValue ? new Date(utcValue) : new Date(Date.now() + 60 * 60 * 1000);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = {};
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    for (const p of fmt.formatToParts(date)) {
      if (p.type !== 'literal') parts[p.type] = p.value;
    }
    const hh = parts.hour === '24' ? '00' : parts.hour;
    return `${parts.year}-${parts.month}-${parts.day}T${hh}:${parts.minute}`;
  } catch {
    return '';
  }
}

export function SchedulePublicationModal({
  isOpen,
  websiteId,
  article,
  initialConnections = null, // optional test override { wordpress: [], customApi: [] }
  initialScheduleState = null, // optional test override { activeSchedule, latestSchedule, schedules }
  onClose,
  onScheduleUpdated
}) {
  const detectedTz = useMemo(() => detectBrowserTimeZone(), []);
  const availableTimezones = useMemo(() => {
    const set = new Set([detectedTz, ...COMMON_TIMEZONES]);
    if (article?.scheduledPublishing?.timezone) {
      set.add(article.scheduledPublishing.timezone);
    }
    return Array.from(set).filter(Boolean);
  }, [detectedTz, article?.scheduledPublishing?.timezone]);

  const [loading, setLoading] = useState(!initialConnections || !initialScheduleState);
  const [wpConnections, setWpConnections] = useState(initialConnections?.wordpress || []);
  const [customApiConnections, setCustomApiConnections] = useState(initialConnections?.customApi || []);
  const [activeSchedule, setActiveSchedule] = useState(initialScheduleState?.activeSchedule || null);
  const [latestSchedule, setLatestSchedule] = useState(initialScheduleState?.latestSchedule || null);
  const [scheduleHistory, setScheduleHistory] = useState(initialScheduleState?.schedules || []);

  const currentFocusSchedule = activeSchedule || (latestSchedule?.status === 'failed' ? latestSchedule : null);
  const existingSummary = currentFocusSchedule || article?.scheduledPublishing || null;

  const [platform, setPlatform] = useState(
    () => existingSummary?.platform || (wpConnections.length > 0 ? 'wordpress' : 'custom_api')
  );
  const [connectionId, setConnectionId] = useState(() => existingSummary?.connectionId || '');
  const [timezone, setTimezone] = useState(() => existingSummary?.timezone || detectedTz);
  const [localDateTime, setLocalDateTime] = useState(() =>
    toDateTimeLocalInputInZone(existingSummary?.scheduledFor, existingSummary?.timezone || detectedTz)
  );
  const [targetPublishStatus, setTargetPublishStatus] = useState(
    () => existingSummary?.targetPublishStatus || 'publish'
  );
  const [title, setTitle] = useState(() => article?.title || '');
  const [slug, setSlug] = useState(() => article?.slug || article?.metadata?.slug || '');
  const [seoTitle, setSeoTitle] = useState(
    () => article?.metadata?.seoTitle || article?.title || ''
  );
  const [metaDescription, setMetaDescription] = useState(
    () => article?.metadata?.metaDescription || ''
  );
  const [includeFeaturedImage, setIncludeFeaturedImage] = useState(() =>
    Boolean(article?.featuredImage?.imageUrl || article?.featuredImage?.mediaAssetId)
  );

  const [submitting, setSubmitting] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen || !websiteId || !article?._id) return;

    setErrorMsg('');
    setTitle(article.title || '');
    setSlug(article.slug || article.metadata?.slug || '');
    setSeoTitle(article.metadata?.seoTitle || article.title || '');
    setMetaDescription(article.metadata?.metaDescription || '');
    setIncludeFeaturedImage(
      Boolean(article.featuredImage?.imageUrl || article.featuredImage?.mediaAssetId)
    );

    if (initialConnections && initialScheduleState) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [wpRes, capiRes, schedRes] = await Promise.all([
          wordpressService.listConnections().catch(() => ({ connections: [] })),
          customApiService.listConnections(websiteId).catch(() => ({ connections: [] })),
          articleService.getArticleSchedules(websiteId, article._id).catch(() => ({
            activeSchedule: null,
            latestSchedule: null,
            schedules: []
          }))
        ]);

        if (cancelled) return;

        const wpList = (wpRes?.connections || []).filter((c) => c.connectionStatus !== 'disconnected');
        const capiList = (capiRes?.connections || []).filter(
          (c) => c.connectionStatus !== 'disconnected'
        );

        setWpConnections(wpList);
        setCustomApiConnections(capiList);

        const active = schedRes?.activeSchedule || null;
        const latest = schedRes?.latestSchedule || null;
        setActiveSchedule(active);
        setLatestSchedule(latest);
        setScheduleHistory(schedRes?.schedules || []);

        const seed = active || (latest?.status === 'failed' ? latest : null);
        const seedTz = seed?.timezone || detectedTz;
        setTimezone(seedTz);
        setLocalDateTime(toDateTimeLocalInputInZone(seed?.scheduledFor, seedTz));
        setTargetPublishStatus(seed?.targetPublishStatus || 'publish');

        const nextPlatform =
          seed?.platform || (wpList.length > 0 ? 'wordpress' : capiList.length > 0 ? 'custom_api' : 'wordpress');
        setPlatform(nextPlatform);

        const listForPlatform = nextPlatform === 'wordpress' ? wpList : capiList;
        const preferredConn =
          seed?.connectionId ||
          (nextPlatform === 'wordpress'
            ? article.wordpressPublishing?.connectionId
            : article.customApiPublishing?.connectionId) ||
          listForPlatform[0]?._id ||
          listForPlatform[0]?.id ||
          '';
        setConnectionId(preferredConn);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err?.message || 'Failed loading publishing destinations or schedules.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, websiteId, article?._id]);

  const connectionsForSelectedPlatform =
    platform === 'wordpress' ? wpConnections : customApiConnections;

  const handlePlatformSwitch = (nextPlatform) => {
    setPlatform(nextPlatform);
    setErrorMsg('');
    const list = nextPlatform === 'wordpress' ? wpConnections : customApiConnections;
    const firstId = list[0]?._id || list[0]?.id || '';
    setConnectionId(firstId);
  };

  const applyScheduleResponse = (res) => {
    const nextSched = res?.schedule || null;
    if (nextSched) {
      setLatestSchedule(nextSched);
      if (['scheduled', 'publishing'].includes(nextSched.status)) {
        setActiveSchedule(nextSched);
      } else {
        setActiveSchedule(null);
      }
      setScheduleHistory((prev) => {
        const filtered = prev.filter((item) => item._id !== nextSched._id);
        return [nextSched, ...filtered];
      });
    }
    if (onScheduleUpdated) {
      onScheduleUpdated(res?.article || null, nextSched);
    }
  };

  const handleSaveSchedule = async (e) => {
    e.preventDefault();
    if (submitting || actionBusy) return;
    setErrorMsg('');

    if (!connectionId) {
      setErrorMsg('Please select a connected publishing destination.');
      return;
    }
    if (!localDateTime) {
      setErrorMsg('Please select a future date and time.');
      return;
    }

    const payload = {
      platform,
      connectionId,
      localDateTime,
      timezone,
      targetPublishStatus,
      publishOptions: {
        title: title.trim() || article?.title,
        slug: slug.trim(),
        seoTitle: seoTitle.trim(),
        metaDescription: metaDescription.trim(),
        includeFeaturedImage
      }
    };

    try {
      setSubmitting(true);
      const editableSchedule =
        activeSchedule?.status === 'scheduled'
          ? activeSchedule
          : latestSchedule?.status === 'failed'
            ? latestSchedule
            : null;

      const res = editableSchedule?._id
        ? await articleService.updateSchedule(websiteId, article._id, editableSchedule._id, payload)
        : await articleService.scheduleArticle(websiteId, article._id, payload);

      applyScheduleResponse(res);
    } catch (err) {
      setErrorMsg(err?.data?.message || err?.message || 'Failed saving scheduled publication.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelSchedule = async () => {
    const target = activeSchedule || (latestSchedule?.status === 'failed' ? latestSchedule : null);
    if (!target?._id || actionBusy) return;
    setErrorMsg('');
    try {
      setActionBusy(true);
      const res = await articleService.cancelSchedule(websiteId, article._id, target._id);
      applyScheduleResponse(res);
    } catch (err) {
      setErrorMsg(err?.data?.message || err?.message || 'Failed cancelling scheduled publication.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetrySchedule = async () => {
    const target = latestSchedule;
    if (!target?._id || actionBusy) return;
    setErrorMsg('');
    try {
      setActionBusy(true);
      const res = await articleService.retrySchedule(websiteId, article._id, target._id);
      applyScheduleResponse(res);
      if (!res?.success && res?.error?.message) {
        setErrorMsg(res.error.message);
      }
    } catch (err) {
      setErrorMsg(err?.data?.message || err?.message || 'Manual retry failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const displaySchedule = activeSchedule || latestSchedule;
  const statusMeta = displaySchedule
    ? SCHEDULE_STATUS_META[displaySchedule.status] || SCHEDULE_STATUS_META.scheduled
    : null;
  const isEditable = Boolean(
    !displaySchedule ||
      ['scheduled', 'failed', 'published', 'cancelled'].includes(displaySchedule.status)
  );
  const isUpdatingExisting = Boolean(
    activeSchedule?.status === 'scheduled' || latestSchedule?.status === 'failed'
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !submitting && !actionBusy && onClose?.()}
      title="Schedule Publication"
      subtitle="Automate future publishing to your connected WordPress or Custom API destination."
      size="lg"
    >
      {loading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-text-secondary">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          <span>Loading destinations and schedule details...</span>
        </div>
      ) : (
        <div className="space-y-5">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Current Schedule Summary Banner */}
          {displaySchedule && (
            <div className="p-4 rounded-xl bg-[#0B0D10] border border-white/10 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-semibold text-text-primary">
                    {displaySchedule.destinationName ||
                      (displaySchedule.platform === 'wordpress' ? 'WordPress' : 'Custom API')}
                  </span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-white/[0.05] text-text-muted uppercase">
                    {displaySchedule.platform === 'wordpress' ? 'WordPress' : 'Custom API'}
                  </span>
                </div>
                {statusMeta && (
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusMeta.badgeClass}`}
                  >
                    {statusMeta.label}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-text-secondary">
                <div>
                  <span className="text-text-muted">Scheduled Time: </span>
                  <span className="text-text-primary font-medium">
                    {formatUtcDateInTimeZone(displaySchedule.scheduledFor, displaySchedule.timezone)}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted">Publish Status: </span>
                  <span className="text-text-primary capitalize">
                    {displaySchedule.targetPublishStatus || 'publish'}
                  </span>
                </div>
              </div>

              {displaySchedule.status === 'failed' && displaySchedule.lastErrorMessage && (
                <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-[11px] text-rose-300 space-y-1">
                  <div className="font-semibold">
                    Last failure ({displaySchedule.failureType || 'error'} ·{' '}
                    {displaySchedule.lastErrorCode || 'ERROR'}):
                  </div>
                  <div>{displaySchedule.lastErrorMessage}</div>
                </div>
              )}

              {displaySchedule.status === 'scheduled' && displaySchedule.nextRetryAt && (
                <p className="text-[11px] text-amber-300">
                  Temporary error occurred. Retry {displaySchedule.retryCount}/{displaySchedule.maxRetries} scheduled for{' '}
                  {formatUtcDateInTimeZone(displaySchedule.nextRetryAt, displaySchedule.timezone)}.
                </p>
              )}

              {displaySchedule.status === 'published' && sanitizeSafeHttpUrl(displaySchedule.publishedUrl) && (
                <div className="flex items-center gap-2 text-xs text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    Published on{' '}
                    {formatUtcDateInTimeZone(displaySchedule.publishedAt, displaySchedule.timezone)}
                  </span>
                  <a
                    href={sanitizeSafeHttpUrl(displaySchedule.publishedUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 underline font-medium ml-auto"
                  >
                    View Live Post
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {(displaySchedule.status === 'scheduled' || displaySchedule.status === 'failed') && (
                  <button
                    type="button"
                    disabled={actionBusy || submitting}
                    onClick={handleCancelSchedule}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] font-medium text-rose-300 disabled:opacity-50"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Cancel Schedule
                  </button>
                )}
                {displaySchedule.status === 'failed' && (
                  <button
                    type="button"
                    disabled={actionBusy || submitting}
                    onClick={handleRetrySchedule}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 hover:bg-emerald-500/25 text-[11px] font-semibold text-emerald-300 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
                    {actionBusy ? 'Retrying...' : 'Retry Now'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Scheduling Form */}
          {displaySchedule?.status === 'publishing' ? (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200">
              This article is currently being published by the background scheduler. Editing is paused until the attempt finishes.
            </div>
          ) : (
            <form onSubmit={handleSaveSchedule} className="space-y-4">
              {/* Platform Selector */}
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Publishing Integration
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handlePlatformSwitch('wordpress')}
                    className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      platform === 'wordpress'
                        ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                        : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    <Globe className="w-4 h-4" />
                    WordPress ({wpConnections.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePlatformSwitch('custom_api')}
                    className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-medium transition-colors ${
                      platform === 'custom_api'
                        ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
                        : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    <Code2 className="w-4 h-4" />
                    Custom API ({customApiConnections.length})
                  </button>
                </div>
              </div>

              {/* Destination Connection Selector */}
              {connectionsForSelectedPlatform.length === 0 ? (
                <div className="p-3.5 rounded-xl bg-[#0B0D10] border border-white/10 text-xs text-text-secondary flex items-center justify-between gap-3">
                  <span>
                    No active {platform === 'wordpress' ? 'WordPress' : 'Custom API'} connections found.
                  </span>
                  <Link
                    to="/integrations/wordpress"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-medium"
                  >
                    <Plug className="w-3.5 h-3.5" />
                    Manage Integrations
                  </Link>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1.5">
                    Connected Destination
                  </label>
                  <select
                    value={connectionId}
                    onChange={(e) => setConnectionId(e.target.value)}
                    aria-label="Connected Destination"
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  >
                    {connectionsForSelectedPlatform.map((conn) => (
                      <option key={conn._id || conn.id} value={conn._id || conn.id}>
                        {conn.connectionName || conn.websiteName || conn.websiteUrl || conn.endpointUrl}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Date/Time & Timezone */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1.5">
                    Publish Date &amp; Time (Local)
                  </label>
                  <input
                    type="datetime-local"
                    value={localDateTime}
                    onChange={(e) => setLocalDateTime(e.target.value)}
                    aria-label="Publish Date and Time"
                    required
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1.5">
                    Timezone
                  </label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    aria-label="Schedule Timezone"
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  >
                    {availableTimezones.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Publish Status + Featured Image */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1.5">
                    Target Status at Destination
                  </label>
                  <select
                    value={targetPublishStatus}
                    onChange={(e) => setTargetPublishStatus(e.target.value)}
                    aria-label="Target Publish Status"
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  >
                    <option value="publish">Publish Live</option>
                    <option value="draft">Save as Draft</option>
                  </select>
                </div>

                {platform === 'wordpress' && (
                  <div className="flex items-end pb-1.5">
                    <label className="inline-flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeFeaturedImage}
                        onChange={(e) => setIncludeFeaturedImage(e.target.checked)}
                        className="rounded border-white/20 bg-[#0B0D10] text-emerald-500 focus:ring-emerald-500"
                      />
                      Upload &amp; attach featured image
                    </label>
                  </div>
                )}
              </div>

              {/* Title & Slug Overrides */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    Post Title
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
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
                    className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.08]">
                <button
                  type="button"
                  disabled={submitting || actionBusy}
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border border-white/10 text-xs text-text-secondary hover:text-text-primary"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    actionBusy ||
                    !isEditable ||
                    connectionsForSelectedPlatform.length === 0
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <Clock className="w-3.5 h-3.5" />
                  {submitting
                    ? 'Saving Schedule...'
                    : isUpdatingExisting
                      ? 'Update Schedule'
                      : 'Confirm Schedule'}
                </button>
              </div>
            </form>
          )}

          {/* Recent Schedule History */}
          {scheduleHistory.length > 0 && (
            <div className="pt-2 border-t border-white/[0.08] space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                <History className="w-3.5 h-3.5" />
                Schedule History
              </div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                {scheduleHistory.slice(0, 5).map((item) => {
                  const meta = SCHEDULE_STATUS_META[item.status] || SCHEDULE_STATUS_META.scheduled;
                  return (
                    <div
                      key={item._id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0B0D10]/70 border border-white/[0.06] text-[11px]"
                    >
                      <div className="truncate text-text-secondary">
                        <span className="font-medium text-text-primary">
                          {item.destinationName || item.platform}
                        </span>{' '}
                        · {formatUtcDateInTimeZone(item.scheduledFor, item.timezone)}
                      </div>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] border ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
