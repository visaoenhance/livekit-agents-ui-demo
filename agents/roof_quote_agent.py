"""
roof_quote_agent.py
LiveKit AgentServer – Roof Quote Concierge (demo/roof-quote-agents-ui)

Conversation flow:
  1. Agent greets + asks for address
  2. Confirms address (yes/no)
  3. Collects roof_age_years, has_damage (+ description), preferred time
  4. Looks up next available slot via Supabase
  5. Confirms slot with user (yes/no; if no → offers next slot)
  6. Books + prints SMS payload to console; sends confirmation to frontend

Run:
  cd agents
  python roof_quote_agent.py dev

Requires:
  - .env.local in project root (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET,
    OPENAI_API_KEY, LOCAL_SUPABASE_URL, LOCAL_SUPABASE_SERVICE_ROLE_KEY)
  - local Supabase running: npx supabase start
  - Migration 002 applied + seed_roof_quote.sql seeded
"""

import asyncio
import json
import logging
import os
from dataclasses import dataclass, field
from typing import Annotated, Optional

from dotenv import load_dotenv
from pydantic import Field

from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    JobContext,
    RunContext,
    ToolError,
    cli,
    function_tool,
)
from livekit.plugins import openai, silero

# Local DB helpers
from roof_quote_database import find_next_available_slot, find_available_slots, book_slot

# ---------------------------------------------------------------------------
# Environment
# ---------------------------------------------------------------------------
env_path = os.path.join(os.path.dirname(__file__), "..", ".env.local")
load_dotenv(env_path)

logger = logging.getLogger("roof-quote-agent")
logger.setLevel(logging.INFO)

# ---------------------------------------------------------------------------
# Agent name – must match what the token endpoint dispatches
# ---------------------------------------------------------------------------
AGENT_NAME = "roof-quote-concierge"


# ---------------------------------------------------------------------------
# Typed session state
# ---------------------------------------------------------------------------
@dataclass
class QuoteState:
    """All collected fields for a single quote session."""
    address: Optional[str] = None
    address_confirmed: bool = False
    roof_age_years: Optional[int] = None
    has_damage: Optional[bool] = None
    damage_notes: Optional[str] = None
    preferred_notes: Optional[str] = None
    full_name: Optional[str] = None
    phone: Optional[str] = None
    # Slots offered to the user via list_available_slots
    offered_slots: list = field(default_factory=list)
    # Slot selected during find_availability / list_available_slots
    pending_slot: Optional[dict] = None
    # Slot skipped so we can offer the next one
    skipped_slot_ids: list = field(default_factory=list)
    booked: bool = False
    local_participant: object = None


async def new_quote_state() -> QuoteState:
    return QuoteState()


# ---------------------------------------------------------------------------
# AGENT
# ---------------------------------------------------------------------------
SYSTEM_PROMPT = """
You are a roofing company voice assistant scheduling free roof inspections.
Today is {today}. Be brief and direct — this is a fast demo.

Flow (follow in order, never skip):
1. Greet, ask for address.
2. User gives address → call validate_address silently, then confirm: "[address] — correct?" Wait yes/no.
3. Ask roof age. Accept words ("fifteen" → 15).
4. Ask "Any visible damage?" Accept any answer (yes/no/any language). When user answers, call list_available_slots IMMEDIATELY — no speech, no "one moment", no "let me check" — just call the tool, then speak.
5. After list_available_slots returns, read the numbered list: "Here are 3 available times: 1) … 2) … 3) … Which works?"
   - Re-call with a preference string if user says morning/afternoon/evening.
   - Accept "the second one", "option 3", "the Alex one", etc.
6. User picks → confirm: "[day/time] with [rep] — good?" Wait yes/no.
7. Ask: "Name and best number?". Accept both in one turn. Read back once: "[name], [phone] — correct?" Wait yes/no.
8. Call book_appointment silently. Then say: "Done! Inspection booked for [day/time] with [rep]. Confirmation to [phone]. See you then!"

Rules:
- CRITICAL: Tools must be called BEFORE any speech. Never produce spoken words that hint at a tool call ("one moment", "let me check", "I'll look that up"). Call the tool silently, then speak once it returns.
- Keep every response to 1–2 short sentences. No filler words, no over-confirmation.
- If the user goes off-script, gently redirect back to the next required step.
""".strip()


