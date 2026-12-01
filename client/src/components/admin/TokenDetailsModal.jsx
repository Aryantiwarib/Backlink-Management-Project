import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Ticket,
  Copy,
  Ban,
  Loader2,
  AlertCircle,
  Users,
  History
} from 'lucide-react';
import { discountTokenService } from '../../api/discountTokenService';
import { formatDateSafe } from '../../utils/quotaErrors';

const REDEMPTION_STATUS_CLASSES = {
  active: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  expired: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  revoked: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
};

export const TokenDetailsModal = ({
  tokenId,
  isOpen,
  onClose,
  onCopyCode,
  onRevoked
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [details, setDetails] = useState(null);
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revoking, setRevoking] = useState(false);

  const loadDetails = useCallback(async () => {
    if (!tokenId) return;
    setLoading(true);
    setError('');
    try {
      const res = await discountTokenService.getTokenDetails(tokenId);
      setDetails(res);
    } catch (err) {
      setError(err.message || 'Unable to load token details.');
    } finally {
      setLoading(false);
    }
  }, [tokenId]);

  useEffect(() => {
    if (isOpen && tokenId) {
      setRevokeTarget(null);
      setRevokeReason('');
      loadDetails();
    }
  }, [isOpen, tokenId, loadDetails]);

  if (!isOpen || !tokenId) return null;

  const handleConfirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    setError('');
    try {
      await discountTokenService.revokeComplimentaryAccess(tokenId, {
        redemptionId: revokeTarget._id,
        reason: revokeReason
      });
      setRevokeTarget(null);
      setRevokeReason('');
      await loadDetails();
      if (onRevoked) await onRevoked();
    } catch (err) {
      setError(err.message || 'Failed to revoke complimentary access.');
    } finally {
      setRevoking(false);
    }
  };

  const token = details?.token;
  const redemptions = details?.redemptions || [];
  const auditLogs = details?.auditLogs || [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="token-details-title"
    >
      <div className="bg-[#15191E] border border-white/[0.1] rounded-2xl w-full max-w-3xl shadow-elevated overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-6 py-4 border-b border-white/[0.06] bg-[#101318] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
              <Ticket className="w-4 h-4" />
            </div>
            <div>
              <h3 id="token-details-title" className="text-sm font-bold text-text-primary">
                Token Details & Redemption History
              </h3>
              {token && (
                <div className="flex items-center gap-2 mt-0.5">
                  <code className="font-mono text-xs text-emerald-300">{token.token}</code>
                  {onCopyCode && (
                    <button
                      type="button"
                      onClick={() => onCopyCode(token.token)}
                      className="text-text-muted hover:text-emerald-400"
                      title="Copy token"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors"
            aria-label="Close token details"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {loading ? (
            <div className="py-10 flex flex-col items-center gap-2 text-text-muted">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
              <span>Loading token telemetry...</span>
            </div>
          ) : error && !token ? (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400" />
              <span>{error}</span>
            </div>
          ) : (
            <>
              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400" />
                  <span>{error}</span>
                </div>
              )}

              {/* Metadata summary */}
              {token && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-xl bg-[#101318] border border-white/[0.06]">
                    <div className="text-[10px] uppercase text-text-muted">Plans</div>
                    <div className="mt-1 font-semibold text-text-primary capitalize">
                      {(token.applicablePlans || []).join(', ')}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#101318] border border-white/[0.06]">
                    <div className="text-[10px] uppercase text-text-muted">Redemptions</div>
                    <div className="mt-1 font-mono font-bold text-emerald-400">
                      {token.redeemedCount} / {token.maxRedemptions ?? 'Unlimited'}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#101318] border border-white/[0.06]">
                    <div className="text-[10px] uppercase text-text-muted">Duration</div>
                    <div className="mt-1 font-mono text-text-primary">
                      {token.durationType === 'permanent'
                        ? 'Permanent'
                        : `${token.durationDays} days`}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#101318] border border-white/[0.06]">
                    <div className="text-[10px] uppercase text-text-muted">Audience</div>
                    <div className="mt-1 font-semibold text-text-primary">
                      {token.audience === 'specific_users'
                        ? `${token.allowedUserIds?.length || 0} Specific User(s)`
                        : 'All Users'}
                    </div>
                  </div>
                </div>
              )}

              {/* Active Revocation Prompt */}
              {revokeTarget && (
                <div className="p-4 rounded-xl bg-rose-500/[0.08] border border-rose-500/30 space-y-3">
                  <div className="font-semibold text-rose-200">
                    Revoke complimentary access for{' '}
                    <span className="font-mono">
                      {revokeTarget.userId?.email || revokeTarget.userId}
                    </span>
                    ?
                  </div>
                  <input
                    type="text"
                    value={revokeReason}
                    onChange={(e) => setRevokeReason(e.target.value)}
                    placeholder="Reason for revocation (recorded in audit log)"
                    className="w-full px-3 py-2 rounded-lg bg-[#101318] border border-white/[0.1] text-text-primary focus:outline-none focus:border-rose-500/50"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setRevokeTarget(null)}
                      disabled={revoking}
                      className="px-3 py-1.5 rounded-lg text-text-secondary hover:bg-white/[0.05]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmRevoke}
                      disabled={revoking}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold disabled:opacity-50"
                    >
                      {revoking && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>Confirm Revocation</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Redeemed Users */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 font-semibold text-text-secondary">
                  <Users className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Redeemed Users ({redemptions.length})</span>
                </div>
                {redemptions.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#101318] border border-white/[0.05] text-text-muted text-center">
                    This token has not been redeemed yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto bg-[#101318] border border-white/[0.06] rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-white/[0.06] text-[10px] uppercase text-text-muted">
                          <th className="py-2 px-3">User</th>
                          <th className="py-2 px-3">Plan</th>
                          <th className="py-2 px-3">Window</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05]">
                        {redemptions.map((r) => (
                          <tr key={r._id}>
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-text-primary">
                                {r.userId?.name || 'User'}
                              </div>
                              <div className="text-[11px] font-mono text-text-muted">
                                {r.userId?.email || String(r.userId)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 capitalize text-text-primary">{r.plan}</td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-text-secondary">
                              <div>{formatDateSafe(r.accessStartsAt)}</div>
                              <div className="text-text-muted">
                                {r.durationType === 'permanent'
                                  ? 'Permanent'
                                  : `Ends ${formatDateSafe(r.accessEndsAt)}`}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border capitalize ${
                                  REDEMPTION_STATUS_CLASSES[r.status] ||
                                  REDEMPTION_STATUS_CLASSES.expired
                                }`}
                              >
                                {r.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {r.status === 'active' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRevokeTarget(r);
                                    setRevokeReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-rose-300 font-medium"
                                >
                                  <Ban className="w-3 h-3" />
                                  <span>Revoke Access</span>
                                </button>
                              ) : (
                                <span className="text-[11px] text-text-muted">
                                  {r.revocationReason || 'Ended'}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Audit Logs */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 font-semibold text-text-secondary">
                  <History className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Audit Log</span>
                </div>
                <div className="bg-[#101318] border border-white/[0.06] rounded-xl divide-y divide-white/[0.05] max-h-40 overflow-y-auto">
                  {auditLogs.length === 0 ? (
                    <div className="p-3 text-center text-text-muted">No audit entries.</div>
                  ) : (
                    auditLogs.map((log) => (
                      <div key={log._id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-mono text-emerald-300">{log.action}</span>
                          {log.targetUserId?.email && (
                            <span className="text-text-muted ml-2">
                              ({log.targetUserId.email})
                            </span>
                          )}
                          {log.reason && (
                            <span className="text-rose-300 ml-2">— {log.reason}</span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-text-muted whitespace-nowrap">
                          {formatDateSafe(log.createdAt)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default TokenDetailsModal;
