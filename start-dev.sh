#!/bin/bash
# =============================================================================
# start-dev.sh  –  Roof Quote Concierge development launcher
#
# Starts:
#   1. Supabase local (Docker) – starts if not already running
#   2. Next.js dev server      – npm run dev
#   3. Roof Quote Python agent – agents/roof_quote_agent.py dev
#
# Usage:  ./start-dev.sh
# Stop:   Ctrl+C
# =============================================================================

set -e

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
cd "$SCRIPT_DIR"

echo -e "${BLUE}🏠 Roof Quote Concierge – Dev Startup${NC}"
echo ""

# ── Cleanup on exit ───────────────────────────────────────────────────────────
cleanup() {
    echo ""
    echo -e "${YELLOW}🛑 Shutting down...${NC}"
    pkill -f "next dev"              2>/dev/null || true
    pkill -f "roof_quote_agent.py"   2>/dev/null || true
    pkill -f "multiprocessing.spawn" 2>/dev/null || true
    echo -e "${GREEN}✅ Done${NC}"
    exit 0
}
trap cleanup INT TERM

# ── Kill stale agent processes ────────────────────────────────────────────────
AGENT_COUNT=$(ps aux | grep "roof_quote_agent.py" | grep -v grep | wc -l | tr -d ' ')
if [ "$AGENT_COUNT" -gt 0 ]; then
    echo -e "${YELLOW}⚠️  Killing $AGENT_COUNT stale agent process(es)...${NC}"
    pkill -9 -f "roof_quote_agent.py" 2>/dev/null || true
    sleep 2
fi

# ─────────────────────────────────────────────────────────────────────────────
# 1. SUPABASE LOCAL (Docker)
# ─────────────────────────────────────────────────────────────────────────────
echo -e "${BLUE}🐘 Checking Supabase local (Docker)...${NC}"

if ! command -v supabase &>/dev/null; then
    echo -e "${RED}❌ supabase CLI not found.${NC}"
    echo "   Install: npm install -g supabase  OR  brew install supabase/tap/supabase"
    exit 1
fi

if ! docker info &>/dev/null 2>&1; then
    echo -e "${RED}❌ Docker is not running. Please start Docker Desktop first.${NC}"
    exit 1
fi

if curl -sf http://127.0.0.1:54321/rest/v1/ -o /dev/null 2>/dev/null; then
    echo -e "${GREEN}   ✓ Supabase already running on http://127.0.0.1:54321${NC}"
else
    echo -e "${BLUE}   Starting Supabase local...${NC}"
    supabase start
    echo -e "${GREEN}   ✓ Supabase started${NC}"
    echo ""
    echo -e "${YELLOW}   ℹ️  Copy the keys printed above into .env.local if not already done.${NC}"
    echo ""
fi