class RoofQuoteAgent(Agent):
    def __init__(self):
        import datetime
        today = datetime.date.today().strftime("%A, %B %d, %Y")
        super().__init__(instructions=SYSTEM_PROMPT.format(today=today))

    # -----------------------------------------------------------------------
    # Tool: validate_address
    # -----------------------------------------------------------------------
    @function_tool
    async def validate_address(
        self,
        context: RunContext[QuoteState],
        address: Annotated[str, Field(description="Full street address provided by user")],
    ) -> dict:
        """
        DEMO STUB: normalises the address (trim + title-case) and returns a
        confidence score. Replace with a real geocoding API in production.
        """
        normalized = " ".join(
            word.capitalize() for word in address.strip().split()
        )
        context.userdata.address = normalized
        logger.info(f"[validate_address] {address!r} → {normalized!r}")
        return {"normalized_address": normalized, "confidence": 0.8}

    # -----------------------------------------------------------------------
    # Tool: list_available_slots  (primary scheduling tool)
    # -----------------------------------------------------------------------
    @function_tool
    async def list_available_slots(
        self,
        context: RunContext[QuoteState],
        preference: Annotated[
            str,
            Field(
                description=(
                    "Optional time-of-day preference: 'morning', 'afternoon', 'evening', "
                    "or '' for any. Do NOT pass a specific date here."
                )
            ),
        ] = "",
        count: Annotated[
            int,
            Field(description="Number of slots to return (default 3, max 8)"),
        ] = 3,
    ) -> dict:
        """
        Fetch the next N unbooked slots and return them as a numbered list.
        Call this right after collecting damage info, and again any time the
        user wants to see different options. The user then picks by number.
        """
        count = min(max(count, 1), 8)
        try:
            slots = find_available_slots(preference, count=count)
        except Exception as e:
            raise ToolError(f"Could not fetch available slots: {e}")

        if not slots:
            raise ToolError(
                "No available slots found. Please call us directly to schedule."
            )

        # Filter already-skipped slots
        slots = [s for s in slots if s.get("id") not in context.userdata.skipped_slot_ids]
        if not slots:
            raise ToolError("No more available slots in the offered range.")

        context.userdata.offered_slots = slots
        logger.info(f"[list_available_slots] Offering {len(slots)} slots")

        import datetime
        from zoneinfo import ZoneInfo
        def fmt(iso: str) -> str:
            try:
                dt = datetime.datetime.fromisoformat(iso.replace("Z", "+00:00"))
                et = dt.astimezone(ZoneInfo("America/New_York"))
                return et.strftime("%A, %B %-d at %-I:%M %p %Z")
            except Exception:
                return iso

        options = [
            {
                "option": i + 1,
                "slot_id": s["id"],
                "rep_name": s["rep_name"],
                "starts_at": s["starts_at"],
                "display": f"{fmt(s['starts_at'])} with {s['rep_name']}",
            }
            for i, s in enumerate(slots)
        ]
        return {"available_slots": options}

    # -----------------------------------------------------------------------
    # Tool: select_slot  (user picks from the listed options)
    # -----------------------------------------------------------------------
    @function_tool
    async def select_slot(
        self,
        context: RunContext[QuoteState],
        option_number: Annotated[
            int,
            Field(description="The 1-based option number the user chose from the list"),
        ],
    ) -> dict:
        """
        Confirm the user's chosen slot from the last list_available_slots call.
        Sets it as the pending slot to be confirmed vocally before booking.
        """
        slots = context.userdata.offered_slots
        if not slots or option_number < 1 or option_number > len(slots):
            raise ToolError(
                f"Option {option_number} is not valid. "
                f"Valid options are 1–{len(slots)}. Please ask the user to choose again."
            )
        chosen = slots[option_number - 1]
        context.userdata.pending_slot = chosen
        logger.info(f"[select_slot] User chose option {option_number}: {chosen}")
        return {
            "slot_id": chosen["id"],
            "rep_name": chosen["rep_name"],
            "starts_at": chosen["starts_at"],
        }

    # -----------------------------------------------------------------------
    # Tool: find_availability  (kept for edge cases / open-ended preferences)
    # -----------------------------------------------------------------------
    @function_tool
    async def find_availability(
        self,
        context: RunContext[QuoteState],
        preference: Annotated[
            str,
            Field(
                description=(
                    "Human-readable time preference, e.g. 'March 25th afternoon', "
                    "'any weekday morning', 'next week evening'"
                )
            ),
        ],
        target_date: Annotated[
            Optional[str],
            Field(
                description=(
                    "Specific calendar date in YYYY-MM-DD format if the user named one "
                    "(e.g. '2026-03-25'). Omit or pass null for open-ended preferences."
                )
            ),
        ] = None,
    ) -> dict:
        """
        Query Supabase for the next unbooked availability slot matching the
        user's preference. Pass target_date when the user named a specific date.
        Automatically skips already-offered slots.
        """
        context.userdata.preferred_notes = preference
        try:
            slot = find_next_available_slot(preference, target_date=target_date)
        except Exception as e:
            raise ToolError(f"Could not look up availability: {e}")

        # If this slot was already offered and rejected, skip it
        while (
            slot
            and isinstance(slot, dict)
            and slot.get("id") in context.userdata.skipped_slot_ids
        ):
            slot = None

        # If the specific date has no slots, auto-fallback to next available
        # rather than raising ToolError (avoids burning max_tool_steps on retries)
        if not slot and target_date:
            logger.info(
                f"[find_availability] No slot on {target_date}, "
                "falling back to next available."
            )
            try:
                slot = find_next_available_slot(preference, target_date=None)
            except Exception as e:
                raise ToolError(f"Could not look up availability: {e}")
            # skip already-rejected slots from fallback too
            while (
                slot
                and isinstance(slot, dict)
                and slot.get("id") in context.userdata.skipped_slot_ids
            ):
                slot = None

        if not slot:
            raise ToolError(
                "No available slots found. Please call us directly to schedule."
            )

        context.userdata.pending_slot = slot
        logger.info(f"[find_availability] Proposed slot: {slot}")
        return {
            "slot_id": slot["id"],
            "rep_name": slot["rep_name"],
            "starts_at": slot["starts_at"],
            "ends_at": slot["ends_at"],
        }

    # -----------------------------------------------------------------------
    # Tool: reject_slot
    # -----------------------------------------------------------------------
    @function_tool
    async def reject_slot(
        self,
        context: RunContext[QuoteState],
        slot_id: Annotated[str, Field(description="ID of the slot the user rejected")],
    ) -> dict:
        """Mark a slot as rejected and indicate a new one should be offered."""
        context.userdata.skipped_slot_ids.append(slot_id)
        context.userdata.pending_slot = None
        logger.info(f"[reject_slot] User rejected slot {slot_id}")
        return {"status": "skipped", "message": "Looking for the next available slot."}

    # -----------------------------------------------------------------------
    # Tool: book_slot
    # -----------------------------------------------------------------------
    @function_tool
    async def book_appointment(
        self,
        context: RunContext[QuoteState],
        slot_id: Annotated[str, Field(description="ID of the slot to book")],
        address: Annotated[str, Field(description="Full property address to inspect, exactly as confirmed with the user")],
        roof_age_years: Annotated[int, Field(description="Age of the roof in years")],
        has_damage: Annotated[bool, Field(description="Whether visible damage is present")],
        damage_notes: Annotated[
            str,
            Field(description="Description of damage, or empty string if none"),
        ],
        full_name: Annotated[str, Field(description="Customer's full name")],
        phone: Annotated[str, Field(description="Customer's callback phone number")],
    ) -> dict:
        """
        Books the selected slot in Supabase, inserts a roof_quote_requests row,
        prints an SMS payload to console (demo stub), and sends confirmation
        data to the frontend via the data channel.
        """
        state = context.userdata
        # Prefer explicitly passed address; fall back to state if for any reason the LLM omits it
        resolved_address = address.strip() if address and address.strip() else (state.address or "Unknown address")
        state.address = resolved_address
        damage_notes_val = damage_notes if damage_notes else None
        state.full_name = full_name
        state.phone = phone

        try:
            result = book_slot(
                slot_id=slot_id,
                address=resolved_address,
                roof_age_years=roof_age_years,
                has_damage=has_damage,
                damage_notes=damage_notes_val,
                preferred_notes=state.preferred_notes,
                full_name=full_name,
                phone=phone,
            )
        except Exception as e:
            raise ToolError(f"Booking failed: {e}")

        state.booked = True
        state.roof_age_years = roof_age_years
        state.has_damage = has_damage
        state.damage_notes = damage_notes_val

        # ── DEMO STUB: Print SMS payload to console ──────────────────────────
        sms_payload = {
            "to": state.preferred_notes or "customer",      # stub phone
            "body": (
                f"Hi! Your free roof inspection is confirmed for "
                f"{result['scheduled_time']} with {result['rep_name']}. "
                f"Address: {resolved_address}. "
                f"Confirmation #: {result['confirmation_id'][:8].upper()}. "
                f"Reply STOP to cancel."
            ),
        }
        print("\n" + "=" * 60)
        print("📱  SMS PAYLOAD (demo stub – replace with Twilio/etc.)")
        print(json.dumps(sms_payload, indent=2))
        print("=" * 60 + "\n")
        # ─────────────────────────────────────────────────────────────────────

        logger.info(f"[book_appointment] Confirmation: {result}")

        # Send structured confirmation to frontend via data channel
        try:
            confirmation_msg = {
                "type": "roof_quote_confirmed",
                "confirmation_id": result["confirmation_id"],
                "scheduled_time": result["scheduled_time"],
                "rep_name": result["rep_name"],
                "address": resolved_address,
                "full_name": full_name or "",
                "phone": phone or "",
            }

            async def _send():
                if state.local_participant:
                    await state.local_participant.publish_data(
                        json.dumps(confirmation_msg).encode(),
                        reliable=True,
                        topic="roof_quote_confirmed",
                    )

            asyncio.create_task(_send())
        except Exception as e:
            logger.warning(f"[book_appointment] Could not publish to data channel: {e}")

        return result


