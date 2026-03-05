/**
 * Roof Quote Concierge – LiveKit Token Endpoint
 *
 * Follows the standard LiveKit endpoint schema so TokenSource.endpoint() works:
 *   POST /api/roof-quote/token
 *   Body (from SDK): { room_name?, participant_identity?, participant_name?,
 *                      participant_metadata?, participant_attributes?, room_config? }
 *   Returns: { server_url, participant_token }   ← required by the schema
 *
 * The SDK automatically sends room_config with agent dispatch when agentName
 * is passed to useSession(). We honour that room_config here.
 */

import { NextRequest, NextResponse } from "next/server";
import { AccessToken } from "livekit-server-sdk";
import { RoomConfiguration } from "@livekit/protocol";

const AGENT_NAME = "roof-quote-concierge";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));

    // Standard endpoint schema fields
    const roomName =
      body.room_name || `roof-quote-${Date.now()}`;
    const participantIdentity =
      body.participant_identity || `user-${Date.now()}`;
    const participantName =
      body.participant_name || "Guest";
    const roomConfig: unknown = body.room_config;

    const serverUrl = process.env.LIVEKIT_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;

    if (!serverUrl || !apiKey || !apiSecret) {
      console.error("Missing LiveKit credentials");
      return NextResponse.json(
        { error: "Server configuration error – check LIVEKIT_* env vars" },
        { status: 500 }
      );
    }

    console.log(`Roof Quote token | room=${roomName} | participant=${participantIdentity}`);

    const at = new AccessToken(apiKey, apiSecret, {
      identity: participantIdentity,
      name: participantName,
      metadata: body.participant_metadata || "",
      attributes: body.participant_attributes || {},
      ttl: "1h",
    });
    at.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canPublishData: true,
      canSubscribe: true,
      canUpdateOwnMetadata: true,
    });

    // Always dispatch the roof-quote-concierge agent when this room is created.
    // Note: the SDK sends room_config with agent_name in snake_case but
    // RoomConfiguration expects agentName (camelCase), so we hardcode it
    // here to guarantee the agent name survives the protobuf serialisation.
    at.roomConfig = new RoomConfiguration({
      agents: [{ agentName: AGENT_NAME }],
    });

    console.log(`Roof Quote token | room=${roomName} | dispatching agent=${AGENT_NAME}`);

    const participantToken = await at.toJwt();

    // Required response shape for TokenSource.endpoint()
    return NextResponse.json(
      { server_url: serverUrl, participant_token: participantToken },
      { status: 201 }
    );
  } catch (error) {
    console.error("Token generation error:", error);
    return NextResponse.json(
      { error: "Failed to generate token", details: String(error) },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    endpoint: "POST /api/roof-quote/token",
    agentName: AGENT_NAME,
    schema: "LiveKit standard endpoint (server_url + participant_token)",
    configured: !!(
      process.env.LIVEKIT_URL &&
      process.env.LIVEKIT_API_KEY &&
      process.env.LIVEKIT_API_SECRET
    ),
  });
}

