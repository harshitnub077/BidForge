"use client";

import { List } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OutlineEntry } from "@/lib/markdown";

interface OutlineRailProps {
  entries: OutlineEntry[];
  activeIndex: number;
  onSelect: (index: number) => void;
}

/**
 * Section navigation for the canvas.
 *
 * A finished proposal runs to a dozen sections and several thousand words, so
 * scrolling was the only way to find anything.
 */
export default function OutlineRail({ entries, activeIndex, onSelect }: OutlineRailProps) {
  if (entries.length < 2) return null;

  return (
    <nav aria-label="Document sections" className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 px-3 pb-2 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
        <List size={11} />
        Contents
      </div>
      <ol className="min-h-0 flex-1 space-y-px overflow-y-auto pr-1">
        {entries.map((entry, index) => (
          <li key={`${entry.id}-${index}`}>
            <button
              type="button"
              onClick={() => onSelect(index)}
              aria-current={index === activeIndex ? "true" : undefined}
              className={cn(
                "focus-ring block w-full truncate rounded-md border-l-2 py-1.5 pr-2 text-left text-[11px] leading-4 transition-colors",
                entry.level >= 3 ? "pl-5" : entry.level === 2 ? "pl-3" : "pl-3 font-medium",
                index === activeIndex
                  ? "border-zinc-200 bg-white/[0.05] text-white"
                  : "border-transparent text-zinc-500 hover:border-zinc-700 hover:bg-white/[0.02] hover:text-zinc-300",
              )}
              title={entry.text}
            >
              {entry.text}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
