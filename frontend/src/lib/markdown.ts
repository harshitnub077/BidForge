/**
 * Markdown round-trip for the proposal canvas.
 *
 *   AI markdown -> HTML -> TipTap -> ProseMirror JSON -> markdown -> backend
 *
 * Both directions live here so the loop stays closed. Previously the canvas
 * converted markdown to HTML on the way in and never converted back, so PDF
 * export shipped the original AI text while DOCX shipped the edited HTML -- the
 * two files disagreed with each other and neither reflected the user's edits.
 *
 * The block vocabulary matches `backend/services/document_model.py` so what the
 * canvas shows is what the exporters render.
 */

/* ────────────────────────────────────────────────────────────────────────── */
/* Markdown -> HTML                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SAFE_HREF = /^(https?:\/\/|mailto:|tel:|#|\/)/i;

/**
 * Inline formatting. The alternation is ordered so `**bold**` is consumed before
 * the single-asterisk emphasis rule can match it as two separate italics.
 */
function renderInline(raw: string): string {
  const source = escapeHtml(raw);
  const pattern = new RegExp(
    [
      "(`+)([\\s\\S]+?)\\1", // 1,2 code
      "!\\[([^\\]]*)\\]\\(([^)\\s]+)[^)]*\\)", // 3,4 image
      "\\[([^\\]]*)\\]\\(([^)\\s]+)[^)]*\\)", // 5,6 link
      "(~~)([\\s\\S]+?)~~", // 7,8 strike
      "(\\*\\*|__)([\\s\\S]+?)\\1", // 9,10 strong
      "(?<![\\w*_])([*_])(?!\\s)([\\s\\S]+?)(?<!\\s)\\1(?![\\w*_])", // 11,12 em
    ].join("|"),
    "g",
  );

  let out = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(source)) !== null) {
    out += source.slice(lastIndex, match.index);
    lastIndex = match.index + match[0].length;

    if (match[2] !== undefined) {
      out += `<code>${match[2]}</code>`;
    } else if (match[4] !== undefined) {
      // Inline images degrade to their alt text: the canvas has no image node,
      // and a broken <img> reads worse than the caption.
      out += renderInline(match[3] || "");
    } else if (match[6] !== undefined) {
      const href = match[6];
      const label = renderInline(match[5] || href);
      out += SAFE_HREF.test(href)
        ? `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${label}</a>`
        : label;
    } else if (match[8] !== undefined) {
      out += `<s>${renderInline(match[8])}</s>`;
    } else if (match[10] !== undefined) {
      out += `<strong>${renderInline(match[10])}</strong>`;
    } else if (match[12] !== undefined) {
      out += `<em>${renderInline(match[12])}</em>`;
    }
  }
  return out + source.slice(lastIndex);
}

const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;

interface TableSpec {
  header: string[];
  aligns: string[];
  rows: string[][];
}

function parseAligns(delimiter: string): string[] {
  return delimiter
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => {
      const trimmed = cell.trim();
      const left = trimmed.startsWith(":");
      const right = trimmed.endsWith(":");
      if (left && right) return "center";
      if (right) return "right";
      return "left";
    });
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isDelimiterRow(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
}

