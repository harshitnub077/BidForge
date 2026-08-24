"""
PDF renderer: Document -> HTML/CSS -> WeasyPrint.

Everything is driven off the block list from `document_model`, which is the same
input `docx_renderer` consumes. That is what keeps the two exports looking like
the same document rather than two different interpretations of some Markdown.

WeasyPrint's C dependencies (pango, gobject) are imported lazily so a machine
without them still boots the API -- the failure surfaces as a 503 on export
rather than a crash at startup.
"""

from __future__ import annotations

import asyncio
import html
import re
from typing import Iterable, Optional

from services.document_model import (
    Callout,
    CodeBlock,
    Diagram,
    Divider,
    Document,
    Heading,
    ListBlock,
    PageBreak,
    Paragraph,
    ProposalMeta,
    Span,
    Table,
    parse_document,
    spans_to_text,
)

# ─────────────────────────────────────────────────────────────────────────────
# Design tokens -- kept in sync with docx_renderer.THEME
# ─────────────────────────────────────────────────────────────────────────────

INK = "#18181b"
INK_MUTED = "#52525b"
INK_FAINT = "#71717a"
RULE = "#e4e4e7"
RULE_STRONG = "#d4d4d8"
SURFACE = "#fafafa"
SURFACE_ALT = "#f4f4f5"
ACCENT = "#059669"
ACCENT_SOFT = "#ecfdf5"

FONT_HEAD = '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", "DejaVu Sans", sans-serif'
FONT_BODY = 'Georgia, Charter, "Liberation Serif", "DejaVu Serif", "Times New Roman", serif'
FONT_MONO = '"SF Mono", Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace'

CALLOUT_STYLES = {
    "important": ("#b45309", "#fffbeb", "Important"),
    "warning": ("#b91c1c", "#fef2f2", "Warning"),
    "caution": ("#b91c1c", "#fef2f2", "Caution"),
    "tip": (ACCENT, ACCENT_SOFT, "Tip"),
    "note": ("#1d4ed8", "#eff6ff", "Note"),
    "quote": (RULE_STRONG, SURFACE, ""),
}


def _esc(text: str) -> str:
    return html.escape(text, quote=True)


def _css_str(value: str) -> str:
    """Escape a Python string for embedding in a CSS `content:` literal."""
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


# ─────────────────────────────────────────────────────────────────────────────
# Inline + block rendering
# ─────────────────────────────────────────────────────────────────────────────


def _render_spans(spans: Iterable[Span]) -> str:
    out: list[str] = []
    for s in spans:
        text = _esc(s.text)
        if s.code:
            out.append(f"<code>{text}</code>")
            continue
        if s.bold:
            text = f"<strong>{text}</strong>"
        if s.italic:
            text = f"<em>{text}</em>"
        if s.strike:
            text = f"<s>{text}</s>"
        if s.href:
            href = _esc(s.href)
            scheme_ok = re.match(r"^(https?:|mailto:|tel:|#)", s.href, re.I)
            if scheme_ok:
                text = f'<a href="{href}">{text}</a>'
        out.append(text)
    return "".join(out) or "&#160;"


def _render_list(block: ListBlock) -> str:
    tag = "ol" if block.ordered else "ul"
    items: list[str] = []
    for item in block.items:
        inner = _render_spans(item.spans)
        if item.checked is not None:
            mark = "&#9745;" if item.checked else "&#9744;"
            inner = f'<span class="task">{mark}</span> {inner}'
        nested = "".join(_render_list(child) for child in item.children)
        items.append(f"<li>{inner}{nested}</li>")
    cls = ' class="task-list"' if any(i.checked is not None for i in block.items) else ""
    return f"<{tag}{cls}>{''.join(items)}</{tag}>"


def _render_table(block: Table) -> str:
    cols = len(block.header) or (len(block.rows[0]) if block.rows else 0)
    if not cols:
        return ""
    aligns = (block.aligns + ["left"] * cols)[:cols]

    head = "".join(
        f'<th class="ta-{aligns[i]}">{_render_spans(cell)}</th>'
        for i, cell in enumerate(block.header)
    )
    body_rows: list[str] = []
    for row in block.rows:
        cells = "".join(
            f'<td class="ta-{aligns[i] if i < cols else "left"}">{_render_spans(cell)}</td>'
            for i, cell in enumerate(row[:cols])
        )
        body_rows.append(f"<tr>{cells}</tr>")

    caption = f"<caption>{_esc(block.caption)}</caption>" if block.caption else ""
    return (
        f'<div class="table-wrap"><table>{caption}'
        f"<thead><tr>{head}</tr></thead>"
        f"<tbody>{''.join(body_rows)}</tbody></table></div>"
    )


