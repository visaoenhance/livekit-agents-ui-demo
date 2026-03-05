# Roof Quote Concierge — LiveKit Agents UI Example

> A reference implementation of the **new [LiveKit Agents UI](https://livekit.io/ui)** — the official shadcn-based component library for building voice AI agent experiences in Next.js.

LiveKit Agents UI is brand new. This repo demonstrates a full end-to-end integration: a Python voice agent on the backend, and the Agents UI components wiring the frontend session together.

- **Site / docs**: https://livekit.io/ui
- **Source**: https://github.com/livekit/components-js/tree/main/packages/shadcn

---

## What is LiveKit Agents UI?

[LiveKit Agents UI](https://livekit.io/ui) is LiveKit's official set of shadcn-compatible React components for building voice agent UIs. It ships as installable components (not an npm package) and provides:

| Component | Purpose |
|---|---|
| `AgentSessionProvider` | Wraps the session lifecycle — connects room, renders audio |
| `AgentControlBar` | Microphone mute/unmute and optional leave button |
| `AgentDisconnectButton` | Standalone end-call button with `useSessionContext()` |
| `AgentAudioVisualizerBar` | Animated equalizer bars tied to agent track |
| `AgentAudioVisualizerRadial` | Circular radial bars visualizer |
| `AgentAudioVisualizerWave` | Oscilloscope wave visualizer (supports `color`, `colorShift`, `lineWidth`) |
| `AgentAudioVisualizerAura` | Shader-based glowing aura visualizer (supports `color`, `colorShift`) |
| `AgentChatTranscript` | Built-in scrollable transcript component |

These are installed via the shadcn CLI using the `@agents-ui` registry:

```bash
# Add the registry to components.json first:
# "registries": { "@agents-ui": "https://livekit.io/ui/r/{name}.json" }

npx shadcn@latest add @agents-ui/agent-audio-visualizer-bar
npx shadcn@latest add @agents-ui/agent-audio-visualizer-radial
npx shadcn@latest add @agents-ui/agent-audio-visualizer-wave
npx shadcn@latest add @agents-ui/agent-audio-visualizer-aura
# etc.
```

---

## Key SDK Patterns

### 1. Token Source

```ts
// Defined once at module level — stable reference, no re-renders
const tokenSource = TokenSource.endpoint('/api/roof-quote/token')
```

### 2. Session hook + Provider

```tsx
export default function Page() {
  const session = useSession(tokenSource, { agentName: 'roof-quote-concierge' })

  return (
    <AgentSessionProvider session={session}>
      <AgentAudioVisualizerBar />
      <AgentControlBar controls={{ microphone: true, leave: false }} />
      <AgentDisconnectButton onClick={() => session.end()}>
        End Call
      </AgentDisconnectButton>
    </AgentSessionProvider>
  )
}
```

### 3. Token endpoint schema

The `/api/roof-quote/token` route must return this shape:

```json
{ "server_url": "wss://...", "participant_token": "eyJ..." }
```

> **Gotcha**: The LiveKit SDK sends `agent_name` (snake_case) in `RoomConfiguration`, but the protobuf layer expects `agentName` (camelCase). Fix: hardcode it server-side in the token route.

```ts
// app/api/roof-quote/token/route.ts
at.roomConfig = new RoomConfiguration({
  agents: [{ agentName: 'roof-quote-concierge' }]  // must be camelCase
})
```

### 4. Reading session messages (transcript)

```tsx
const messages = useSessionMessages()
// ReceivedUserTranscriptionMessage  → type: 'userTranscript'
// ReceivedAgentTranscriptionMessage → type: 'agentTranscript'
```

### 5. Avoiding React StrictMode double-connect

Do **not** auto-start in `useEffect` — React StrictMode fires it twice, causing a race.
Use an explicit Start button instead:

```tsx
<button onClick={() => session.start()}>Start</button>
```

---

## Demo: Roof Quote Concierge

This repo uses the Agents UI to build a voice agent that books roof inspection appointments.

**Conversation flow:**
1. Confirm **address**
2. Collect **roof age** + **damage info**
3. Collect **date + time preference** (waits for both before querying DB)
4. Offer available slot — reject/accept loop
5. Collect **name + phone**, confirm
6. **Book appointment** in Supabase

**Python agent tools:**

| Tool | Purpose |
|---|---|
| `validate_address` | Normalise address (stub — swap with geocoding API) |
| `find_availability` | Query next unbooked slot by date + time preference |
| `reject_slot` | Skip a slot and trigger re-search |
| `book_appointment` | Write booking to Supabase with name + phone |

---

## Project Structure

```
.
├── agents/
│   ├── roof_quote_agent.py        # Python voice agent (livekit-agents 1.4.4)
│   └── roof_quote_database.py     # Supabase helpers
├── app/
│   ├── page.tsx                   # Landing page
│   └── roof-quote/
│       └── page.tsx               # Voice UI — preflight + session + transcript
├── app/api/roof-quote/
│   ├── token/route.ts             # LiveKit JWT token endpoint
│   └── preflight/route.ts         # Server health checks (LiveKit, DB, OpenAI, agent)
├── components/agents-ui/          # Installed Agents UI components
├── supabase/
│   ├── migrations/002_roof_quote_schema.sql
│   └── seed_roof_quote.sql        # 90 slots / 30 days
└── start-dev.sh                   # One-command dev startup
```

---

## Quick Start

### Prerequisites

- Node.js 18+, Python 3.11+, Docker
- [LiveKit Cloud](https://cloud.livekit.io) account (free tier works)
- OpenAI API key

### 1. Install dependencies

```bash
npm install
cd agents && python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt
```

### 2. Configure environment

```bash
cp .env.example .env.local
# Fill in LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, OPENAI_API_KEY
```

### 3. Start everything

```bash
./start-dev.sh
```

Starts: Next.js (`localhost:3000`), local Supabase (migrates + seeds), Python agent.

### 4. Open the app

`http://localhost:3000/roof-quote` — a pre-flight panel confirms all systems before enabling Start.

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `OPENAI_API_KEY` | yes | OpenAI API key |
| `OPENAI_MODEL` | yes | LLM model — default `gpt-4o-mini` |
| `LIVEKIT_URL` | yes | LiveKit Cloud WSS URL |
| `LIVEKIT_API_KEY` | yes | LiveKit API key |
| `LIVEKIT_API_SECRET` | yes | LiveKit API secret |
| `SUPABASE_ENV` | yes | `local` or `cloud` |
| `LOCAL_SUPABASE_URL` | local | Supabase local API URL |
| `LOCAL_SUPABASE_ANON_KEY` | local | Supabase anon key |

---

## Notes

- **Model swap**: Change `OPENAI_MODEL` in `.env.local` — no code change needed.
- **Agent reload**: Dev watcher auto-restarts the agent on source changes.
- **Re-seed**: `start-dev.sh` reseeds when future slots drop below 89.
- **Supabase Studio**: `http://127.0.0.1:54323` when running locally.