function renderTable(spec: TableSpec): string {
  const width = spec.header.length;
  const head = spec.header
    .map((cell, i) => `<th style="text-align:${spec.aligns[i] ?? "left"}">${renderInline(cell)}</th>`)
    .join("");
  const body = spec.rows
    .map((row) => {
      const cells = Array.from({ length: width }, (_, i) =>
        `<td style="text-align:${spec.aligns[i] ?? "left"}">${renderInline(row[i] ?? "")}</td>`,
      ).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  // The scroll wrapper keeps a wide table (a six-column pricing schedule) from
  // pushing the whole page sideways. It is not a schema node, so ProseMirror
  // looks straight through it to the table when this HTML is loaded.
  return `<div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function markdownToHtml(markdown: string): string {
  if (!markdown) return "";
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced blocks: mermaid becomes an atom node, anything else a code block.
    const fence = line.match(/^\s*(```+|~~~+)\s*([A-Za-z0-9_+-]*)\s*$/);
    if (fence) {
      const marker = fence[1][0].repeat(3);
      const language = (fence[2] || "").toLowerCase();
      const buffer: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${marker}`).test(lines[i])) {
        buffer.push(lines[i]);
        i += 1;
      }
      i += 1; // closing fence
      const code = buffer.join("\n");
      if (language === "mermaid" || language === "mmd") {
        out.push(`<div data-type="mermaid" data-code="${escapeHtml(code)}"></div>`);
      } else {
        const cls = language ? ` class="language-${escapeHtml(language)}"` : "";
        out.push(`<pre><code${cls}>${escapeHtml(code)}</code></pre>`);
      }
      continue;
    }

    // ATX heading
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    // Table: a pipe row followed by a delimiter row.
    if (line.includes("|") && i + 1 < lines.length && isDelimiterRow(lines[i + 1])) {
      const header = splitRow(line);
      const aligns = parseAligns(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      out.push(renderTable({ header, aligns, rows }));
      continue;
    }

    // Blockquote / GitHub alert
    if (/^\s*>/.test(line)) {
      const buffer: string[] = [];
      while (i < lines.length && (/^\s*>/.test(lines[i]) || (buffer.length > 0 && lines[i].trim()))) {
        buffer.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      let variant = "";
      let title = "";
      const alert = buffer[0]?.match(ALERT_RE);
      if (alert) {
        variant = alert[1].toLowerCase();
        title = alert[2] || "";
        buffer[0] = title;
        if (!title) buffer.shift();
      }
      const attr = variant ? ` data-callout="${escapeHtml(variant)}"` : "";
      out.push(`<blockquote${attr}>${markdownToHtml(buffer.join("\n"))}</blockquote>`);
      continue;
    }

    // Lists, including nesting by indent.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const consumed = renderListAt(lines, i);
      out.push(consumed.html);
      i = consumed.next;
      continue;
    }

    // Paragraph: accumulate until a blank line or a line that starts a new block.
    const buffer: string[] = [];
    while (i < lines.length && lines[i].trim()) {
      const candidate = lines[i];
      if (
        buffer.length > 0 &&
        (/^(#{1,6})\s/.test(candidate) ||
          /^\s*([-*+]|\d+[.)])\s+/.test(candidate) ||
          /^\s*>/.test(candidate) ||
          /^\s*(```|~~~)/.test(candidate) ||
          /^\s*([-*_])\s*(\1\s*){2,}$/.test(candidate))
      ) {
        break;
      }
      buffer.push(candidate.trim());
      i += 1;
    }
    if (buffer.length) out.push(`<p>${renderInline(buffer.join(" "))}</p>`);
  }

  return out.join("\n");
}

function indentOf(line: string): number {
  const match = line.match(/^(\s*)/);
  return match ? match[1].replace(/\t/g, "    ").length : 0;
}

