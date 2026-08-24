"""
DOCX renderer: Document -> python-docx OOXML.

Deliberately not a HTML-to-Word conversion. Those produce files where every
paragraph carries inline formatting and nothing is editable in Word's own terms.
This builds real Word constructs instead:

  * built-in Heading 1-3 styles (restyled to brand) so the TOC field and the
    navigation pane work
  * a live { TOC } field Word populates with real page numbers on open
  * PAGE / NUMPAGES field codes in the footer
  * tables with a repeating header row and cantSplit rows
  * callouts as shaded single-cell tables, which is the only construct Word
    renders consistently as a boxed aside

Design tokens mirror `pdf_renderer` so the two outputs read as one document.
"""

from __future__ import annotations

import asyncio
import base64
import re
from io import BytesIO
from typing import Iterable, Optional

from docx import Document as DocxDocument
from docx.enum.section import WD_SECTION_START
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Emu, Inches, Mm, Pt, RGBColor

from services.document_model import (
    Callout,
    CodeBlock,
    Diagram,
    Divider,
    Document,
    Heading,
    ListBlock,
    PageBreak,
    Paragraph as MdParagraph,
    ProposalMeta,
    Span,
    Table as MdTable,
    parse_document,
    spans_to_text,
)

# ─────────────────────────────────────────────────────────────────────────────
# Theme -- mirrors pdf_renderer
# ─────────────────────────────────────────────────────────────────────────────

INK = "18181B"
INK_SOFT = "27272A"
INK_MUTED = "52525B"
INK_FAINT = "71717A"
RULE = "E4E4E7"
RULE_STRONG = "D4D4D8"
SURFACE = "FAFAFA"
SURFACE_ALT = "F4F4F5"
ACCENT = "059669"
WHITE = "FFFFFF"

FONT_HEAD = "Arial"
FONT_BODY = "Georgia"
FONT_MONO = "Consolas"

CALLOUT_STYLES = {
    "important": ("B45309", "FFFBEB", "Important"),
    "warning": ("B91C1C", "FEF2F2", "Warning"),
    "caution": ("B91C1C", "FEF2F2", "Caution"),
    "tip": (ACCENT, "ECFDF5", "Tip"),
    "note": ("1D4ED8", "EFF6FF", "Note"),
    "quote": (RULE_STRONG, SURFACE, ""),
}

# A4 minus 18mm side margins.
CONTENT_WIDTH = Mm(210 - 36)
BULLET_GLYPHS = ["▪", "–", "·"]


# ─────────────────────────────────────────────────────────────────────────────
# Low-level OOXML helpers
# ─────────────────────────────────────────────────────────────────────────────


def _shade(element, fill: str) -> None:
    """Apply a solid background fill to a cell or paragraph properties element."""
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    element.append(shd)


def _cell_shade(cell, fill: str) -> None:
    _shade(cell._tc.get_or_add_tcPr(), fill)


def _borders(
    element,
    *,
    top: Optional[tuple[str, int]] = None,
    bottom: Optional[tuple[str, int]] = None,
    left: Optional[tuple[str, int]] = None,
    right: Optional[tuple[str, int]] = None,
    tag: str = "w:pBdr",
) -> None:
    """Set borders as (hex_colour, eighths_of_a_point) per edge; None = 'nil'."""
    existing = element.find(qn(tag))
    if existing is not None:
        element.remove(existing)
    bdr = OxmlElement(tag)
    for name, spec in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        edge = OxmlElement(f"w:{name}")
        if spec is None:
            edge.set(qn("w:val"), "nil")
        else:
            colour, size = spec
            edge.set(qn("w:val"), "single")
            edge.set(qn("w:sz"), str(size))
            edge.set(qn("w:space"), "0")
            edge.set(qn("w:color"), colour)
        bdr.append(edge)
    element.append(bdr)


def _paragraph_borders(paragraph, **kw) -> None:
    _borders(paragraph._p.get_or_add_pPr(), tag="w:pBdr", **kw)


def _cell_borders(cell, **kw) -> None:
    _borders(cell._tc.get_or_add_tcPr(), tag="w:tcBorders", **kw)


