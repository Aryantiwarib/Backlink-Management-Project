import React, { useState, useEffect, useCallback } from 'react';
import {
  Coins,
  Search,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock
} from 'lucide-react';
import { imageCreditService } from '../api/imageCreditService';
import { useToast } from '../context/ToastContext';

const STATUS_BADGE = {
  completed: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  captured: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  created: 'bg-white/[0.06] text-text-secondary border-white/[0.12]',
  failed: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
};

export const AdminImageCreditsPage = () => {
  const { addToast } = useToast();

  const [purchases, setPurchases] = useState([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [reconcilingId, setReconcilingId] = useState(null);

  const loadPurchases = useCallback(async () => {
    setLoading(true);
    try {
      const res = await imageCreditService.adminListPurchases({
        status: statusFilter,
        search: search.trim()
      });
      setPurchases(res?.purchases || []);
      setTotal(res?.total || 0);
    } catch (err) {
      addToast(err.response?.data?.message || 'Unable to load image credit purchases.', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, addToast]);

  useEffect(() => {
    loadPurchases();
  }, [loadPurchases]);

  const handleAdminReconcile = async (purchaseId) => {
    setReconcilingId(purchaseId);
    try {
      const res = await imageCreditService.adminReconcilePurchase(purchaseId);
      if (res?.completed) {
        addToast('Purchase verified and credits reconciled cleanly.', 'success');
      } else {
        addToast('Reconciliation checked: payment is not captured yet.', 'info');
      }
      await loadPurchases();
    } catch (err) {
      addToast(err.response?.data?.message || 'Reconciliation failed.', 'error');
    } finally {
      setReconcilingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="text-xs text-text-muted font-mono mb-1">ADMIN • IMAGE CREDITS</div>
          <h1 className="text-2xl font-bold text-text-primary tracking-tight flex items-center gap-2.5">
            <Coins className="w-6 h-6 text-emerald-400" />
            Image Credit Purchases
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            Inspect one-time credit package transactions, payment status, granted credits, and reconcile pending orders.
          </p>
        </div>

        <button
          type="button"
          onClick={loadPurchases}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/10 text-xs font-semibold text-text-secondary hover:text-text-primary"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh ({total})
        </button>
      </div>

      {/* Filters */}
      <div className="surface-card rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user email, name, Razorpay order ID, or payment ID..."
            className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl pl-9 pr-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500/40"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
        >
          <option value="all">All Purchase Statuses</option>
          <option value="completed">Completed</option>
          <option value="captured">Captured (Pending Credit Grant)</option>
          <option value="pending">Pending</option>
          <option value="created">Created</option>
          <option value="failed">Failed</option>
        </select>
      </div>

      {/* Table */}
      <div className="surface-card rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-text-muted">Loading purchases...</div>
        ) : purchases.length === 0 ? (
          <div className="p-10 text-center text-xs text-text-muted">
            No matching image-credit purchase transactions found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-text-muted bg-[#111419]/40">
                  <th className="py-3 px-4">User</th>
                  <th className="py-3 px-4">Package</th>
                  <th className="py-3 px-4 text-right">Credits</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Granted</th>
                  <th className="py-3 px-4">Order / Payment</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4 text-right">Reconcile</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {purchases.map((p) => (
                  <tr key={p._id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4">
                      <div className="font-medium text-text-primary">{p.user?.name || 'User'}</div>
                      <div className="text-[11px] text-text-muted">{p.user?.email || p.userId}</div>
                    </td>
                    <td className="py-3 px-4 text-text-primary font-medium">{p.packageName}</td>
                    <td className="py-3 px-4 text-right font-mono text-emerald-400">+{p.credits}</td>
                    <td className="py-3 px-4 text-right font-mono text-text-primary">
                      ₹{Number(p.amountInr || 0).toLocaleString('en-IN')}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border capitalize ${
                          STATUS_BADGE[p.status] || STATUS_BADGE.created
                        }`}
                      >
                        {p.status === 'completed' && <CheckCircle2 className="w-3 h-3" />}
                        {p.status === 'failed' && <XCircle className="w-3 h-3" />}
                        {['created', 'pending', 'captured'].includes(p.status) && (
                          <Clock className="w-3 h-3" />
                        )}
                        {p.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-text-secondary">
                      {p.creditGranted ? 'Yes' : 'No'}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-text-muted">
                      <div>{p.razorpayOrderId}</div>
                      {p.razorpayPaymentRefMasked && <div>Pay: {p.razorpayPaymentRefMasked}</div>}
                    </td>
                    <td className="py-3 px-4 text-text-muted">
                      {new Date(p.createdAt).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {!p.creditGranted && p.status !== 'failed' ? (
                        <button
                          type="button"
                          disabled={reconcilingId === p._id}
                          onClick={() => handleAdminReconcile(p._id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${reconcilingId === p._id ? 'animate-spin' : ''}`}
                          />
                          Reconcile
                        </button>
                      ) : (
                        <span className="text-text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
