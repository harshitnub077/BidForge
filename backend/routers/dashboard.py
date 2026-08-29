"""Dashboard read models.

Three bugs shaped this file:

  * Analytics bucketed by month *name*, so a proposal from January 2025 and one
    from January 2026 landed in the same bar, and the series was then truncated
    to the current calendar month -- which silently dropped every proposal
    generated later in any previous year.
  * Every handler wrapped its body in `except Exception -> 500`, which caught the
    deliberate 404 raised inside the same block and reported it as a server
    error.
  * The repository UI could open a proposal but there was no endpoint to fetch
    one, so it rendered whatever it happened to have in the list response.
"""

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator
from supabase import create_client
from supabase.client import ClientOptions

from core.auth import get_current_user
from core.config import settings

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])

#: Values the status CHECK constraint accepts. See migrations/001.
ALLOWED_STATUSES = ("draft", "review", "submitted", "sent", "won", "lost")

#: Statuses that mean "out the door and not yet resolved".
IN_FLIGHT = ("submitted", "sent", "review")

CHART_MONTHS = 12

#: `content_json` holds the entire generated document, which runs to several
#: thousand words. Every list view here needs the metadata and none of the body,
#: so the columns are projected out of the JSON by PostgREST rather than shipped
#: whole and thrown away in Python.
LIST_COLUMNS = (
    "id, rfp_source, status, generated_at,"
    " client_name:content_json->>client_name,"
    " industry:content_json->>industry,"
    " rfp_title:content_json->>rfp_title,"
    " deal_size:content_json->>deal_size"
)


def get_db_client(current_user: dict):
    if not settings.SUPABASE_URL or not settings.SUPABASE_KEY:
        raise HTTPException(status_code=500, detail="The database is not configured.")
    return create_client(
        settings.SUPABASE_URL,
        settings.SUPABASE_KEY,
        options=ClientOptions(
            headers={"Authorization": f"Bearer {current_user['token']}"}
        ),
    )


def _parse_timestamp(raw: Any) -> datetime | None:
    """Supabase hands back ISO 8601; tolerate a trailing Z and a missing zone."""
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


