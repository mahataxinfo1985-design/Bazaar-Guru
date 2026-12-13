import React from 'react';
import { motion } from 'motion/react';

export interface LucidTabItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
}

interface LucidTabBarProps {
  tabs: LucidTabItem[];
  activeTab: string;
  onChange: (id: string) => void;
  layoutId: string;
  className?: string;
}

/**
 * Shared horizontal navigation bar with lucid sliding highlight transitions
 * aligned with the Bazaar-Guru light theme palette.
 */
export default function LucidTabBar({
  tabs,
  activeTab,
  onChange,
  layoutId,
  className = '',
}: LucidTabBarProps) {
  return (
    <div
      className={`border-b border-[#E8DFCF] bg-white rounded-xl shadow-2xs p-1.5 overflow-x-auto no-scrollbar no-print ${className}`}
    >
      <nav className="relative flex items-center gap-1 min-w-max" aria-label="Section Navigation">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChange(tab.id)}
              className={`relative z-10 flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors duration-150 cursor-pointer select-none ${
                isActive
                  ? 'text-[#14689F]'
                  : 'text-[#3E5368] hover:text-[#12263A] hover:bg-[#FFFBF3]/70'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId={layoutId}
                  transition={{
                    type: 'spring',
                    stiffness: 420,
                    damping: 32,
                    mass: 0.75,
                  }}
                  className="absolute inset-0 -z-10 rounded-lg bg-[#EAF5FD] border border-[#3BA0E6]/35 shadow-2xs"
                />
              )}
              {tab.icon && (
                <span className={`transition-transform duration-150 ${isActive ? 'text-[#1F86CC] scale-105' : ''}`}>
                  {tab.icon}
                </span>
              )}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
