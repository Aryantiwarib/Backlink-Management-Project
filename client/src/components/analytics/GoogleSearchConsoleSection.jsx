import React, { useState, useEffect, useCallback } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend
} from 'recharts';
import {
  Search,
  Globe,
  RefreshCw,
  Link2,
  Unlink,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Clock,
  MousePointerClick,
  Eye,
  Percent,
  BarChart3,
  ExternalLink,
  ShieldCheck,
  Calendar,
  Loader2
} from 'lucide-react';
import { searchConsoleService } from '../../api/searchConsoleService';
import { useWebsite } from '../../context/WebsiteContext';
import { useToast } from '../../context/ToastContext';
import { formatNumber } from '../../utils/formatters';
import { sanitizeSafeHttpUrl } from '../../utils/urlSanitizer';

export const GSC_RANGE_OPTIONS = [
  { id: '7d', label: 'Last 7 days' },
  { id: '28d', label: 'Last 28 days' },
  { id: '3m', label: 'Last 3 months' },
  { id: '6m', label: 'Last 6 months' },
  { id: 'custom', label: 'Custom range' }
];

function formatDateTime(value) {
  if (!value) return 'Not synced yet';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return 'Not synced yet';
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatShortDate(dateStr) {
  if (!dateStr) return '';
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function formatPermissionLabel(permissionLevel) {
  switch (permissionLevel) {
    case 'siteOwner':
      return 'Owner';
    case 'siteFullUser':
      return 'Full User';
    case 'siteRestrictedUser':
      return 'Restricted User';
    default:
      return permissionLevel || 'Verified';
  }
}

export const GoogleSearchConsoleView = ({
  website,
  statusData,
  loadingStatus = false,
  propertiesData = null,
  loadingProperties = false,
  propertiesError = null,
  analyticsData = null,
  loadingAnalytics = false,
  analyticsError = null,
  actionError = null,
  selectedRange = '28d',
  customStart = '',
  customEnd = '',
  pendingPropertyUrl = '',
  savingProperty = false,
  connecting = false,
  disconnecting = false,
  refreshing = false,
  onConnect,
  onDisconnectAccount,
  onSelectPendingProperty,
  onSaveProperty,
  onDisconnectProperty,
  onReloadProperties,
  onRangeChange,
  onCustomStartChange,
  onCustomEndChange,
  onRefreshAnalytics
}) => {
  const isConnected = Boolean(statusData?.connected);
  const connectionStatus = statusData?.status || 'disconnected';
  const lastErrorCode = propertiesError?.code || statusData?.connection?.lastErrorCode || '';
  const isAuthIssue =
    connectionStatus === 'revoked' ||
    connectionStatus === 'expired' ||
    lastErrorCode === 'GSC_INSUFFICIENT_SCOPE' ||
    lastErrorCode === 'GSC_TOKEN_REVOKED' ||
    lastErrorCode === 'GSC_TOKEN_EXPIRED';
  const isConfigured = statusData?.configured !== false;
  const linkedProperty = statusData?.selectedProperty || analyticsData?.property || null;
  const properties = propertiesData?.properties || [];

  const hasProperty = Boolean(linkedProperty?.siteUrl);
  const totals = analyticsData?.totals || {};
  const hasData = Boolean(analyticsData?.hasData);
  const timeseries = analyticsData?.timeseries || [];
  const topQueries = analyticsData?.topQueries || [];
  const topPages = analyticsData?.topPages || [];

  const kpiCards = [
    {
      label: 'Total Clicks',
      value: hasData && totals.clicks !== null && totals.clicks !== undefined ? formatNumber(totals.clicks) : 'Unavailable',
      muted: !hasData,
      icon: MousePointerClick,
      sub: 'Organic search clicks'
    },
    {
      label: 'Total Impressions',
      value: hasData && totals.impressions !== null && totals.impressions !== undefined ? formatNumber(totals.impressions) : 'Unavailable',
      muted: !hasData,
      icon: Eye,
      sub: 'Appearances in Google Search'
    },
    {
      label: 'Average CTR',
      value: hasData && totals.ctrPercent !== null && totals.ctrPercent !== undefined ? `${totals.ctrPercent}%` : 'Unavailable',
      muted: !hasData,
      icon: Percent,
      sub: 'Click-through rate'
    },
    {
      label: 'Average Position',
      value: hasData && totals.position !== null && totals.position !== undefined ? String(totals.position) : 'Unavailable',
      muted: !hasData,
      icon: BarChart3,
      sub: 'Weighted by impressions'
    }
  ];

  return (
    <div className="space-y-6" data-testid="gsc-section">
      {/* Connection Header Card */}
      <div className="surface-card p-5 rounded-2xl border border-white/[0.06] bg-[#15191E] shadow-card">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 flex-shrink-0">
              <Search className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-text-primary">
                  Google Search Console
                </h2>
                {loadingStatus ? (
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-white/[0.05] text-text-muted">
                    Checking status...
                  </span>
                ) : isConnected ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    <CheckCircle2 className="w-3 h-3" />
                    Connected
                  </span>
                ) : isAuthIssue ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20">
                    <AlertTriangle className="w-3 h-3" />
                    {connectionStatus === 'revoked' ? 'Access Revoked' : 'Session Expired'}
                  </span>
                ) : (
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/[0.05] text-text-muted border border-white/[0.08]">
                    Not Connected
                  </span>
                )}
              </div>
              <p className="text-xs text-text-muted mt-1">
                Read-only organic search clicks, impressions, CTR, average rankings, top queries, and landing pages
                {website?.domain ? (
                  <>
                    {' '}for <span className="text-emerald-400 font-mono">{website.domain}</span>
                  </>
                ) : null}
                .
              </p>
              <div className="flex flex-wrap items-center gap-3 mt-2 text-[11px] text-text-muted">
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Scope: <code className="text-text-secondary">webmasters.readonly</code>
                </span>
                {(analyticsData?.lastSyncedAt || statusData?.connection?.lastSyncAt) && (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-emerald-400" />
                    Last synced: {formatDateTime(analyticsData?.lastSyncedAt || statusData?.connection?.lastSyncAt)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isConnected ? (
              <button
                type="button"
                onClick={onConnect}
                disabled={connecting || !isConfigured}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-[#0B0D10] transition-colors disabled:opacity-50"
              >
                {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                <span>{isAuthIssue ? 'Reconnect Google Search Console' : 'Connect Google Search Console'}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onConnect}
                  disabled={connecting}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white/[0.04] hover:bg-white/[0.08] text-text-secondary border border-white/[0.08] transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${connecting ? 'animate-spin' : ''}`} />
                  <span>Switch Account</span>
                </button>
                <button
                  type="button"
                  onClick={onDisconnectAccount}
                  disabled={disconnecting}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/25 transition-colors disabled:opacity-50"
                >
                  {disconnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlink className="w-3.5 h-3.5" />}
                  <span>Disconnect Account</span>
                </button>
              </>
            )}
          </div>
        </div>

        {!isConfigured && (
          <div className="mt-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>Google OAuth credentials are not configured on the server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable Search Console integration.</span>
          </div>
        )}

        {(actionError || (!propertiesError && statusData?.connection?.lastErrorMessage)) && (
          <div className="mt-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-400" />
              <span>{actionError || statusData?.connection?.lastErrorMessage}</span>
            </div>
            {isAuthIssue && (
              <button
                type="button"
                onClick={onConnect}
                className="px-3 py-1 rounded-lg bg-emerald-500 text-[#0B0D10] font-semibold whitespace-nowrap"
              >
                Reconnect
              </button>
            )}
          </div>
        )}
      </div>

      {/* Disconnected Empty State */}
      {!loadingStatus && !isConnected && (
        <div className="surface-card p-8 rounded-2xl border border-white/[0.06] bg-[#111419] text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 mx-auto">
            <Globe className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-text-primary">
            Connect Google Search Console to view verified organic search performance
          </h3>
          <p className="text-xs text-text-muted max-w-xl mx-auto leading-relaxed">
            Authorize read-only Search Console access (<code className="text-emerald-400">webmasters.readonly</code>) separately from your login session, select a verified Domain or URL-prefix property for this website, and analyze clicks, impressions, CTR, rankings, and top keywords inside LINKORA.
          </p>
        </div>
      )}

      {/* Property Selection Card */}
      {isConnected && (
        <div className="surface-card p-5 rounded-2xl border border-white/[0.06] bg-[#111419] space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                <Globe className="w-4 h-4 text-emerald-400" />
                <span>Search Console Property Mapping</span>
              </h3>
              <p className="text-xs text-text-muted mt-0.5">
                Only verified properties returned by your Google Search Console account can be linked to this website.
              </p>
            </div>
            <button
              type="button"
              onClick={onReloadProperties}
              disabled={loadingProperties}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.04] hover:bg-white/[0.08] text-text-secondary border border-white/[0.08] transition-colors self-start"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingProperties ? 'animate-spin' : ''}`} />
              <span>Refresh Properties</span>
            </button>
          </div>

          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3">
            <select
              aria-label="Select Google Search Console property"
              value={pendingPropertyUrl}
              onChange={(e) => onSelectPendingProperty?.(e.target.value)}
              disabled={loadingProperties || savingProperty || Boolean(propertiesError)}
              className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#0B0D10] border border-white/[0.1] text-xs text-text-primary focus:outline-none focus:border-emerald-500/50 disabled:opacity-60"
            >
              <option value="">
                {loadingProperties
                  ? 'Loading verified Search Console properties...'
                  : propertiesError
                    ? 'Unable to load Search Console properties — see error below'
                    : properties.length === 0
                      ? 'No verified Search Console properties found in this Google account'
                      : 'Select a verified Search Console property...'}
              </option>
              {properties.map((prop) => (
                <option key={prop.siteUrl} value={prop.siteUrl}>
                  {prop.siteUrl} ({prop.propertyType === 'domain' ? 'Domain property' : 'URL-prefix'} • {formatPermissionLabel(prop.permissionLevel)})
                  {prop.matchesWebsiteDomain ? ' ★ Matches site' : ''}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onSaveProperty}
                disabled={savingProperty || !pendingPropertyUrl || Boolean(propertiesError)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-[#0B0D10] transition-colors disabled:opacity-50"
              >
                {savingProperty ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                <span>{hasProperty ? 'Update Property' : 'Link Property'}</span>
              </button>

              {hasProperty && (
                <button
                  type="button"
                  onClick={onDisconnectProperty}
                  disabled={savingProperty}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold bg-white/[0.04] hover:bg-white/[0.08] text-text-secondary border border-white/[0.08] transition-colors disabled:opacity-50"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  <span>Unlink</span>
                </button>
              )}
            </div>
          </div>

          {propertiesError && (
            <div
              className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              data-testid="gsc-properties-error"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-400 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold text-rose-300">
                    {propertiesError.message || 'Unable to load Google Search Console properties.'}
                  </div>
                  {(propertiesError.code || propertiesError.data?.details?.reasons?.length > 0) && (
                    <div className="text-[11px] font-mono text-rose-300/80">
                      {[
                        propertiesError.code,
                        ...(propertiesError.data?.details?.reasons || [])
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {(propertiesError.code === 'GSC_INSUFFICIENT_SCOPE' ||
                  propertiesError.code === 'GSC_TOKEN_REVOKED' ||
                  propertiesError.code === 'GSC_TOKEN_EXPIRED') && (
                  <button
                    type="button"
                    onClick={onConnect}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 text-[#0B0D10] font-semibold whitespace-nowrap"
                  >
                    Reconnect Google Account
                  </button>
                )}
                <button
                  type="button"
                  onClick={onReloadProperties}
                  className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.12] text-text-primary font-semibold whitespace-nowrap"
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          {hasProperty && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <span className="text-text-muted">Active property:</span>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-mono">
                {linkedProperty.siteUrl}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-text-secondary text-[11px]">
                {linkedProperty.propertyType === 'domain' ? 'Domain Property' : 'URL-Prefix Property'}
              </span>
              {linkedProperty.permissionLevel && (
                <span className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-text-muted text-[11px]">
                  {formatPermissionLabel(linkedProperty.permissionLevel)}
                </span>
              )}
            </div>
          )}

          {propertiesData?.unverifiedCount > 0 && (
            <p className="text-[11px] text-amber-300/90">
              {propertiesData.unverifiedCount} unverified Search Console {propertiesData.unverifiedCount === 1 ? 'property was' : 'properties were'} hidden. Verify ownership in Google Search Console before linking.
            </p>
          )}
        </div>
      )}

      {/* Search Analytics Dashboard */}
      {isConnected && hasProperty && (
        <div className="space-y-5">
          {/* Date Range Filter & Sync Bar */}
          <div className="p-4 rounded-2xl bg-[#15191E] border border-white/[0.06] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs text-text-muted mr-1">
                <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                Date Range:
              </span>
              {GSC_RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onRangeChange?.(opt.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                    selectedRange === opt.id
                      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                      : 'bg-white/[0.03] text-text-muted hover:text-text-primary border border-white/[0.06]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedRange === 'custom' && (
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    aria-label="Custom start date"
                    value={customStart}
                    onChange={(e) => onCustomStartChange?.(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-[#0B0D10] border border-white/[0.1] text-xs text-text-primary"
                  />
                  <span className="text-xs text-text-muted">to</span>
                  <input
                    type="date"
                    aria-label="Custom end date"
                    value={customEnd}
                    onChange={(e) => onCustomEndChange?.(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-[#0B0D10] border border-white/[0.1] text-xs text-text-primary"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={onRefreshAnalytics}
                disabled={refreshing || loadingAnalytics}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/30 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${(refreshing || loadingAnalytics) ? 'animate-spin' : ''}`} />
                <span>Sync Now</span>
              </button>
            </div>
          </div>

          {loadingAnalytics && !analyticsData ? (
            <div className="h-56 rounded-2xl bg-[#15191E] border border-white/[0.06] flex flex-col items-center justify-center text-text-muted">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-400 mb-2" />
              <span className="text-xs">Loading Google Search Console metrics...</span>
            </div>
          ) : analyticsError ? (
            <div className="p-5 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-center gap-3">
              <AlertCircle className="w-5 h-5 flex-shrink-0 text-rose-400" />
              <span>{analyticsError.message || 'Unable to load Search Console analytics.'}</span>
            </div>
          ) : analyticsData ? (
            <>
              {/* Reporting Delay & Data Availability Notice */}
              <div
                className={`p-3.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  !hasData
                    ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                    : analyticsData.isPartialWindow
                      ? 'bg-blue-500/10 border-blue-500/25 text-blue-200'
                      : 'bg-emerald-500/5 border-emerald-500/20 text-text-secondary'
                }`}
              >
                <div className="flex items-start sm:items-center gap-2">
                  <Clock className="w-4 h-4 flex-shrink-0 mt-0.5 sm:mt-0 text-emerald-400" />
                  <span>{analyticsData.notice}</span>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono whitespace-nowrap">
                  <span>
                    {analyticsData.dateRange?.startDate} → {analyticsData.dateRange?.endDate}
                  </span>
                  {analyticsData.cached && (
                    <span className="px-2 py-0.5 rounded bg-white/[0.06] text-text-muted">Cached</span>
                  )}
                </div>
              </div>

              {/* 4 KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {kpiCards.map((card) => {
                  const Icon = card.icon;
                  return (
                    <div
                      key={card.label}
                      className="surface-card p-4 rounded-2xl border border-white/[0.06] bg-[#15191E]"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-medium text-text-muted">{card.label}</span>
                        <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                          <Icon className="w-4 h-4" />
                        </div>
                      </div>
                      <div
                        className={`text-2xl font-bold tracking-tight ${
                          card.muted ? 'text-text-muted text-lg' : 'text-text-primary'
                        }`}
                      >
                        {card.value}
                      </div>
                      <div className="text-[11px] text-text-muted mt-1">{card.sub}</div>
                    </div>
                  );
                })}
              </div>

              {/* Clicks & Impressions Trend Chart */}
              <div className="surface-card p-5 rounded-2xl border border-white/[0.06] bg-[#15191E]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                  <div>
                    <h3 className="text-sm font-bold text-text-primary">
                      Clicks & Impressions Trend
                    </h3>
                    <p className="text-xs text-text-muted">
                      Daily search traffic recorded by Google Search Console
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-text-muted">
                    Reporting lag: ~{analyticsData.reportingDelayDays ?? 2} days
                  </span>
                </div>

                {timeseries.length > 0 ? (
                  <div className="h-72 w-full" data-testid="gsc-trend-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={timeseries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="gscClicksGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#10B981" stopOpacity={0.35} />
                            <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="gscImprGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#38BDF8" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#38BDF8" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                        <XAxis
                          dataKey="date"
                          tickFormatter={formatShortDate}
                          stroke="#64748B"
                          tick={{ fontSize: 11 }}
                        />
                        <YAxis yAxisId="left" stroke="#10B981" tick={{ fontSize: 11 }} />
                        <YAxis yAxisId="right" orientation="right" stroke="#38BDF8" tick={{ fontSize: 11 }} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0F1318',
                            borderColor: 'rgba(255,255,255,0.1)',
                            borderRadius: '12px',
                            fontSize: '12px'
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: '12px' }} />
                        <Area
                          yAxisId="left"
                          type="monotone"
                          dataKey="clicks"
                          name="Clicks"
                          stroke="#10B981"
                          fill="url(#gscClicksGrad)"
                          strokeWidth={2}
                        />
                        <Area
                          yAxisId="right"
                          type="monotone"
                          dataKey="impressions"
                          name="Impressions"
                          stroke="#38BDF8"
                          fill="url(#gscImprGrad)"
                          strokeWidth={2}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="h-44 rounded-xl bg-[#0B0D10] border border-white/[0.05] flex items-center justify-center text-xs text-text-muted">
                    No daily trend rows available for this property and date range.
                  </div>
                )}
              </div>

              {/* Top Queries & Top Pages Tables */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                {/* Top Queries Table */}
                <div className="surface-card p-5 rounded-2xl border border-white/[0.06] bg-[#15191E] overflow-hidden">
                  <h3 className="text-sm font-bold text-text-primary mb-3">
                    Top Search Queries
                  </h3>
                  {topQueries.length === 0 ? (
                    <div className="py-8 text-center text-xs text-text-muted">
                      No search query metrics recorded for this range.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-white/[0.06] text-text-muted">
                            <th className="py-2 pr-3 font-medium">Query</th>
                            <th className="py-2 px-2 text-right font-medium">Clicks</th>
                            <th className="py-2 px-2 text-right font-medium">Impr.</th>
                            <th className="py-2 px-2 text-right font-medium">CTR</th>
                            <th className="py-2 pl-2 text-right font-medium">Pos.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.04]">
                          {topQueries.map((row) => (
                            <tr key={row.query} className="hover:bg-white/[0.02]">
                              <td className="py-2.5 pr-3 text-text-primary font-medium break-words max-w-[220px]">
                                {row.query}
                              </td>
                              <td className="py-2.5 px-2 text-right text-emerald-400 font-semibold">
                                {formatNumber(row.clicks)}
                              </td>
                              <td className="py-2.5 px-2 text-right text-text-secondary">
                                {formatNumber(row.impressions)}
                              </td>
                              <td className="py-2.5 px-2 text-right text-text-secondary">
                                {row.ctrPercent}%
                              </td>
                              <td className="py-2.5 pl-2 text-right text-text-muted font-mono">
                                {row.position}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Top Pages Table */}
                <div className="surface-card p-5 rounded-2xl border border-white/[0.06] bg-[#15191E] overflow-hidden">
                  <h3 className="text-sm font-bold text-text-primary mb-3">
                    Top Performing Pages
                  </h3>
                  {topPages.length === 0 ? (
                    <div className="py-8 text-center text-xs text-text-muted">
                      No page-level metrics recorded for this range.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-white/[0.06] text-text-muted">
                            <th className="py-2 pr-3 font-medium">Page</th>
                            <th className="py-2 px-2 text-right font-medium">Clicks</th>
                            <th className="py-2 px-2 text-right font-medium">Impr.</th>
                            <th className="py-2 px-2 text-right font-medium">CTR</th>
                            <th className="py-2 pl-2 text-right font-medium">Pos.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.04]">
                          {topPages.map((row) => {
                            const safeHref = sanitizeSafeHttpUrl(row.page);
                            return (
                              <tr key={row.page} className="hover:bg-white/[0.02]">
                                <td className="py-2.5 pr-3 max-w-[240px]">
                                  {safeHref ? (
                                    <a
                                      href={safeHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 truncate max-w-full"
                                      title={row.page}
                                    >
                                      <span className="truncate">{row.page}</span>
                                      <ExternalLink className="w-3 h-3 flex-shrink-0" />
                                    </a>
                                  ) : (
                                    <span className="text-text-secondary truncate block">{row.page}</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-2 text-right text-emerald-400 font-semibold">
                                  {formatNumber(row.clicks)}
                                </td>
                                <td className="py-2.5 px-2 text-right text-text-secondary">
                                  {formatNumber(row.impressions)}
                                </td>
                                <td className="py-2.5 px-2 text-right text-text-secondary">
                                  {row.ctrPercent}%
                                </td>
                                <td className="py-2.5 pl-2 text-right text-text-muted font-mono">
                                  {row.position}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
};

export const GoogleSearchConsoleSection = () => {
  const { activeWebsite, refreshWebsites } = useWebsite();
  const { addToast } = useToast();

  const websiteId = activeWebsite?._id || activeWebsite?.id || null;

  const [statusData, setStatusData] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [propertiesData, setPropertiesData] = useState(null);
  const [loadingProperties, setLoadingProperties] = useState(false);
  const [propertiesError, setPropertiesError] = useState(null);
  const [pendingPropertyUrl, setPendingPropertyUrl] = useState('');
  const [savingProperty, setSavingProperty] = useState(false);

  const [selectedRange, setSelectedRange] = useState('28d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const [analyticsData, setAnalyticsData] = useState(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [analyticsError, setAnalyticsError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const loadProperties = useCallback(async () => {
    if (!websiteId) return;
    setLoadingProperties(true);
    setPropertiesError(null);
    try {
      const res = await searchConsoleService.listProperties(websiteId);
      setPropertiesData(res);
      if (res.selectedSiteUrl) {
        setPendingPropertyUrl(res.selectedSiteUrl);
      } else if (res.properties?.length) {
        const matched = res.properties.find((p) => p.matchesWebsiteDomain);
        setPendingPropertyUrl(matched ? matched.siteUrl : '');
      }
    } catch (err) {
      setPropertiesData(null);
      setPropertiesError(err);
    } finally {
      setLoadingProperties(false);
    }
  }, [websiteId]);

  const loadAnalytics = useCallback(
    async ({ forceRefresh = false } = {}) => {
      if (!websiteId) return;
      if (selectedRange === 'custom' && (!customStart || !customEnd)) {
        return;
      }
      if (forceRefresh) {
        setRefreshing(true);
      } else {
        setLoadingAnalytics(true);
      }
      setAnalyticsError(null);
      try {
        const res = await searchConsoleService.getAnalytics(websiteId, {
          range: selectedRange,
          startDate: customStart,
          endDate: customEnd,
          refresh: forceRefresh
        });
        setAnalyticsData(res);
      } catch (err) {
        if (err.code === 'GSC_PROPERTY_NOT_SELECTED') {
          setAnalyticsData(null);
        } else {
          setAnalyticsError(err);
        }
      } finally {
        setLoadingAnalytics(false);
        setRefreshing(false);
      }
    },
    [websiteId, selectedRange, customStart, customEnd]
  );

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setActionError(null);
    try {
      const res = await searchConsoleService.getStatus(websiteId);
      setStatusData(res);
      if (res.selectedProperty?.siteUrl) {
        setPendingPropertyUrl(res.selectedProperty.siteUrl);
      } else {
        setPendingPropertyUrl('');
        setAnalyticsData(null);
      }
      if (res.connected && websiteId) {
        await loadProperties();
      } else {
        setPropertiesData(null);
        setPropertiesError(null);
      }
    } catch (err) {
      setActionError(err.message || 'Failed to check Google Search Console status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [websiteId, loadProperties]);

  // Handle OAuth callback query params cleanly without full reload
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connectedFlag = params.get('gsc_connected');
    const errorMsg = params.get('gsc_error');

    if (connectedFlag === 'true') {
      addToast('Google Search Console connected! Select a property below to view data.', 'success');
      params.delete('gsc_connected');
      const nextQs = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}`);
    } else if (errorMsg) {
      setActionError(errorMsg);
      addToast(errorMsg, 'error');
      params.delete('gsc_error');
      const nextQs = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}`);
    }
  }, [addToast]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (statusData?.connected && statusData?.selectedProperty?.siteUrl) {
      loadAnalytics({ forceRefresh: false });
    }
  }, [statusData?.connected, statusData?.selectedProperty?.siteUrl, loadAnalytics]);

  const handleConnect = async () => {
    setConnecting(true);
    setActionError(null);
    try {
      const res = await searchConsoleService.getConnectUrl({
        websiteId,
        returnTo: '/analytics?tab=search-console'
      });
      if (res?.authUrl) {
        window.location.assign(res.authUrl);
      }
    } catch (err) {
      setActionError(err.message || 'Unable to start Google Search Console authorization.');
      addToast(err.message || 'Unable to start Search Console authorization.', 'error');
      setConnecting(false);
    }
  };

  const handleDisconnectAccount = async () => {
    setDisconnecting(true);
    setActionError(null);
    try {
      await searchConsoleService.disconnectAccount();
      setAnalyticsData(null);
      setPropertiesData(null);
      setPropertiesError(null);
      setPendingPropertyUrl('');
      await Promise.all([loadStatus(), refreshWebsites?.()]);
      addToast('Google Search Console disconnected.', 'info');
    } catch (err) {
      setActionError(err.message || 'Failed to disconnect Google Search Console.');
      addToast(err.message || 'Failed to disconnect account.', 'error');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSaveProperty = async () => {
    if (!websiteId || !pendingPropertyUrl) return;
    setSavingProperty(true);
    setActionError(null);
    try {
      await searchConsoleService.selectProperty(websiteId, pendingPropertyUrl);
      await Promise.all([loadStatus(), refreshWebsites?.()]);
      addToast('Search Console property linked!', 'success');
    } catch (err) {
      setActionError(err.message || 'Failed to link Search Console property.');
      addToast(err.message || 'Failed to link property.', 'error');
    } finally {
      setSavingProperty(false);
    }
  };

  const handleDisconnectProperty = async () => {
    if (!websiteId) return;
    setSavingProperty(true);
    setActionError(null);
    try {
      await searchConsoleService.disconnectProperty(websiteId);
      setAnalyticsData(null);
      setPendingPropertyUrl('');
      await Promise.all([loadStatus(), refreshWebsites?.()]);
      addToast('Search Console property unlinked from website.', 'info');
    } catch (err) {
      setActionError(err.message || 'Failed to unlink property.');
      addToast(err.message || 'Failed to unlink property.', 'error');
    } finally {
      setSavingProperty(false);
    }
  };

  if (!websiteId) {
    return (
      <div className="p-6 rounded-2xl bg-[#15191E] border border-white/[0.06] text-xs text-text-muted text-center">
        Add or select a website first to link a Google Search Console property.
      </div>
    );
  }

  return (
    <GoogleSearchConsoleView
      website={activeWebsite}
      statusData={statusData}
      loadingStatus={loadingStatus}
      propertiesData={propertiesData}
      loadingProperties={loadingProperties}
      propertiesError={propertiesError}
      analyticsData={analyticsData}
      loadingAnalytics={loadingAnalytics}
      analyticsError={analyticsError}
      actionError={actionError}
      selectedRange={selectedRange}
      customStart={customStart}
      customEnd={customEnd}
      pendingPropertyUrl={pendingPropertyUrl}
      savingProperty={savingProperty}
      connecting={connecting}
      disconnecting={disconnecting}
      refreshing={refreshing}
      onConnect={handleConnect}
      onDisconnectAccount={handleDisconnectAccount}
      onSelectPendingProperty={setPendingPropertyUrl}
      onSaveProperty={handleSaveProperty}
      onDisconnectProperty={handleDisconnectProperty}
      onReloadProperties={loadProperties}
      onRangeChange={setSelectedRange}
      onCustomStartChange={setCustomStart}
      onCustomEndChange={setCustomEnd}
      onRefreshAnalytics={() => loadAnalytics({ forceRefresh: true })}
    />
  );
};

export default GoogleSearchConsoleSection;
