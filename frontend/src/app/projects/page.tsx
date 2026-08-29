"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  Ban,
  Calendar,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trophy,
  X,
} from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { ApiError, apiJson } from "@/lib/api";
import { markdownToHtml } from "@/lib/markdown";

/** The list projection from `GET /dashboard/projects` — no document body. */
interface ProjectSummary {
  id: string;
  rfp_source: string | null;
  status: string;
  generated_at: string | null;
  client_name: string | null;
  industry: string | null;
  rfp_title: string | null;
  deal_size: string | null;
}

/** `GET /dashboard/projects/{id}` — the full row, `content_json` included. */
interface ProjectDetail extends ProjectSummary {
  content_json: {
    markdown?: string;
    client_name?: string;
    rfp_title?: string;
    warnings?: string[];
  } | null;
}

type StatusKey = "draft" | "review" | "submitted" | "won" | "lost";

const STATUS_META: Record<
  StatusKey,
  { label: string; className: string; icon: React.ReactNode }
> = {
  draft: {
    label: "Draft",
    className: "border-zinc-600/30 bg-zinc-500/10 text-zinc-300",
    icon: <PenLine size={11} />,
  },
  review: {
    label: "In review",
    className: "border-amber-500/25 bg-amber-500/10 text-amber-300",
    icon: <Eye size={11} />,
  },
  submitted: {
    label: "Submitted",
    className: "border-sky-500/25 bg-sky-500/10 text-sky-300",
    icon: <Send size={11} />,
  },
  won: {
    label: "Won",
    className: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
    icon: <Trophy size={11} />,
  },
  lost: {
    label: "Lost",
    className: "border-rose-500/25 bg-rose-500/10 text-rose-300",
    icon: <Ban size={11} />,
  },
};

/** `sent` is a legacy value the old CHECK allowed; show it as Submitted. */
function statusKey(raw: string | null | undefined): StatusKey {
  const value = (raw || "draft").toLowerCase();
  if (value === "sent") return "submitted";
  return (value in STATUS_META ? value : "draft") as StatusKey;
}