def _cell_margins(cell, top=100, left=140, bottom=100, right=140) -> None:
    tcPr = cell._tc.get_or_add_tcPr()
    mar = OxmlElement("w:tcMar")
    for name, value in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        node = OxmlElement(f"w:{name}")
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")
        mar.append(node)
    tcPr.append(mar)


def _no_table_borders(table) -> None:
    tblPr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        node = OxmlElement(f"w:{edge}")
        node.set(qn("w:val"), "nil")
        borders.append(node)
    tblPr.append(borders)


def _repeat_header(row) -> None:
    trPr = row._tr.get_or_add_trPr()
    header = OxmlElement("w:tblHeader")
    header.set(qn("w:val"), "true")
    trPr.append(header)


def _cant_split(row) -> None:
    trPr = row._tr.get_or_add_trPr()
    trPr.append(OxmlElement("w:cantSplit"))


def _row_height(row, mm_value: float, exact: bool = True) -> None:
    trPr = row._tr.get_or_add_trPr()
    trHeight = OxmlElement("w:trHeight")
    trHeight.set(qn("w:hRule"), "exact" if exact else "atLeast")
    trHeight.set(qn("w:val"), str(int(Mm(mm_value).twips)))
    trPr.append(trHeight)


def _add_field(paragraph, instruction: str, placeholder: str = "", dirty: bool = True):
    """Insert a Word field code (PAGE, NUMPAGES, TOC, ...)."""
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    if dirty:
        begin.set(qn("w:dirty"), "true")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = instruction
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    text = OxmlElement("w:t")
    text.text = placeholder
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    for node in (begin, instr, separate, text, end):
        run._r.append(node)
    return run


def _add_hyperlink(paragraph, url: str, text: str, *, bold=False, italic=False) -> None:
    from docx.opc.constants import RELATIONSHIP_TYPE as RT

    r_id = paragraph.part.relate_to(url, RT.HYPERLINK, is_external=True)
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), r_id)

    run = OxmlElement("w:r")
    rPr = OxmlElement("w:rPr")
    colour = OxmlElement("w:color")
    colour.set(qn("w:val"), "047857")
    rPr.append(colour)
    underline = OxmlElement("w:u")
    underline.set(qn("w:val"), "single")
    rPr.append(underline)
    if bold:
        rPr.append(OxmlElement("w:b"))
    if italic:
        rPr.append(OxmlElement("w:i"))
    run.append(rPr)

    node = OxmlElement("w:t")
    node.set(qn("xml:space"), "preserve")
    node.text = text
    run.append(node)
    link.append(run)
    paragraph._p.append(link)


def _enable_hyphenation(document) -> None:
    """Justified body copy needs hyphenation or it develops rivers of whitespace."""
    settings = document.settings.element
    for tag, value in (("w:autoHyphenation", "true"), ("w:hyphenationZone", "284")):
        node = OxmlElement(tag)
        node.set(qn("w:val"), value)
        settings.append(node)


# ─────────────────────────────────────────────────────────────────────────────
# Styles
# ─────────────────────────────────────────────────────────────────────────────


def _configure_styles(document) -> None:
    styles = document.styles

    normal = styles["Normal"]
    normal.font.name = FONT_BODY
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor.from_string(INK)
    pf = normal.paragraph_format
    pf.space_after = Pt(7)
    pf.line_spacing = 1.32
    pf.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    # East-Asian font fallback, otherwise Word substitutes something arbitrary.
    rpr = normal.element.get_or_add_rPr()
    rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn("w:eastAsia"), FONT_BODY)

    heading_specs = [
        ("Heading 1", 21, True, INK, 0, 10, False),
        ("Heading 2", 15, True, INK, 22, 7, True),
        ("Heading 3", 11.5, True, INK_SOFT, 14, 5, False),
        ("Heading 4", 9.5, True, INK_MUTED, 11, 4, False),
    ]
    for name, size, bold, colour, before, after, rule in heading_specs:
        try:
            style = styles[name]
        except KeyError:
            continue
        style.font.name = FONT_HEAD
        style.font.size = Pt(size)
        style.font.bold = bold
        style.font.italic = False
        style.font.color.rgb = RGBColor.from_string(colour)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
        style.paragraph_format.keep_with_next = True
        style.paragraph_format.page_break_before = False
        if name == "Heading 4":
            style.font.all_caps = True
        if rule:
            # A rule under every H2, matching the PDF. Applied to the style's own
            # pPr so it travels with the style rather than each paragraph.
            _borders(style.element.get_or_add_pPr(), tag="w:pBdr", bottom=(INK, 8))


