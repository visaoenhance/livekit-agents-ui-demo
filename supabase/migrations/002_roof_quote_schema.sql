-- =============================================================================
-- Migration: 002_roof_quote_schema.sql
-- Roof Quote Concierge - Tables + availability helper function
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Table: rep_availability_slots
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "public"."rep_availability_slots" (
    "id"         uuid NOT NULL DEFAULT gen_random_uuid(),
    "rep_name"   text NOT NULL,
    "starts_at"  timestamptz NOT NULL,
    "ends_at"    timestamptz NOT NULL,
    "is_booked"  boolean NOT NULL DEFAULT false,
    PRIMARY KEY ("id")
);

ALTER TABLE "public"."rep_availability_slots" OWNER TO "postgres";

-- Index for fast availability lookups
CREATE INDEX IF NOT EXISTS idx_slots_unbooked_starts
    ON "public"."rep_availability_slots" (starts_at)
    WHERE is_booked = false;

-- ---------------------------------------------------------------------------
-- Table: roof_quote_requests
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "public"."roof_quote_requests" (
    "id"                  uuid NOT NULL DEFAULT gen_random_uuid(),
    "created_at"          timestamptz DEFAULT now(),
    "full_name"           text,
    "phone"               text,
    "address"             text NOT NULL,
    "roof_age_years"      int  NOT NULL,
    "has_damage"          boolean NOT NULL,
    "damage_notes"        text,
    "preferred_notes"     text,
    "status"              text NOT NULL DEFAULT 'scheduled',
    "appointment_slot_id" uuid REFERENCES "public"."rep_availability_slots"("id"),
    PRIMARY KEY ("id")
);

ALTER TABLE "public"."roof_quote_requests" OWNER TO "postgres";

-- ---------------------------------------------------------------------------
-- Function: find_next_available_slot(preferred_text, target_date)
--
-- target_date (optional): if provided, restrict search to that calendar day
--   (America/New_York). Falls back to any future day if no slots on that day.
--
-- time-of-day matching from preferred_text:
--   morning   → 06–11  Eastern
--   afternoon → 12–16  Eastern
--   evening   → 17–20  Eastern
--   otherwise → earliest
--
-- Returns a single rep_availability_slots row (or NULL if none).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_next_available_slot(
    preferred_text text,
    target_date    date DEFAULT NULL
)
RETURNS "public"."rep_availability_slots"
LANGUAGE plpgsql
AS $$
DECLARE
    result "public"."rep_availability_slots";
    pref   text;
BEGIN
    pref := lower(coalesce(preferred_text, ''));

    -- ── Specific-date search (with optional time-of-day) ──────────────────
    IF target_date IS NOT NULL THEN
        IF pref LIKE '%morning%' THEN
            SELECT * INTO result
            FROM "public"."rep_availability_slots"
            WHERE is_booked = false
              AND starts_at > now()
              AND (starts_at AT TIME ZONE 'America/New_York')::date = target_date
              AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 6 AND 11
            ORDER BY starts_at LIMIT 1;
        ELSIF pref LIKE '%afternoon%' THEN
            SELECT * INTO result
            FROM "public"."rep_availability_slots"
            WHERE is_booked = false
              AND starts_at > now()
              AND (starts_at AT TIME ZONE 'America/New_York')::date = target_date
              AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 12 AND 16
            ORDER BY starts_at LIMIT 1;
        ELSIF pref LIKE '%evening%' THEN
            SELECT * INTO result
            FROM "public"."rep_availability_slots"
            WHERE is_booked = false
              AND starts_at > now()
              AND (starts_at AT TIME ZONE 'America/New_York')::date = target_date
              AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 17 AND 20
            ORDER BY starts_at LIMIT 1;
        ELSE
            -- Any slot on that day
            SELECT * INTO result
            FROM "public"."rep_availability_slots"
            WHERE is_booked = false
              AND starts_at > now()
              AND (starts_at AT TIME ZONE 'America/New_York')::date = target_date
            ORDER BY starts_at LIMIT 1;
        END IF;

        -- If the requested date has no slots, return NULL so the caller can
        -- inform the user and offer the next available instead.
        RETURN result;
    END IF;

    -- ── Time-of-day search (no specific date) ─────────────────────────────
    IF pref LIKE '%morning%' THEN
        SELECT * INTO result
        FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
          AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 6 AND 11
        ORDER BY starts_at
        LIMIT 1;

    ELSIF pref LIKE '%afternoon%' THEN
        SELECT * INTO result
        FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
          AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 12 AND 16
        ORDER BY starts_at
        LIMIT 1;

    ELSIF pref LIKE '%evening%' THEN
        SELECT * INTO result
        FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
          AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 17 AND 20
        ORDER BY starts_at
        LIMIT 1;

    ELSE
        -- Default: earliest available
        SELECT * INTO result
        FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
        ORDER BY starts_at
        LIMIT 1;
    END IF;

    -- Fallback: if filtered search returns nothing, just pick earliest
    IF result IS NULL THEN
        SELECT * INTO result
        FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
        ORDER BY starts_at
        LIMIT 1;
    END IF;

    RETURN result;
END;
$$;

-- ---------------------------------------------------------------------------
-- Function: find_available_slots(preferred_text, slot_count)
--
-- Returns the next N unbooked slots, optionally filtered by time-of-day from
-- preferred_text (morning/afternoon/evening). Used by the agent to present
-- a numbered pick-list to the user.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_available_slots(
    preferred_text text    DEFAULT '',
    slot_count     integer DEFAULT 5
)
RETURNS SETOF "public"."rep_availability_slots"
LANGUAGE plpgsql
AS $$
DECLARE
    pref text;
BEGIN
    pref := lower(coalesce(preferred_text, ''));

    IF pref LIKE '%morning%' THEN
        RETURN QUERY
        SELECT * FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
          AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 6 AND 11
        ORDER BY starts_at
        LIMIT slot_count;

    ELSIF pref LIKE '%afternoon%' THEN
        RETURN QUERY
        SELECT * FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
          AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 12 AND 16
        ORDER BY starts_at
        LIMIT slot_count;

    ELSIF pref LIKE '%evening%' THEN
        RETURN QUERY
        SELECT * FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
          AND EXTRACT(HOUR FROM starts_at AT TIME ZONE 'America/New_York') BETWEEN 17 AND 20
        ORDER BY starts_at
        LIMIT slot_count;

    ELSE
        RETURN QUERY
        SELECT * FROM "public"."rep_availability_slots"
        WHERE is_booked = false
          AND starts_at > now()
        ORDER BY starts_at
        LIMIT slot_count;
    END IF;
END;
$$;
