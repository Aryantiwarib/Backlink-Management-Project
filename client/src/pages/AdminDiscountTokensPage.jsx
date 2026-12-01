import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ticket,
  Plus,
  Copy,
  Eye,
  Power,
  PowerOff,
  Search,
  RefreshCw,
  Loader2,
  AlertCircle
} from 'lucide-react';
import { discountTokenService } from '../api/discountTokenService';
import { useToast } from '../context/ToastContext';
import { formatDateSafe } from '../utils/quotaErrors';
import { CreateDiscountTokenModal } from '../components/admin/CreateDiscountTokenModal';
import { TokenDetailsModal } from '../components/admin/TokenDetailsModal';

const STATUS_BADGE = {
  active: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  disabled: 'bg-white/[0.06] text-text-secondary border-white/[0.12]',
  exhausted: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  expired: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
};

export const AdminDiscountTokensPage = () => {
  const { addToast } = useToast();
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [detailsTokenId, setDetailsTokenId] = useState(null);
  const [togglingId, setTogglingId] = useState(null);

  const {
    data,
    isLoading,
    isFetching,
    error,
    refetch
  } = useQuery({
    queryKey: ['admin', 'discount-tokens', { page, search, statusFilter, planFilter }],
    queryFn: () =>
      discountTokenService.listTokens({
        page,
        limit: 15,
        search: search.trim(),
        status: statusFilter,
        plan: planFilter
      })
  });

  const tokens = data?.tokens || [];
  const pagination = data?.pagination || { page: 1, totalPages: 1, total: 0 };

  const handleCopy = async (code) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(code);
        addToast(`Copied token ${code}`, 'success');
      }
    } catch {
      addToast('Could not copy token to clipboard.', 'error');
    }
  };

  const handleToggleStatus = async (tokenDoc) => {
    const nextStatus = tokenDoc.status === 'active' ? 'disabled' : 'active';
    setTogglingId(tokenDoc._id);
    try {
      await discountTokenService.updateTokenStatus(tokenDoc._id, nextStatus);
      addToast(
        `Token ${tokenDoc.token} ${nextStatus === 'active' ? 'enabled' : 'disabled'}.`,
        'success'
      );
      await refetch();
    } catch (err) {
      addToast(err.message || 'Unable to update token status.', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const invalidateAdminTokens = async () => {
    await queryClient.invalidateQueries({ queryKey: ['admin', 'discount-tokens'] });
    await refetch();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-text-muted mb-1 font-mono">
            <span>ADMIN</span>
            <span>/</span>
            <span className="text-emerald-400">DISCOUNT TOKENS</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-text-primary flex items-center gap-2">
            <Ticket className="w-5 h-5 text-emerald-400" />
            <span>Discount Token Management</span>
          </h1>
          <p className="text-xs text-text-muted mt-1">
            Generate private QA or promotional 100% discount tokens, view redemptions, and revoke complimentary access.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#15191E] border border-white/[0.08] text-xs font-medium text-text-secondary hover:text-text-primary"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin text-emerald-400' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand"
          >
            <Plus className="w-4 h-4" />
            <span>Generate Token</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-4 flex flex-col sm:flex-row gap-3 text-xs">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search by token code or label..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] text-text-primary placeholder:text-text-subtle focus:outline-none focus:border-emerald-500/50"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => {
            setPage(1);
            setStatusFilter(e.target.value);
          }}
          className="px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] text-text-primary focus:outline-none focus:border-emerald-500/50"
        >
          <option value="">All Statuses</option>
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
          <option value="exhausted">Exhausted</option>
          <option value="expired">Expired</option>
        </select>

        <select
          value={planFilter}
          onChange={(e) => {
            setPage(1);
            setPlanFilter(e.target.value);
          }}
          className="px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] text-text-primary focus:outline-none focus:border-emerald-500/50"
        >
          <option value="">All Plans</option>
          <option value="starter">Starter</option>
          <option value="growth">Growth</option>
          <option value="agency">Agency</option>
        </select>
      </div>

      {/* Token Table */}
      <section
        aria-label="Admin Discount Tokens Table"
        className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 shadow-card"
      >
        {isLoading && tokens.length === 0 ? (
          <div className="py-10 flex flex-col items-center gap-2 text-xs text-text-muted">
            <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
            <span>Loading discount tokens...</span>
          </div>
        ) : error ? (
          <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400" />
            <span>{error.message || 'Unable to fetch discount tokens.'}</span>
          </div>
        ) : tokens.length === 0 ? (
          <div className="p-8 text-center text-xs text-text-muted bg-[#101318] rounded-xl border border-white/[0.05]">
            No discount tokens match your current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-text-muted">
                  <th className="py-2.5 pr-4 font-semibold">Token</th>
                  <th className="py-2.5 px-3 font-semibold">Discount</th>
                  <th className="py-2.5 px-3 font-semibold">Plans</th>
                  <th className="py-2.5 px-3 font-semibold">Audience</th>
                  <th className="py-2.5 px-3 font-semibold">Duration</th>
                  <th className="py-2.5 px-3 font-semibold">Redemptions</th>
                  <th className="py-2.5 px-3 font-semibold">Expires</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold">Created</th>
                  <th className="py-2.5 pl-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {tokens.map((t) => {
                  const canToggle = t.status === 'active' || t.status === 'disabled';
                  return (
                    <tr key={t._id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <code className="font-mono font-bold text-emerald-300">{t.token}</code>
                          <button
                            type="button"
                            onClick={() => handleCopy(t.token)}
                            title="Copy token"
                            className="p-1 rounded hover:bg-white/[0.06] text-text-muted hover:text-emerald-400"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                        </div>
                        {t.name && (
                          <div className="text-[11px] text-text-muted truncate max-w-[180px]">
                            {t.name}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono font-semibold text-emerald-400">
                        {t.discountPercentage}%
                      </td>
                      <td className="py-3 px-3 capitalize text-text-primary">
                        {(t.applicablePlans || []).join(', ')}
                      </td>
                      <td className="py-3 px-3 text-text-secondary whitespace-nowrap">
                        {t.audience === 'specific_users'
                          ? `Specific (${t.allowedUserIds?.length || 0})`
                          : 'All users'}
                      </td>
                      <td className="py-3 px-3 font-mono text-text-secondary whitespace-nowrap">
                        {t.durationType === 'permanent' ? 'Permanent' : `${t.durationDays}d`}
                      </td>
                      <td className="py-3 px-3 font-mono text-text-primary whitespace-nowrap">
                        {t.redeemedCount} / {t.maxRedemptions ?? '∞'}
                      </td>
                      <td className="py-3 px-3 font-mono text-text-muted whitespace-nowrap">
                        {t.expiresAt ? formatDateSafe(t.expiresAt) : 'Never'}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${
                            STATUS_BADGE[t.status] || STATUS_BADGE.disabled
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono text-text-muted whitespace-nowrap">
                        {formatDateSafe(t.createdAt)}
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailsTokenId(t._id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#101318] hover:bg-white/[0.06] border border-white/[0.08] text-text-secondary hover:text-text-primary"
                            title="View redemptions and revoke access"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Details</span>
                          </button>
                          {canToggle && (
                            <button
                              type="button"
                              onClick={() => handleToggleStatus(t)}
                              disabled={togglingId === t._id}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border transition-colors ${
                                t.status === 'active'
                                  ? 'bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/25 text-rose-300'
                                  : 'bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/25 text-emerald-300'
                              }`}
                            >
                              {t.status === 'active' ? (
                                <>
                                  <PowerOff className="w-3 h-3" />
                                  <span>Disable</span>
                                </>
                              ) : (
                                <>
                                  <Power className="w-3 h-3" />
                                  <span>Enable</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="mt-4 pt-4 border-t border-white/[0.06] flex items-center justify-between text-xs text-text-muted">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} tokens)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg bg-[#101318] border border-white/[0.08] disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 rounded-lg bg-[#101318] border border-white/[0.08] disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      <CreateDiscountTokenModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async (created) => {
          addToast(`Discount token ${created.token} created.`, 'success');
          await invalidateAdminTokens();
        }}
      />

      <TokenDetailsModal
        tokenId={detailsTokenId}
        isOpen={Boolean(detailsTokenId)}
        onClose={() => setDetailsTokenId(null)}
        onCopyCode={handleCopy}
        onRevoked={async () => {
          addToast('Complimentary access revoked.', 'success');
          await invalidateAdminTokens();
        }}
      />
    </div>
  );
};

export default AdminDiscountTokensPage;
