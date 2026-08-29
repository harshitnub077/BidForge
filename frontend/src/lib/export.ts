/**
 * Export bridge: proposal markdown -> PDF / DOCX via the API.
 *
 * Mermaid only renders in a browser, so the diagrams are rasterised here and
 * shipped with the request. Rather than screenshotting what is on screen, each
 * diagram is re-rendered off-DOM with a light print palette -- the canvas uses a
 * dark theme, and a dark diagram dropped into a white page looks broken.
 *
 * Each PNG is keyed by a digest of its mermaid source computed the same way the
 * backend computes it (`document_model.Diagram.digest`), so figures land in the
 * right place regardless of ordering.
 */

import mermaid from "mermaid";
import { apiFetch } from "./api";

export interface ExportMeta {
  clientName: string;
  rfpTitle: string;
  orgName: string;
  proposalDate?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  classification?: string;
  reference?: string;
  includeCover?: boolean;
  includeToc?: boolean;
}

export interface ExportResult {
  filename: string;
  bytes: number;
  diagramsEmbedded: number;
  diagramsTotal: number;
  sections: number;
}

/* ── Diagram capture ─────────────────────────────────────────────────────── */

/** Mirrors the print tokens in `pdf_renderer` / `docx_renderer`. */
const PRINT_THEME = {
  theme: "base",
  themeVariables: {
    background: "#ffffff",
    primaryColor: "#f4f4f5",
    primaryTextColor: "#18181b",
    primaryBorderColor: "#d4d4d8",
    secondaryColor: "#ecfdf5",
    tertiaryColor: "#fafafa",
    lineColor: "#71717a",
    textColor: "#18181b",
    fontFamily: '"Helvetica Neue", Arial, sans-serif',
    fontSize: "14px",
    // Gantt
    sectionBkgColor: "#fafafa",
    altSectionBkgColor: "#ffffff",
    taskBkgColor: "#059669",
    taskTextColor: "#ffffff",
    taskTextOutsideColor: "#18181b",
    gridColor: "#e4e4e7",
    todayLineColor: "#b91c1c",
  },
};

