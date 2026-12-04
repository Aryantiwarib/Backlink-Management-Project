import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Coins,
  CheckCircle2,
  Clock,
  XCircle,
  RefreshCw,
  ShoppingBag,
  ShieldCheck,
  Receipt,
  AlertTriangle
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { imageCreditService } from '../../api/imageCreditService';
import { openRazorpayOrderCheckout } from '../../utils/razorpayCheckout';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';

// Module-level package cache prevents redundant reloads and skeleton flicker across modal reopens
let cachedPackagesData = null;
let cachedGatewayStatus = null;

export function resetImageCreditPackagesCacheForTests() {
  cachedPackagesData = null;
  cachedGatewayStatus = null;
}

const formatInr = (amount) =>
  `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: Number.isInteger(Number(amount)) ? 0 : 2,
    maximumFractionDigits: 2
  })}`;

const getErrorMessage = (err, fallback) =>
  err?.response?.data?.message || err?.message || fallback;

const PURCHASE_STATUS_BADGE = {
  completed: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  captured: 'bg-amber-500/15 text-amber-300 border-amber-500/25',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/25',
  created: 'bg-white/[0.06] text-text-secondary border-white/10',
  failed: 'bg-rose-500/15 text-rose-400 border-rose-500/25'
};

export const BuyImageCreditsModal = ({
  isOpen,
  onClose,
  initialTab = 'buy',
  currentBalance = null,
  onBalanceUpdated
}) => {
  const { user } = useAuth();
  const { addToast } = useToast();

  // Keep latest callbacks in refs so inline parent handlers never trigger fetch loops
  const onBalanceUpdatedRef = useRef(onBalanceUpdated);
  const addToastRef = useRef(addToast);
  useEffect(() => {
    onBalanceUpdatedRef.current = onBalanceUpdated;
  }, [onBalanceUpdated]);
  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  const [tab, setTab] = useState(initialTab);
  const [packages, setPackages] = useState(() => cachedPackagesData || []);
  const [gatewayStatus, setGatewayStatus] = useState(() => cachedGatewayStatus);
  const [balance, setBalance] = useState(currentBalance);
  const [history, setHistory] = useState([]);

  const [packagesLoading, setPackagesLoading] = useState(false);
  const [packagesError, setPackagesError] = useState(null);
  const [refreshingMeta, setRefreshingMeta] = useState(false);

  const [selectedPackage, setSelectedPackage] = useState(null);
  const [processingPackageId, setProcessingPackageId] = useState(null);
  const [reconcilingId, setReconcilingId] = useState(null);
  const [statusMessage, setStatusMessage] = useState(null);

  const inFlightLoadRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setSelectedPackage(null);
      setStatusMessage(null);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (currentBalance) {
      setBalance(currentBalance);
    }
  }, [currentBalance]);

  const loadModalData = useCallback(async ({ forcePackagesRefresh = false } = {}) => {
    if (!isOpen) return;
    if (inFlightLoadRef.current) {
      return inFlightLoadRef.current;
    }

    const needPackagesFetch =
      forcePackagesRefresh || !Array.isArray(cachedPackagesData) || cachedPackagesData.length === 0;

    if (needPackagesFetch && (!Array.isArray(cachedPackagesData) || cachedPackagesData.length === 0)) {
      setPackagesLoading(true);
    } else {
      setRefreshingMeta(true);
    }
    setPackagesError(null);

    const task = (async () => {
      try {
        const packagesPromise = needPackagesFetch
          ? imageCreditService.getPackages()
          : Promise.resolve({
              packages: cachedPackagesData,
              paymentGateway: cachedGatewayStatus
            });

        const [pkgResult, balResult, histResult] = await Promise.allSettled([
          packagesPromise,
          imageCreditService.getBalance(),
          imageCreditService.getPurchaseHistory({ page: 1, limit: 20 })
        ]);

        if (pkgResult.status === 'fulfilled') {
          const list = Array.isArray(pkgResult.value?.packages) ? pkgResult.value.packages : [];
          cachedPackagesData = list;
          cachedGatewayStatus = pkgResult.value?.paymentGateway || null;
          setPackages(list);
          setGatewayStatus(cachedGatewayStatus);
          setPackagesError(null);
        } else {
          const msg = getErrorMessage(pkgResult.reason, 'Unable to load image credit packages.');
          setPackagesError(msg);
        }

        if (balResult.status === 'fulfilled' && balResult.value?.balance) {
          setBalance(balResult.value.balance);
          if (onBalanceUpdatedRef.current) {
            onBalanceUpdatedRef.current(balResult.value.balance);
          }
        }

        if (histResult.status === 'fulfilled') {
          setHistory(histResult.value?.purchases || []);
        }
      } finally {
        setPackagesLoading(false);
        setRefreshingMeta(false);
        inFlightLoadRef.current = null;
      }
    })();

    inFlightLoadRef.current = task;
    return task;
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      loadModalData();
    }
  }, [isOpen, loadModalData]);

  const handleConfirmPurchase = async (pkg) => {
    if (!pkg) return;
    setProcessingPackageId(pkg.packageId);
    setStatusMessage(`Creating secure Razorpay order for ${pkg.name} (${pkg.credits} credits)...`);

    try {
      const checkoutRes = await imageCreditService.createCheckoutOrder(pkg.packageId);
      const { order, purchase } = checkoutRes;

      setStatusMessage(
        `Complete one-time payment of ${formatInr(pkg.amountInr)} in Razorpay Checkout...`
      );

      const outcome = await openRazorpayOrderCheckout({
        keyId: order.keyId,
        orderId: order.orderId,
        amountPaise: order.amountPaise,
        currency: order.currency,
        packageName: pkg.name,
        credits: pkg.credits,
        prefill: {
          name: user?.name || '',
          email: user?.email || ''
        }
      });

      if (outcome?.status === 'dismissed') {
        setStatusMessage(
          'Checkout was closed before payment completed. No credits were charged or granted.'
        );
        await loadModalData();
        return;
      }

      if (outcome?.status === 'failed') {
        const failMsg = outcome?.error?.description || 'Payment failed inside Razorpay Checkout.';
        setStatusMessage(failMsg);
        addToastRef.current?.(failMsg, 'error');
        await loadModalData();
        return;
      }

      if (outcome?.status !== 'paid' || !outcome?.payload?.razorpay_payment_id) {
        setStatusMessage('Did not receive a valid payment confirmation payload from Razorpay.');
        return;
      }

      setStatusMessage('Verifying Razorpay payment signature and crediting your account...');
      const verifyRes = await imageCreditService.verifyPurchasePayment(outcome.payload);

      if (verifyRes?.balance) {
        setBalance(verifyRes.balance);
        if (onBalanceUpdatedRef.current) {
          onBalanceUpdatedRef.current(verifyRes.balance);
        }
      }

      if (verifyRes?.completed) {
        setSelectedPackage(null);
        setStatusMessage(null);
        addToastRef.current?.(
          `Added ${pkg.credits} purchased image credits to your account!`,
          'success'
        );
        await loadModalData();
      } else if (verifyRes?.pending) {
        setStatusMessage(
          `Payment authorized for order ${purchase.razorpayOrderId} and awaiting capture confirmation. Use Check Status in Purchase History if needed.`
        );
        await loadModalData();
      } else {
        setStatusMessage('Payment failed verification and no credits were added.');
        await loadModalData();
      }
    } catch (err) {
      const msg = getErrorMessage(err, 'Unable to complete credit purchase.');
      setStatusMessage(msg);
      addToastRef.current?.(msg, 'error');
    } finally {
      setProcessingPackageId(null);
    }
  };

  const handleReconcile = async (purchaseId) => {
    setReconcilingId(purchaseId);
    try {
      const res = await imageCreditService.reconcilePurchase(purchaseId);
      if (res?.balance) {
        setBalance(res.balance);
        if (onBalanceUpdatedRef.current) {
          onBalanceUpdatedRef.current(res.balance);
        }
      }
      if (res?.completed) {
        addToastRef.current?.('Verified payment and updated credit balance.', 'success');
      } else {
        addToastRef.current?.('Checked Razorpay status — payment is not captured yet.', 'info');
      }
      await loadModalData();
    } catch (err) {
      addToastRef.current?.(getErrorMessage(err, 'Unable to check payment status.'), 'error');
    } finally {
      setReconcilingId(null);
    }
  };

  const showInitialSkeletons = packagesLoading && packages.length === 0 && !packagesError;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !processingPackageId && onClose()}
      title="Image Credits & Top-Up Packages"
      subtitle="One-time add-on credit packs — never expire, never reset at billing renewal."
      size="lg"
    >
      <div className="space-y-5">
        {/* Live Separated Credit Balance Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="surface-elevated p-3.5 rounded-xl border border-white/10">
            <div className="text-[11px] text-text-muted">Monthly Included Remaining</div>
            <div className="text-xl font-bold text-emerald-400 mt-0.5">
              {balance ? balance.included?.remaining ?? 0 : '—'}
            </div>
            <div className="text-[11px] text-text-muted mt-0.5">
              Used first • Resets each billing cycle
            </div>
          </div>
          <div className="surface-elevated p-3.5 rounded-xl border border-white/10">
            <div className="text-[11px] text-text-muted">Purchased Credits Remaining</div>
            <div className="text-xl font-bold text-text-primary mt-0.5">
              {balance ? balance.purchased?.remaining ?? 0 : '—'}
            </div>
            <div className="text-[11px] text-text-muted mt-0.5">
              Never expire • Survive cancellation
            </div>
          </div>
          <div className="surface-elevated p-3.5 rounded-xl border border-emerald-500/20 bg-emerald-500/5">
            <div className="text-[11px] text-text-muted">Total Available Credits</div>
            <div className="text-xl font-bold text-text-primary mt-0.5">
              {balance ? balance.totalRemaining ?? 0 : '—'}
            </div>
            <div className="text-[11px] text-emerald-300/90 mt-0.5">
              1 credit = 1 AI image generated
            </div>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('buy')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                tab === 'buy'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'border-white/10 text-text-secondary hover:text-text-primary'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              Buy One-Time Packs
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                tab === 'history'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'border-white/10 text-text-secondary hover:text-text-primary'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              Purchase History ({history.length})
            </button>
          </div>
          {refreshingMeta && (
            <span className="inline-flex items-center gap-1 text-[11px] text-text-muted">
              <RefreshCw className="w-3 h-3 animate-spin" />
              Syncing balance...
            </span>
          )}
        </div>

        {statusMessage && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 flex items-start gap-2">
            <Clock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <span>{statusMessage}</span>
          </div>
        )}

        {/* TAB: BUY PACKAGES */}
        {tab === 'buy' && (
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] text-xs text-text-secondary flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <strong className="text-text-primary">One-time purchase only:</strong> Buying
                an add-on pack does not start a recurring subscription. Monthly included credits are
                always spent first, followed by purchased credits.
              </div>
            </div>

            {gatewayStatus && !gatewayStatus.checkoutConfigured && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>
                  Razorpay Checkout credentials are not configured on this server environment.
                </span>
              </div>
            )}

            {packagesError && packages.length === 0 ? (
              <div className="p-6 rounded-xl bg-rose-500/10 border border-rose-500/25 text-center space-y-3">
                <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto" />
                <p className="text-xs text-rose-200">{packagesError}</p>
                <button
                  type="button"
                  onClick={() => loadModalData({ forcePackagesRefresh: true })}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-black text-xs font-semibold"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry Loading Packages
                </button>
              </div>
            ) : showInitialSkeletons ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="packages-skeleton">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-32 rounded-xl bg-white/[0.04] border border-white/[0.06] animate-pulse" />
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {packages.map((pkg) => {
                  const isSelected = selectedPackage?.packageId === pkg.packageId;
                  return (
                    <div
                      key={pkg.packageId}
                      className={`p-4 rounded-xl border transition-colors flex flex-col justify-between gap-3 ${
                        isSelected
                          ? 'bg-emerald-500/10 border-emerald-500/50'
                          : 'bg-[#0B0D10]/70 border-white/10 hover:border-emerald-500/30'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-text-primary">{pkg.name}</div>
                          <div className="text-xs text-emerald-400 font-medium mt-0.5">
                            {pkg.credits} Image Credits
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-bold text-text-primary">
                            {formatInr(pkg.amountInr)}
                          </div>
                          <div className="text-[11px] text-text-muted">
                            {formatInr(pkg.costPerCreditInr)} / credit
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                        <span className="text-[11px] text-text-muted">One-time • INR</span>
                        <button
                          type="button"
                          disabled={
                            Boolean(processingPackageId) ||
                            (gatewayStatus && !gatewayStatus.checkoutConfigured)
                          }
                          onClick={() => setSelectedPackage(pkg)}
                          className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-black text-xs font-semibold transition-colors disabled:opacity-50"
                        >
                          Purchase
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Explicit Confirmation Box before opening Razorpay Checkout */}
            {selectedPackage && (
              <div className="surface-elevated p-4 rounded-xl border border-emerald-500/30 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-emerald-300 uppercase tracking-wider">
                      Confirm One-Time Purchase
                    </div>
                    <div className="text-sm font-medium text-text-primary mt-0.5">
                      {selectedPackage.name} Pack — {selectedPackage.credits} Image Credits for{' '}
                      {formatInr(selectedPackage.amountInr)}
                    </div>
                  </div>
                </div>
                <p className="text-xs text-text-secondary">
                  This creates a one-time Razorpay order for {formatInr(selectedPackage.amountInr)}{' '}
                  ({selectedPackage.currency}). Credits are added immediately after server-side
                  payment signature verification.
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={Boolean(processingPackageId)}
                    onClick={() => setSelectedPackage(null)}
                    className="px-3.5 py-1.5 rounded-lg border border-white/10 text-xs text-text-secondary hover:text-text-primary"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(processingPackageId)}
                    onClick={() => handleConfirmPurchase(selectedPackage)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-black text-xs font-semibold disabled:opacity-50"
                  >
                    <Coins className="w-3.5 h-3.5" />
                    {processingPackageId === selectedPackage.packageId
                      ? 'Opening Razorpay...'
                      : `Pay ${formatInr(selectedPackage.amountInr)} via Razorpay`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: PURCHASE HISTORY */}
        {tab === 'history' && (
          <div className="space-y-3">
            {history.length === 0 ? (
              <div className="p-8 text-center text-xs text-text-muted surface-elevated rounded-xl border border-white/[0.06]">
                No image-credit purchases recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto border border-white/[0.08] rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#111419]/60 border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-text-muted">
                      <th className="py-2.5 px-3">Package</th>
                      <th className="py-2.5 px-3 text-right">Credits</th>
                      <th className="py-2.5 px-3 text-right">Amount</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Payment Ref</th>
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {history.map((item) => (
                      <tr key={item._id} className="hover:bg-white/[0.02]">
                        <td className="py-2.5 px-3 font-medium text-text-primary">
                          {item.packageName}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-400">
                          +{item.credits}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-text-primary">
                          {formatInr(item.amountInr)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border capitalize ${
                              PURCHASE_STATUS_BADGE[item.status] || PURCHASE_STATUS_BADGE.created
                            }`}
                          >
                            {item.status === 'completed' && <CheckCircle2 className="w-3 h-3" />}
                            {item.status === 'failed' && <XCircle className="w-3 h-3" />}
                            {(item.status === 'pending' || item.status === 'captured') && (
                              <Clock className="w-3 h-3" />
                            )}
                            {item.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-text-muted">
                          {item.razorpayPaymentRefMasked || item.razorpayOrderId}
                        </td>
                        <td className="py-2.5 px-3 text-text-muted">
                          {new Date(item.paidAt || item.createdAt).toLocaleDateString()}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {['created', 'pending', 'captured'].includes(item.status) ? (
                            <button
                              type="button"
                              disabled={reconcilingId === item._id}
                              onClick={() => handleReconcile(item._id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-white/10 text-emerald-300 hover:bg-white/[0.04] disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${
                                  reconcilingId === item._id ? 'animate-spin' : ''
                                }`}
                              />
                              Check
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
        )}
      </div>
    </Modal>
  );
};
