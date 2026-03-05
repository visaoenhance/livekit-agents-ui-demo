-- =============================================================================
-- Seed: seed_roof_quote.sql
-- Inserts 90 availability slots across the next 30 days (3 per day, 3 reps).
-- Uses fixed offsets from "today" so the demo always has future slots.
-- Slots are at 10:00 AM, 1:00 PM, 4:00 PM Eastern (15:00, 18:00, 21:00 UTC)
-- =============================================================================

-- Truncate to allow re-seeding safely
TRUNCATE "public"."rep_availability_slots" CASCADE;

INSERT INTO "public"."rep_availability_slots" (rep_name, starts_at, ends_at)
SELECT
    rep_name,
    (CURRENT_DATE + (day_offset || ' days')::interval + (slot_hour || ' hours')::interval)::timestamptz AS starts_at,
    (CURRENT_DATE + (day_offset || ' days')::interval + (slot_hour || ' hours')::interval + interval '1 hour')::timestamptz AS ends_at
FROM
    generate_series(0, 30) AS day_offset,
    (VALUES
        ('Alex Rivera',  15),   -- 10 AM ET = 15:00 UTC
        ('Jordan Lee',   18),   -- 1 PM ET  = 18:00 UTC
        ('Sam Torres',   21)    -- 4 PM ET  = 21:00 UTC
    ) AS reps(rep_name, slot_hour)
ORDER BY starts_at;

-- Sanity check
SELECT count(*) AS total_slots FROM "public"."rep_availability_slots";
