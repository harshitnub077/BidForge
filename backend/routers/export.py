"""
Document export endpoints.

Both formats share one request model and one renderer input (the canonical
document model), so a PDF and a DOCX exported from the same content are the same
document in two containers rather than two independent interpretations.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

from core.auth import get_current_user
from services.document_model import ProposalMeta

router = APIRouter(prefix="/export", tags=["Export"])

MAX_MARKDOWN_CHARS = 400_000
MAX_DIAGRAMS = 16
MAX_DIAGRAM_BYTES = 6 * 1024 * 1024


class DiagramImage(BaseModel):
    """A client-rasterised mermaid diagram.

    Mermaid only renders in a browser, so the canvas hands us the PNG it already
    drew. That avoids shipping a headless Chrome into the API image just to
    redraw diagrams the user has already seen.
    """

    digest: str = ""
    png_base64: str = ""
    width: int = 0
    height: int = 0
    alt: str = ""

    @field_validator("png_base64")
    @classmethod
    def _strip_data_url(cls, value: str) -> str:
        if not value:
            return ""
        payload = value.split(",", 1)[-1] if value.startswith("data:") else value
        if len(payload) > MAX_DIAGRAM_BYTES:
            raise ValueError("diagram image too large")
        return payload


class ExportRequest(BaseModel):
    markdown_content: str
    client_name: str = "Client"
    rfp_title: str = "Proposal"
    org_name: str = "BidForge"
    proposal_date: str = ""
    contact_name: str = ""
    contact_email: str = ""
    contact_phone: str = ""
    classification: str = "Confidential"
    reference: str = ""
    include_cover: bool = True
    include_toc: bool = True
    diagrams: list[DiagramImage] = Field(default_factory=list)

    @field_validator("markdown_content")
    @classmethod
    def _check_length(cls, value: str) -> str:
        if not value or not value.strip():
            raise ValueError("markdown_content must not be empty")
        if len(value) > MAX_MARKDOWN_CHARS:
            raise ValueError("markdown_content exceeds the maximum export size")
        return value

    @field_validator("diagrams")
    @classmethod
    def _cap_diagrams(cls, value: list[DiagramImage]) -> list[DiagramImage]:
        return value[:MAX_DIAGRAMS]

    def to_meta(self) -> ProposalMeta:
        return ProposalMeta(
            org_name=self.org_name.strip() or "BidForge",
            client_name=self.client_name.strip() or "Client",
            rfp_title=self.rfp_title.strip() or "Proposal",
            proposal_date=self.proposal_date.strip(),
            contact_name=self.contact_name.strip(),
            contact_email=self.contact_email.strip(),
            contact_phone=self.contact_phone.strip(),
            classification=self.classification.strip() or "Confidential",
            reference=self.reference.strip(),
            include_cover=self.include_cover,
            include_toc=self.include_toc,
        )

    def to_images(self) -> list[dict]:
        return [
            {
                "digest": d.digest,
                "png_base64": d.png_base64,
                "width": d.width,
                "height": d.height,
                "alt": d.alt,
            }
            for d in self.diagrams
            if d.png_base64
        ]


def _slug(text: str, fallback: str = "Proposal") -> str:
    """ASCII, filesystem-safe, title-cased-ish slug for the download filename."""
    normalised = unicodedata.normalize("NFKD", text or "")
    ascii_only = normalised.encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", ascii_only).strip("_")
    return (cleaned or fallback)[:60]


def _content_disposition(base: str, extension: str) -> str:
    ascii_name = f"{_slug(base)}.{extension}"
    utf8_name = quote(f"{base}.{extension}".replace("/", "-"))
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{utf8_name}"


def _build_response(
    payload: bytes,
    *,
    media_type: str,
    base_name: str,
    extension: str,
    stats: dict,
) -> Response:
    headers = {
        "Content-Disposition": _content_disposition(base_name, extension),
        "Content-Length": str(len(payload)),
        # Lets the canvas warn when a diagram failed to rasterise client-side.
        "X-BidForge-Diagrams": f"{stats.get('diagrams_embedded', 0)}/{stats.get('diagrams_total', 0)}",
        "X-BidForge-Sections": str(stats.get("headings", 0)),
        "Access-Control-Expose-Headers": "Content-Disposition, X-BidForge-Diagrams, X-BidForge-Sections",
    }
    return Response(content=payload, media_type=media_type, headers=headers)


def _base_name(req: ExportRequest) -> str:
    parts = [p for p in (req.client_name.strip(), req.rfp_title.strip()) if p]
    return " - ".join(parts) if parts else "Proposal"


@router.post("/pdf")
async def export_pdf(req: ExportRequest, current_user: dict = Depends(get_current_user)):
    """Render the proposal to a print-ready A4 PDF."""
    try:
        from services.pdf_renderer import render_proposal_document
    except ImportError as exc:
        # WeasyPrint needs pango/gobject. Missing native libs is an environment
        # problem, not a bad request -- say so instead of returning a 500.
        raise HTTPException(
            status_code=503,
            detail=(
                "PDF rendering is unavailable: WeasyPrint's native libraries are not "
                "installed on the server (brew install pango gobject-introspection). "
                "DOCX export still works."
            ),
        ) from exc

    try:
        pdf_bytes, stats = await render_proposal_document(
            req.markdown_content, req.to_meta(), req.to_images()
        )
    except OSError as exc:
        raise HTTPException(
            status_code=503,
            detail=f"PDF rendering is unavailable on this server: {exc}",
        ) from exc
    except Exception as exc:
        print(f"PDF rendering error: {type(exc).__name__}: {exc}")
        raise HTTPException(status_code=500, detail="PDF generation failed.") from exc

    return _build_response(
        pdf_bytes,
        media_type="application/pdf",
        base_name=_base_name(req),
        extension="pdf",
        stats=stats,
    )


@router.post("/docx")
async def export_docx(req: ExportRequest, current_user: dict = Depends(get_current_user)):
    """Render the proposal to an editable Word document with real Word styles."""
    try:
        from services.docx_renderer import render_proposal_docx
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="DOCX rendering is unavailable: python-docx is not installed.",
        ) from exc

    try:
        docx_bytes, stats = await render_proposal_docx(
            req.markdown_content, req.to_meta(), req.to_images()
        )
    except Exception as exc:
        print(f"DOCX rendering error: {type(exc).__name__}: {exc}")
        raise HTTPException(status_code=500, detail="DOCX generation failed.") from exc

    return _build_response(
        docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        base_name=_base_name(req),
        extension="docx",
        stats=stats,
    )
