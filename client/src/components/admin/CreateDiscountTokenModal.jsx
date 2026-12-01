import React, { useState, useEffect } from 'react';
import {
  X,
  Ticket,
  RefreshCw,
  Loader2,
  AlertCircle,
  Search,
  Check,
  Infinity as InfinityIcon
} from 'lucide-react';
import { discountTokenService } from '../../api/discountTokenService';

const PAID_PLANS = [
  { id: 'starter', label: 'Starter (₹499/mo)' },
  { id: 'growth', label: 'Growth (₹999/mo)' },
  { id: 'agency', label: 'Agency (₹2,499/mo)' }
];

const FIXED_PRESETS = [30, 90, 365];

function generateClientPreviewCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 12; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return `LNK-${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

export const CreateDiscountTokenModal = ({ isOpen, onClose, onCreated }) => {
  const [name, setName] = useState('');
  const [tokenMode, setTokenMode] = useState('auto'); // 'auto' | 'custom'
  const [tokenCode, setTokenCode] = useState('');
  const [discountPercentage, setDiscountPercentage] = useState(100);
  const [applicablePlans, setApplicablePlans] = useState(['growth']);
  const [audience, setAudience] = useState('all_users');
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [selectedUsers, setSelectedUsers] = useState([]);
  const [durationType, setDurationType] = useState('fixed');
  const [durationPreset, setDurationPreset] = useState('90');
  const [customDurationDays, setCustomDurationDays] = useState('45');
  const [redemptionMode, setRedemptionMode] = useState('one'); // 'one' | 'multiple' | 'unlimited'
  const [customMaxRedemptions, setCustomMaxRedemptions] = useState('10');
  const [expiresAt, setExpiresAt] = useState('');
  const [status, setStatus] = useState('active');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setName('');
      setTokenMode('auto');
      setTokenCode(generateClientPreviewCode());
      setDiscountPercentage(100);
      setApplicablePlans(['growth']);
      setAudience('all_users');
      setUserSearchQuery('');
      setSearchResults([]);
      setSelectedUsers([]);
      setDurationType('fixed');
      setDurationPreset('90');
      setCustomDurationDays('45');
      setRedemptionMode('one');
      setCustomMaxRedemptions('10');
      setExpiresAt('');
      setStatus('active');
      setError('');
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || audience !== 'specific_users') return;
    let active = true;
    const timer = setTimeout(async () => {
      setSearchingUsers(true);
      try {
        const users = await discountTokenService.searchTargetUsers(userSearchQuery);
        if (active) setSearchResults(users);
      } catch {
        if (active) setSearchResults([]);
      } finally {
        if (active) setSearchingUsers(false);
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isOpen, audience, userSearchQuery]);

  if (!isOpen) return null;

  const togglePlan = (planId) => {
    setApplicablePlans((prev) =>
      prev.includes(planId) ? prev.filter((p) => p !== planId) : [...prev, planId]
    );
  };

  const toggleSelectedUser = (u) => {
    setSelectedUsers((prev) =>
      prev.some((item) => item.id === u.id)
        ? prev.filter((item) => item.id !== u.id)
        : [...prev, u]
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    setError('');
    if (applicablePlans.length === 0) {
      setError('Select at least one applicable paid plan.');
      return;
    }

    if (audience === 'specific_users' && selectedUsers.length === 0) {
      setError('Select at least one user when audience is set to Specific Users.');
      return;
    }

    const durationDays =
      durationType === 'fixed'
        ? Number(durationPreset === 'custom' ? customDurationDays : durationPreset)
        : null;

    if (durationType === 'fixed' && (!Number.isInteger(durationDays) || durationDays < 1)) {
      setError('Enter a valid positive whole number of days.');
      return;
    }

    const maxRedemptions =
      redemptionMode === 'unlimited'
        ? null
        : redemptionMode === 'one'
          ? 1
          : Number(customMaxRedemptions);

    if (
      redemptionMode === 'multiple' &&
      (!Number.isInteger(maxRedemptions) || maxRedemptions < 1)
    ) {
      setError('Enter a valid maximum redemption count (>= 1).');
      return;
    }

    setSubmitting(true);
    try {
      const created = await discountTokenService.createToken({
        name,
        token: tokenCode.trim().toUpperCase() || undefined,
        discountPercentage: Number(discountPercentage),
        applicablePlans,
        audience,
        allowedUserIds:
          audience === 'specific_users' ? selectedUsers.map((u) => u.id) : [],
        durationType,
        durationDays,
        maxRedemptions,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        status
      });
      if (onCreated) await onCreated(created);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to create discount token.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-token-title"
    >
      <div className="bg-[#15191E] border border-white/[0.1] rounded-2xl w-full max-w-2xl shadow-elevated overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-4 border-b border-white/[0.06] bg-[#101318] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
              <Ticket className="w-4 h-4" />
            </div>
            <div>
              <h3 id="create-token-title" className="text-sm font-bold text-text-primary">
                Generate Discount Token
              </h3>
              <p className="text-[11px] text-text-muted">
                Configure plan eligibility, audience, access duration, and redemption limits.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors"
            aria-label="Close create token modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-5 text-xs">
          {/* Name + Token Code */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-medium text-text-secondary mb-1.5">
                Token Name / Label (optional)
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                placeholder="e.g. Internal QA Growth Pass"
                className="w-full px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] text-text-primary placeholder:text-text-subtle focus:outline-none focus:border-emerald-500/50"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] font-medium text-text-secondary">
                  Token Code
                </label>
                <div className="flex items-center gap-2 text-[10px]">
                  <button
                    type="button"
                    onClick={() => {
                      setTokenMode('auto');
                      setTokenCode(generateClientPreviewCode());
                    }}
                    className={`${
                      tokenMode === 'auto' ? 'text-emerald-400 font-semibold' : 'text-text-muted'
                    }`}
                  >
                    Auto
                  </button>
                  <span className="text-text-subtle">/</span>
                  <button
                    type="button"
                    onClick={() => setTokenMode('custom')}
                    className={`${
                      tokenMode === 'custom' ? 'text-emerald-400 font-semibold' : 'text-text-muted'
                    }`}
                  >
                    Custom
                  </button>
                </div>
              </div>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={tokenCode}
                  onChange={(e) => {
                    setTokenMode('custom');
                    setTokenCode(e.target.value.toUpperCase());
                  }}
                  placeholder="LNK-XXXX-XXXX-XXXX"
                  className="flex-1 px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] font-mono text-emerald-300 focus:outline-none focus:border-emerald-500/50"
                />
                <button
                  type="button"
                  onClick={() => {
                    setTokenMode('auto');
                    setTokenCode(generateClientPreviewCode());
                  }}
                  title="Regenerate secure code"
                  className="px-2.5 py-2 rounded-xl bg-[#101318] border border-white/[0.08] text-text-secondary hover:text-emerald-400 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Discount % & Initial Status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-medium text-text-secondary mb-1.5">
                Discount Percentage (1–100)
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={discountPercentage}
                onChange={(e) => setDiscountPercentage(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] font-mono text-text-primary focus:outline-none focus:border-emerald-500/50"
              />
              <p className="text-[10px] text-text-muted mt-1">
                {Number(discountPercentage) === 100
                  ? '100% tokens grant complimentary access without Razorpay payment.'
                  : '1%–99% tokens discount the first billing period via Razorpay Checkout; renewals charge standard pricing.'}
              </p>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-text-secondary mb-1.5">
                Initial Token Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] text-text-primary focus:outline-none focus:border-emerald-500/50"
              >
                <option value="active">Active (Ready to Redeem)</option>
                <option value="disabled">Disabled (Draft)</option>
              </select>
            </div>
          </div>

          {/* Applicable Plans */}
          <div>
            <div className="text-[11px] font-medium text-text-secondary mb-2">
              Applicable Paid Plans (Multi-select)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {PAID_PLANS.map((p) => {
                const checked = applicablePlans.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => togglePlan(p.id)}
                    className={`px-3 py-2.5 rounded-xl border text-left flex items-center justify-between transition-colors ${
                      checked
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 font-semibold'
                        : 'bg-[#101318] border-white/[0.07] text-text-secondary hover:border-white/[0.14]'
                    }`}
                  >
                    <span>{p.label}</span>
                    {checked && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Audience */}
          <div className="space-y-3">
            <div className="text-[11px] font-medium text-text-secondary">Target Audience</div>
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { id: 'all_users', label: 'All Users' },
                { id: 'specific_users', label: 'Specific Users Only' }
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAudience(opt.id)}
                  className={`px-3 py-2 rounded-xl border font-semibold transition-colors ${
                    audience === opt.id
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-[#101318] border-white/[0.07] text-text-secondary hover:border-white/[0.14]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {audience === 'specific_users' && (
              <div className="p-3.5 rounded-xl bg-[#101318] border border-white/[0.07] space-y-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={userSearchQuery}
                    onChange={(e) => setUserSearchQuery(e.target.value)}
                    placeholder="Search user by name or email..."
                    className="w-full pl-8 pr-3 py-2 rounded-lg bg-[#15191E] border border-white/[0.08] text-text-primary placeholder:text-text-subtle focus:outline-none focus:border-emerald-500/50"
                  />
                </div>

                {selectedUsers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedUsers.map((u) => (
                      <span
                        key={u.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px]"
                      >
                        <span>{u.email}</span>
                        <button
                          type="button"
                          onClick={() => toggleSelectedUser(u)}
                          className="hover:text-white"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="max-h-32 overflow-y-auto divide-y divide-white/[0.05]">
                  {searchingUsers ? (
                    <div className="py-2 text-center text-text-muted">Searching users...</div>
                  ) : searchResults.length === 0 ? (
                    <div className="py-2 text-center text-text-muted">No matching users found.</div>
                  ) : (
                    searchResults.map((u) => {
                      const picked = selectedUsers.some((s) => s.id === u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => toggleSelectedUser(u)}
                          className="w-full px-2 py-1.5 flex items-center justify-between text-left hover:bg-white/[0.03]"
                        >
                          <div>
                            <div className="text-text-primary font-medium">{u.name}</div>
                            <div className="text-[11px] font-mono text-text-muted">{u.email}</div>
                          </div>
                          {picked && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Duration */}
          <div className="space-y-3">
            <div className="text-[11px] font-medium text-text-secondary">
              Complimentary Access Duration
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDurationType('fixed')}
                className={`px-3 py-2 rounded-xl border font-semibold transition-colors ${
                  durationType === 'fixed'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-[#101318] border-white/[0.07] text-text-secondary hover:border-white/[0.14]'
                }`}
              >
                Fixed Duration
              </button>
              <button
                type="button"
                onClick={() => setDurationType('permanent')}
                className={`px-3 py-2 rounded-xl border font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  durationType === 'permanent'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-[#101318] border-white/[0.07] text-text-secondary hover:border-white/[0.14]'
                }`}
              >
                <InfinityIcon className="w-3.5 h-3.5" />
                <span>Permanent Access</span>
              </button>
            </div>

            {durationType === 'fixed' && (
              <div className="flex flex-wrap items-center gap-2">
                {FIXED_PRESETS.map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => setDurationPreset(String(days))}
                    className={`px-3 py-1.5 rounded-lg border font-mono transition-colors ${
                      durationPreset === String(days)
                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 font-bold'
                        : 'bg-[#101318] border-white/[0.07] text-text-secondary'
                    }`}
                  >
                    {days} days
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setDurationPreset('custom')}
                  className={`px-3 py-1.5 rounded-lg border transition-colors ${
                    durationPreset === 'custom'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 font-bold'
                      : 'bg-[#101318] border-white/[0.07] text-text-secondary'
                  }`}
                >
                  Custom
                </button>
                {durationPreset === 'custom' && (
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={customDurationDays}
                    onChange={(e) => setCustomDurationDays(e.target.value)}
                    placeholder="Days"
                    className="w-28 px-3 py-1.5 rounded-lg bg-[#101318] border border-white/[0.08] font-mono text-text-primary focus:outline-none focus:border-emerald-500/50"
                  />
                )}
              </div>
            )}
          </div>

          {/* Max Redemptions & Token Expiration */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-text-secondary">
                Maximum Redemptions
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'one', label: 'One (1)' },
                  { id: 'multiple', label: 'Multiple' },
                  { id: 'unlimited', label: 'Unlimited' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRedemptionMode(opt.id)}
                    className={`px-3 py-1.5 rounded-lg border transition-colors ${
                      redemptionMode === opt.id
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 font-semibold'
                        : 'bg-[#101318] border-white/[0.07] text-text-secondary'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {redemptionMode === 'multiple' && (
                <input
                  type="number"
                  min={1}
                  value={customMaxRedemptions}
                  onChange={(e) => setCustomMaxRedemptions(e.target.value)}
                  placeholder="Max redemptions"
                  className="w-full px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] font-mono text-text-primary focus:outline-none focus:border-emerald-500/50"
                />
              )}
            </div>

            <div>
              <label className="block text-[11px] font-medium text-text-secondary mb-1.5">
                Token Expiration Date (Optional)
              </label>
              <input
                type="datetime-local"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#101318] border border-white/[0.08] font-mono text-text-primary focus:outline-none focus:border-emerald-500/50"
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="pt-2 border-t border-white/[0.06] flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-xl text-text-secondary hover:text-text-primary hover:bg-white/[0.05] font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold transition-colors shadow-glow-brand disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{submitting ? 'Creating Token...' : 'Create Token'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateDiscountTokenModal;
