"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileCheck,
  FileText,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { ApiError, apiFetch, apiJson, fetchHealth, type HealthReport } from "@/lib/api";
import { estimatePages, extractOutline, markdownToHtml } from "@/lib/markdown";
import { exportDocx, exportPdf, extractMermaidBlocks } from "@/lib/export";
import { readEventStream, type StageState } from "@/lib/stream";
import { cn } from "@/lib/utils";
import TiptapEditor, { type RefineAction } from "@/components/TiptapEditor";
import UploadDropzone, { type UploadStatus } from "@/components/studio/UploadDropzone";
import AgentTimeline, { type StageRow } from "@/components/studio/AgentTimeline";
import ReviewPanel, { type ReviewData } from "@/components/studio/ReviewPanel";
import OutlineRail from "@/components/studio/OutlineRail";
import BriefForm, {
  AUTOFILLABLE,
  EMPTY_BRIEF,
  briefErrors,
  type BriefFields,
} from "@/components/studio/BriefForm";

const POLL_INTERVAL_MS = 2_000;
const POLL_DEADLINE_MS = 4 * 60 * 1000;
const PREVIEW_FRAME_MS = 90;

const JOB_COPY: Record<string, string> = {
  queued: "Queued for processing…",
  parsing: "Reading the document…",
  embedding: "Indexing for retrieval…",
  extracting_metadata: "Pulling out the requirements…",
  ready: "Parsed and indexed for retrieval",
};

interface JobStatus {
  status: string;
  error?: string;
  metadata?: Record<string, unknown>;
  chunks?: number;
}

