'use client';

import { Children, isValidElement, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';

interface TabProps {
  label: string;
  children: ReactNode;
}

export const Tab = ({ children }: TabProps) => children;

/** Tabs with the same labels switch together, so a choice counts for the whole page. */
const CHOSEN = 'veto402-docs:tab';

export function Tabs({ children }: { children: ReactNode }) {
  const tabs = Children.toArray(children).filter(isValidElement<TabProps>);
  const labels = tabs.map((tab) => tab.props.label);
  const [chosen, setChosen] = useState(labels[0]!);
  const id = useId();
  const known = labels.join('|');

  useEffect(() => {
    const listen = (event: Event) => {
      const label = (event as CustomEvent<string>).detail;
      if (known.split('|').includes(label)) setChosen(label);
    };
    addEventListener(CHOSEN, listen);
    return () => removeEventListener(CHOSEN, listen);
  }, [known]);

  const choose = (label: string) => dispatchEvent(new CustomEvent(CHOSEN, { detail: label }));

  const move = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const at = (labels.indexOf(chosen) + step + labels.length) % labels.length;
    choose(labels[at]!);
    (event.currentTarget.children[at] as HTMLElement).focus();
  };

  return (
    <div className="tabs">
      <div role="tablist" onKeyDown={move} className="flex gap-6 overflow-x-auto border-b border-line">
        {labels.map((label, i) => (
          <button
            key={label}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-controls={`${id}-panel-${i}`}
            aria-selected={label === chosen}
            tabIndex={label === chosen ? 0 : -1}
            onClick={() => choose(label)}
            className={`-mb-px whitespace-nowrap border-b-2 px-0.5 pb-2.5 pt-1 text-[15px] font-medium transition-colors ${
              label === chosen ? 'border-emerald text-white' : 'border-transparent text-muted hover:text-silver'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div
          key={labels[i]}
          role="tabpanel"
          id={`${id}-panel-${i}`}
          aria-labelledby={`${id}-tab-${i}`}
          hidden={labels[i] !== chosen}
          className="doc-part pt-5"
        >
          {tab}
        </div>
      ))}
    </div>
  );
}