def _render_callout(block: Callout) -> str:
    border, background, default_label = CALLOUT_STYLES.get(
        block.variant, CALLOUT_STYLES["quote"]
    )
    label = block.title or default_label
    head = (
        f'<p class="callout-label">{_esc(label)}</p>' if label else ""
    )
    body = _render_blocks(block.blocks)
    return (
        f'<aside class="callout callout-{_esc(block.variant)}" '
        f'style="border-left-color:{border};background:{background}">'
        f"{head}{body}</aside>"
    )


def _render_diagram(block: Diagram, counter: dict) -> str:
    if not block.png_base64:
        # The client could not rasterise this diagram. Every diagram the pipeline
        # emits is paired with an equivalent table, so dropping it loses no
        # information and beats dumping mermaid source into a client-facing PDF.
        return ""
    counter["n"] += 1
    src = block.png_base64
    if not src.startswith("data:"):
        src = f"data:image/png;base64,{src}"
    caption = block.alt or "Diagram"
    return (
        f'<figure class="diagram">'
        f'<img src="{_esc(src)}" alt="{_esc(caption)}" />'
        f'<figcaption>Figure {counter["n"]} &mdash; {_esc(caption)}</figcaption>'
        f"</figure>"
    )


def _render_blocks(blocks: list, counter: Optional[dict] = None) -> str:
    counter = counter if counter is not None else {"n": 0}
    out: list[str] = []
    for b in blocks:
        if isinstance(b, Heading):
            level = min(max(b.level, 1), 6)
            anchor = f' id="{_esc(b.anchor)}"' if b.anchor else ""
            out.append(f"<h{level}{anchor}>{_render_spans(b.spans)}</h{level}>")
        elif isinstance(b, Paragraph):
            out.append(f"<p>{_render_spans(b.spans)}</p>")
        elif isinstance(b, ListBlock):
            out.append(_render_list(b))
        elif isinstance(b, Table):
            out.append(_render_table(b))
        elif isinstance(b, Callout):
            out.append(_render_callout(b))
        elif isinstance(b, Diagram):
            out.append(_render_diagram(b, counter))
        elif isinstance(b, CodeBlock):
            out.append(f"<pre><code>{_esc(b.text)}</code></pre>")
        elif isinstance(b, Divider):
            out.append("<hr />")
        elif isinstance(b, PageBreak):
            out.append('<div class="page-break"></div>')
    return "\n".join(out)


# ─────────────────────────────────────────────────────────────────────────────
# Cover page + table of contents
# ─────────────────────────────────────────────────────────────────────────────


def _render_cover(meta: ProposalMeta) -> str:
    rows: list[str] = []

    def row(label: str, value: str) -> None:
        if value:
            rows.append(
                f'<div class="cover-row">'
                f'<span class="cover-key">{_esc(label)}</span>'
                f'<span class="cover-val">{_esc(value)}</span></div>'
            )

    row("Prepared for", meta.client_name)
    row("Prepared by", meta.org_name)
    row("Date", meta.proposal_date)
    row("Reference", meta.reference)

    contact_bits = [b for b in (meta.contact_name, meta.contact_email, meta.contact_phone) if b]
    row("Contact", "  ·  ".join(contact_bits))

    return f"""
<section class="cover">
  <div class="cover-top">
    <div class="cover-brand">{_esc(meta.org_name)}</div>
    <div class="cover-class">{_esc(meta.classification)}</div>
  </div>
  <div class="cover-main">
    <p class="cover-eyebrow">Proposal</p>
    <h1 class="cover-title">{_esc(meta.document_title)}</h1>
    <div class="cover-rule"></div>
    <p class="cover-client">Prepared for {_esc(meta.client_name)}</p>
  </div>
  <div class="cover-meta">{''.join(rows)}</div>
  <div class="cover-foot">
    <span>{_esc(meta.org_name)}</span>
    <span>{_esc(meta.classification)}</span>
  </div>
</section>
<div class="page-break"></div>
"""


