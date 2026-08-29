"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, ShieldAlert, Target } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ReviewData {
  winScore: number | null;
  gaps: string[];
  advice: string;
  challengeRisk: string;
}

interface ReviewPanelProps {
  review: ReviewData | null;
  warnings: string[];
}

function scoreTone(score: number): { ring: string; text: string; label: string } {
  if (score >= 75) {
    return { ring: "stroke-emerald-400", text: "text-emerald-400", label: "Strong position" };
  }
  if (score >= 50) {
    return { ring: "stroke-amber-400", text: "text-amber-400", label: "Needs work" };
  }
  return { ring: "stroke-red-400", text: "text-red-400", label: "Weak position" };
}

/**
 * The internal review of the draft — deliberately kept out of the document.
 *
 * The pipeline's red-team agent scores the bid honestly and lists what is
 * missing. That belongs to the bid team; a proposal sent to the client should not
 * carry the vendor's own win-probability estimate, which is what the previous
 * version printed into the body text as a hard-coded "99/100".
 */
export default function ReviewPanel({ review, warnings }: ReviewPanelProps) {
  const [open, setOpen] = useState(true);
  if (!review && !warnings.length) return null;

  const score = review?.winScore ?? null;
  const tone = score !== null ? scoreTone(score) : null;
  const circumference = 2 * Math.PI * 20;

  return (
    <section className="rounded-lg border border-[#27272a] bg-[#0d0d10]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="focus-ring flex w-full items-center justify-between gap-3 rounded-lg px-4 py-3 text-left"
      >
        <span className="flex items-center gap-2">
          <ShieldAlert size={14} className="text-zinc-400" />
          <span className="text-[12px] font-semibold text-white">Internal bid review</span>
          <span className="rounded bg-white/[0.06] px-1.5 py-px text-[10px] font-medium text-zinc-400">
            Not in the document
          </span>
        </span>
        <ChevronDown
          size={14}
          className={cn("shrink-0 text-zinc-500 transition-transform", open && "rotate-180")}
        />
      </button>

      {open && (
        <div className="space-y-4 border-t border-[#18181b] px-4 py-4">
          {score !== null && tone && (
            <div className="flex items-center gap-4">
              <div className="relative h-12 w-12 shrink-0">
                <svg viewBox="0 0 44 44" className="h-12 w-12 -rotate-90">
                  <circle
                    cx="22"
                    cy="22"
                    r="20"
                    fill="none"
                    strokeWidth="3"
                    className="stroke-[#27272a]"
                  />
                  <circle
                    cx="22"
                    cy="22"
                    r="20"
                    fill="none"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={circumference * (1 - score / 100)}
                    className={cn(tone.ring, "transition-all duration-700")}
                  />
                </svg>
                <span
                  className={cn(
                    "absolute inset-0 flex items-center justify-center font-mono text-[13px] font-semibold",
                    tone.text,
                  )}
                >
                  {score}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[12px] font-medium text-zinc-100">
                  Win probability · {tone.label}
                </p>
                <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
                  Scored by an adversarial reviewer against the evidence you supplied.
                </p>
              </div>
            </div>
          )}

          {review?.gaps?.length ? (
            <div>
              <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                <Target size={11} /> Gaps to close before submitting
              </p>
              <ul className="space-y-1.5">
                {review.gaps.map((gap, index) => (
                  <li key={index} className="flex gap-2 text-[12px] leading-5 text-zinc-300">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-zinc-600" />
                    {gap}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {review?.advice ? (
            <div className="rounded-md border border-[#27272a] bg-[#101014] p-3">
              <p className="mb-1 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                Reviewer note
              </p>
              <p className="text-[12px] leading-5 text-zinc-300">{review.advice}</p>
            </div>
          ) : null}

          {review?.challengeRisk ? (
            <div className="rounded-md border border-amber-500/20 bg-amber-500/[0.04] p-3">
              <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-amber-400 uppercase">
                <AlertTriangle size={11} /> Claims a buyer may challenge
              </p>
              <p className="text-[12px] leading-5 text-zinc-300">{review.challengeRisk}</p>
            </div>
          ) : null}

          {warnings.length > 0 && (
            <div>
              <p className="mb-2 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                Build notes
              </p>
              <ul className="space-y-1">
                {warnings.map((warning, index) => (
                  <li key={index} className="flex gap-2 text-[11px] leading-4 text-zinc-500">
                    <AlertTriangle size={11} className="mt-px shrink-0 text-amber-500/70" />
                    {warning}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