# ─────────────────────────────────────────────────────────────────────────────
# Inline runs
# ─────────────────────────────────────────────────────────────────────────────


def _write_spans(paragraph, spans: Iterable[Span], *, base_font: str = FONT_BODY, size: Optional[float] = None) -> None:
    for span in spans:
        if span.href and re.match(r"^(https?:|mailto:|tel:)", span.href, re.I):
            _add_hyperlink(paragraph, span.href, span.text, bold=span.bold, italic=span.italic)
            continue
        run = paragraph.add_run(span.text)
        run.bold = span.bold
        run.italic = span.italic
        if span.strike:
            run.font.strike = True
        if span.code:
            run.font.name = FONT_MONO
            run.font.size = Pt((size or 10.5) - 1.6)
            run.font.color.rgb = RGBColor.from_string(INK_SOFT)
        else:
            run.font.name = base_font
            if size:
                run.font.size = Pt(size)
        if span.bold and not span.code:
            run.font.color.rgb = RGBColor.from_string(INK)


# ─────────────────────────────────────────────────────────────────────────────
# Block writers
# ─────────────────────────────────────────────────────────────────────────────


class _Sink:
    """Uniform append surface for the document body and for table cells."""

    def __init__(self, container, document, *, is_cell: bool = False):
        self.container = container
        self.document = document
        self.is_cell = is_cell
        self._used_first_cell_paragraph = False

    def paragraph(self, style: Optional[str] = None):
        if self.is_cell and not self._used_first_cell_paragraph:
            self._used_first_cell_paragraph = True
            para = self.container.paragraphs[0]
            if style:
                para.style = self.document.styles[style]
            return para
        return self.container.add_paragraph(style=style) if style else self.container.add_paragraph()

    def table(self, rows: int, cols: int):
        if self.is_cell:
            return self.container.add_table(rows=rows, cols=cols)
        return self.document.add_table(rows=rows, cols=cols)


def _write_paragraph(sink: _Sink, block: MdParagraph) -> None:
    para = sink.paragraph()
    _write_spans(para, block.spans)


def _write_heading(sink: _Sink, block: Heading) -> None:
    level = min(max(block.level, 1), 4)
    para = sink.paragraph(style=f"Heading {level}")
    _write_spans(para, block.spans, base_font=FONT_HEAD)
    for run in para.runs:
        run.font.name = FONT_HEAD
    _bookmark(para, block.anchor)


def _bookmark(paragraph, name: str) -> None:
    if not name:
        return
    ident = str(abs(hash(name)) % 900000 + 1000)
    start = OxmlElement("w:bookmarkStart")
    start.set(qn("w:id"), ident)
    start.set(qn("w:name"), f"_{re.sub(r'[^A-Za-z0-9_]', '_', name)}")
    end = OxmlElement("w:bookmarkEnd")
    end.set(qn("w:id"), ident)
    paragraph._p.insert(0, start)
    paragraph._p.append(end)


def _write_list(sink: _Sink, block: ListBlock, level: int = 0) -> None:
    """Manual bullets/numbers with hanging indents.

    Word's built-in List Number style shares one numbering definition across the
    document, so consecutive ordered lists continue counting instead of
    restarting. Rendering the markers ourselves keeps every list correct and
    matches the PDF exactly.
    """
    for index, item in enumerate(block.items, start=1):
        para = sink.paragraph()
        pf = para.paragraph_format
        pf.left_indent = Inches(0.26 + level * 0.24)
        pf.first_line_indent = Inches(-0.26)
        pf.space_after = Pt(3)
        pf.alignment = WD_ALIGN_PARAGRAPH.LEFT

        if item.checked is not None:
            marker = "☒  " if item.checked else "☐  "
            colour = ACCENT
        elif block.ordered:
            marker = f"{index}.\t"
            colour = INK_MUTED
        else:
            marker = f"{BULLET_GLYPHS[min(level, len(BULLET_GLYPHS) - 1)]}\t"
            colour = ACCENT

        marker_run = para.add_run(marker)
        marker_run.font.name = FONT_HEAD
        marker_run.font.size = Pt(9.5)
        marker_run.bold = True
        marker_run.font.color.rgb = RGBColor.from_string(colour)

        _write_spans(para, item.spans)
        for child in item.children:
            _write_list(sink, child, level + 1)