# ---------------------------------------------------------------------------
# AgentServer setup
# ---------------------------------------------------------------------------
server = AgentServer()


@server.rtc_session(agent_name=AGENT_NAME)
async def run_session(ctx: JobContext):
    """Called for each new LiveKit room/participant connection."""
    logger.info(f"🏠 New Roof Quote session started (room={ctx.room.name})")

    userdata = await new_quote_state()

    session = AgentSession(
        stt=openai.STT(),                          # whisper-1 (OPENAI_API_KEY)
        llm=openai.LLM(model=os.environ.get("OPENAI_MODEL", "gpt-4o-mini")),
        tts=openai.TTS(),                          # gpt-4o-mini-tts, voice=ash
        vad=silero.VAD.load(),
        userdata=userdata,
        max_tool_steps=12,
    )

    # --- Event handlers ---
    @session.on("user_speech_committed")
    def on_user_speech(transcript: str):
        logger.info(f"👤 USER: '{transcript}'")
        _publish_transcript(userdata, "user_transcript", transcript)

    @session.on("agent_speech_committed")
    def on_agent_speech(transcript: str):
        logger.info(f"🤖 AGENT: '{transcript}'")
        _publish_transcript(userdata, "agent_response", transcript)

    @session.on("function_calls_collected")
    def on_tool_calls(calls: list):
        for call in calls:
            logger.info(
                f"🔧 TOOL CALLED: {call.function_call.name}"
                f"({call.function_call.arguments})"
            )

    # Start agent
    await session.start(
        agent=RoofQuoteAgent(),
        room=ctx.room,
    )

    userdata.local_participant = ctx.room.local_participant

    # Initial greeting
    await session.generate_reply(
        instructions=(
            "Greet the user warmly and say: "
            "'Hello! Welcome to our Roof Quote service. "
            "I can schedule a free roof inspection for you. "
            "Could you start by telling me the property address?'"
        )
    )
    logger.info("✅ Roof Quote session ready")


def _publish_transcript(userdata: QuoteState, msg_type: str, text: str):
    """Helper to push transcript events to the frontend data channel."""
    try:
        data = {"type": msg_type, "text": text, "is_final": True}

        async def _send():
            if userdata.local_participant:
                await userdata.local_participant.publish_data(
                    json.dumps(data).encode(), reliable=True
                )

        asyncio.create_task(_send())
    except Exception as e:
        logger.warning(f"Transcript publish error: {e}")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    cli.run_app(server)