/** Render one list (and its nested children) starting at `start`. */
function renderListAt(lines: string[], start: number): { html: string; next: number } {
  const baseIndent = indentOf(lines[start]);
  const ordered = /^\s*\d+[.)]\s+/.test(lines[start]);
  const items: string[] = [];
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // A blank line only ends the list if what follows is not a deeper item.
      const next = lines[i + 1];
      if (!next || !/^\s*([-*+]|\d+[.)])\s+/.test(next) || indentOf(next) < baseIndent) break;
      i += 1;
      continue;
    }
    const marker = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
    if (!marker) break;

    const indent = indentOf(line);
    if (indent < baseIndent) break;
    if (indent >= baseIndent + 2 && items.length > 0) {
      const nested = renderListAt(lines, i);
      items[items.length - 1] += nested.html;
      i = nested.next;
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line) !== ordered) break;

    let text = marker[2];
    const task = text.match(/^\[([ xX])\]\s+(.*)$/);
    let prefix = "";
    if (task) {
      prefix = task[1].toLowerCase() === "x" ? "☑ " : "☐ ";
      text = task[2];
    }
    items.push(`<li><p>${prefix}${renderInline(text)}</p>`);
    i += 1;

    // Lazy continuation lines belong to the item we just opened.
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      indentOf(lines[i]) >= baseIndent + 2
    ) {
      items[items.length - 1] += ` ${renderInline(lines[i].trim())}`;
      i += 1;
    }
  }

  const tag = ordered ? "ol" : "ul";
  const html = `<${tag}>${items.map((item) => `${item}</li>`).join("")}</${tag}>`;
  return { html, next: i };
}

/* ────────────────────────────────────────────────────────────────────────── */
/* ProseMirror JSON -> Markdown                                               */
/* ────────────────────────────────────────────────────────────────────────── */

interface PMMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  text?: string;
  marks?: PMMark[];
}

function escapePipes(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n+/g, " ");
}

function serializeText(node: PMNode): string {
  let text = node.text ?? "";
  if (!node.marks?.length) return text;

  // `code` wins outright: emphasis inside a code span is literal text.
  if (node.marks.some((m) => m.type === "code")) {
    return `\`${text}\``;
  }
  for (const mark of node.marks) {
    switch (mark.type) {
      case "bold":
      case "strong":
        text = `**${text}**`;
        break;
      case "italic":
      case "em":
        text = `*${text}*`;
        break;
      case "strike":
        text = `~~${text}~~`;
        break;
      case "underline":
        // Markdown has no underline; bold is the closest faithful rendering.
        text = `**${text}**`;
        break;
      case "link": {
        const href = String(mark.attrs?.href ?? "");
        if (href) text = `[${text}](${href})`;
        break;
      }
      default:
        break;
    }
  }
  return text;
}

function serializeInline(nodes: PMNode[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      if (node.type === "text") return serializeText(node);
      if (node.type === "hardBreak") return "  \n";
      if (node.content) return serializeInline(node.content);
      return "";
    })
    .join("");
}

function serializeList(node: PMNode, depth: number, ordered: boolean): string {
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  let index = Number(node.attrs?.start ?? 1) || 1;

  for (const item of node.content ?? []) {
    if (item.type !== "listItem" && item.type !== "taskItem") continue;
    const marker = ordered ? `${index}. ` : "- ";
    index += 1;

    const parts: string[] = [];
    const nested: string[] = [];
    for (const child of item.content ?? []) {
      if (child.type === "bulletList") nested.push(serializeList(child, depth + 1, false));
      else if (child.type === "orderedList") nested.push(serializeList(child, depth + 1, true));
      else parts.push(serializeBlock(child, depth + 1).trim());
    }

    const head = parts.join(" ").trim();
    const checkbox =
      item.type === "taskItem" ? (item.attrs?.checked ? "[x] " : "[ ] ") : "";
    lines.push(`${indent}${marker}${checkbox}${head}`);
    for (const block of nested) if (block.trim()) lines.push(block);
  }
  return lines.join("\n");
}

