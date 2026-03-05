'use client';

/**
 * Roof Quote Concierge – Voice Demo  (LiveKit Agents UI)
 *
 * Uses the official Agents UI component library installed via shadcn:
 *   - AgentSessionProvider      session context + audio renderer
 *   - AgentAudioVisualizerBar/Radial/Wave/Aura  switchable visualizers (color/shift/lineWidth controls)
 *   - AgentControlBar           mic toggle + disconnect
 *   - AgentChatTranscript       realtime transcript via LiveKit text streams
 *
 * Session: useSession(TokenSource.endpoint('/api/roof-quote/token'))
 * The SDK sends room_config with agentName automatically, token route
 * passes it through — no manual AgentDispatchClient needed.
 *
 * ── End-to-end trace logged to console ──────────────────────────────────────
 *   ① Session starting
 *   ② Token requested  (fetch intercepted)
 *   ③ Token received   (server_url + participant_token)
 *   ④ Connecting       (ConnectionState → Connecting)
 *   ⑤ Room connected   (RoomEvent.Connected — room name + SID)
 *   ⑥ Local user joined (local participant identity)
 *   ⑦ Agent joined     (RoomEvent.ParticipantConnected)
 *   ⑧ Agent audio track subscribed (RoomEvent.TrackSubscribed)
 *   ⑨ Agent speaking   (agentState → speaking)
 *   ⑩ Ready to listen  (agentState → listening)
 */

import { useEffect, useRef, useState } from 'react';
import { ConnectionState, RoomEvent, Track, type Room, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication } from 'livekit-client';
import { TokenSource } from 'livekit-client';
import { useSession, useAgent, useSessionMessages, useSessionContext, useDataChannel, useLocalParticipant, useIsSpeaking } from '@livekit/components-react';

import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Info } from 'lucide-react';
import { AgentSessionProvider } from '@/components/agents-ui/agent-session-provider';
import { AgentAudioVisualizerBar } from '@/components/agents-ui/agent-audio-visualizer-bar';
import { AgentAudioVisualizerRadial } from '@/components/agents-ui/agent-audio-visualizer-radial';
import { AgentAudioVisualizerWave } from '@/components/agents-ui/agent-audio-visualizer-wave';
import { AgentAudioVisualizerAura } from '@/components/agents-ui/agent-audio-visualizer-aura';
import { AgentControlBar } from '@/components/agents-ui/agent-control-bar';
import { AgentDisconnectButton } from '@/components/agents-ui/agent-disconnect-button';
import { AgentChatTranscript } from '@/components/agents-ui/agent-chat-transcript';
import { AgentAudioVisualizerGrid } from '@/components/agents-ui/agent-audio-visualizer-grid';
import { StartAudioButton } from '@/components/agents-ui/start-audio-button';

const AGENT_NAME = 'roof-quote-concierge';

// ─── SectionHeader ───────────────────────────────────────────────────────────

function SectionHeader({ title, tooltip }: { title: string; tooltip: React.ReactNode }) {
  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium text-muted-foreground">{title}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Info className="w-3.5 h-3.5 text-muted-foreground/40 hover:text-muted-foreground cursor-pointer transition-colors" />
          </TooltipTrigger>
          <TooltipContent side="right" className="max-w-[260px] text-xs leading-relaxed whitespace-pre-line">
            {tooltip}
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}

// Stable at module scope
const tokenSource = TokenSource.endpoint('/api/roof-quote/token');

// ─── Trace logger ────────────────────────────────────────────────────────────

function ts() {
  return new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
}

function rqLog(step: string, detail = '') {
  const msg = detail ? `[RQ ${ts()}] ${step}  —  ${detail}` : `[RQ ${ts()}] ${step}`;
  console.log('%c' + msg, 'color:#6ee7b7;font-weight:600;font-family:monospace');
}

function rqWarn(step: string, detail = '') {
  console.warn(`[RQ ${ts()}] ⚠  ${step}${detail ? '  —  ' + detail : ''}`);
}