def _write_table(sink: _Sink, block: MdTable) -> None:
    cols = len(block.header) or (len(block.rows[0]) if block.rows else 0)
    if not cols:
        return

    table = sink.table(rows=1 + len(block.rows), cols=cols)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    aligns = (block.aligns + ["left"] * cols)[:cols]
    align_map = {
        "left": WD_ALIGN_PARAGRAPH.LEFT,
        "center": WD_ALIGN_PARAGRAPH.CENTER,
        "right": WD_ALIGN_PARAGRAPH.RIGHT,
    }

    header_row = table.rows[0]
    _repeat_header(header_row)
    _cant_split(header_row)
    for i, cell in enumerate(header_row.cells):
        _cell_shade(cell, INK)
        _cell_borders(cell, top=(INK, 6), bottom=(INK, 6), left=(INK, 6), right=(INK, 6))
        _cell_margins(cell)
        para = cell.paragraphs[0]
        para.paragraph_format.space_after = Pt(0)
        para.paragraph_format.alignment = align_map[aligns[i]]
        spans = block.header[i] if i < len(block.header) else []
        for span in spans:
            run = para.add_run(span.text)
            run.bold = True
            run.font.name = FONT_HEAD
            run.font.size = Pt(8)
            run.font.all_caps = True
            run.font.color.rgb = RGBColor.from_string(WHITE)

    for r, row_spans in enumerate(block.rows):
        row = table.rows[r + 1]
        _cant_split(row)
        banded = r % 2 == 1
        for c, cell in enumerate(row.cells):
            _cell_borders(
                cell, top=(RULE, 4), bottom=(RULE, 4), left=(RULE, 4), right=(RULE, 4)
            )
            _cell_margins(cell)
            if banded:
                _cell_shade(cell, SURFACE)
            para = cell.paragraphs[0]
            para.paragraph_format.space_after = Pt(0)
            para.paragraph_format.alignment = align_map[aligns[c]]
            spans = row_spans[c] if c < len(row_spans) else []
            _write_spans(para, spans, base_font=FONT_HEAD, size=8.8)

    spacer = sink.paragraph()
    spacer.paragraph_format.space_after = Pt(4)
    spacer.paragraph_format.space_before = Pt(0)


def _write_callout(sink: _Sink, block: Callout, document) -> None:
    border, fill, default_label = CALLOUT_STYLES.get(block.variant, CALLOUT_STYLES["quote"])
    label = block.title or default_label

    table = sink.table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    _no_table_borders(table)
    cell = table.rows[0].cells[0]
    cell.width = CONTENT_WIDTH
    _cell_shade(cell, fill)
    _cell_borders(cell, left=(border, 24), top=(fill, 4), bottom=(fill, 4), right=(fill, 4))
    _cell_margins(cell, top=140, left=200, bottom=120, right=200)

    inner = _Sink(cell, document, is_cell=True)
    if label:
        head = inner.paragraph()
        head.paragraph_format.space_after = Pt(3)
        head.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
        run = head.add_run(label.upper())
        run.bold = True
        run.font.name = FONT_HEAD
        run.font.size = Pt(7.6)
        run.font.color.rgb = RGBColor.from_string(INK_MUTED)

    _write_blocks(inner, block.blocks, document, {"n": 0})

    for para in cell.paragraphs:
        para.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
        if block.variant == "quote":
            for run in para.runs:
                run.italic = True

    spacer = sink.paragraph()
    spacer.paragraph_format.space_after = Pt(6)


