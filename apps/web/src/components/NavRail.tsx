'use client';

import {
  Activity,
  GitBranch,
  KeyRound,
  Layers,
  ScrollText,
  Shield,
} from 'lucide-react';
import { TEST_IDS } from '@/lib/test-ids';
import type { ControlPlaneTab } from '@/lib/types';

interface NavRailProps {
  activeTab: ControlPlaneTab;
  onSelectTab: (tab: ControlPlaneTab) => void;
  escalationCount: number;
  subBudgetCount: number;
  auditCount: number;
}

const NAV_ITEMS: Array<{
  id: ControlPlaneTab;
  testId: string;
  label: string;
  subtitle: string;
  icon: typeof Shield;
}> = [
  {
    id: 'overview',
    testId: TEST_IDS.NAV_OVERVIEW,
    label: 'Vault',
    subtitle: 'Address and limits',
    icon: Shield,
  },
  {
    id: 'x402',
    testId: TEST_IDS.NAV_X402,
    label: 'Payments',
    subtitle: 'Pay, or try an attack',
    icon: Activity,
  },
  {
    id: 'escalations',
    testId: TEST_IDS.NAV_ESCALATIONS,
    label: 'Approvals',
    subtitle: 'Larger payments',
    icon: KeyRound,
  },
  {
    id: 'subbudgets',
    testId: TEST_IDS.NAV_SUBBUDGETS,
    label: 'Sub-budgets',
    subtitle: 'One budget per agent',
    icon: Layers,
  },
  {
    id: 'fleet',
    testId: TEST_IDS.NAV_FLEET,
    label: 'Fleet',
    subtitle: 'Update many vaults',
    icon: GitBranch,
  },
  {
    id: 'audit',
    testId: TEST_IDS.NAV_AUDIT,
    label: 'Activity',
    subtitle: 'Every event and proof',
    icon: ScrollText,
  },
];

export function NavRail({
  activeTab,
  onSelectTab,
  escalationCount,
  subBudgetCount,
  auditCount,
}: NavRailProps) {
  return (
    <nav
      data-testid={TEST_IDS.NAV_RAIL}
      aria-label="Control Plane Navigation"
      className="w-full shrink-0 lg:w-[220px]"
    >
      <div className="flex gap-1.5 overflow-x-auto pb-2 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          let badge: string | undefined;
          if (item.id === 'escalations' && escalationCount > 0) {
            badge = String(escalationCount);
          } else if (item.id === 'subbudgets' && subBudgetCount > 0) {
            badge = String(subBudgetCount);
          } else if (item.id === 'audit' && auditCount > 0) {
            badge = String(auditCount);
          }

          return (
            <button
              key={item.id}
              type="button"
              data-testid={item.testId}
              aria-label={item.label}
              onClick={() => onSelectTab(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`flex shrink-0 items-center justify-between gap-2.5 rounded-[5px] border px-3 py-2.5 text-left transition-colors ${
                active
                  ? 'border-line bg-white/[0.07] text-white shadow-[inset_2px_0_0_#30d158]'
                  : 'border-transparent text-muted hover:bg-white/[0.04] hover:text-white'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-emerald' : 'text-[rgba(235,235,245,0.34)]'
                  }`}
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">{item.label}</div>
                  <div className="hidden lg:block truncate text-[11px] text-muted">
                    {item.subtitle}
                  </div>
                </div>
              </div>
              {badge ? (
                <span className="rounded bg-[#27272A] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted">
                  {badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
