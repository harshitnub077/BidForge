"use client";

import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Check, Loader2, Minus } from "lucide-react";
import { cn } from "@/lib/utils";
import type { StageState } from "@/lib/stream";

export interface StageRow {
  id: string;
  label: string;
  state: StageState;
  detail?: string;
}

interface AgentTimelineProps {
  stages: StageRow[];
  elapsed: number;
  running: boolean;
}

const DOT: Record<StageState, string> = {
  pending: "border-[#27272a] bg-[#101014] text-zinc-600",
  running: "border-zinc-400 bg-zinc-100 text-zinc-900",
  done: "border-emerald-500/30 bg-emerald-500/12 text-emerald-400",
  skipped: "border-[#27272a] bg-[#101014] text-zinc-600",
  error: "border-amber-500/30 bg-amber-500/12 text-amber-400",
};

/**
 * Live view of the pipeline while it runs.
 *
 * Generation takes upwards of a minute across several model calls. Without this
 * the UI is a spinner and a stopwatch, which reads as a hang.
 */
export default function AgentTimeline({ stages, elapsed, running }: AgentTimelineProps) {
  if (!stages.length) return null;

  const finished = stages.filter((stage) => stage.state === "done" || stage.state === "skipped").length;
  const progress = Math.round((finished / stages.length) * 100);

  return (
    <div className="rounded-lg border border-[#27272a] bg-[#0d0d10]">
      <div className="flex items-center justify-between border-b border-[#27272a] px-4 py-2.5">
        <div className="flex items-center gap-2">
          {running ? (
            <Loader2 size={13} className="animate-spin text-zinc-300" />
          ) : (
            <Check size={13} className="text-emerald-400" />
          )}
          <span className="text-[12px] font-medium text-zinc-100">
            {running ? "Drafting in progress" : "Draft complete"}
          </span>
        </div>
        <span className="font-mono text-[11px] text-zinc-500">
          {progress}% · {elapsed}s
        </span>
      </div>

      <div className="h-px w-full overflow-hidden bg-[#18181b]">
        <motion.div
          className="h-full bg-zinc-300"
          initial={false}
          animate={{ width: `${progress}%` }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        />
      </div>

      <ol className="divide-y divide-[#18181b]">
        {stages.map((stage) => (
          <li key={stage.id} className="flex items-start gap-3 px-4 py-2.5">
            <span
              className={cn(
                "mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                DOT[stage.state],
              )}
              aria-hidden
            >
              {stage.state === "done" ? (
                <Check size={11} strokeWidth={3} />
              ) : stage.state === "running" ? (
                <Loader2 size={11} className="animate-spin" />
              ) : stage.state === "error" ? (
                <AlertTriangle size={11} />
              ) : stage.state === "skipped" ? (
                <Minus size={11} />
              ) : (
                <span className="h-1 w-1 rounded-full bg-current" />
              )}
            </span>

            <div className="min-w-0 flex-1">
              <p
                className={cn(
                  "text-[12px] leading-5 transition-colors",
                  stage.state === "pending" ? "text-zinc-500" : "text-zinc-200",
                  stage.state === "running" && "font-medium text-white",
                )}
              >
                {stage.label}
              </p>
              <AnimatePresence initial={false}>
                {stage.detail && (
                  <motion.p
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    className={cn(
                      "overflow-hidden text-[11px] leading-4",
                      stage.state === "error" ? "text-amber-400/90" : "text-zinc-500",
                    )}
                  >
                    {stage.detail}
                  </motion.p>
                )}
              </AnimatePresence>
            </div>

            <span className="sr-only">{stage.state}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
