import React from 'react';
import { Check, X, Table } from 'lucide-react';
import { formatInr, formatLimitNumber } from '../../utils/quotaErrors';

const PLAN_ORDER = ['free', 'starter', 'growth', 'agency'];

const COMPARISON_ROWS = [
  {
    key: 'monthlyPrice',
    label: 'Monthly price',
    render: (plan) => (
      <span className="font-mono font-semibold text-text-primary">
        {formatInr(plan.pricing?.monthly)}
      </span>
    )
  },
  {
    key: 'annualPrice',
    label: 'Annual price',
    render: (plan) => (
      <span className="font-mono font-semibold text-text-primary">
        {formatInr(plan.pricing?.annual)}
      </span>
    )
  },
  {
    key: 'websites',
    label: 'Websites',
    render: (plan) => formatLimitNumber(plan.limits?.websites)
  },
  {
    key: 'seoAnalyses',
    label: 'SEO analyses/month',
    render: (plan) => formatLimitNumber(plan.limits?.seoAnalyses)
  },
  {
    key: 'backlinkRows',
    label: 'Backlink rows/month',
    render: (plan) => formatLimitNumber(plan.limits?.backlinkRows)
  },
  {
    key: 'competitorAnalyses',
    label: 'Competitor analyses/month',
    render: (plan) => formatLimitNumber(plan.limits?.competitorAnalyses)
  },
  {
    key: 'campaigns',
    label: 'Campaigns',
    render: (plan) => formatLimitNumber(plan.limits?.campaigns)
  },
  {
    key: 'savedProspects',
    label: 'Saved prospects',
    render: (plan) => formatLimitNumber(plan.limits?.savedProspects)
  },
  {
    key: 'aiEmailGenerations',
    label: 'AI email generations/month',
    render: (plan) => formatLimitNumber(plan.limits?.aiEmailGenerations)
  },
  {
    key: 'bulkEmailRecipients',
    label: 'Bulk email recipients/month',
    render: (plan) => formatLimitNumber(plan.limits?.bulkEmailRecipients)
  },
  {
    key: 'historicalAnalyticsDays',
    label: 'Analytics history',
    render: (plan) => `${plan.features?.historicalAnalyticsDays ?? 0} days`
  },
  {
    key: 'exportCsv',
    label: 'CSV Export',
    render: (plan) => BooleanCell(Boolean(plan.features?.exportCsv))
  },
  {
    key: 'exportPdf',
    label: 'PDF Export',
    render: (plan) => BooleanCell(Boolean(plan.features?.exportPdf))
  },
  {
    key: 'advancedAnalytics',
    label: 'Advanced Analytics',
    render: (plan) => BooleanCell(Boolean(plan.features?.advancedAnalytics))
  }
];

function BooleanCell(enabled) {
  return enabled ? (
    <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
      <Check className="w-3.5 h-3.5" />
      Yes
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-text-muted">
      <X className="w-3.5 h-3.5 text-text-subtle" />
      No
    </span>
  );
}

export const PlanComparisonTable = ({ plans = [], currentPlanId = 'free' }) => {
  const orderedPlans = [...plans].sort(
    (a, b) => PLAN_ORDER.indexOf(a.id) - PLAN_ORDER.indexOf(b.id)
  );

  if (orderedPlans.length === 0) return null;

  return (
    <section
      aria-label="Detailed Plan Comparison"
      className="bg-[#15191E] border border-white/[0.07] rounded-2xl overflow-hidden shadow-card"
    >
      <div className="px-5 py-4 border-b border-white/[0.06] flex items-center gap-2">
        <Table className="w-4 h-4 text-emerald-400" />
        <div>
          <h3 className="text-base font-bold text-text-primary">Plan Comparison</h3>
          <p className="text-xs text-text-muted">
            Side-by-side breakdown of limits, retention windows, and export capabilities.
          </p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-[#101318] border-b border-white/[0.06]">
              <th className="py-3.5 px-5 font-semibold text-text-secondary min-w-[210px]">
                Feature
              </th>
              {orderedPlans.map((plan) => {
                const isCurrent = plan.id === currentPlanId;
                return (
                  <th
                    key={plan.id}
                    className={`py-3.5 px-4 text-right font-bold min-w-[125px] ${
                      isCurrent
                        ? 'text-emerald-400 bg-emerald-500/[0.06]'
                        : 'text-text-primary'
                    }`}
                  >
                    <div className="flex items-center justify-end gap-1.5">
                      <span>{plan.name}</span>
                      {isCurrent && (
                        <span className="text-[9px] uppercase font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                          Current
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {COMPARISON_ROWS.map((row) => (
              <tr
                key={row.key}
                className="hover:bg-white/[0.02] transition-colors"
              >
                <td className="py-3 px-5 font-medium text-text-secondary">
                  {row.label}
                </td>
                {orderedPlans.map((plan) => {
                  const isCurrent = plan.id === currentPlanId;
                  return (
                    <td
                      key={`${row.key}-${plan.id}`}
                      className={`py-3 px-4 text-right font-mono ${
                        isCurrent
                          ? 'bg-emerald-500/[0.04] text-text-primary font-semibold'
                          : 'text-text-secondary'
                      }`}
                    >
                      {row.render(plan)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};

export default PlanComparisonTable;