def _render_toc(doc: Document) -> str:
    entries = [h for h in doc.outline if h.level in (2, 3)]
    if len(entries) < 3:
        return ""
    items = "".join(
        f'<li class="toc-l{h.level}"><a href="#{_esc(h.anchor)}">'
        f"{_esc(spans_to_text(h.spans))}</a></li>"
        for h in entries
    )
    return (
        f'<section class="toc"><h2 class="toc-head">Contents</h2>'
        f"<ul>{items}</ul></section>"
        f'<div class="page-break"></div>'
    )


# ─────────────────────────────────────────────────────────────────────────────
# Stylesheet
# ─────────────────────────────────────────────────────────────────────────────


def build_css(meta: ProposalMeta) -> str:
    header_left = _css_str(meta.client_name or "")
    header_right = _css_str(meta.classification or "")
    footer_left = _css_str(meta.document_title[:70])
    footer_right = _css_str(meta.org_name or "")

    return f"""
@page {{
  size: A4;
  margin: 24mm 18mm 20mm 18mm;

  @top-left {{
    content: "{header_left}";
    font-family: {FONT_HEAD};
    font-size: 7.5pt;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: {INK_FAINT};
    padding-bottom: 4mm;
  }}
  @top-right {{
    content: "{header_right}";
    font-family: {FONT_HEAD};
    font-size: 7.5pt;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: {INK_FAINT};
    padding-bottom: 4mm;
  }}
  @bottom-left {{
    content: "{footer_left}";
    font-family: {FONT_HEAD};
    font-size: 7pt;
    color: {INK_FAINT};
    padding-top: 4mm;
  }}
  @bottom-center {{
    content: counter(page) " / " counter(pages);
    font-family: {FONT_HEAD};
    font-size: 7.5pt;
    color: {INK_MUTED};
    padding-top: 4mm;
  }}
  @bottom-right {{
    content: "{footer_right}";
    font-family: {FONT_HEAD};
    font-size: 7pt;
    color: {INK_FAINT};
    padding-top: 4mm;
  }}
}}

/* The cover carries its own furniture, so blank out the running boxes. */
@page cover {{
  margin: 0;
  @top-left {{ content: none; }}
  @top-right {{ content: none; }}
  @bottom-left {{ content: none; }}
  @bottom-center {{ content: none; }}
  @bottom-right {{ content: none; }}
}}

* {{ box-sizing: border-box; }}

html {{
  font-family: {FONT_BODY};
  font-size: 10.5pt;
  line-height: 1.62;
  color: {INK};
}}
body {{ margin: 0; padding: 0; }}

/* ── Cover ───────────────────────────────────────────────────────────────── */
.cover {{
  page: cover;
  height: 297mm;
  padding: 24mm 20mm 18mm 20mm;
  display: flex;
  flex-direction: column;
  border-top: 6mm solid {INK};
}}
.cover-top {{
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-family: {FONT_HEAD};
  font-size: 8pt;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: {INK_MUTED};
  padding-bottom: 6mm;
  border-bottom: 0.4pt solid {RULE};
}}
.cover-brand {{ font-weight: 700; color: {INK}; letter-spacing: 0.2em; }}
.cover-class {{ color: {ACCENT}; font-weight: 700; }}
.cover-main {{ flex: 1; padding-top: 46mm; }}
.cover-eyebrow {{
  font-family: {FONT_HEAD};
  font-size: 8.5pt;
  font-weight: 700;
  letter-spacing: 0.28em;
  text-transform: uppercase;
  color: {ACCENT};
  margin: 0 0 6mm 0;
}}
.cover-title {{
  font-family: {FONT_HEAD};
  font-size: 32pt;
  font-weight: 700;
  line-height: 1.14;
  letter-spacing: -0.018em;
  color: {INK};
  margin: 0;
  max-width: 150mm;
}}
.cover-rule {{
  width: 28mm;
  height: 1.6mm;
  background: {ACCENT};
  margin: 10mm 0 8mm 0;
}}
.cover-client {{
  font-family: {FONT_HEAD};
  font-size: 13pt;
  color: {INK_MUTED};
  margin: 0;
}}
.cover-meta {{ border-top: 0.4pt solid {RULE}; padding-top: 7mm; }}
.cover-row {{ display: flex; padding: 1.6mm 0; font-size: 9.5pt; }}
.cover-key {{
  font-family: {FONT_HEAD};
  font-size: 7.5pt;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: {INK_FAINT};
  width: 34mm;
  flex: none;
  padding-top: 0.6mm;
}}
.cover-val {{ color: {INK}; }}
.cover-foot {{
  display: flex;
  justify-content: space-between;
  font-family: {FONT_HEAD};
  font-size: 7pt;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: {INK_FAINT};
  padding-top: 8mm;
}}

/* ── Table of contents ───────────────────────────────────────────────────── */
.toc-head {{
  font-family: {FONT_HEAD};
  font-size: 16pt;
  letter-spacing: -0.01em;
  border-bottom: 1.2pt solid {INK};
  padding-bottom: 3mm;
  margin: 0 0 7mm 0;
}}
.toc ul {{ list-style: none; margin: 0; padding: 0; }}
.toc li {{
  font-family: {FONT_HEAD};
  font-size: 10pt;
  padding: 2.1mm 0;
  border-bottom: 0.3pt dotted {RULE};
}}
.toc li.toc-l3 {{
  padding-left: 8mm;
  font-size: 9pt;
  color: {INK_MUTED};
  border-bottom: none;
  padding-top: 1.1mm;
  padding-bottom: 1.1mm;
}}
.toc a {{ color: inherit; text-decoration: none; }}
.toc a::after {{
  content: " " leader(".") " " target-counter(attr(href), page);
  color: {INK_MUTED};
  font-variant-numeric: tabular-nums;
}}

/* ── Headings ────────────────────────────────────────────────────────────── */
h1, h2, h3, h4, h5, h6 {{
  font-family: {FONT_HEAD};
  color: {INK};
  break-after: avoid;
  break-inside: avoid;
  letter-spacing: -0.012em;
}}
h1 {{ font-size: 21pt; font-weight: 700; margin: 0 0 5mm 0; }}
h2 {{
  font-size: 15pt;
  font-weight: 700;
  margin: 11mm 0 4mm 0;
  padding-bottom: 2.4mm;
  border-bottom: 1pt solid {INK};
}}
h2:first-of-type {{ margin-top: 0; }}
h3 {{ font-size: 11.5pt; font-weight: 700; margin: 7mm 0 2.4mm 0; color: #27272a; }}
h4 {{
  font-size: 9.5pt;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: {INK_MUTED};
  margin: 5.5mm 0 2mm 0;
}}
h5, h6 {{ font-size: 9.5pt; font-weight: 700; margin: 4.5mm 0 1.6mm 0; }}

/* ── Text ────────────────────────────────────────────────────────────────── */
p {{ margin: 0 0 3.4mm 0; orphans: 3; widows: 3; text-align: justify; hyphens: auto; }}
strong {{ font-weight: 700; color: #0f0f12; }}
em {{ font-style: italic; }}
a {{ color: #047857; text-decoration: none; border-bottom: 0.3pt solid #a7f3d0; }}
code {{
  font-family: {FONT_MONO};
  font-size: 8.6pt;
  background: {SURFACE_ALT};
  border: 0.3pt solid {RULE};
  border-radius: 2pt;
  padding: 0.2mm 1.1mm;
}}
pre {{
  font-family: {FONT_MONO};
  font-size: 8.4pt;
  line-height: 1.5;
  background: #fbfbfc;
  border: 0.4pt solid {RULE};
  border-left: 1.2mm solid {RULE_STRONG};
  border-radius: 2pt;
  padding: 3.4mm 4mm;
  margin: 4mm 0;
  white-space: pre-wrap;
  break-inside: avoid;
}}
pre code {{ background: none; border: none; padding: 0; font-size: inherit; }}
hr {{ border: none; border-top: 0.4pt solid {RULE}; margin: 8mm 0; }}

ul, ol {{ margin: 0 0 3.8mm 0; padding-left: 6.5mm; }}
li {{ margin: 0 0 1.5mm 0; padding-left: 0.6mm; }}
li > ul, li > ol {{ margin: 1.5mm 0 0 0; }}
ul {{ list-style-type: square; }}
ul li::marker {{ color: {ACCENT}; }}
ol li::marker {{ font-family: {FONT_HEAD}; font-weight: 700; color: {INK_MUTED}; font-size: 9pt; }}
.task-list {{ list-style: none; padding-left: 1mm; }}
.task {{ color: {ACCENT}; font-weight: 700; }}

/* ── Tables ──────────────────────────────────────────────────────────────── */
.table-wrap {{ margin: 5mm 0 6mm 0; }}
table {{
  width: 100%;
  border-collapse: collapse;
  font-family: {FONT_HEAD};
  font-size: 8.8pt;
  line-height: 1.45;
}}
caption {{
  caption-side: top;
  text-align: left;
  font-size: 8pt;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: {INK_MUTED};
  padding-bottom: 2mm;
}}
thead {{ display: table-header-group; }}
th {{
  background: {INK};
  color: #ffffff;
  font-weight: 700;
  font-size: 7.8pt;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  text-align: left;
  padding: 2.6mm 3mm;
  border: 0.3pt solid {INK};
}}
td {{
  padding: 2.4mm 3mm;
  border: 0.3pt solid {RULE};
  vertical-align: top;
  color: #27272a;
}}
tbody tr:nth-child(even) td {{ background: {SURFACE}; }}
tr {{ break-inside: avoid; }}
.ta-left {{ text-align: left; }}
.ta-center {{ text-align: center; }}
.ta-right {{ text-align: right; font-variant-numeric: tabular-nums; }}

/* ── Callouts ────────────────────────────────────────────────────────────── */
.callout {{
  border-left: 1.4mm solid {RULE_STRONG};
  border-radius: 0 2pt 2pt 0;
  padding: 3.6mm 4.4mm 1.4mm 4.4mm;
  margin: 5mm 0;
  break-inside: avoid;
  font-size: 9.8pt;
}}
.callout p {{ margin-bottom: 2.2mm; text-align: left; }}
.callout p:last-child {{ margin-bottom: 0; }}
.callout ul, .callout ol {{ margin-bottom: 2mm; }}
.callout-label {{
  font-family: {FONT_HEAD};
  font-size: 7.6pt;
  font-weight: 700;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  margin: 0 0 1.8mm 0 !important;
  color: {INK_MUTED};
}}
.callout-quote {{ font-style: italic; color: #3f3f46; }}

/* ── Figures ─────────────────────────────────────────────────────────────── */
.diagram {{
  margin: 6mm 0;
  padding: 4mm;
  border: 0.4pt solid {RULE};
  border-radius: 3pt;
  background: #ffffff;
  break-inside: avoid;
  text-align: center;
}}
.diagram img {{ max-width: 100%; max-height: 150mm; }}
figcaption {{
  font-family: {FONT_HEAD};
  font-size: 7.8pt;
  color: {INK_MUTED};
  padding-top: 3mm;
  letter-spacing: 0.02em;
}}

.page-break {{ break-after: page; }}
"""


