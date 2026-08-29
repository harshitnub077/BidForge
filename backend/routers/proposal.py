from fastapi import APIRouter, HTTPException, Depends, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, field_validator
from typing import Any
from core.auth import get_current_user, require_org_id
from core.config import settings
from services.vector_db import vector_db
from services.main_pipeline import (
    generate_complete_proposal_stream,
    get_llm_response,
    strip_code_fence,
)
from supabase import create_client
from supabase.client import ClientOptions
import uuid
import posthog

router = APIRouter(prefix="/proposal", tags=["Proposal"])

class ProposalRequest(BaseModel):
    # No org_id: it is resolved from the caller's profile, not accepted from the
    # request. The previous version took it from the body and fell back to
    # trusting it whenever the profile lookup came back empty.
    client_name: str
    industry: str
    rfp_title: str
    org_name: str
    differentiators: Any = ""
    case_studies: Any = ""
    deal_size: Any = ""
    pain_points: Any = ""
    compliance_reqs: Any = ""
    contact_name: Any = ""
    contact_email: Any = ""
    contact_phone: Any = ""
    proposal_date: Any = ""

    @field_validator('*', mode='before')
    def force_string(cls, v):
        if isinstance(v, list):
            return ", ".join([str(item) for item in v])
        if v is None:
            return ""
        return str(v)

@router.post("/generate")
async def generate_proposal(
    req: ProposalRequest,
    current_user: dict = Depends(get_current_user)
):
    """Generate a proposal and stream it as NDJSON.

    The organisation comes from the authenticated caller's profile. A missing
    profile is a 409 rather than a warning: every row this writes is org-scoped,
    and without an org the insert would fail at the database anyway.
    """
    user_id = current_user["user_id"]
    org_id = require_org_id(current_user)

    # A client carrying the caller's own JWT, so the proposal row this pipeline
    # inserts is subject to the same row level security as everything else.
    db_client = create_client(
        settings.SUPABASE_URL,
        settings.SUPABASE_KEY,
        options=ClientOptions(
            headers={"Authorization": f"Bearer {current_user['token']}"}
        ),
    )

    # Telemetry: Track proposal generation event
    try:
        if settings.POSTHOG_API_KEY:
            posthog.capture(
                user_id,
                "proposal_generated",
                properties={
                    "org_id": org_id,
                    "industry": req.industry,
                    "deal_size": req.deal_size,
                    "has_case_studies": bool(req.case_studies)
                }
            )
    except Exception as e:
        print(f"Telemetry error (non-fatal): {str(e)}")

    # Generate proposal using the Anti-Gravity RAG pipeline and stream it directly
    return StreamingResponse(
        generate_complete_proposal_stream(
            org_id=org_id,
            client_name=req.client_name,
            industry=req.industry,
            rfp_title=req.rfp_title,
            org_name=req.org_name,
            differentiators=req.differentiators,
            case_studies=req.case_studies,
            deal_size=req.deal_size,
            pain_points=req.pain_points,
            compliance_reqs=req.compliance_reqs,
            contact_name=req.contact_name,
            contact_email=req.contact_email,
            contact_phone=req.contact_phone,
            proposal_date=req.proposal_date,
            supabase_client=db_client,
            user_id=user_id
        ),
        media_type="application/x-ndjson"
    )


REFINE_ACTIONS: dict[str, str] = {
    "rewrite": (
        "Rewrite the passage. Keep every fact, figure, name and commitment exactly as "
        "given; change only the wording so it reads more clearly."
    ),
    "tighten": (
        "Cut the passage down. Remove hedging, repetition and filler. Keep every fact "
        "and commitment. The result must be materially shorter than the original."
    ),
    "formalise": (
        "Raise the register to that of a formal tender response: measured, precise, "
        "third person where natural. Do not make it pompous and do not add adjectives."
    ),
    "expand": (
        "Add specificity to the passage using only what it already implies -- name the "
        "mechanism, the sequence, the responsible role. Do NOT introduce new metrics, "
        "customer names, certifications or dates that are not already present."
    ),
}

REFINE_SYSTEM = (
    "You are editing one passage of a live commercial proposal. Return the edited "
    "passage as Markdown and nothing else: no preamble, no explanation, no code "
    "fence, no heading you were not given.\n"
    "Absolute rules:\n"
    "- Never invent a number, date, certification, customer name or credential.\n"
    "- Never contradict or drop a commitment that is already in the passage.\n"
    "- Never emit a Markdown table or a mermaid block. Tables and diagrams in this "
    "document are generated from validated data elsewhere; replacing one with prose "
    "you invented would corrupt the document.\n"
    "- Match the surrounding document: British-neutral business English, no "
    "marketing superlatives (leverage, seamless, world-class, cutting-edge, robust)."
)

MAX_REFINE_CHARS = 6_000


class RefineRequest(BaseModel):
    action: str
    text: str
    client_name: Any = ""
    rfp_title: Any = ""
    section: Any = ""

    @field_validator("*", mode="before")
    def force_string(cls, v):
        if isinstance(v, list):
            return ", ".join(str(item) for item in v)
        if v is None:
            return ""
        return str(v)


@router.post("/refine")
async def refine_passage(
    req: RefineRequest,
    current_user: dict = Depends(get_current_user),
):
    """Re-edit a selected passage from the canvas.

    The editor's selection menu used to resolve a one-second timer and report
    success without changing anything, so every AI action in the document editor
    was decoration.
    """
    instruction = REFINE_ACTIONS.get(req.action.strip().lower())
    if not instruction:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown action. Choose one of: {', '.join(sorted(REFINE_ACTIONS))}.",
        )

    passage = req.text.strip()
    if len(passage) < 12:
        raise HTTPException(status_code=400, detail="Select a sentence or more to refine.")
    if len(passage) > MAX_REFINE_CHARS:
        raise HTTPException(
            status_code=413,
            detail="That selection is too long to refine. Select a few paragraphs at a time.",
        )

    context_lines = [f"Task: {instruction}"]
    if req.client_name:
        context_lines.append(f"The proposal is addressed to: {req.client_name}")
    if req.rfp_title:
        context_lines.append(f"Opportunity: {req.rfp_title}")
    if req.section:
        context_lines.append(f"The passage sits in the section: {req.section}")
    context_lines.append("\nPassage to edit:\n---\n" + passage + "\n---")

    try:
        edited = await get_llm_response(
            "\n".join(context_lines),
            REFINE_SYSTEM,
            temperature=0.4,
            max_tokens=min(2048, max(512, len(passage))),
        )
    except Exception as exc:  # noqa: BLE001 - surfaced verbatim to the editor
        message = str(exc)
        if "429" in message or "quota" in message.lower() or "rate" in message.lower():
            raise HTTPException(
                status_code=429,
                detail="The model is rate limited right now. Try again in a minute.",
            ) from exc
        raise HTTPException(status_code=502, detail=f"Refine failed: {message}") from exc

    cleaned = strip_code_fence(edited).strip()
    if not cleaned:
        raise HTTPException(status_code=502, detail="The model returned an empty edit.")

    return {"text": cleaned, "action": req.action}