# Apply pending migrations directly via docker exec
echo -e "${BLUE}   Applying DB migrations...${NC}"
DB_CONTAINER="supabase_db_$(grep 'project_id' supabase/config.toml | sed 's/.*= "\(.*\)"/\1/')"
for MIG in supabase/migrations/*.sql; do
    echo -e "${BLUE}   → $(basename $MIG)${NC}"
    docker exec -i "$DB_CONTAINER" psql -U postgres postgres < "$MIG" 2>&1 | grep -v "^$"
done
echo -e "${GREEN}   ✓ Migrations applied${NC}"

# Seed availability slots if table is empty
# Uses docker exec since psql may not be installed on the host
DB_CONTAINER="supabase_db_$(grep 'project_id' supabase/config.toml | sed 's/.*= "\(.*\)"/\1/')"
if docker inspect "$DB_CONTAINER" &>/dev/null 2>&1; then
    SLOT_COUNT=$(docker exec -i "$DB_CONTAINER" psql -U postgres postgres \
        -tAc "SELECT count(*) FROM rep_availability_slots WHERE starts_at > now();" 2>/dev/null || echo "0")
    SLOT_COUNT=$(echo "$SLOT_COUNT" | tr -d ' \n')
    if [ "$SLOT_COUNT" -lt 89 ] 2>/dev/null || [ -z "$SLOT_COUNT" ]; then
        echo -e "${BLUE}   Seeding availability slots...${NC}"
        docker exec -i "$DB_CONTAINER" psql -U postgres postgres \
            < supabase/seed_roof_quote.sql -q 2>&1 | tail -3
        echo -e "${GREEN}   ✓ Slots seeded${NC}"
    else
        echo -e "${GREEN}   ✓ $SLOT_COUNT future slot(s) already present${NC}"
    fi
else
    echo -e "${YELLOW}   ⚠️  Could not reach DB container. Seed manually if needed:${NC}"
    echo "      docker exec -i $DB_CONTAINER psql -U postgres postgres < supabase/seed_roof_quote.sql"
fi
echo ""

# ─────────────────────────────────────────────────────────────────────────────
# 2. NODE DEPS
# ─────────────────────────────────────────────────────────────────────────────
if [ ! -d "node_modules" ]; then
    echo -e "${YELLOW}⚠️  node_modules missing – running npm install...${NC}"
    npm install
fi

# ─────────────────────────────────────────────────────────────────────────────
# 3. PYTHON VENV  (lives at agents/.venv)
# ─────────────────────────────────────────────────────────────────────────────
if [ ! -d "agents/.venv" ]; then
    echo -e "${YELLOW}⚠️  Python venv missing – creating agents/.venv...${NC}"
    python3 -m venv agents/.venv
    source agents/.venv/bin/activate
    pip install -r agents/requirements.txt -q
    echo -e "${GREEN}   ✓ venv created${NC}"
else
    source agents/.venv/bin/activate
fi

echo ""

# ─────────────────────────────────────────────────────────────────────────────
# 4. NEXT.JS DEV SERVER
# ─────────────────────────────────────────────────────────────────────────────
echo -e "${BLUE}📦 Starting Next.js dev server...${NC}"
npm run dev > /tmp/nextjs-dev.log 2>&1 &
NEXT_PID=$!
echo -e "${GREEN}   ✓ Next.js started (PID: $NEXT_PID)${NC}"
echo "     logs: tail -f /tmp/nextjs-dev.log"

# Wait for Next.js to accept connections
echo -n "   Waiting for Next.js"
for i in $(seq 1 20); do
    sleep 1
    if curl -sf http://localhost:3000 -o /dev/null 2>/dev/null; then
        echo -e " ${GREEN}ready${NC}"
        break
    fi
    echo -n "."
done
echo ""

# ─────────────────────────────────────────────────────────────────────────────
# 5. ROOF QUOTE PYTHON AGENT
# ─────────────────────────────────────────────────────────────────────────────
echo -e "${BLUE}🤖 Starting Roof Quote agent...${NC}"
( cd agents && python -u roof_quote_agent.py dev > /tmp/roof-quote-agent.log 2>&1 ) &
AGENT_PID=$!
echo -e "${GREEN}   ✓ Agent started (PID: $AGENT_PID)${NC}"
echo "     logs: tail -f /tmp/roof-quote-agent.log"
sleep 2

# ─────────────────────────────────────────────────────────────────────────────
# READY
# ─────────────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}✅ All services running!${NC}"
echo ""
echo -e "  🌐  App:         ${BLUE}http://localhost:3000${NC}"
echo -e "  🏠  Roof Quote:  ${BLUE}http://localhost:3000/roof-quote${NC}"
echo -e "  🐘  Studio:      ${BLUE}http://127.0.0.1:54323${NC}"
echo ""
echo -e "  📋  Logs:"
echo -e "      tail -f /tmp/nextjs-dev.log"
echo -e "      tail -f /tmp/roof-quote-agent.log"
echo ""
echo -e "${YELLOW}  Press Ctrl+C to stop all services${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

wait $NEXT_PID $AGENT_PID