@router.get("/projects")
async def get_projects(current_user: dict = Depends(get_current_user)):
    """Every proposal this user has generated, newest first, without the bodies."""
    db = get_db_client(current_user)
    try:
        response = (
            db.table("proposals")
            .select(LIST_COLUMNS)
            .eq("user_id", current_user["user_id"])
            .order("generated_at", desc=True)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not read proposals: {exc}") from exc
    return response.data or []


@router.get("/projects/{proposal_id}")
async def get_project(proposal_id: str, current_user: dict = Depends(get_current_user)):
    """One proposal in full, including its generated Markdown.

    The list endpoint deliberately omits `content_json`; a proposal body runs to
    several thousand words, so fetching every one of them to render a card grid
    gets expensive as soon as a user has a few dozen.
    """
    db = get_db_client(current_user)
    try:
        response = (
            db.table("proposals")
            .select("*")
            .eq("id", proposal_id)
            .eq("user_id", current_user["user_id"])
            .limit(1)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not read that proposal: {exc}") from exc

    if not response.data:
        # Also the answer when the row belongs to someone else: an attacker
        # should not be able to tell "not yours" from "does not exist".
        raise HTTPException(status_code=404, detail="Proposal not found.")
    return response.data[0]


class StatusUpdate(BaseModel):
    status: str

    @field_validator("status")
    @classmethod
    def known_status(cls, value: str) -> str:
        normalised = (value or "").strip().lower()
        if normalised not in ALLOWED_STATUSES:
            raise ValueError(
                f"Unknown status. Choose one of: {', '.join(ALLOWED_STATUSES)}."
            )
        return normalised


@router.patch("/projects/{proposal_id}/status")
async def update_proposal_status(
    proposal_id: str,
    payload: StatusUpdate,
    current_user: dict = Depends(get_current_user),
):
    """Move a proposal through the pipeline.

    Validating the value here rather than letting Postgres reject it means the UI
    gets a message it can show instead of an opaque constraint violation.
    """
    db = get_db_client(current_user)
    try:
        response = (
            db.table("proposals")
            .update({"status": payload.status})
            .eq("id", proposal_id)
            .eq("user_id", current_user["user_id"])
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not update status: {exc}") from exc

    if not response.data:
        raise HTTPException(status_code=404, detail="Proposal not found.")
    return {"status": payload.status, "proposal": response.data[0]}


@router.get("/clients")
async def get_clients(current_user: dict = Depends(get_current_user)):
    """Distinct clients, derived from the proposals themselves.

    There is no clients table; a client exists because someone bid to them.
    """
    db = get_db_client(current_user)
    try:
        response = (
            db.table("proposals")
            .select(
                "status, generated_at,"
                " client_name:content_json->>client_name,"
                " industry:content_json->>industry"
            )
            .eq("user_id", current_user["user_id"])
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not read clients: {exc}") from exc

    clients: dict[str, dict[str, Any]] = {}
    for row in response.data or []:
        name = (row.get("client_name") or "").strip()
        if not name:
            continue

        entry = clients.setdefault(
            name,
            {
                "name": name,
                "proposals_count": 0,
                "won_count": 0,
                "industry": "",
                "last_activity": None,
            },
        )
        entry["proposals_count"] += 1
        if (row.get("status") or "").lower() == "won":
            entry["won_count"] += 1

        # Keep the most recently recorded industry rather than the first: it is
        # more likely to be the corrected one.
        timestamp = _parse_timestamp(row.get("generated_at"))
        previous = _parse_timestamp(entry["last_activity"])
        if timestamp and (previous is None or timestamp > previous):
            entry["last_activity"] = row.get("generated_at")
            if row.get("industry"):
                entry["industry"] = str(row["industry"])
        elif not entry["industry"] and row.get("industry"):
            entry["industry"] = str(row["industry"])

    return sorted(
        clients.values(),
        key=lambda client: (client["proposals_count"], client["name"]),
        reverse=True,
    )


@router.get("/analytics")
async def get_analytics(current_user: dict = Depends(get_current_user)):
    """Counts and a rolling twelve-month series.

    The series is keyed by year and month, so the same month in two different
    years no longer shares a bar.
    """
    db = get_db_client(current_user)
    try:
        response = (
            db.table("proposals")
            .select(LIST_COLUMNS)
            .eq("user_id", current_user["user_id"])
            .order("generated_at", desc=True)
            .execute()
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not read analytics: {exc}") from exc

    proposals = response.data or []

    counts = {status: 0 for status in ALLOWED_STATUSES}
    for row in proposals:
        status = (row.get("status") or "draft").lower()
        if status in counts:
            counts[status] += 1

    won = counts["won"]
    lost = counts["lost"]
    decided = won + lost
    in_flight = sum(counts[status] for status in IN_FLIGHT)

    # A rolling window ending on the current month, so the chart always has the
    # same number of buckets and never flatlines into the future.
    now = datetime.now(timezone.utc)
    buckets: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for offset in range(CHART_MONTHS - 1, -1, -1):
        month_index = now.month - 1 - offset
        year = now.year + (month_index // 12)
        month = (month_index % 12) + 1
        key = f"{year:04d}-{month:02d}"
        order.append(key)
        buckets[key] = {
            "key": key,
            "name": datetime(year, month, 1).strftime("%b %y"),
            "proposals": 0,
            "wins": 0,
            "losses": 0,
        }

    outside_window = 0
    for row in proposals:
        timestamp = _parse_timestamp(row.get("generated_at"))
        if timestamp is None:
            continue
        key = f"{timestamp.year:04d}-{timestamp.month:02d}"
        bucket = buckets.get(key)
        if bucket is None:
            outside_window += 1
            continue
        bucket["proposals"] += 1
        status = (row.get("status") or "").lower()
        if status == "won":
            bucket["wins"] += 1
        elif status == "lost":
            bucket["losses"] += 1

    return {
        "total_proposals": len(proposals),
        "won_proposals": won,
        "lost_proposals": lost,
        "in_flight": in_flight,
        "draft_proposals": counts["draft"],
        # Win rate over *decided* bids. Dividing wins by every proposal ever
        # drafted reads as a much worse number than the team actually achieved.
        "win_rate": round((won / decided) * 100) if decided else None,
        "decided_proposals": decided,
        "by_status": counts,
        "chartData": [buckets[key] for key in order],
        "chart_window_months": CHART_MONTHS,
        "outside_window": outside_window,
        "recent_activity": proposals[:5],
    }