function serializeTable(node: PMNode): string {
  const rows = (node.content ?? []).filter((r) => r.type === "tableRow");
  if (!rows.length) return "";

  const grid = rows.map((row) =>
    (row.content ?? []).map((cell) => ({
      header: cell.type === "tableHeader",
      text: escapePipes(
        (cell.content ?? []).map((block) => serializeBlock(block, 0).trim()).join(" "),
      ).trim(),
      align: String(
        (cell.attrs as Record<string, unknown> | undefined)?.textAlign ?? "left",
      ),
    })),
  );

  const width = Math.max(...grid.map((row) => row.length));
  const firstIsHeader = grid[0].some((cell) => cell.header);
  const headerCells = firstIsHeader
    ? grid[0]
    : Array.from({ length: width }, () => ({ header: true, text: "", align: "left" }));
  const bodyRows = firstIsHeader ? grid.slice(1) : grid;

  const pad = (row: { text: string }[]) =>
    Array.from({ length: width }, (_, i) => row[i]?.text || " ").join(" | ");

  const delimiter = Array.from({ length: width }, (_, i) => {
    switch (headerCells[i]?.align) {
      case "center":
        return ":---:";
      case "right":
        return "---:";
      default:
        return ":---";
    }
  }).join(" | ");

  const lines = [`| ${pad(headerCells)} |`, `| ${delimiter} |`];
  for (const row of bodyRows) lines.push(`| ${pad(row)} |`);
  return lines.join("\n");
}

function serializeBlock(node: PMNode, depth: number): string {
  switch (node.type) {
    case "doc":
      return (node.content ?? [])
        .map((child) => serializeBlock(child, depth))
        .filter((chunk) => chunk.trim())
        .join("\n\n");

    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level ?? 2), 1), 6);
      return `${"#".repeat(level)} ${serializeInline(node.content).trim()}`;
    }

    case "paragraph":
      return serializeInline(node.content).trim();

    case "bulletList":
      return serializeList(node, depth, false);

    case "orderedList":
      return serializeList(node, depth, true);

    case "taskList":
      return serializeList(node, depth, false);

    case "blockquote": {
      const inner = (node.content ?? [])
        .map((child) => serializeBlock(child, depth))
        .join("\n\n");
      const variant = node.attrs?.callout ? `[!${String(node.attrs.callout).toUpperCase()}]\n` : "";
      return (variant + inner)
        .split("\n")
        .map((line) => `> ${line}`.trimEnd())
        .join("\n");
    }

    case "codeBlock": {
      const language = String(node.attrs?.language ?? "");
      const body = (node.content ?? []).map((c) => c.text ?? "").join("");
      return `\`\`\`${language}\n${body}\n\`\`\``;
    }

    case "mermaid": {
      const code = String(node.attrs?.code ?? "").trim();
      return code ? `\`\`\`mermaid\n${code}\n\`\`\`` : "";
    }

    case "table":
      return serializeTable(node);

    case "horizontalRule":
      return "---";

    case "image": {
      const src = String(node.attrs?.src ?? "");
      const alt = String(node.attrs?.alt ?? "");
      return src ? `![${alt}](${src})` : "";
    }

    case "text":
      return serializeText(node);

    default:
      // Unknown node: keep its children rather than dropping content.
      return (node.content ?? []).map((child) => serializeBlock(child, depth)).join("\n\n");
  }
}

/** Serialize a TipTap document (`editor.getJSON()`) back to Markdown. */
export function proseMirrorToMarkdown(doc: unknown): string {
  if (!doc || typeof doc !== "object") return "";
  const markdown = serializeBlock(doc as PMNode, 0);
  return markdown.replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Outline                                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

export interface OutlineEntry {
  id: string;
  level: number;
  text: string;
}

/** Headings for the document navigation rail, skipping fenced code. */
export function extractOutline(markdown: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const seen = new Map<string, number>();
  let inFence = false;

  for (const line of (markdown || "").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;

    const text = match[2].replace(/[*_`~]/g, "").trim();
    if (!text) continue;

    const base =
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, "")
        .trim()
        .replace(/\s+/g, "-")
        .slice(0, 60) || "section";
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);

    entries.push({
      id: count ? `${base}-${count + 1}` : base,
      level: match[1].length,
      text,
    });
  }
  return entries;
}

/** Rough page estimate for the canvas status bar. */
export function estimatePages(markdown: string): number {
  const words = (markdown.match(/\S+/g) ?? []).length;
  return Math.max(1, Math.ceil(words / 450));
}
