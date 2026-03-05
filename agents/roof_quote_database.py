"""
roof_quote_database.py

Database helpers for the Roof Quote Concierge demo.
All calls go to local Supabase (Docker).

Replace the DEMO_STUB comments with real integrations in production.
"""

import os
import logging
from typing import Optional
from supabase import create_client, Client

logger = logging.getLogger("roof-quote-db")

# ---------------------------------------------------------------------------
# Supabase client
# ---------------------------------------------------------------------------
def _get_client() -> Client:
    """Create a Supabase service-role client from env vars."""
    env = os.environ.get("SUPABASE_ENV", "local")
    if env == "remote":
        url = os.environ["REMOTE_SUPABASE_URL"]
        key = os.environ["REMOTE_SUPABASE_SERVICE_ROLE_KEY"]
    else:
        url = os.environ.get("LOCAL_SUPABASE_URL", "http://127.0.0.1:54321")
        key = os.environ.get("LOCAL_SUPABASE_SERVICE_ROLE_KEY", "")
    if not key:
        raise RuntimeError(
            "Supabase service role key not set. "
            "Set LOCAL_SUPABASE_SERVICE_ROLE_KEY in .env.local."
        )
    return create_client(url, key)


# ---------------------------------------------------------------------------
# find_available_slots  (returns a list of N slots)
# ---------------------------------------------------------------------------
def find_available_slots(preferred_text: str = "", count: int = 5) -> list[dict]:
    """
    Call the SQL function find_available_slots(preferred_text, count)
    and return a list of slot dicts (may be empty).
    """
    try:
        client = _get_client()
        result = client.rpc(
            "find_available_slots",
            {"preferred_text": preferred_text or "", "slot_count": count},
        ).execute()
        if not result.data:
            return []
        rows = result.data
        # supabase-py may return a list of dicts or a single dict
        if isinstance(rows, dict):
            rows = [rows]
        return [r for r in rows if r and isinstance(r, dict) and r.get("id")]
    except Exception as e:
        logger.error(f"find_available_slots error: {e}")
        raise


# ---------------------------------------------------------------------------
# find_next_available_slot
# ---------------------------------------------------------------------------
def find_next_available_slot(preferred_text: str, target_date: Optional[str] = None) -> Optional[dict]:
    """
    Call the SQL function find_next_available_slot(preferred_text, target_date)
    and return the slot as a dict, or None if no slot found.

    target_date: ISO date string 'YYYY-MM-DD', or None to search all future dates.
    """
    try:
        client = _get_client()
        params: dict = {"preferred_text": preferred_text or ""}
        if target_date:
            params["target_date"] = target_date
        result = client.rpc(
            "find_next_available_slot",
            params,
        ).execute()
        if not result.data:
            return None
        # supabase-py wraps a composite-type return as a list; unwrap if needed
        row = result.data[0] if isinstance(result.data, list) else result.data
        if not row or not isinstance(row, dict) or not row.get("id"):
            return None
        return row
    except Exception as e:
        logger.error(f"find_next_available_slot error: {e}")
        raise


# ---------------------------------------------------------------------------
# book_slot
# ---------------------------------------------------------------------------
def book_slot(
    slot_id: str,
    address: str,
    roof_age_years: int,
    has_damage: bool,
    damage_notes: Optional[str] = None,
    preferred_notes: Optional[str] = None,
    full_name: Optional[str] = None,
    phone: Optional[str] = None,
) -> dict:
    """
    1. Mark the slot as booked (is_booked = true).
    2. Insert a roof_quote_requests row.
    3. Return confirmation dict.

    Raises on DB error.
    """
    client = _get_client()

    # 1. Mark slot booked
    update_res = (
        client.table("rep_availability_slots")
        .update({"is_booked": True})
        .eq("id", slot_id)
        .eq("is_booked", False)      # guard: only update if still unbooked
        .execute()
    )
    if not update_res.data:
        raise RuntimeError(
            f"Slot {slot_id} could not be booked – it may already be taken."
        )

    booked_slot = update_res.data[0]

    # 2. Insert quote request
    insert_res = (
        client.table("roof_quote_requests")
        .insert({
            "address": address,
            "roof_age_years": roof_age_years,
            "has_damage": has_damage,
            "damage_notes": damage_notes,
            "preferred_notes": preferred_notes,
            "full_name": full_name,
            "phone": phone,
            "status": "scheduled",
            "appointment_slot_id": slot_id,
        })
        .execute()
    )

    if not insert_res.data:
        raise RuntimeError("Failed to insert roof_quote_requests row.")

    quote_row = insert_res.data[0]

    return {
        "confirmation_id": quote_row["id"],
        "appointment_slot_id": slot_id,
        "scheduled_time": booked_slot["starts_at"],
        "rep_name": booked_slot["rep_name"],
        "address": address,
    }
