import React, { useState, useEffect } from 'react';
import { X, AlertTriangle, Calendar, Loader2 } from 'lucide-react';
import { formatDateSafe } from '../../utils/quotaErrors';

export const CancelSubscriptionModal = ({
  isOpen,
  onClose,
  subscriptionSummary,
  onConfirmCancel,
  isCancelling = false,
  error = null
}) => {
  const alreadyScheduled = Boolean(subscriptionSummary?.subscription?.cancelAtPeriodEnd);
  const [cancelMode, setCancelMode] = useState(alreadyScheduled ? 'immediate' : 'period_end');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (isOpen) {
      setCancelMode(
        subscriptionSummary?.subscription?.cancelAtPeriodEnd ? 'immediate' : 'period_end'
      );
      setReason('');
    }
  }, [isOpen, subscriptionSummary?.subscription?.cancelAtPeriodEnd]);

  if (!isOpen) return null;

  const planName = subscriptionSummary?.plan?.name || 'Paid';
  const periodEndFormatted =
    formatDateSafe(subscriptionSummary?.subscription?.currentPeriodEnd) ||
    'the end of your current cycle';

  const handleSubmit = (e) => {
    e.preventDefault();
    if (onConfirmCancel) {
      onConfirmCancel({
        cancelAtPeriodEnd: cancelMode === 'period_end',
        reason
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cancel-subscription-title"
    >
      <div className="bg-[#15191E] border border-white/[0.1] rounded-2xl w-full max-w-lg shadow-elevated overflow-hidden">
        <div className="px-6 py-4 border-b border-white/[0.06] bg-[#101318] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <h3 id="cancel-subscription-title" className="text-sm font-bold text-text-primary">
                Cancel {planName} Subscription
              </h3>
              <p className="text-[11px] text-text-muted">
                All your websites, campaigns, prospects, and analytics remain preserved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isCancelling}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors disabled:opacity-50"
            aria-label="Close cancellation modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          <div className="space-y-2.5">
            {!alreadyScheduled && (
              <label
                className={`block p-3.5 rounded-xl border cursor-pointer transition-colors ${
                  cancelMode === 'period_end'
                    ? 'bg-emerald-500/[0.07] border-emerald-500/40'
                    : 'bg-[#101318] border-white/[0.06] hover:border-white/[0.12]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="radio"
                    name="cancelMode"
                    value="period_end"
                    checked={cancelMode === 'period_end'}
                    onChange={() => setCancelMode('period_end')}
                    className="mt-0.5 accent-emerald-500"
                  />
                  <div>
                    <div className="font-semibold text-text-primary flex items-center gap-1.5">
                      <span>Cancel at End of Billing Period</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                        Recommended
                      </span>
                    </div>
                    <p className="text-text-muted mt-1 flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                      <span>
                        Keep full {planName} access until{' '}
                        <strong className="text-text-primary font-mono">{periodEndFormatted}</strong>,
                        then fall back to the Free plan.
                      </span>
                    </p>
                  </div>
                </div>
              </label>
            )}

            <label
              className={`block p-3.5 rounded-xl border cursor-pointer transition-colors ${
                cancelMode === 'immediate'
                  ? 'bg-rose-500/[0.08] border-rose-500/40'
                  : 'bg-[#101318] border-white/[0.06] hover:border-white/[0.12]'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="cancelMode"
                  value="immediate"
                  checked={cancelMode === 'immediate'}
                  onChange={() => setCancelMode('immediate')}
                  className="mt-0.5 accent-rose-500"
                />
                <div>
                  <div className="font-semibold text-text-primary">Cancel Immediately</div>
                  <p className="text-text-muted mt-1">
                    End recurring billing immediately and revert to Free tier quotas right away.
                    Existing workspace data will not be deleted.
                  </p>
                </div>
              </div>
            </label>
          </div>

          <div>
            <label
              htmlFor="cancel-reason"
              className="block text-[11px] font-medium text-text-secondary mb-1.5"
            >
              Reason for cancelling (optional)
            </label>
            <textarea
              id="cancel-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              placeholder="Optional feedback helps us improve LINKORA..."
              className="w-full rounded-xl bg-[#101318] border border-white/[0.08] px-3 py-2 text-xs text-text-primary placeholder:text-text-subtle focus:outline-none focus:border-emerald-500/50"
            />
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300">
              {error.message || 'Unable to cancel subscription right now.'}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isCancelling}
              className="px-4 py-2 rounded-xl text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.05] transition-colors disabled:opacity-50"
            >
              Keep Subscription
            </button>
            <button
              type="submit"
              disabled={isCancelling}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-semibold text-xs transition-colors disabled:opacity-50"
            >
              {isCancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {cancelMode === 'period_end'
                  ? 'Schedule Period-End Cancellation'
                  : 'Confirm Immediate Cancellation'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CancelSubscriptionModal;