const FILTERS: Array<{ key: "all" | StatusKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Draft" },
  { key: "review", label: "In review" },
  { key: "submitted", label: "Submitted" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
];

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function ProjectsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | StatusKey>("all");
  const [pendingId, setPendingId] = useState<string | null>(null);

  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
  }, []);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<ProjectSummary[]>("/dashboard/projects", {
        token: session.access_token,
      });
      setProjects(Array.isArray(data) ? data : []);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : "Could not reach the API. Is the backend running on port 8000?",
      );
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let active = true;
    apiJson<ProjectSummary[]>("/dashboard/projects", {
      token: session.access_token,
    })
      .then((data) => {
        if (active) setProjects(Array.isArray(data) ? data : []);
      })
      .catch((caught) => {
        if (!active) return;
        setError(
          caught instanceof ApiError
            ? caught.message
            : "Could not reach the API. Is the backend running on port 8000?",
        );
        setProjects([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session]);

  /**
   * Move a proposal through the pipeline.
   *
   * Optimistic, but it rolls back. The previous version fired `toast.success`
   * *before* the request and never reverted, so a rejected status change — and
   * every change to Submitted was rejected by the CHECK constraint — looked like
   * it had worked until the page was reloaded.
   *
   * Only the one row is reverted, not a snapshot of the whole list: two quick
   * changes in a row would otherwise let the second failure undo the first
   * success.
   */
  const updateStatus = useCallback(
    async (id: string, next: StatusKey, previous: StatusKey) => {
      if (!session) return;
      setPendingId(id);
      setProjects((current) =>
        current.map((project) => (project.id === id ? { ...project, status: next } : project)),
      );

      try {
        await apiJson(`/dashboard/projects/${id}/status`, {
          method: "PATCH",
          token: session.access_token,
          body: { status: next },
        });
        toast.success(`Marked as ${STATUS_META[next].label.toLowerCase()}`);
      } catch (caught) {
        setProjects((current) =>
          current.map((project) =>
            project.id === id ? { ...project, status: previous } : project,
          ),
        );
        toast.error(
          caught instanceof ApiError ? caught.message : "Could not save that status change.",
        );
      } finally {
        setPendingId(null);
      }
    },
    [session],
  );

  const openDetail = useCallback(
    async (id: string) => {
      if (!session) return;
      setOpenId(id);
      setDetail(null);
      setDetailError(null);
      try {
        setDetail(
          await apiJson<ProjectDetail>(`/dashboard/projects/${id}`, {
            token: session.access_token,
          }),
        );
      } catch (caught) {
        setDetailError(
          caught instanceof ApiError ? caught.message : "Could not load that proposal.",
        );
      }
    },
    [session],
  );

  // Escape closes the viewer, which is the shortcut anyone expects from a modal.
  useEffect(() => {
    if (!openId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return projects.filter((project) => {
      if (filter !== "all" && statusKey(project.status) !== filter) return false;
      if (!needle) return true;
      return [project.client_name, project.rfp_title, project.rfp_source, project.industry]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(needle));
    });
  }, [projects, query, filter]);

  const counts = useMemo(() => {
    const tally: Record<string, number> = { all: projects.length };
    for (const project of projects) {
      const key = statusKey(project.status);
      tally[key] = (tally[key] ?? 0) + 1;
    }
    return tally;
  }, [projects]);

  const documentHtml = useMemo(() => {
    const markdown = detail?.content_json?.markdown;
    return markdown ? markdownToHtml(markdown) : "";
  }, [detail]);

  return (
    <div className="relative z-10 w-full">
      <header className="mb-6 flex flex-col justify-between gap-3 border-b border-[#27272a] pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">Proposal repository</h1>
          <p className="mt-0.5 text-xs text-zinc-400">
            Everything you have generated, with the outcome you recorded against it.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || !session}
            className="focus-ring inline-flex items-center gap-1.5 rounded-md border border-[#27272a] bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-[#222226] disabled:opacity-40"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
          <Link
            href="/"
            className="focus-ring inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-zinc-950 transition-colors hover:bg-zinc-200"
          >
            <Plus size={13} className="stroke-[2.5]" />
            <span>New proposal</span>
          </Link>
        </div>
      </header>

      {error && (
        <div className="mb-6 flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-4">
          <AlertTriangle size={15} className="mt-px shrink-0 text-amber-400" />
          <div>
            <p className="text-xs font-semibold text-amber-300">Repository unavailable</p>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">{error}</p>
          </div>
        </div>
      )}

      <div className="surface-card mb-5 flex flex-col gap-3 p-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:w-72">
          <Search size={13} className="absolute top-1/2 left-3 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search client, RFP or industry…"
            aria-label="Search proposals"
            className="focus-ring w-full rounded border border-[#27272a] bg-[#09090b] py-1.5 pr-3 pl-8 text-xs text-white placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by status">
          {FILTERS.map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => setFilter(option.key)}
              aria-pressed={filter === option.key}
              className={`focus-ring rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                filter === option.key
                  ? "bg-white text-zinc-950"
                  : "border border-[#27272a] text-zinc-400 hover:bg-[#18181b] hover:text-zinc-200"
              }`}
            >
              {option.label}
              <span className="ml-1.5 font-mono opacity-60">{counts[option.key] ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="space-y-2.5">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="surface-card rounded-lg p-4">
              <div className="shimmer-line mb-2.5 h-3.5 w-1/3 rounded" />
              <div className="shimmer-line h-3 w-1/4 rounded" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="surface-card flex flex-col items-center rounded-lg border-dashed border-[#27272a] p-12 text-center">
          <FileText size={24} className="mb-2 text-zinc-600" />
          <h3 className="mb-1 text-sm font-semibold text-white">
            {projects.length === 0 ? "No proposals yet" : "Nothing matches those filters"}
          </h3>
          <p className="mb-4 max-w-sm text-xs text-zinc-400">
            {projects.length === 0
              ? "Generate a proposal in the studio and it will be saved here automatically."
              : "Clear the search or pick a different status."}
          </p>
          {projects.length === 0 && (
            <Link
              href="/"
              className="focus-ring rounded-md bg-white px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              Open the studio
            </Link>
          )}
        </div>
      ) : (
        <ul className="space-y-2.5">
          {filtered.map((project) => {
            const key = statusKey(project.status);
            const meta = STATUS_META[key];
            const title =
              project.client_name || project.rfp_title || project.rfp_source || "Untitled proposal";

            return (
              <li
                key={project.id}
                className="surface-card flex flex-col gap-3 rounded-lg p-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-sm font-semibold text-white">{title}</h3>
                    <span
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] tracking-wider uppercase ${meta.className}`}
                    >
                      {meta.icon}
                      {meta.label}
                    </span>
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                    <span className="inline-flex items-center gap-1">
                      <Calendar size={11} />
                      {formatDate(project.generated_at)}
                    </span>
                    {project.rfp_title && project.rfp_title !== title && (
                      <span className="truncate">{project.rfp_title}</span>
                    )}
                    {project.industry && <span className="truncate">{project.industry}</span>}
                    {project.deal_size && <span className="truncate">{project.deal_size}</span>}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <label className="sr-only" htmlFor={`status-${project.id}`}>
                    Status for {title}
                  </label>
                  <div className="relative">
                    <select
                      id={`status-${project.id}`}
                      value={key}
                      disabled={pendingId === project.id || !session}
                      onChange={(event) =>
                        void updateStatus(project.id, event.target.value as StatusKey, key)
                      }
                      className="focus-ring rounded border border-[#27272a] bg-[#09090b] py-1.5 pr-2 pl-2 text-[11px] text-zinc-200 focus:border-zinc-500 focus:outline-none disabled:opacity-40"
                    >
                      {(Object.keys(STATUS_META) as StatusKey[]).map((option) => (
                        <option key={option} value={option}>
                          {STATUS_META[option].label}
                        </option>
                      ))}
                    </select>
                    {pendingId === project.id && (
                      <Loader2
                        size={12}
                        aria-hidden
                        className="absolute top-1/2 -right-4 -translate-y-1/2 animate-spin text-zinc-500"
                      />
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => void openDetail(project.id)}
                    className="focus-ring ml-3 inline-flex items-center gap-1.5 rounded-md border border-[#27272a] bg-[#18181b] px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-[#222226]"
                  >
                    <Eye size={12} />
                    Open
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {openId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Proposal preview"
          onClick={() => setOpenId(null)}
        >
          <div
            className="flex h-full max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#27272a] bg-[#0b0b0d] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#27272a] px-5 py-3.5">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-white">
                  {detail?.content_json?.client_name ||
                    detail?.client_name ||
                    detail?.rfp_title ||
                    "Proposal"}
                </h2>
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  {detail ? formatDate(detail.generated_at) : "Loading…"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpenId(null)}
                aria-label="Close preview"
                className="focus-ring rounded p-1 text-zinc-400 transition-colors hover:bg-[#18181b] hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5">
              {detailError ? (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-4">
                  <AlertTriangle size={15} className="mt-px shrink-0 text-amber-400" />
                  <p className="text-[11px] leading-4 text-zinc-300">{detailError}</p>
                </div>
              ) : !detail ? (
                <div className="space-y-2.5">
                  {Array.from({ length: 8 }).map((_, index) => (
                    <div key={index} className="shimmer-line h-3 rounded" style={{ width: `${95 - index * 6}%` }} />
                  ))}
                </div>
              ) : documentHtml ? (
                <>
                  {(detail.content_json?.warnings?.length ?? 0) > 0 && (
                    <div className="mb-5 rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-3.5">
                      <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                        <AlertTriangle size={12} />
                        Flagged at generation
                      </p>
                      <ul className="ml-4 list-disc space-y-0.5 text-[11px] leading-4 text-zinc-400">
                        {detail.content_json?.warnings?.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {/* Rendered through the same parser as the studio preview. The
                      previous version dumped the Markdown source into a
                      whitespace-pre-wrap block, pipes and hashes and all. */}
                  <div
                    className="doc-prose"
                    dangerouslySetInnerHTML={{ __html: documentHtml }}
                  />
                </>
              ) : (
                <p className="text-xs text-zinc-400">
                  This record has no document body stored against it.
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[#27272a] px-5 py-3">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-zinc-500 uppercase">
                <CheckCircle2 size={11} className="text-zinc-600" />
                Read only
              </span>
              <button
                type="button"
                onClick={() => setOpenId(null)}
                className="focus-ring rounded-md border border-[#27272a] bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-[#222226]"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