/** Extract fenced mermaid blocks in document order. */
export function extractMermaidBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const pattern = /^[ \t]*(```+|~~~+)[ \t]*(mermaid|mmd)[ \t]*$/gim;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(markdown)) !== null) {
    const marker = match[1][0].repeat(3);
    const bodyStart = pattern.lastIndex + 1;
    const closing = new RegExp(`^[ \\t]*${marker}`, "m");
    const rest = markdown.slice(bodyStart);
    const end = rest.search(closing);
    const code = (end === -1 ? rest : rest.slice(0, end)).replace(/\s+$/, "");
    if (code.trim()) blocks.push(code);
    if (end !== -1) pattern.lastIndex = bodyStart + end;
  }
  return blocks;
}

/** Must match `hashlib.sha1(normalised).hexdigest()[:16]` on the server. */
async function digestOf(code: string): Promise<string> {
  const normalised = code.replace(/\s+/g, " ").trim();
  const buffer = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(normalised));
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

function svgIntrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  const viewBox = svg.getAttribute("viewBox");
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] };
    }
  }
  const box = svg.getBoundingClientRect();
  return { width: box.width || 800, height: box.height || 500 };
}

async function svgToPng(
  svgMarkup: string,
  width: number,
  height: number,
  scale: number,
): Promise<{ png: string; width: number; height: number } | null> {
  // encodeURIComponent rather than btoa: mermaid labels routinely contain
  // non-Latin-1 characters, which btoa throws on.
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

  const image = await new Promise<HTMLImageElement | null>((resolve) => {
    const element = new Image();
    element.decoding = "sync";
    element.onload = () => resolve(element);
    element.onerror = () => resolve(null);
    element.src = url;
  });
  if (!image) return null;

  const canvasWidth = Math.max(1, Math.round(width * scale));
  const canvasHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;

  const context = canvas.getContext("2d");
  if (!context) return null;
  // Diagrams sit on white in the document; without this the PNG keeps a
  // transparent ground and any dark viewer background bleeds through.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvasWidth, canvasHeight);
  context.drawImage(image, 0, 0, canvasWidth, canvasHeight);

  try {
    return {
      png: canvas.toDataURL("image/png"),
      width: canvasWidth,
      height: canvasHeight,
    };
  } catch {
    return null;
  }
}

function altFor(code: string, index: number): string {
  const head = code.trim().split("\n")[0].toLowerCase();
  if (head.startsWith("gantt")) return "Implementation timeline";
  if (head.startsWith("sequencediagram")) return "Interaction sequence";
  if (head.startsWith("flowchart") || head.startsWith("graph")) {
    return code.includes("-->") && /lead|manager|architect|engineer/i.test(code)
      ? "Team structure"
      : "Solution architecture";
  }
  if (head.startsWith("pie")) return "Distribution";
  return `Diagram ${index + 1}`;
}

export interface CapturedDiagram {
  digest: string;
  png_base64: string;
  width: number;
  height: number;
  alt: string;
}

/**
 * Render every mermaid block to a PNG. Diagrams that fail are omitted rather
 * than faked -- the response headers report the shortfall so the UI can say so.
 */
export async function captureDiagrams(
  markdown: string,
  scale = 2,
): Promise<CapturedDiagram[]> {
  const blocks = extractMermaidBlocks(markdown);
  if (!blocks.length) return [];

  mermaid.initialize({ startOnLoad: false, securityLevel: "loose", theme: "base" });

  // Mermaid measures text, so the host must be laid out -- `display: none`
  // collapses every label to zero width. Park it off-screen instead.
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1100px;background:#ffffff;pointer-events:none;";
  document.body.appendChild(host);

  const captured: CapturedDiagram[] = [];
  try {
    for (let index = 0; index < blocks.length; index += 1) {
      const code = blocks[index];
      const themed = `%%{init: ${JSON.stringify(PRINT_THEME)}}%%\n${code}`;
      try {
        const id = `bf-export-${index}-${Math.random().toString(36).slice(2, 8)}`;
        const { svg } = await mermaid.render(id, themed, host);

        const wrapper = document.createElement("div");
        wrapper.innerHTML = svg;
        const element = wrapper.querySelector("svg");
        if (!element) continue;

        const { width, height } = svgIntrinsicSize(element as SVGSVGElement);
        element.setAttribute("width", String(width));
        element.setAttribute("height", String(height));
        if (!element.getAttribute("xmlns")) {
          element.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        }

        const raster = await svgToPng(wrapper.innerHTML, width, height, scale);
        if (!raster) continue;

        captured.push({
          digest: await digestOf(code),
          png_base64: raster.png,
          width: raster.width,
          height: raster.height,
          alt: altFor(code, index),
        });
      } catch (error) {
        console.warn(`Diagram ${index + 1} could not be rendered for export`, error);
      }
    }
  } finally {
    host.remove();
  }
  return captured;
}

/* ── Requests ────────────────────────────────────────────────────────────── */

function filenameFrom(response: Response, fallback: string): string {
  const header = response.headers.get("Content-Disposition") || "";
  const utf8 = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      /* fall through */
    }
  }
  const plain = header.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1] : fallback;
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoking immediately can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function requestExport(
  format: "pdf" | "docx",
  markdown: string,
  meta: ExportMeta,
  token: string | null,
): Promise<ExportResult> {
  if (!markdown.trim()) {
    throw new Error("There is nothing to export yet.");
  }

  const diagrams = await captureDiagrams(markdown);

  const response = await apiFetch(`/export/${format}`, {
    method: "POST",
    token,
    body: {
      markdown_content: markdown,
      client_name: meta.clientName || "Client",
      rfp_title: meta.rfpTitle || "Proposal",
      org_name: meta.orgName || "BidForge",
      proposal_date: meta.proposalDate || "",
      contact_name: meta.contactName || "",
      contact_email: meta.contactEmail || "",
      contact_phone: meta.contactPhone || "",
      classification: meta.classification || "Confidential",
      reference: meta.reference || "",
      include_cover: meta.includeCover !== false,
      include_toc: meta.includeToc !== false,
      diagrams,
    },
  });

  const blob = await response.blob();
  const fallback = `${(meta.clientName || "Proposal").replace(/[^\w -]/g, "")}.${format}`;
  const filename = filenameFrom(response, fallback);
  saveBlob(blob, filename);

  const [embedded, total] = (response.headers.get("X-BidForge-Diagrams") || "0/0")
    .split("/")
    .map((value) => Number(value) || 0);

  return {
    filename,
    bytes: blob.size,
    diagramsEmbedded: embedded,
    diagramsTotal: total,
    sections: Number(response.headers.get("X-BidForge-Sections")) || 0,
  };
}

export function exportPdf(
  markdown: string,
  meta: ExportMeta,
  token: string | null,
): Promise<ExportResult> {
  return requestExport("pdf", markdown, meta, token);
}

export async function exportDocx(
  markdown: string,
  meta: ExportMeta,
  token: string | null,
): Promise<ExportResult> {
  try {
    const { markdownToHtml } = await import("./markdown");
    const htmlContent = markdownToHtml(markdown);
    const filename = `${(meta.clientName || "Executive").replace(/[^\w -]/g, "")}_Proposal.docx`;

    const response = await fetch("/api/docx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        htmlContent,
        orgId: meta.orgName || "Enterprise",
      }),
    });

    if (!response.ok) {
      return await requestExport("docx", markdown, meta, token);
    }

    const blob = await response.blob();
    saveBlob(blob, filename);

    return {
      filename,
      bytes: blob.size,
      diagramsEmbedded: 0,
      diagramsTotal: 0,
      sections: 0,
    };
  } catch {
    return await requestExport("docx", markdown, meta, token);
  }
}
