import React from 'react';
import { Receipt, AlertCircle, RefreshCw, CheckCircle2, Clock, XCircle, Ticket } from 'lucide-react';
import { formatDateSafe, formatInr } from '../../utils/quotaErrors';

const TX_STATUS_BADGE = {
  captured: {
    label: 'Paid',
    classes: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    Icon: CheckCircle2
  },
  paid: {
    label: 'Paid',
    classes: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    Icon: CheckCircle2
  },
  complimentary_activated: {
    label: 'Complimentary Activation',
    classes: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    Icon: Ticket
  },
  authorized: {
    label: 'Authorized (Pending)',
    classes: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Icon: Clock
  },
  pending: {
    label: 'Pending',
    classes: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Icon: Clock
  },
  created: {
    label: 'Checkout Initiated',
    classes: 'bg-white/[0.06] text-text-secondary border-white/[0.1]',
    Icon: Clock
  },
  failed: {
    label: 'Failed',
    classes: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    Icon: XCircle
  },
  cancelled: {
    label: 'Cancelled',
    classes: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    Icon: XCircle
  },
  refunded: {
    label: 'Refunded',
    classes: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Icon: Clock
  }
};

export const BillingHistoryTable = ({
  transactions = [],
  loading = false,
  fetching = false,
  error = null,
  onRefresh
}) => {
  return (
    <section
      aria-label="Billing History"
      className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 sm:p-6 shadow-card space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-emerald-400" />
            <h3 className="text-base font-bold text-text-primary">Billing & Payment History</h3>
          </div>
            <p className="text-xs text-text-muted mt-0.5">
              Paid Razorpay transactions (including discounted first-period charges), complimentary 100% activations, and invoice references.
            </p>
        </div>

        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || fetching}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#101318] hover:bg-white/[0.04] border border-white/[0.08] text-xs font-medium text-text-secondary hover:text-text-primary transition-colors self-start sm:self-auto disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin text-emerald-400' : ''}`} />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {loading && transactions.length === 0 ? (
        <div className="space-y-2.5">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={idx}
              className="h-12 rounded-xl bg-[#101318] border border-white/[0.05] animate-pulse"
            />
          ))}
        </div>
      ) : error && transactions.length === 0 ? (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{error.message || 'Unable to load billing history.'}</span>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-semibold transition-colors self-start sm:self-auto"
            >
              Retry
            </button>
          )}
        </div>
      ) : transactions.length === 0 ? (
        <div className="p-6 text-center text-xs text-text-muted bg-[#101318] rounded-xl border border-white/[0.05]">
          No subscription payments or complimentary token activations recorded yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-text-muted">
                <th className="py-2.5 pr-4 font-semibold">Date</th>
                <th className="py-2.5 px-3 font-semibold">Plan & Source</th>
                <th className="py-2.5 px-3 font-semibold">Amount</th>
                <th className="py-2.5 px-3 font-semibold">Status</th>
                <th className="py-2.5 pl-3 font-semibold">Reference / Token</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {transactions.map((tx) => {
                const isComplimentary =
                  tx.subscriptionSource === 'complimentary_token' ||
                  tx.paymentMethod === 'complimentary' ||
                  tx.status === 'complimentary_activated';
                const badge = TX_STATUS_BADGE[tx.status] || TX_STATUS_BADGE.created;
                const StatusIcon = badge.Icon;
                const displayDate = formatDateSafe(tx.paidAt || tx.createdAt) || '—';

                return (
                  <tr
                    key={tx.id || `${tx.razorpaySubscriptionId || tx.discountTokenCode}-${tx.createdAt}`}
                    className="hover:bg-white/[0.02]"
                  >
                    <td className="py-3 pr-4 font-mono text-text-secondary whitespace-nowrap">
                      {displayDate}
                    </td>
                    <td className="py-3 px-3 text-text-primary font-medium whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span className="capitalize">{tx.planName || tx.internalPlan}</span>
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-white/[0.05] text-text-muted border border-white/[0.07]">
                          {isComplimentary ? 'Complimentary' : 'Razorpay'}
                        </span>
                      </div>
                      <div className="text-[11px] text-text-muted font-normal mt-0.5 capitalize">
                        {isComplimentary
                          ? tx.durationType === 'permanent'
                            ? 'Permanent Access'
                            : `${tx.durationDays} days duration`
                          : `${tx.billingCycle} billing`}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono font-semibold text-text-primary whitespace-nowrap">
                      {isComplimentary ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-emerald-400">₹0</span>
                          {tx.originalAmountInr > 0 && (
                            <span className="text-[11px] text-text-muted line-through font-normal">
                              {formatInr(tx.originalAmountInr)}
                            </span>
                          )}
                          <span className="text-[10px] text-emerald-300">
                            ({tx.discountPercentage || 100}% off)
                          </span>
                        </div>
                      ) : tx.discountPercentage > 0 ? (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="text-emerald-400">{formatInr(tx.amountInr)}</span>
                            {tx.originalAmountInr > 0 && (
                              <span className="text-[11px] text-text-muted line-through font-normal">
                                {formatInr(tx.originalAmountInr)}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-emerald-300 font-normal">
                            {tx.discountPercentage}% off 1st period
                          </div>
                        </div>
                      ) : (
                        formatInr(tx.amountInr)
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.classes}`}
                      >
                        <StatusIcon className="w-3 h-3" />
                        <span>{badge.label}</span>
                      </span>
                      {tx.failureReason && (
                        <div className="text-[11px] text-rose-400 mt-1 max-w-xs truncate">
                          {tx.failureReason}
                        </div>
                      )}
                    </td>
                    <td className="py-3 pl-3 font-mono text-[11px] text-text-muted whitespace-nowrap">
                      {isComplimentary ? (
                        <div>Token: {tx.discountTokenCode || '—'}</div>
                      ) : (
                        <>
                          <div>{tx.razorpayPaymentId || tx.razorpaySubscriptionId || '—'}</div>
                          {tx.discountTokenCode && (
                            <div className="text-[10px] text-emerald-300">
                              Token: {tx.discountTokenCode}
                            </div>
                          )}
                          {tx.razorpayInvoiceId && (
                            <div className="text-[10px] text-text-subtle">
                              Inv: {tx.razorpayInvoiceId}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export default BillingHistoryTable;