function rqError(step: string, detail = '') {
  console.error(`[RQ ${ts()}] ✗  ${step}${detail ? '  —  ' + detail : ''}`);
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface RoofConfirmation {
  confirmation_id: string;
  scheduled_time: string;
  rep_name: string;
  address: string;
  full_name?: string;
  phone?: string;
}

function fmtTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long', month: 'long', day: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

// ─── Inner app – inside AgentSessionProvider ──────────────────────────────────

function RoofQuoteInner({ onConfirm, confirmation }: {
  onConfirm: (c: RoofConfirmation) => void;
  confirmation: RoofConfirmation | null;
}) {
  const agent = useAgent();
  const session = useSessionContext();
  // microphoneTrack is the agent's audio output (what we visualize)
  const audioTrack = 'microphoneTrack' in agent ? agent.microphoneTrack : undefined;
  const agentState = agent.state;
  const { messages } = useSessionMessages();

  // User's microphone track for the user-side visualizer
  const { localParticipant } = useLocalParticipant();
  const isUserSpeaking = useIsSpeaking(localParticipant);
  const userVizState = (isUserSpeaking ? 'speaking' : 'listening') as typeof agentState;
  const userMicTrack = localParticipant?.getTrackPublication(Track.Source.Microphone)?.audioTrack;

  // ── Log agent state transitions ──────────────────────────────────────────
  const prevAgentState = useRef<string>('');
  useEffect(() => {
    if (agentState === prevAgentState.current) return;
    const prev = prevAgentState.current;
    prevAgentState.current = agentState;

    if (!prev) return; // skip initial mount noise

    if (agentState === 'failed') {
      rqError('Agent failed to connect — timed out waiting for agent to join room', `(was: ${prev})`);
      return;
    }
    const icons: Record<string, string> = {
      connecting:            '⑦  Agent connecting',
      'pre-connect-buffering': '   Agent pre-connect-buffering (recording mic before agent ready)',
      initializing:          '⑦  Agent initializing',
      idle:                  '   Agent idle',
      listening:             '⑩  Agent listening  ← ready for you to speak',
      thinking:              '   Agent thinking',
      speaking:              '⑨  Agent speaking  (greeting)',
      disconnected:          '   Agent disconnected',
    };
    const label = icons[agentState] ?? `   Agent state → ${agentState}`;
    rqLog(label, `(was: ${prev})`);
  }, [agentState]);

  // ── Log first transcript message (greeting received) ─────────────────────
  const loggedFirst = useRef(false);
  useEffect(() => {
    if (!loggedFirst.current && messages.length > 0) {
      loggedFirst.current = true;
      const first = messages[0];
      const snippet = ('content' in first ? String(first.content ?? '') : '').slice(0, 80);
      rqLog('⑨  Agent first message received', snippet ? `"${snippet}…"` : '(transcript)');
    }
  }, [messages]);

  // ── Handle roof_quote_confirmed via LiveKit data channel ──────────────────
  // useDataChannel subscribes to the 'roof_quote_confirmed' topic on the
  // room's data channel — the correct way to receive agent→client events.
  useDataChannel('roof_quote_confirmed', (msg) => {
    try {
      const data = JSON.parse(new TextDecoder().decode(msg.payload)) as RoofConfirmation;
      onConfirm(data);
    } catch { /* ignore malformed payloads */ }
  });

  // ── Failed state ─────────────────────────────────────────────────────────
  if (agentState === 'failed') {
    return (
      <div className="flex flex-col items-center gap-4 py-10">
        <div className="text-red-400 text-4xl">⚠</div>
        <p className="font-semibold text-red-400">Agent failed to connect</p>
        <p className="text-sm text-muted-foreground text-center max-w-xs">
          The AI agent didn't join within the timeout. Check that the Python agent is running
          and registered, then try again.
        </p>
        <Button
          onClick={() => session.end()}
          className="mt-2"
        >
          ↩ Try Again
        </Button>
      </div>
    );
  }

  // ── Visualizer controls state ─────────────────────────────────────────────
  type VizType = 'bar' | 'radial' | 'wave' | 'aura' | 'grid';
  const [vizType, setVizType] = useState<VizType>('bar');
  const [vizColor, setVizColor] = useState<string>('#1FD5F9');
  const [userVizColor, setUserVizColor] = useState<string>('#a78bfa');
  const [colorShift, setColorShift] = useState<number>(0.05);
  const [lineWidth, setLineWidth] = useState<number>(2);

  const VIZ_TYPES: { id: VizType; label: string }[] = [
    { id: 'bar',    label: 'Bar'    },
    { id: 'radial', label: 'Radial' },
    { id: 'wave',   label: 'Wave'   },
    { id: 'aura',   label: 'Aura'   },
    { id: 'grid',   label: 'Grid'   },
  ];

  return (
    <div className="flex flex-col gap-4 w-full flex-1 min-h-0 overflow-y-auto">
      {/* Agent Controls section */}
      <SectionHeader
        title="Agent Controls"
        tooltip={`Agent Control Bar\n\nLiveKit's control interface for managing the voice session.\n\nIncludes:\n• microphone controls\n• call controls\n• session state\n\nnpx shadcn@latest add @agents-ui/agent-control-bar`}
      />
      {/* Visualizer type + style controls — with mic/end-call on the right */}
      <div className="w-full flex-shrink-0 rounded-xl border border-border bg-card p-3">
        <div className="flex gap-3">
          {/* Left: style + color controls */}
          <div className="flex-1 space-y-3">
            {/* Type toggle */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground w-20 flex-shrink-0">Style</span>
              <div className="flex rounded-lg overflow-hidden border border-border divide-x divide-border text-xs font-medium">
                {VIZ_TYPES.map(({ id, label }) => (
                  <button
                    key={id}
                    onClick={() => setVizType(id)}
                    className={`px-3 py-1.5 transition-colors ${
                      vizType === id
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-secondary text-foreground hover:bg-muted'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Color picker */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground w-20 flex-shrink-0">Agent color</span>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={vizColor}
                  onChange={(e) => setVizColor(e.target.value)}
                  className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent p-0"
                />
                <input
                  type="text"
                  value={vizColor}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (/^#[0-9a-fA-F]{0,6}$/.test(v)) setVizColor(v);
                  }}
                  className="w-24 rounded-md border border-border bg-secondary text-foreground px-2 py-1 text-xs font-mono"
                  maxLength={7}
                />
              </div>
            </div>

            {/* User mic color */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground w-20 flex-shrink-0">Your color</span>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={userVizColor}
                  onChange={(e) => setUserVizColor(e.target.value)}
                  className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent p-0"
                />
                <input
                  type="text"
                  value={userVizColor}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (/^#[0-9a-fA-F]{0,6}$/.test(v)) setUserVizColor(v);
                  }}
                  className="w-24 rounded-md border border-border bg-secondary text-foreground px-2 py-1 text-xs font-mono"
                  maxLength={7}
                />
              </div>
            </div>

            {/* Color shift — Wave + Aura only */}
            {(vizType === 'wave' || vizType === 'aura') && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground w-20 flex-shrink-0">Color shift</span>
                <input
                  type="range" min={0} max={1} step={0.01}
                  value={colorShift}
                  onChange={(e) => setColorShift(parseFloat(e.target.value))}
                  className="flex-1 accent-primary"
                />
                <span className="text-xs text-muted-foreground w-8 text-right">{colorShift.toFixed(2)}</span>
              </div>
            )}

            {/* Line width — Wave only */}
            {vizType === 'wave' && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground w-20 flex-shrink-0">Line width</span>
                <input
                  type="range" min={1} max={8} step={0.5}
                  value={lineWidth}
                  onChange={(e) => setLineWidth(parseFloat(e.target.value))}
                  className="flex-1 accent-primary"
                />
                <span className="text-xs text-muted-foreground w-8 text-right">{lineWidth}px</span>
              </div>
            )}
          </div>

          {/* Right: mic (top) + end call (below), separated by border */}
          <div className="flex flex-col items-center justify-center gap-2 pl-3 border-l border-border">
            <StartAudioButton
              label="🔊 Audio"
              variant="secondary"
              size="sm"
            />
            <AgentControlBar controls={{ microphone: true, leave: false, camera: false, screenShare: false, chat: false }} />
            <AgentDisconnectButton size="default" variant="outline" className="w-full text-xs">
              End Call
            </AgentDisconnectButton>
          </div>
        </div>
      </div>

      {/* Audio Visualizers section */}
      <SectionHeader
        title="Audio Visualizers"
        tooltip={`Audio Visualizers\n\nLiveKit Agents UI provides multiple real-time voice visualizers that reflect agent states such as:\n• connecting\n• listening\n• speaking\n• thinking\n\nnpx shadcn@latest add @agents-ui/agent-audio-visualizer-bar`}
      />
      {/* Dual visualizer: Agent (left) + User mic (right) — all 5 types stay mounted for instant switching */}
      <div className="flex items-start gap-6 py-4 flex-shrink-0">
        {/* Agent visualizer */}
        <div className="flex flex-col items-center gap-2 flex-1 min-w-0">
          <p className="text-xs uppercase tracking-widest text-muted-foreground/50">Agent</p>
          <div className="scale-[1.2] origin-center my-[14px]">
            <div className={vizType !== 'bar'    ? 'hidden' : ''}><AgentAudioVisualizerBar    audioTrack={audioTrack}    state={agentState}    barCount={5}  size="md" color={vizColor     as `#${string}`} /></div>
            <div className={vizType !== 'radial' ? 'hidden' : ''}><AgentAudioVisualizerRadial audioTrack={audioTrack}    state={agentState}    barCount={16} size="md" color={vizColor     as `#${string}`} /></div>
            <div className={vizType !== 'wave'   ? 'hidden' : ''}><AgentAudioVisualizerWave   audioTrack={audioTrack}    state={agentState}    size="md" color={vizColor     as `#${string}`} colorShift={colorShift} lineWidth={lineWidth} /></div>
            <div className={vizType !== 'aura'   ? 'hidden' : ''}><AgentAudioVisualizerAura   audioTrack={audioTrack}    state={agentState}    size="md" color={vizColor     as `#${string}`} colorShift={colorShift} /></div>
            <div className={vizType !== 'grid'   ? 'hidden' : ''}><AgentAudioVisualizerGrid   audioTrack={audioTrack}    state={agentState}    size="md" color={vizColor     as `#${string}`} /></div>
          </div>
          <p className="text-xs font-mono uppercase tracking-widest text-muted-foreground/50">{agentState}</p>
        </div>

        {/* User mic visualizer */}
        <div className="flex flex-col items-center gap-2 flex-1 min-w-0">
          <p className="text-xs uppercase tracking-widest text-muted-foreground/50">You</p>
          <div className="scale-[1.2] origin-center my-[14px]">
            <div className={vizType !== 'bar'    ? 'hidden' : ''}><AgentAudioVisualizerBar    audioTrack={userMicTrack}  state={userVizState}  barCount={5}  size="md" color={userVizColor as `#${string}`} /></div>
            <div className={vizType !== 'radial' ? 'hidden' : ''}><AgentAudioVisualizerRadial audioTrack={userMicTrack}  state={userVizState}  barCount={16} size="md" color={userVizColor as `#${string}`} /></div>
            <div className={vizType !== 'wave'   ? 'hidden' : ''}><AgentAudioVisualizerWave   audioTrack={userMicTrack}  state={userVizState}  size="md" color={userVizColor as `#${string}`} colorShift={colorShift} lineWidth={lineWidth} /></div>
            <div className={vizType !== 'aura'   ? 'hidden' : ''}><AgentAudioVisualizerAura   audioTrack={userMicTrack}  state={userVizState}  size="md" color={userVizColor as `#${string}`} colorShift={colorShift} /></div>
            <div className={vizType !== 'grid'   ? 'hidden' : ''}><AgentAudioVisualizerGrid   audioTrack={userMicTrack}  state={userVizState}  size="md" color={userVizColor as `#${string}`} /></div>
          </div>
          <p className="text-xs font-mono uppercase tracking-widest text-muted-foreground/50">{userVizState}</p>
        </div>
      </div>

      {/* Chat Transcript section */}
      <SectionHeader
        title="Chat Transcript"
        tooltip={`Agent Chat Transcript\n\nDisplays the conversational history between the user and the AI agent during the voice session.\n\nnpx shadcn@latest add @agents-ui/agent-chat-transcript`}
      />
      {/* Official Agents UI chat transcript — bounded height, scrolls internally */}
      <AgentChatTranscript
        agentState={agentState}
        messages={messages}
        className={`w-full rounded-xl border border-border bg-card ${
          confirmation ? 'flex-shrink-0 min-h-[160px] max-h-[260px]' : 'flex-1 min-h-[180px] max-h-[360px]'
        }`}
      />

      {/* Confirmation cards — rendered inside the session flex column so they're always in-view */}
      {confirmation && <ConfirmationCard c={confirmation} />}
    </div>
  );
}

// ─── Pre-flight diagnostics ───────────────────────────────────────────────────

type CheckStatus = 'idle' | 'running' | 'ok' | 'warn' | 'fail';
interface Check { id: string; label: string; status: CheckStatus; detail: string; critical: boolean; }

const INITIAL_CHECKS: Check[] = [
  { id: 'livekit_api',    label: 'LiveKit cloud API',         status: 'idle', detail: '', critical: true  },
  { id: 'database',       label: 'Supabase database',         status: 'idle', detail: '', critical: true  },
  { id: 'openai_key',     label: 'OpenAI API key',            status: 'idle', detail: '', critical: true  },
  { id: 'agent_worker',   label: 'Agent worker registered',   status: 'idle', detail: '', critical: false },
  { id: 'token_endpoint', label: 'Token endpoint',            status: 'idle', detail: '', critical: true  },
  { id: 'microphone',     label: 'Microphone permission',     status: 'idle', detail: '', critical: false },
];

function CheckIcon({ status }: { status: CheckStatus }) {
  if (status === 'running') return <div className="w-3.5 h-3.5 border-2 border-primary/60 border-t-transparent rounded-full animate-spin flex-shrink-0" />;
  if (status === 'ok')      return <span className="text-green-400 font-bold text-sm leading-none">✓</span>;
  if (status === 'warn')    return <span className="text-yellow-400 text-sm leading-none">⚠</span>;
  if (status === 'fail')    return <span className="text-red-400 font-bold text-sm leading-none">✗</span>;
  return <span className="text-muted-foreground/40 text-sm leading-none">○</span>;
}

function PreflightPanel({ onStart, starting }: { onStart: () => void; starting: boolean }) {
  const [checks, setChecks] = useState<Check[]>(INITIAL_CHECKS);
  const [isRunning, setIsRunning] = useState(false);
  const [ranOnce, setRanOnce] = useState(false);

  function patchCheck(id: string, status: CheckStatus, detail: string) {
    setChecks(prev => prev.map(c => c.id === id ? { ...c, status, detail } : c));
  }

  async function runChecks() {
    setIsRunning(true);
    setRanOnce(true);
    setChecks(prev => prev.map(c => ({ ...c, status: 'running' as CheckStatus, detail: '' })));

    const [serverPreflight, tokenCheck, micCheck] = await Promise.allSettled([
      // ── Server: LiveKit API + DB + OpenAI key + agent ──────────────────
      fetch('/api/roof-quote/preflight').then(r => r.json()),

      // ── Client: token endpoint round-trip ──────────────────────────────
      (async () => {
        const t0 = Date.now();
        const res = await fetch('/api/roof-quote/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(6000),
        });
        const data = await res.json();
        if (!data.server_url || !data.participant_token) throw new Error('Missing server_url or participant_token');
        return { ms: Date.now() - t0, server_url: String(data.server_url) };
      })(),

      // ── Client: microphone permission ──────────────────────────────────
      (async () => {
        if (!navigator.permissions) throw new Error('Permissions API unavailable');
        const result = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        return result.state; // 'granted' | 'prompt' | 'denied'
      })(),
    ]);

    // Apply server results
    if (serverPreflight.status === 'fulfilled') {
      const d = serverPreflight.value as Record<string, { ok: boolean; detail: string }>;
      patchCheck('livekit_api',  d.livekit_api?.ok  ? 'ok' : 'fail', d.livekit_api?.detail  ?? '');
      patchCheck('database',     d.database?.ok     ? 'ok' : 'fail', d.database?.detail     ?? '');
      patchCheck('openai_key',   d.openai_key?.ok   ? 'ok' : 'fail', d.openai_key?.detail   ?? '');
      const aw = d.agent_worker;
      const isUnknown = aw?.detail?.includes('unknown');
      patchCheck('agent_worker', !aw ? 'fail' : aw.ok ? (isUnknown ? 'warn' : 'ok') : 'fail', aw?.detail ?? '');
    } else {
      const msg = `Preflight API error: ${serverPreflight.reason}`;
      ['livekit_api', 'database', 'openai_key', 'agent_worker'].forEach(id => patchCheck(id, 'fail', msg));
    }

    // Apply token endpoint result
    if (tokenCheck.status === 'fulfilled') {
      patchCheck('token_endpoint', 'ok', `Token received in ${tokenCheck.value.ms}ms`);
    } else {
      patchCheck('token_endpoint', 'fail', String(tokenCheck.reason).slice(0, 100));
    }

    // Apply microphone result
    if (micCheck.status === 'fulfilled') {
      const state = micCheck.value;
      patchCheck('microphone',
        state === 'granted' ? 'ok' : state === 'prompt' ? 'warn' : 'fail',
        state === 'granted' ? 'Permission granted' : state === 'prompt' ? 'Will ask on session start' : 'Permission denied — enable in browser settings',
      );
    } else {
      patchCheck('microphone', 'warn', 'Could not query permission — will ask on session start');
    }

    setIsRunning(false);
  }

  // Auto-run once on mount
  useEffect(() => { runChecks(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const allCriticalOk  = checks.filter(c => c.critical).every(c => c.status === 'ok');
  const hasCriticalFail = checks.filter(c => c.critical).some(c => c.status === 'fail');
  const allDone        = checks.every(c => c.status !== 'idle' && c.status !== 'running');

  return (
    <div className="w-full flex flex-col gap-4">
      {/* Diagnostics card */}
      <div className="w-full rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold tracking-wide">Pre-flight Diagnostics</p>
          <Button
            onClick={runChecks}
            disabled={isRunning}
            variant="ghost"
            size="sm"
            className="text-xs h-auto py-1 px-2"
          >
            {isRunning ? 'Running…' : '↺ Re-run'}
          </Button>
        </div>

        <div className="space-y-2">
          {checks.map(check => (
            <div key={check.id} className="flex items-start gap-2.5">
              <div className="w-4 flex-shrink-0 flex items-center justify-center mt-0.5">
                <CheckIcon status={check.status} />
              </div>
              <div className="flex-1 min-w-0">
                <p className={`text-sm ${check.status === 'fail' ? 'text-red-400' : check.status === 'warn' ? 'text-yellow-400' : ''}`}>
                  {check.label}
                  {!check.critical && <span className="ml-1.5 text-xs text-muted-foreground/50">(optional)</span>}
                </p>
                {check.detail && (
                  <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{check.detail}</p>
                )}
              </div>
            </div>
          ))}
        </div>

        {allDone && (
          <div className={`text-xs pt-1 border-t ${allCriticalOk ? 'text-green-400' : hasCriticalFail ? 'text-red-400' : 'text-muted-foreground'}`}>
            {allCriticalOk
              ? '✓ All critical systems ready'
              : hasCriticalFail
              ? '✗ One or more critical checks failed — fix before starting'
              : '⚠ Non-critical warnings — session may still work'
            }
          </div>
        )}
      </div>

      {/* Start button */}
      <div className="flex flex-col items-center gap-2">
        <button
          onClick={onStart}
          disabled={!allCriticalOk || starting || !allDone}
          className="w-full px-8 py-3.5 bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed font-semibold rounded-xl text-base transition"
        >
          {starting ? 'Starting…' : !allDone ? 'Checking systems…' : !allCriticalOk ? 'Fix issues above first' : '🎙  Start Voice Session'}
        </button>
        <p className="text-xs text-muted-foreground">Allow microphone access when prompted</p>
      </div>
    </div>
  );
}

// ─── Confirmation card ────────────────────────────────────────────────────────

function ConfirmationCard({ c }: { c: RoofConfirmation }) {
  const rows: [string, string][] = [
    ['Address', c.address],
    ['Time', fmtTime(c.scheduled_time)],
    ['Rep', c.rep_name],
    ['Ref #', `#${c.confirmation_id.slice(0, 8).toUpperCase()}`],
    ...(c.full_name ? [['Customer', c.full_name] as [string, string]] : []),
    ...(c.phone     ? [['Phone',    c.phone]     as [string, string]] : []),
  ];

  return (
    <div className="w-full grid grid-cols-2 gap-3">
      {/* Left: ops/business summary */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Booking Summary</p>
        <table className="w-full">
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label} className="border-t border-border/40 first:border-t-0">
                <td className="py-1.5 pr-3 text-xs text-muted-foreground whitespace-nowrap align-top">{label}</td>
                <td className="py-1.5 text-xs font-medium break-words align-top">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Right: customer-facing confirmation */}
      <div className="rounded-xl border border-green-600/30 bg-green-500/5 dark:bg-green-950/20 p-4 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-full bg-green-500/20 flex items-center justify-center flex-shrink-0">
            <span className="text-green-400 text-xs leading-none">✓</span>
          </div>
          <p className="text-green-600 dark:text-green-400 font-semibold text-sm">Appointment Confirmed</p>
        </div>
        <p className="text-sm leading-relaxed">
          Your roof inspection at <span className="font-medium">{c.address}</span> is scheduled for{' '}
          <span className="font-medium">{fmtTime(c.scheduled_time)}</span>.
        </p>
        <p className="text-sm text-muted-foreground">
          {c.rep_name} will be your representative.{c.full_name ? ` See you then, ${c.full_name}.` : ' See you then!'}
        </p>
        <p className="text-xs text-muted-foreground/50 font-mono mt-auto pt-1">
          Ref: #{c.confirmation_id.slice(0, 8).toUpperCase()}
        </p>
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function RoofQuotePage() {
  const session = useSession(tokenSource, { agentName: AGENT_NAME });
  const [confirmation, setConfirmation] = useState<RoofConfirmation | null>(null);
  const [starting, setStarting] = useState(false);

  const isDisconnected = session.connectionState === ConnectionState.Disconnected;
  const isConnecting = session.connectionState === ConnectionState.Connecting;
  const isConnected = session.isConnected;

  // ── Log ConnectionState transitions ────────────────────────────────────────
  const prevConnState = useRef<ConnectionState | null>(null);
  useEffect(() => {
    if (session.connectionState === prevConnState.current) return;
    const prev = prevConnState.current;
    prevConnState.current = session.connectionState;
    if (prev === null) return; // skip initial render

    switch (session.connectionState) {
      case ConnectionState.Connecting:
        rqLog('④  Connecting', 'room connecting to LiveKit cloud…');
        break;
      case ConnectionState.Connected:
        // ⑤ is logged by RoomEvent.Connected handler (has room name)
        break;
      case ConnectionState.Disconnected:
        rqLog('   Disconnected');
        break;
      case ConnectionState.Reconnecting:
        rqWarn('Reconnecting…');
        break;
    }
  }, [session.connectionState]);

  // ── Subscribe to Room events once the room object is available ─────────────
  useEffect(() => {
    const room: Room = (session as any).room;
    if (!room) return;

    const onConnected = () => {
      rqLog('⑤  Room connected', `name="${room.name}"`);
      rqLog('⑥  Local user joined', `identity="${room.localParticipant.identity}"`);
    };

    const onParticipantConnected = (p: RemoteParticipant) => {
      // Agent participants have kind=2 (AGENT) in LiveKit
      const kind = (p as any).kind;
      const isAgent = kind === 2 || p.identity.startsWith('agent') || p.identity.includes(AGENT_NAME);
      if (isAgent) {
        rqLog('⑦  Agent joined room', `identity="${p.identity}"  name="${p.name}"  kind=${kind}`);
      } else {
        rqLog('   Remote participant joined', `identity="${p.identity}"  kind=${kind}`);
      }
    };

    const onParticipantDisconnected = (p: RemoteParticipant) => {
      rqLog('   Remote participant left', `identity="${p.identity}"`);
    };

    const onTrackPublished = (pub: RemoteTrackPublication, p: RemoteParticipant) => {
      rqLog('   Agent track published', `kind=${pub.kind}  sid=${pub.trackSid}  participant="${p.identity}"`);
    };

    const onTrackSubscribed = (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (track.kind === Track.Kind.Audio) {
        rqLog('⑧  Agent audio track subscribed', `sid=${pub.trackSid}  participant="${p.identity}"`);
        rqLog('   AudioContext will start on first user gesture if needed');
      } else {
        rqLog('   Remote track subscribed', `kind=${track.kind}  participant="${p.identity}"`);
      }
    };

    const onTrackSubscriptionFailed = (sid: string, p: RemoteParticipant) => {
      rqError('Track subscription failed', `sid=${sid}  participant="${p.identity}"`);
    };

    const onReconnecting = () => rqWarn('Room reconnecting…');
    const onReconnected = () => rqLog('Room reconnected');
    const onDisconnected = (reason?: unknown) => rqLog('Room disconnected', `reason="${reason}"`);

    room.on(RoomEvent.Connected, onConnected);
    room.on(RoomEvent.ParticipantConnected, onParticipantConnected);
    room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
    room.on(RoomEvent.TrackPublished, onTrackPublished);
    room.on(RoomEvent.TrackSubscribed, onTrackSubscribed);
    room.on(RoomEvent.TrackSubscriptionFailed, onTrackSubscriptionFailed);
    room.on(RoomEvent.Reconnecting, onReconnecting);
    room.on(RoomEvent.Reconnected, onReconnected);
    room.on(RoomEvent.Disconnected, onDisconnected);

    return () => {
      room.off(RoomEvent.Connected, onConnected);
      room.off(RoomEvent.ParticipantConnected, onParticipantConnected);
      room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
      room.off(RoomEvent.TrackPublished, onTrackPublished);
      room.off(RoomEvent.TrackSubscribed, onTrackSubscribed);
      room.off(RoomEvent.TrackSubscriptionFailed, onTrackSubscriptionFailed);
      room.off(RoomEvent.Reconnecting, onReconnecting);
      room.off(RoomEvent.Reconnected, onReconnected);
      room.off(RoomEvent.Disconnected, onDisconnected);
    };
  }, [(session as any).room]);

  // ── Start session with fetch interception for token logging ────────────────
  async function handleStart() {
    setStarting(true);
    setConfirmation(null);

    // Monkey-patch window.fetch to capture token request/response timing.
    // Restored immediately after the token endpoint responds.
    const origFetch = window.fetch.bind(window);
    window.fetch = async function patchedFetch(...args: Parameters<typeof fetch>) {
      const url = typeof args[0] === 'string' ? args[0]
        : args[0] instanceof URL ? args[0].href
        : (args[0] as Request).url;

      if (url.includes('/api/roof-quote/token')) {
        rqLog('②  Requesting token', url);
        let res: Response;
        try {
          res = await origFetch(...args);
        } catch (e) {
          rqError('Token request failed (network)', String(e));
          window.fetch = origFetch;
          throw e;
        }
        // Clone to read body without consuming it
        res.clone().json().then((data: Record<string, unknown>) => {
          if (data.server_url) {
            rqLog('③  Token received', `server_url="${String(data.server_url).slice(0, 50)}…"`);
          } else if (data.error) {
            rqError('③  Token error', String(data.error));
          } else {
            rqLog('③  Token received', '(unexpected shape) ' + JSON.stringify(data).slice(0, 80));
          }
        }).catch(() => {
          rqWarn('③  Could not parse token response body');
        });
        window.fetch = origFetch; // restore early — only needed for the one call
        return res;
      }

      return origFetch(...args);
    };

    rqLog('①  Session starting…', `agentName="${AGENT_NAME}"`);
    try {
      await session.start();
      rqLog('   session.start() resolved');
    } catch (e) {
      rqError('session.start() threw', String(e));
    } finally {
      setStarting(false);
      // Safety restore in case token call never happened
      if (window.fetch !== origFetch) window.fetch = origFetch;
    }
  }

  return (
    <main className="h-screen bg-background text-foreground flex flex-col overflow-hidden">
      {/* Header */}
      <header className="flex-shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-border/50">
        <a href="/" className="text-sm text-muted-foreground hover:text-foreground transition">← Home</a>
        <span className="text-sm font-semibold tracking-tight">Roof Quote Concierge</span>
        <ThemeToggle />
      </header>

      {/* Outer layout: flex-1 fills viewport minus header, overflow-y-auto lets
          preflight/connecting states scroll on short screens. When connected, the
          inner RoofQuoteInner fills this space and the transcript scrolls internally. */}
      <div className="flex-1 min-h-0 max-w-2xl mx-auto w-full px-4 flex flex-col overflow-y-auto">
        {/* AgentSessionProvider must always be mounted for audio context */}
        <AgentSessionProvider session={session}>
          {isDisconnected && (
            <div className="py-4">
              <PreflightPanel onStart={handleStart} starting={starting} />
            </div>
          )}

          {isConnecting && (
            <div className="flex flex-col items-center gap-3 py-12">
              <div className="w-7 h-7 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <p className="text-sm text-muted-foreground">Connecting…</p>
            </div>
          )}

          {/* flex-1 min-h-0 here ensures RoofQuoteInner fills available height
              so the transcript can grow-to-fill rather than expand the page */}
          {isConnected && (
            <div className="flex-1 min-h-0 flex flex-col py-4">
              <RoofQuoteInner onConfirm={setConfirmation} confirmation={confirmation} />
            </div>
          )}
        </AgentSessionProvider>
      </div>
    </main>
  );
}