def _write_diagram(sink: _Sink, block: Diagram, counter: dict) -> None:
    if not block.png_base64:
        # Dropped on purpose: the pipeline always pairs a diagram with an
        # equivalent table, so no information is lost, and a mermaid source dump
        # in a client-facing document would be worse than nothing.
        return

    raw = block.png_base64
    if raw.startswith("data:"):
        raw = raw.split(",", 1)[-1]
    try:
        payload = base64.b64decode(raw, validate=False)
    except Exception:
        return
    if not payload:
        return

    width_px, height_px = block.width_px, block.height_px
    try:
        from PIL import Image

        with Image.open(BytesIO(payload)) as img:
            width_px, height_px = img.size
    except Exception:
        pass

    max_width = Emu(int(CONTENT_WIDTH))
    max_height = Mm(140)
    if width_px and height_px:
        natural_width = Inches(width_px / 96)
        width = min(int(natural_width), int(max_width))
        height = int(width * height_px / width_px)
        if height > int(max_height):
            height = int(max_height)
            width = int(height * width_px / height_px)
    else:
        width, height = int(max_width), None

    para = sink.paragraph()
    para.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    para.paragraph_format.space_before = Pt(8)
    para.paragraph_format.space_after = Pt(2)
    para.paragraph_format.keep_with_next = True
    run = para.add_run()
    try:
        if height:
            run.add_picture(BytesIO(payload), width=Emu(width), height=Emu(height))
        else:
            run.add_picture(BytesIO(payload), width=Emu(width))
    except Exception:
        return

    counter["n"] += 1
    caption = sink.paragraph()
    caption.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    caption.paragraph_format.space_after = Pt(10)
    cap_run = caption.add_run(f"Figure {counter['n']} — {block.alt or 'Diagram'}")
    cap_run.font.name = FONT_HEAD
    cap_run.font.size = Pt(7.8)
    cap_run.font.color.rgb = RGBColor.from_string(INK_MUTED)


def _write_code(sink: _Sink, block: CodeBlock) -> None:
    para = sink.paragraph()
    pf = para.paragraph_format
    pf.left_indent = Inches(0.16)
    pf.space_before = Pt(6)
    pf.space_after = Pt(8)
    pf.alignment = WD_ALIGN_PARAGRAPH.LEFT
    _shade(para._p.get_or_add_pPr(), "FBFBFC")
    _paragraph_borders(
        para, left=(RULE_STRONG, 18), top=(RULE, 4), bottom=(RULE, 4), right=(RULE, 4)
    )
    for i, line in enumerate(block.text.split("\n")):
        if i:
            para.add_run().add_break()
        run = para.add_run(line)
        run.font.name = FONT_MONO
        run.font.size = Pt(8.4)
        run.font.color.rgb = RGBColor.from_string(INK_SOFT)


def _write_divider(sink: _Sink) -> None:
    para = sink.paragraph()
    para.paragraph_format.space_before = Pt(8)
    para.paragraph_format.space_after = Pt(10)
    _paragraph_borders(para, bottom=(RULE, 6))


def _write_blocks(sink: _Sink, blocks: list, document, counter: dict) -> None:
    for block in blocks:
        if isinstance(block, Heading):
            _write_heading(sink, block)
        elif isinstance(block, MdParagraph):
            _write_paragraph(sink, block)
        elif isinstance(block, ListBlock):
            _write_list(sink, block)
        elif isinstance(block, MdTable):
            _write_table(sink, block)
        elif isinstance(block, Callout):
            _write_callout(sink, block, document)
        elif isinstance(block, Diagram):
            _write_diagram(sink, block, counter)
        elif isinstance(block, CodeBlock):
            _write_code(sink, block)
        elif isinstance(block, Divider):
            _write_divider(sink)
        elif isinstance(block, PageBreak):
            sink.paragraph().add_run().add_break(WD_BREAK.PAGE)


# ─────────────────────────────────────────────────────────────────────────────
# Page furniture
# ─────────────────────────────────────────────────────────────────────────────