export default function StudioPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [health, setHealth] = useState<HealthReport | null>(null);

  const [brief, setBrief] = useState<BriefFields>(EMPTY_BRIEF);
  const [showErrors, setShowErrors] = useState(false);

  const [uploadStatus, setUploadStatus] = useState<UploadStatus>("idle");
  const [uploadMessage, setUploadMessage] = useState("");
  const [uploadDetail, setUploadDetail] = useState("");
  const [fileName, setFileName] = useState("");
  const [extracted, setExtracted] = useState<Record<string, string> | null>(null);
  const [inferred, setInferred] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [stages, setStages] = useState<StageRow[]>([]);
  const [review, setReview] = useState<ReviewData | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [markdown, setMarkdown] = useState("");
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"pdf" | "docx" | null>(null);
  const [activeHeading, setActiveHeading] = useState(0);

  // Streaming: text lands in a ref and is painted straight to the DOM, so a
  // 4,000-token draft does not trigger 4,000 React renders.
  const draftRef = useRef("");
  const [hasDraftText, setHasDraftText] = useState(false);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const errors = briefErrors(brief);
  const hasErrors = Object.keys(errors).length > 0;
  const token = session?.access_token ?? null;

  /* ── Session ───────────────────────────────────────────────────────────── */

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    let active = true;
    fetchHealth().then((report) => {
      if (active) setHealth(report);
    });
    return () => {
      active = false;
    };
  }, []);

  // Tear everything down on unmount. The previous version left its status poll
  // running forever after navigation.
  useEffect(
    () => () => {
      if (pollRef.current) clearInterval(pollRef.current);
      if (timerRef.current) clearInterval(timerRef.current);
      abortRef.current?.abort();
    },
    [],
  );

  /* ── Brief ─────────────────────────────────────────────────────────────── */

  const updateField = useCallback((name: keyof BriefFields, value: string) => {
    setBrief((previous) => ({ ...previous, [name]: value }));
  }, []);

  const stopPolling = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
  };

  const resetUpload = () => {
    stopPolling();
    setUploadStatus("idle");
    setUploadMessage("");
    setUploadDetail("");
    setFileName("");
    setExtracted(null);
    setInferred([]);
  };

  const resetAll = () => {
    abortRef.current?.abort();
    if (timerRef.current) clearInterval(timerRef.current);
    resetUpload();
    setBrief(EMPTY_BRIEF);
    setShowErrors(false);
    setMarkdown("");
    draftRef.current = "";
    setHasDraftText(false);
    setStages([]);
    setReview(null);
    setWarnings([]);
    setProposalId(null);
    setGenerating(false);
    setElapsed(0);
    toast.info("Workspace cleared");
  };

  const applyExtracted = () => {
    if (!extracted) return;
    setApplying(true);
    setBrief((previous) => {
      const next = { ...previous };
      for (const field of AUTOFILLABLE) {
        const value = extracted[field];
        // Never clobber something the user typed.
        if (value && !previous[field].trim()) next[field] = value;
      }
      return next;
    });
    setTimeout(() => {
      setApplying(false);
      toast.success("Brief filled from the RFP — check the flagged fields before generating");
    }, 260);
  };

  /* ── Upload ────────────────────────────────────────────────────────────── */

  const handleUpload = async (file: File) => {
    const { data: sessionData } = await supabase.auth.getSession();
    const activeSession = sessionData?.session ?? session;
    if (!activeSession) {
      toast.error("Sign in before uploading.");
      return;
    }
    stopPolling();
    setUploadStatus("uploading");
    setUploadMessage("Uploading…");
    setFileName(file.name);
    setExtracted(null);
    setInferred([]);

    const form = new FormData();
    form.append("file", file);

    let documentId: string;
    try {
      const data = await apiJson<{ status: string; document_id: string }>("/rfp/upload", {
        method: "POST",
        token: activeSession.access_token,
        body: form,
      });
      documentId = data.document_id;
    } catch (error) {
      setUploadStatus("error");
      setUploadMessage(
        error instanceof ApiError
          ? error.message
          : "Could not reach the API. Is the backend running on port 8000?",
      );
      return;
    }

    setUploadMessage(JOB_COPY.queued);
    const deadline = Date.now() + POLL_DEADLINE_MS;

    pollRef.current = setInterval(async () => {
      if (Date.now() > deadline) {
        stopPolling();
        setUploadStatus("error");
        setUploadMessage("Processing is taking longer than four minutes. Fill the brief in by hand.");
        return;
      }

      let job: JobStatus;
      try {
        job = await apiJson<JobStatus>(`/rfp/status/${documentId}`);
      } catch (error) {
        // A single failed poll is not fatal; a 404 means the job is gone.
        if (error instanceof ApiError && error.status === 404) {
          stopPolling();
          setUploadStatus("error");
          setUploadMessage("That upload is no longer available on the server.");
        }
        return;
      }

      if (job.status === "ready") {
        stopPolling();
        setUploadStatus("success");
        setUploadMessage("");

        const metadata = job.metadata ?? {};
        const inferredKeys = Array.isArray(metadata.inferred)
          ? (metadata.inferred as unknown[]).map(String)
          : [];
        const flat: Record<string, string> = {};
        for (const [key, value] of Object.entries(metadata)) {
          if (key === "inferred") continue;
          flat[key] = Array.isArray(value) ? value.map(String).join(", ") : String(value ?? "");
        }
        const found = Object.values(flat).filter((value) => value.trim()).length;

        setExtracted(found ? flat : null);
        setInferred(inferredKeys);
        setUploadDetail(
          job.chunks
            ? `Indexed in ${job.chunks} chunk${job.chunks === 1 ? "" : "s"}${found ? ` · ${found} field${found === 1 ? "" : "s"} extracted` : ""}`
            : "Parsed and indexed for retrieval",
        );
        toast.success(found ? "RFP parsed — brief ready to fill" : "RFP indexed");
        return;
      }

      if (job.status === "error") {
        stopPolling();
        setUploadStatus("error");
        setUploadMessage(job.error || "Processing failed.");
        return;
      }

      setUploadMessage(JOB_COPY[job.status] ?? "Processing…");
    }, POLL_INTERVAL_MS);
  };

  /* ── Generation ────────────────────────────────────────────────────────── */

  /**
   * Paint the incoming stream straight to the DOM.
   *
   * Re-parsing the whole draft is cheap; re-rendering React 4,000 times is not,
   * so deltas accumulate in a ref and this repaints on a frame budget instead.
   */
  const paintPreview = useCallback(() => {
    let lastPaint = 0;
    let raf = 0;

    const frame = (now: number) => {
      if (now - lastPaint >= PREVIEW_FRAME_MS && previewRef.current) {
        lastPaint = now;
        previewRef.current.innerHTML = markdownToHtml(draftRef.current);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => cancelAnimationFrame(raf);
  }, []);

  const handleGenerate = async () => {
    if (hasErrors) {
      setShowErrors(true);
      toast.error("Fill in the required fields first.");
      return;
    }
    if (!session) {
      toast.error("Sign in to generate a proposal.");
      return;
    }
    if (health && health.generation === false) {
      toast.error("The API has no model key configured, so it cannot generate.");
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    // Local, because the `markdown` state read inside this closure is the value
    // captured when the handler was created, not the value after the stream ends.
    let assembled = false;

    draftRef.current = "";
    setHasDraftText(false);
    setMarkdown("");
    setReview(null);
    setWarnings([]);
    setProposalId(null);
    setStages([]);
    setElapsed(0);
    setGenerating(true);

    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setElapsed((value) => value + 1), 1000);
    const stopPainting = paintPreview();

    try {
      const response = await apiFetch("/proposal/generate", {
        method: "POST",
        token,
        signal: controller.signal,
        body: brief,
      });

      for await (const event of readEventStream(response, controller.signal)) {
        switch (event.type) {
          case "start":
            setStages(
              event.stages.map((stage) => ({
                id: stage.id,
                label: stage.label,
                state: "pending" as StageState,
              })),
            );
            break;

          case "context":
            setStages((previous) =>
              previous.map((stage) =>
                stage.id === "strategy"
                  ? {
                      ...stage,
                      detail: event.retrieved
                        ? `${event.chars.toLocaleString()} characters of RFP context retrieved`
                        : "No RFP context — drafting from the brief alone",
                    }
                  : stage,
              ),
            );
            break;

          case "status":
            setStages((previous) => {
              const index = previous.findIndex((stage) => stage.id === event.stage);
              if (index === -1) {
                return [...previous, { id: event.stage, label: event.label, state: event.state, detail: event.detail }];
              }
              const next = [...previous];
              next[index] = {
                ...next[index],
                label: event.label || next[index].label,
                state: event.state,
                detail: event.detail ?? next[index].detail,
              };
              return next;
            });
            break;

          case "review":
            setReview({
              winScore: event.win_score,
              gaps: event.gaps ?? [],
              advice: event.advice ?? "",
              challengeRisk: event.challenge_risk ?? "",
            });
            break;

          case "delta":
            draftRef.current += event.text;
            setHasDraftText(true);
            break;

          case "document":
            assembled = true;
            draftRef.current = event.markdown;
            setHasDraftText(true);
            setWarnings(event.warnings ?? []);
            setMarkdown(event.markdown);
            break;

          case "error":
            toast.error(event.message);
            break;

          case "done":
            setProposalId(event.proposal_id);
            if (event.warnings?.length) {
              setWarnings((previous) => Array.from(new Set([...previous, ...event.warnings])));
            }
            break;
        }
      }

      // A stream that ended without a `document` event still leaves the deltas,
      // so the user keeps the narrative rather than an empty canvas.
      if (!assembled && draftRef.current.trim()) setMarkdown(draftRef.current);
      if (draftRef.current.trim()) toast.success("Draft ready");
    } catch (error) {
      if (controller.signal.aborted) {
        toast.info("Generation stopped");
        if (draftRef.current.trim()) setMarkdown(draftRef.current);
      } else {
        toast.error(
          error instanceof ApiError
            ? error.message
            : error instanceof Error
              ? error.message
              : "Generation failed.",
        );
      }
    } finally {
      stopPainting();
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      abortRef.current = null;
      setGenerating(false);
      setStages((previous) =>
        previous.map((stage) => (stage.state === "running" ? { ...stage, state: "done" } : stage)),
      );
    }
  };

  const stopGenerating = () => abortRef.current?.abort();

  /* ── ⌘↵ ────────────────────────────────────────────────────────────────── */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        if (!generating) void handleGenerate();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generating, brief, session, health]);

  /* ── Refine ────────────────────────────────────────────────────────────── */

  const handleRefine = useCallback(
    async (action: RefineAction, selection: string) => {
      const data = await apiJson<{ text: string }>("/proposal/refine", {
        method: "POST",
        token,
        body: {
          action,
          text: selection,
          client_name: brief.client_name,
          rfp_title: brief.rfp_title,
        },
      });
      return data.text;
    },
    [token, brief.client_name, brief.rfp_title],
  );

  /* ── Export ────────────────────────────────────────────────────────────── */

  const runExport = async (format: "pdf" | "docx") => {
    if (!markdown.trim() || exporting) return;
    setExporting(format);
    const label = format.toUpperCase();
    const diagramCount = extractMermaidBlocks(markdown).length;
    toast.loading(
      diagramCount ? `Rendering ${label} · drawing ${diagramCount} diagram${diagramCount === 1 ? "" : "s"}…` : `Rendering ${label}…`,
      { id: `export-${format}` },
    );

    try {
      const meta = {
        clientName: brief.client_name,
        rfpTitle: brief.rfp_title,
        orgName: brief.org_name,
        proposalDate: brief.proposal_date,
        contactName: brief.contact_name,
        contactEmail: brief.contact_email,
        contactPhone: brief.contact_phone,
      };
      const result = await (format === "pdf" ? exportPdf : exportDocx)(markdown, meta, token);

      const shortfall = result.diagramsTotal - result.diagramsEmbedded;
      toast.success(
        shortfall > 0
          ? `${result.filename} · ${shortfall} diagram${shortfall === 1 ? "" : "s"} could not be drawn`
          : result.filename,
        { id: `export-${format}` },
      );
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : `${label} export failed.`,
        { id: `export-${format}` },
      );
    } finally {
      setExporting(null);
    }
  };

  /* ── Derived ───────────────────────────────────────────────────────────── */

  const outline = useMemo(() => extractOutline(markdown), [markdown]);
  const words = useMemo(() => (markdown.match(/\S+/g) ?? []).length, [markdown]);
  const pages = useMemo(() => estimatePages(markdown), [markdown]);
  const hasDocument = markdown.trim().length > 0;

  // Track which section the reader is on. Throttled to one measurement a frame.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !hasDocument) return;

    let queued = false;
    const measure = () => {
      queued = false;
      const headings = container.querySelectorAll<HTMLElement>(
        ".doc-prose h1, .doc-prose h2, .doc-prose h3",
      );
      const cutoff = container.scrollTop + 96;
      let index = 0;
      headings.forEach((heading, i) => {
        if (heading.offsetTop <= cutoff) index = i;
      });
      setActiveHeading(index);
    };

    const onScroll = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(measure);
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    measure();
    return () => container.removeEventListener("scroll", onScroll);
  }, [hasDocument, markdown]);

  const scrollToHeading = (index: number) => {
    const container = scrollRef.current;
    if (!container) return;
    const headings = container.querySelectorAll<HTMLElement>(
      ".doc-prose h1, .doc-prose h2, .doc-prose h3",
    );
    const target = headings[index];
    if (target) container.scrollTo({ top: Math.max(0, target.offsetTop - 24), behavior: "smooth" });
  };

  const spotlight = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    element.style.setProperty("--mouse-x", `${event.clientX - rect.left}px`);
    element.style.setProperty("--mouse-y", `${event.clientY - rect.top}px`);
  };

  const autofillState = !extracted
    ? uploadStatus === "success"
      ? ("no-data" as const)
      : ("unavailable" as const)
    : applying
      ? ("applying" as const)
      : ("ready" as const);

  const pdfDisabled = !hasDocument || exporting !== null || health?.export_pdf === false;
  const docxDisabled = !hasDocument || exporting !== null || health?.export_docx === false;

  /* ── Render ────────────────────────────────────────────────────────────── */

  return (
    <div className="relative z-10 mx-auto w-full max-w-[1500px]">
      <header className="mb-7 flex flex-col gap-4 border-b border-[#27272a] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-white">Proposal studio</h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-5 text-zinc-400">
            Upload the RFP, fill in what you can actually stand behind, and generate a
            submission-ready document. Tables and diagrams are built from validated data,
            not written by the model.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {health === null ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[#27272a] bg-[#101014] px-2.5 py-1.5 text-[11px] text-zinc-500">
              <Loader2 size={11} className="animate-spin" /> Checking API
            </span>
          ) : (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]",
                health.generation
                  ? "border-emerald-500/20 bg-emerald-500/[0.06] text-emerald-400"
                  : "border-amber-500/25 bg-amber-500/[0.06] text-amber-400",
              )}
              title={
                health.generation
                  ? "The API can reach the model."
                  : "The API has no model key configured."
              }
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  health.generation ? "bg-emerald-400" : "bg-amber-400",
                )}
              />
              {health.generation ? "API ready" : "No model key"}
            </span>
          )}

          <button
            type="button"
            onClick={resetAll}
            className="focus-ring inline-flex items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1.5 text-[12px] text-zinc-400 transition-colors hover:border-[#27272a] hover:bg-[#18181b] hover:text-white"
          >
            <RotateCcw size={13} /> Reset
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 items-start gap-7 xl:grid-cols-12">
        {/* ── Left: inputs ─────────────────────────────────────────────── */}
        <div className="flex flex-col gap-6 xl:col-span-5">
          <div className="surface-card rounded-lg p-5" onPointerMove={spotlight}>
            <div className="mb-4 flex items-center justify-between">
              <span className="flex items-center gap-2 text-[12px] font-semibold text-white">
                <FileText size={14} className="text-zinc-400" />
                Source RFP
              </span>
              <span className="text-[10px] font-medium tracking-wider text-zinc-500 uppercase">
                Step 1 · optional
              </span>
            </div>
            <UploadDropzone
              onUpload={handleUpload}
              onClear={resetUpload}
              status={uploadStatus}
              fileName={fileName}
              message={uploadMessage}
              detail={uploadDetail}
              disabled={!session}
            />
            {health?.embeddings === false && uploadStatus === "success" && (
              <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-4 text-zinc-500">
                <AlertTriangle size={11} className="mt-px shrink-0 text-amber-500/70" />
                Retrieval is off on this server, so the draft will use the brief below rather
                than quoting the RFP directly.
              </p>
            )}
          </div>

          <div className="surface-card rounded-lg p-6" onPointerMove={spotlight}>
            <BriefForm
              brief={brief}
              errors={showErrors ? errors : {}}
              inferred={inferred}
              onChange={updateField}
              onAutofill={applyExtracted}
              autofillState={autofillState}
            />

            <div className="mt-8">
              {generating ? (
                <button
                  type="button"
                  onClick={stopGenerating}
                  className="focus-ring inline-flex w-full items-center justify-center gap-2 rounded-md border border-[#27272a] bg-[#18181b] px-4 py-3 text-[12px] font-semibold text-zinc-200 transition-colors hover:bg-[#222226]"
                >
                  <Square size={12} /> Stop generating ({elapsed}s)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleGenerate()}
                  disabled={!session}
                  className="focus-ring inline-flex w-full items-center justify-center gap-2 rounded-md bg-white px-4 py-3 text-[12px] font-semibold text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Sparkles size={14} />
                  {hasDocument ? "Regenerate proposal" : "Generate proposal"}
                  <kbd className="ml-1 rounded bg-black/10 px-1.5 py-0.5 font-mono text-[10px] font-medium opacity-70">
                    ⌘↵
                  </kbd>
                </button>
              )}
              {!session && (
                <p className="mt-2 text-center text-[11px] text-zinc-500">
                  Sign in to generate and export.
                </p>
              )}
            </div>
          </div>

          {stages.length > 0 && (
            <AgentTimeline stages={stages} elapsed={elapsed} running={generating} />
          )}

          <ReviewPanel review={review} warnings={warnings} />
        </div>

        {/* ── Right: canvas ────────────────────────────────────────────── */}
        <div className="xl:col-span-7 xl:sticky xl:top-4">
          <div className="proposal-canvas-card flex h-[min(calc(100dvh-7rem),1100px)] min-h-[540px] flex-col">
            {/* Canvas toolbar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#27272a] bg-[#101014] px-5 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="text-[12px] font-semibold text-white">Document</span>
                {hasDocument ? (
                  <span className="truncate font-mono text-[11px] text-zinc-500">
                    {words.toLocaleString()} words · ~{pages} page{pages === 1 ? "" : "s"}
                    {outline.length ? ` · ${outline.length} sections` : ""}
                  </span>
                ) : (
                  <span className="rounded border border-zinc-700/50 bg-zinc-800/60 px-2 py-0.5 font-mono text-[10px] tracking-wider text-zinc-400 uppercase">
                    Empty
                  </span>
                )}
                {proposalId && (
                  <span
                    className="inline-flex items-center gap-1 text-[11px] text-emerald-400/90"
                    title={`Saved as ${proposalId}`}
                  >
                    <Check size={11} /> Saved
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!hasDocument}
                  onClick={() => {
                    navigator.clipboard.writeText(markdown);
                    toast.success("Markdown copied");
                  }}
                  className="focus-ring rounded-md border border-transparent p-1.5 text-zinc-400 transition-colors hover:border-[#27272a] hover:bg-[#18181b] hover:text-white disabled:opacity-30"
                  title="Copy as Markdown"
                  aria-label="Copy as Markdown"
                >
                  <Copy size={14} />
                </button>

                <button
                  type="button"
                  disabled={docxDisabled}
                  onClick={() => void runExport("docx")}
                  title={
                    health?.export_docx === false
                      ? "python-docx is not installed on the API."
                      : "Export a Word document"
                  }
                  className="focus-ring inline-flex items-center gap-1.5 rounded-md border border-[#27272a] bg-[#18181b] px-3 py-1.5 text-[12px] font-medium text-zinc-200 transition-colors hover:bg-[#222226] disabled:cursor-not-allowed disabled:opacity-30"
                >
                  {exporting === "docx" ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Download size={13} />
                  )}
                  DOCX
                </button>

                <button
                  type="button"
                  disabled={pdfDisabled}
                  onClick={() => void runExport("pdf")}
                  title={
                    health?.export_pdf === false
                      ? "WeasyPrint is not installed on the API."
                      : "Export a print-ready PDF"
                  }
                  className="focus-ring inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1.5 text-[12px] font-semibold text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  {exporting === "pdf" ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Download size={13} />
                  )}
                  PDF
                </button>
              </div>
            </div>

            {/* Canvas body */}
            <div className="flex min-h-0 flex-1">
              {hasDocument && outline.length > 1 && (
                <aside className="hidden w-52 shrink-0 border-r border-[#27272a] bg-[#0c0c0f] py-3 lg:block">
                  <OutlineRail
                    entries={outline}
                    activeIndex={activeHeading}
                    onSelect={scrollToHeading}
                  />
                </aside>
              )}

              <div
                ref={scrollRef}
                className="relative min-w-0 flex-1 overflow-y-auto bg-[#09090b] px-6 py-6 md:px-8"
              >
                {generating && !hasDocument ? (
                  <div className="mx-auto w-full max-w-[780px]">
                    <div
                      ref={previewRef}
                      className="doc-prose streaming-cursor w-full max-w-none"
                      aria-live="polite"
                      aria-busy
                    />
                    {!hasDraftText && (
                      <div className="space-y-3 pt-2">
                        <div className="shimmer-line h-4 w-2/5 rounded" />
                        <div className="shimmer-line h-3 w-full rounded" />
                        <div className="shimmer-line h-3 w-11/12 rounded" />
                        <div className="shimmer-line h-3 w-4/5 rounded" />
                      </div>
                    )}
                  </div>
                ) : hasDocument ? (
                  <div className="mx-auto w-full max-w-[820px]">
                    <TiptapEditor
                      markdown={markdown}
                      onChange={setMarkdown}
                      onRefine={handleRefine}
                      editable={!generating}
                    />
                  </div>
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
                    <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg border border-[#27272a] bg-[#121215] text-zinc-500">
                      <FileCheck size={18} />
                    </div>
                    <h2 className="mb-1.5 text-[13px] font-semibold text-white">
                      Nothing drafted yet
                    </h2>
                    <p className="max-w-xs text-[12px] leading-5 text-zinc-500">
                      Fill in the client and the RFP title, then generate. You can edit every
                      word here before exporting.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
