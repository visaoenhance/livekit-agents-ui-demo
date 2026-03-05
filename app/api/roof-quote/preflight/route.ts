/**
 * GET /api/roof-quote/preflight
 *
 * Server-side pre-flight diagnostics for the Roof Quote Concierge demo.
 * Runs checks in parallel and returns a map of results.
 *
 * Called by the PreflightPanel component before session start.
 */

import { NextResponse } from 'next/server';
import { RoomServiceClient } from 'livekit-server-sdk';
import { createClient } from '@supabase/supabase-js';

export interface ServerCheckResult {
  ok: boolean;
  detail: string;
}

export interface PreflightServerResponse {
  livekit_api:  ServerCheckResult;
  database:     ServerCheckResult;
  openai_key:   ServerCheckResult;
  agent_worker: ServerCheckResult;
}

// ── Individual check functions ──────────────────────────────────────────────

async function checkLiveKitApi(): Promise<ServerCheckResult> {
  const url    = process.env.LIVEKIT_URL;
  const key    = process.env.LIVEKIT_API_KEY;
  const secret = process.env.LIVEKIT_API_SECRET;

  if (!url || !key || !secret) {
    const missing = [!url && 'LIVEKIT_URL', !key && 'LIVEKIT_API_KEY', !secret && 'LIVEKIT_API_SECRET']
      .filter(Boolean).join(', ');
    return { ok: false, detail: `Missing env vars: ${missing}` };
  }

  try {
    const svc = new RoomServiceClient(url, key, secret);
    // listRooms verifies creds + round-trip to LiveKit cloud
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5000);
    await svc.listRooms();
    clearTimeout(t);
    return { ok: true, detail: `API key valid — connected to ${url.replace('wss://', '')}` };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, detail: msg.slice(0, 120) };
  }
}

async function checkDatabase(): Promise<ServerCheckResult> {
  const url = process.env.LOCAL_SUPABASE_URL;
  const key = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    const missing = [!url && 'LOCAL_SUPABASE_URL', !key && 'LOCAL_SUPABASE_SERVICE_ROLE_KEY']
      .filter(Boolean).join(', ');
    return { ok: false, detail: `Missing env vars: ${missing}` };
  }

  try {
    const sb = createClient(url, key, {
      auth: { persistSession: false },
      global: { fetch: (u, opts) => fetch(u, { ...opts, signal: AbortSignal.timeout(4000) }) },
    });
    const { data, error } = await sb
      .from('rep_availability_slots')
      .select('id', { count: 'exact', head: true });
    if (error) throw new Error(error.message);

    const { count } = await sb
      .from('rep_availability_slots')
      .select('*', { count: 'exact', head: true })
      .eq('is_booked', false)
      .gte('starts_at', new Date().toISOString());

    return {
      ok: true,
      detail: `Supabase reachable — ${count ?? 0} open slot(s) available`,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
      return { ok: false, detail: 'Supabase not running — start with: npx supabase start' };
    }
    return { ok: false, detail: msg.slice(0, 120) };
  }
}

function checkOpenAiKey(): ServerCheckResult {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return { ok: false, detail: 'OPENAI_API_KEY not set' };
  if (!key.startsWith('sk-')) return { ok: false, detail: 'OPENAI_API_KEY looks malformed (expected sk-…)' };
  return { ok: true, detail: `Key present (sk-…${key.slice(-4)})` };
}

async function checkAgentWorker(): Promise<ServerCheckResult> {
  // LiveKit has no "list workers" REST API, so we probe indirectly:
  // if any agent participant named AGENT_NAME exists in ANY current room,
  // the worker is live. If no rooms exist, we fall back to "unknown".
  const url    = process.env.LIVEKIT_URL;
  const key    = process.env.LIVEKIT_API_KEY;
  const secret = process.env.LIVEKIT_API_SECRET;
  if (!url || !key || !secret) return { ok: false, detail: 'LiveKit creds missing' };

  const AGENT_NAME = 'roof-quote-concierge';

  try {
    const svc = new RoomServiceClient(url, key, secret);
    const rooms = await svc.listRooms();

    for (const room of rooms) {
      const participants = await svc.listParticipants(room.name);
      const agentParticipant = participants.find(
        (p) => p.identity.includes(AGENT_NAME) || p.name.includes(AGENT_NAME)
      );
      if (agentParticipant) {
        return { ok: true, detail: `Worker active in room "${room.name}"` };
      }
    }

    // No current room has the agent — but that's normal when idle.
    // We can't know if the Python process is running without a direct ping.
    return {
      ok: true,
      detail: 'No active session — worker status unknown (check terminal: tail -f /tmp/roof-quote-agent.log)',
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, detail: msg.slice(0, 120) };
  }
}

// ── Handler ─────────────────────────────────────────────────────────────────

export async function GET() {
  const [livekitRes, dbRes, agentRes] = await Promise.allSettled([
    checkLiveKitApi(),
    checkDatabase(),
    checkAgentWorker(),
  ]);

  const get = (r: PromiseSettledResult<ServerCheckResult>): ServerCheckResult =>
    r.status === 'fulfilled'
      ? r.value
      : { ok: false, detail: String((r as PromiseRejectedResult).reason) };

  const resp: PreflightServerResponse = {
    livekit_api:  get(livekitRes),
    database:     get(dbRes),
    openai_key:   checkOpenAiKey(),   // sync, no need to allSettled
    agent_worker: get(agentRes),
  };

  const allOk = Object.values(resp).every((r) => r.ok);
  return NextResponse.json(resp, { status: allOk ? 200 : 207 });
}