def _setup_section(document, meta: ProposalMeta) -> None:
    section = document.sections[0]
    section.start_type = WD_SECTION_START.NEW_PAGE
    section.page_width = Mm(210)
    section.page_height = Mm(297)
    section.top_margin = Mm(24)
    section.bottom_margin = Mm(20)
    section.left_margin = Mm(18)
    section.right_margin = Mm(18)
    section.header_distance = Mm(12)
    section.footer_distance = Mm(10)
    # The cover carries its own furniture.
    section.different_first_page_header_footer = True

    usable = Mm(210 - 36)

    header = section.header
    hp = header.paragraphs[0]
    hp.paragraph_format.space_after = Pt(4)
    hp.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    hp.paragraph_format.tab_stops.add_tab_stop(Emu(int(usable)), WD_TAB_ALIGNMENT.RIGHT)
    _paragraph_borders(hp, bottom=(RULE, 4))
    run = hp.add_run(f"{meta.client_name}\t{meta.classification}".upper())
    run.font.name = FONT_HEAD
    run.font.size = Pt(7.5)
    run.font.color.rgb = RGBColor.from_string(INK_FAINT)

    footer = section.footer
    fp = footer.paragraphs[0]
    fp.paragraph_format.space_before = Pt(4)
    fp.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    fp.paragraph_format.tab_stops.add_tab_stop(Emu(int(usable / 2)), WD_TAB_ALIGNMENT.CENTER)
    fp.paragraph_format.tab_stops.add_tab_stop(Emu(int(usable)), WD_TAB_ALIGNMENT.RIGHT)
    _paragraph_borders(fp, top=(RULE, 4))

    def footer_run(text: str, *, muted=True, size=7.0):
        run = fp.add_run(text)
        run.font.name = FONT_HEAD
        run.font.size = Pt(size)
        run.font.color.rgb = RGBColor.from_string(INK_FAINT if muted else INK_MUTED)
        return run

    footer_run(meta.document_title[:70])
    footer_run("\t")
    _style_field(_add_field(fp, "PAGE", "1"), size=7.5)
    footer_run(" / ", muted=False, size=7.5)
    _style_field(_add_field(fp, "NUMPAGES", "1"), size=7.5)
    footer_run("\t")
    footer_run(meta.org_name)


def _style_field(run, size: float = 7.5) -> None:
    run.font.name = FONT_HEAD
    run.font.size = Pt(size)
    run.font.color.rgb = RGBColor.from_string(INK_MUTED)


def _write_cover(document, meta: ProposalMeta) -> None:
    # Brand bar across the top of the page.
    bar = document.add_table(rows=1, cols=1)
    _no_table_borders(bar)
    bar_cell = bar.rows[0].cells[0]
    bar_cell.width = CONTENT_WIDTH
    _cell_shade(bar_cell, INK)
    _cell_margins(bar_cell, top=0, left=0, bottom=0, right=0)
    bar_cell.paragraphs[0].paragraph_format.space_after = Pt(0)
    _row_height(bar.rows[0], 5.0)

    usable = Mm(210 - 36)

    brand = document.add_paragraph()
    brand.paragraph_format.space_before = Pt(12)
    brand.paragraph_format.space_after = Pt(6)
    brand.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    brand.paragraph_format.tab_stops.add_tab_stop(Emu(int(usable)), WD_TAB_ALIGNMENT.RIGHT)
    _paragraph_borders(brand, bottom=(RULE, 4))
    org_run = brand.add_run(meta.org_name.upper())
    org_run.bold = True
    org_run.font.name = FONT_HEAD
    org_run.font.size = Pt(8)
    org_run.font.color.rgb = RGBColor.from_string(INK)
    tab_run = brand.add_run("\t" + meta.classification.upper())
    tab_run.bold = True
    tab_run.font.name = FONT_HEAD
    tab_run.font.size = Pt(8)
    tab_run.font.color.rgb = RGBColor.from_string(ACCENT)

    eyebrow = document.add_paragraph()
    eyebrow.paragraph_format.space_before = Pt(150)
    eyebrow.paragraph_format.space_after = Pt(14)
    eyebrow.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    run = eyebrow.add_run("PROPOSAL")
    run.bold = True
    run.font.name = FONT_HEAD
    run.font.size = Pt(8.5)
    run.font.color.rgb = RGBColor.from_string(ACCENT)

    title = document.add_paragraph()
    title.paragraph_format.space_after = Pt(0)
    title.paragraph_format.line_spacing = 1.08
    title.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    title_run = title.add_run(meta.document_title)
    title_run.bold = True
    title_run.font.name = FONT_HEAD
    title_run.font.size = Pt(30)
    title_run.font.color.rgb = RGBColor.from_string(INK)

    accent_rule = document.add_table(rows=1, cols=1)
    _no_table_borders(accent_rule)
    accent_rule.autofit = False
    rule_cell = accent_rule.rows[0].cells[0]
    rule_cell.width = Mm(28)
    accent_rule.columns[0].width = Mm(28)
    _cell_shade(rule_cell, ACCENT)
    _cell_margins(rule_cell, top=0, left=0, bottom=0, right=0)
    rule_cell.paragraphs[0].paragraph_format.space_after = Pt(0)
    _row_height(accent_rule.rows[0], 1.6)

    client = document.add_paragraph()
    client.paragraph_format.space_before = Pt(18)
    client.paragraph_format.space_after = Pt(0)
    client.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    client_run = client.add_run(f"Prepared for {meta.client_name}")
    client_run.font.name = FONT_HEAD
    client_run.font.size = Pt(13)
    client_run.font.color.rgb = RGBColor.from_string(INK_MUTED)

    contact_bits = [b for b in (meta.contact_name, meta.contact_email, meta.contact_phone) if b]
    meta_rows = [
        ("Prepared for", meta.client_name),
        ("Prepared by", meta.org_name),
        ("Date", meta.proposal_date),
        ("Reference", meta.reference),
        ("Contact", "  ·  ".join(contact_bits)),
    ]
    meta_rows = [(k, v) for k, v in meta_rows if v]

    if meta_rows:
        spacer = document.add_paragraph()
        spacer.paragraph_format.space_before = Pt(120)
        spacer.paragraph_format.space_after = Pt(0)
        _paragraph_borders(spacer, bottom=(RULE, 4))

        table = document.add_table(rows=len(meta_rows), cols=2)
        _no_table_borders(table)
        table.autofit = False
        for row_index, (key, value) in enumerate(meta_rows):
            row = table.rows[row_index]
            key_cell, val_cell = row.cells
            key_cell.width = Mm(36)
            val_cell.width = Mm(210 - 36 - 36)
            _cell_margins(key_cell, top=40, left=0, bottom=40, right=80)
            _cell_margins(val_cell, top=40, left=0, bottom=40, right=0)

            kp = key_cell.paragraphs[0]
            kp.paragraph_format.space_after = Pt(0)
            kp.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
            kr = kp.add_run(key.upper())
            kr.bold = True
            kr.font.name = FONT_HEAD
            kr.font.size = Pt(7.5)
            kr.font.color.rgb = RGBColor.from_string(INK_FAINT)

            vp = val_cell.paragraphs[0]
            vp.paragraph_format.space_after = Pt(0)
            vp.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
            vr = vp.add_run(value)
            vr.font.name = FONT_BODY
            vr.font.size = Pt(9.5)
            vr.font.color.rgb = RGBColor.from_string(INK)

    document.add_page_break()


