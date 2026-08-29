"use client";

import { useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Loader2, UploadCloud, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type UploadStatus = "idle" | "uploading" | "success" | "error";

const ACCEPT = ".txt,.md,.pdf,.docx,.xlsx,.pptx";
const MAX_BYTES = 25 * 1024 * 1024;

interface UploadDropzoneProps {
  onUpload: (file: File) => void | Promise<void>;
  onClear?: () => void;
  status: UploadStatus;
  fileName?: string;
  /** Progress copy from the polled job — real state, not a fixed animation. */
  message?: string;
  detail?: string;
  disabled?: boolean;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function UploadDropzone({
  onUpload,
  onClear,
  status,
  fileName,
  message,
  detail,
  disabled = false,
}: UploadDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const busy = status === "uploading";
  const locked = disabled || busy;

  /** Reject oversized or wrong-typed files here so the user is not left waiting
   *  on a round trip that the API will refuse anyway. */
  const accept = (file: File | undefined) => {
    if (!file) return;
    const extension = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
    if (!ACCEPT.split(",").includes(extension)) {
      setLocalError(`${extension || "That file type"} is not supported. Use PDF, DOCX, XLSX, PPTX, MD or TXT.`);
      return;
    }
    if (file.size > MAX_BYTES) {
      setLocalError(`That file is ${formatSize(file.size)}. The limit is 25 MB.`);
      return;
    }
    if (file.size === 0) {
      setLocalError("That file is empty.");
      return;
    }
    setLocalError(null);
    void onUpload(file);
  };

  const open = () => {
    if (locked) return;
    inputRef.current?.click();
  };

  return (
    <div className="space-y-2">
      <div
        role="button"
        tabIndex={locked ? -1 : 0}
        aria-label="Upload the source RFP"
        aria-disabled={locked}
        aria-busy={busy}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            open();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!locked) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (locked) return;
          accept(event.dataTransfer.files[0]);
        }}
        onClick={open}
        className={cn(
          "relative flex w-full flex-col items-center justify-center rounded-lg border border-dashed px-4 py-7 text-center transition-colors duration-200",
          locked ? "cursor-default" : "cursor-pointer",
          dragging
            ? "border-zinc-300 bg-[#18181b]"
            : "border-[#27272a] bg-[#09090b] hover:border-zinc-600 hover:bg-[#101014]",
          status === "success" && "border-emerald-500/25 bg-emerald-500/[0.03]",
          (status === "error" || localError) && "border-amber-500/30 bg-amber-500/[0.03]",
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          onChange={(event) => {
            accept(event.target.files?.[0]);
            event.target.value = "";
          }}
          className="hidden"
          tabIndex={-1}
        />

        <AnimatePresence mode="wait" initial={false}>
          {status === "idle" && (
            <motion.div
              key="idle"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="pointer-events-none flex flex-col items-center"
            >
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-[#27272a] bg-[#18181b] text-zinc-300">
                <UploadCloud size={18} />
              </div>
              <p className="text-[13px] font-medium text-zinc-100">
                Drop the RFP here, or{" "}
                <span className="text-white underline decoration-zinc-500 underline-offset-2">
                  browse files
                </span>
              </p>
              <p className="mt-1.5 text-[11px] text-zinc-500">
                PDF, DOCX, XLSX, PPTX, Markdown or plain text · up to 25 MB
              </p>
            </motion.div>
          )}

          {status === "uploading" && (
            <motion.div
              key="uploading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="pointer-events-none flex w-full max-w-[300px] flex-col items-center gap-2.5"
            >
              <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                <div className="indeterminate-bar h-full w-1/3 rounded-full bg-zinc-200" />
              </div>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300">
                <Loader2 size={12} className="animate-spin" />
                {message || "Uploading…"}
              </span>
              {fileName && (
                <span className="max-w-full truncate text-[10px] text-zinc-600">{fileName}</span>
              )}
            </motion.div>
          )}

          {status === "success" && (
            <motion.div
              key="success"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex w-full items-center gap-3 px-1 text-left"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/20 bg-emerald-500/10 text-emerald-400">
                <CheckCircle2 size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-white">
                  {fileName || "RFP ingested"}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                  {detail || "Parsed and indexed for retrieval"}
                </p>
              </div>
              {onClear && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setLocalError(null);
                    onClear();
                  }}
                  className="focus-ring shrink-0 rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-[#18181b] hover:text-zinc-200"
                  aria-label="Remove this document"
                >
                  <X size={14} />
                </button>
              )}
            </motion.div>
          )}

          {status === "error" && (
            <motion.div
              key="error"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="pointer-events-none flex flex-col items-center"
            >
              <div className="mb-2.5 flex h-9 w-9 items-center justify-center rounded-lg border border-amber-500/20 bg-amber-500/10 text-amber-400">
                <AlertTriangle size={16} />
              </div>
              <p className="text-[13px] font-medium text-zinc-100">Upload did not finish</p>
              <p className="mt-1 max-w-[320px] text-[11px] text-zinc-400">
                {message || "Try again, or fill the brief in by hand."}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {localError && (
        <p className="flex items-start gap-1.5 text-[11px] text-amber-400">
          <AlertTriangle size={12} className="mt-px shrink-0" />
          {localError}
        </p>
      )}
    </div>
  );
}