# ─────────────────────────────────────────────────────────────────────────────
# Public API
# ─────────────────────────────────────────────────────────────────────────────


def build_html(doc: Document) -> tuple[str, dict]:
    """Render a Document to a standalone HTML string. Returns (html, stats)."""
    counter = {"n": 0}
    body = _render_blocks(doc.blocks, counter)
    cover = _render_cover(doc.meta) if doc.meta.include_cover else ""
    toc = _render_toc(doc) if doc.meta.include_toc else ""

    diagrams = doc.diagrams()
    stats = {
        "diagrams_total": len(diagrams),
        "diagrams_embedded": counter["n"],
        "headings": len(doc.outline),
    }

    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>{_esc(doc.meta.document_title)}</title>
<style>{build_css(doc.meta)}</style>
</head>
<body>
{cover}
{toc}
<main>{body}</main>
</body>
</html>"""
    return page, stats


def _render_sync(doc: Document) -> tuple[bytes, dict]:
    from weasyprint import HTML  # lazy: needs pango/gobject at import time

    page_html, stats = build_html(doc)
    pdf = HTML(string=page_html).write_pdf()
    return pdf, stats


async def render_proposal_document(
    markdown_content: str,
    meta: ProposalMeta,
    images: Optional[list[dict]] = None,
) -> tuple[bytes, dict]:
    """Render proposal Markdown to PDF bytes. Returns (pdf_bytes, stats)."""
    doc = parse_document(markdown_content, meta, images)
    return await asyncio.to_thread(_render_sync, doc)


async def render_proposal_pdf(
    markdown_content: str,
    client_name: str = "Client",
    rfp_title: str = "Proposal",
    org_name: str = "BidForge",
    proposal_date: str = "",
) -> bytes:
    """Backwards-compatible entry point for the original export endpoint."""
    meta = ProposalMeta(
        client_name=client_name,
        rfp_title=rfp_title,
        org_name=org_name,
        proposal_date=proposal_date,
    )
    pdf, _ = await render_proposal_document(markdown_content, meta)
    return pdf