def _write_toc(document) -> None:
    head = document.add_paragraph(style=document.styles["Heading 2"])
    head.paragraph_format.space_before = Pt(0)
    head.add_run("Contents")

    body = document.add_paragraph()
    body.paragraph_format.space_before = Pt(8)
    _add_field(body, 'TOC \\o "1-3" \\h \\z \\u', "Right-click and choose Update Field to build the table of contents.")

    document.add_page_break()


# ─────────────────────────────────────────────────────────────────────────────
# Public API
# ─────────────────────────────────────────────────────────────────────────────


def _render_sync(doc: Document) -> tuple[bytes, dict]:
    document = DocxDocument()
    _configure_styles(document)
    _enable_hyphenation(document)
    _setup_section(document, doc.meta)

    core = document.core_properties
    core.title = doc.meta.document_title
    core.author = doc.meta.org_name
    core.subject = f"Proposal for {doc.meta.client_name}"
    core.category = doc.meta.classification
    core.comments = "Generated by BidForge"

    if doc.meta.include_cover:
        _write_cover(document, doc.meta)
    if doc.meta.include_toc and len(doc.outline) >= 3:
        _write_toc(document)

    counter = {"n": 0}
    _write_blocks(_Sink(document, document), doc.blocks, document, counter)

    buffer = BytesIO()
    document.save(buffer)
    stats = {
        "diagrams_total": len(doc.diagrams()),
        "diagrams_embedded": counter["n"],
        "headings": len(doc.outline),
    }
    return buffer.getvalue(), stats


async def render_proposal_docx(
    markdown_content: str,
    meta: ProposalMeta,
    images: Optional[list[dict]] = None,
) -> tuple[bytes, dict]:
    """Render proposal Markdown to .docx bytes. Returns (docx_bytes, stats)."""
    doc = parse_document(markdown_content, meta, images)
    return await asyncio.to_thread(_render_sync, doc)
