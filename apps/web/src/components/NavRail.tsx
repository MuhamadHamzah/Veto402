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
    label: 'Overview & Vault',
    subtitle: 'Flow 1 · Genesis',
    icon: Shield,
  },
  {
    id: 'x402',
    testId: TEST_IDS.NAV_X402,
    label: 'x402 / MPP Guard',
    subtitle: 'Flows 2 & 3',
    icon: Activity,
  },
  {
    id: 'escalations',
    testId: TEST_IDS.NAV_ESCALATIONS,
    label: 'Passkey Queue',
    subtitle: 'Flow 4 · Tier 1',
    icon: KeyRound,
  },
  {
    id: 'subbudgets',
    testId: TEST_IDS.NAV_SUBBUDGETS,
    label: 'W... Sub-Budgets',
    subtitle: 'Flow 7 · CAP-84',
    icon: Layers,
  },
  {
    id: 'fleet',
    testId: TEST_IDS.NAV_FLEET,
    label: 'CAP-85 Fleet',
    subtitle: 'Flow 6 · ExternalRef',
    icon: GitBranch,
  },
  {
    id: 'audit',
    testId: TEST_IDS.NAV_AUDIT,
    label: 'Audit & Proofs',
    subtitle: 'Telemetry Log',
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
              className={`flex shrink-0 items-center justify-between gap-2.5 rounded-[12px] border px-3 py-2.5 text-left transition-colors ${
                active
                  ? 'border-[rgba(255,255,255,0.2)] bg-[#1c1c1e] text-white'
                  : 'border-[rgba(255,255,255,0.06)] bg-[#0b0b0c] text-[rgba(235,235,245,0.62)] hover:border-[rgba(255,255,255,0.14)] hover:text-white'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-[#a78bfa]' : 'text-[rgba(235,235,245,0.34)]'
                  }`}
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">{item.label}</div>
                  <div className="hidden lg:block truncate font-mono text-[10px] text-[#71717A]">
                    {item.subtitle}
                  </div>
                </div>
              </div>
              {badge ? (
                <span className="rounded bg-[#27272A] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#A1A1AA]">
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
