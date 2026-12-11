import http from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { Redis } from "@upstash/redis";

const server = http.createServer((_request, response) => {
  response.writeHead(426, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
  response.end("WebSocket upgrade required");
});
const webSocketServer = new WebSocketServer({
  server,
  maxPayload: 16 * 1024,
  verifyClient: ({ origin, req }) => {
    if (!origin || typeof req.headers.host !== "string") return false;
    try { return new URL(origin).host === req.headers.host; }
    catch { return false; }
  }
});
const instanceId = randomUUID();
const rooms = new Map();
let redisClient = null;

function getRedis() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  if (!redisClient) redisClient = new Redis({ url, token });
  return redisClient;
}

function safeSend(socket, value) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

function validRoomId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function isValidRelay(packet) {
  if (!packet || typeof packet !== "object") return false;
  if (packet.type === "hello") return (packet.role === "host" || packet.role === "guest") && typeof packet.pub === "string" && packet.pub.length <= 128;
  if (packet.type === "cipher") return typeof packet.iv === "string" && packet.iv.length <= 24 && typeof packet.data === "string" && packet.data.length <= 12000;
  if (packet.type === "close") return true;
  return false;
}

function broadcastLocal(room, message, exclude) {
  for (const peer of room.sockets) if (peer !== exclude) safeSend(peer, message);
}

function roomFor(roomId) {
  const existing = rooms.get(roomId);
  if (existing) return existing;
  const redis = getRedis();
  if (!redis) throw new Error("Relay unavailable");
  const room = { sockets: new Set(), subscription: null };
  room.subscription = redis.subscribe([`together:${roomId}`]);
  room.subscription.on("message", ({ message }) => {
    let relay;
    try { relay = JSON.parse(String(message)); } catch { return; }
    if (!relay || relay.instance === instanceId || typeof relay.from !== "string" || !isValidRelay(relay.packet)) return;
    broadcastLocal(room, { type: "relay", from: relay.from, packet: relay.packet }, null);
  });
  room.subscription.on("error", () => {
    for (const socket of room.sockets) socket.close(1011, "Session relay unavailable");
    rooms.delete(roomId);
  });
  rooms.set(roomId, room);
  return room;
}

webSocketServer.on("connection", socket => {
  let connectionId = null;
  let leaseValue = null;
  let roomId = null;
  let role = null;
  let room = null;
  let closed = false;
  let rotating = false;
  let messages = Promise.resolve();

  socket.on("message", data => {
    messages = messages.then(() => onMessage(data)).catch(() => socket.close(1011, "Relay error"));
  });

  async function onMessage(data) {
    if (closed || typeof data.toString !== "function" || data.length > 16 * 1024) return;
    let message;
    try { message = JSON.parse(data.toString()); } catch { socket.close(1008, "Invalid message"); return; }

    if (message?.type === "join") {
      if (room || !validRoomId(message.roomId) || !["host", "guest"].includes(message.role) || (message.connectionId !== undefined && (typeof message.connectionId !== "string" || !/^[0-9a-f-]{36}$/.test(message.connectionId)))) { socket.close(1008, "Invalid room"); return; }
      connectionId = message.connectionId || randomUUID();
      try {
        const redis = getRedis();
        if (!redis) throw new Error("Relay unavailable");
        const requestedRoomId = message.roomId;
        const requestedRole = message.role;
        const lockKey = `together:active:${requestedRoomId}:${requestedRole}`;
        leaseValue = `${connectionId}:${randomUUID()}`;
        const claimed = await redis.eval("local v=redis.call('get',KEYS[1]); if not v or string.sub(v,1,string.len(ARGV[1])+1)==ARGV[1]..':' then redis.call('set',KEYS[1],ARGV[2],'EX',600); return 1 end; return 0", [lockKey], [connectionId, leaseValue]);
        if (Number(claimed) !== 1) {
          safeSend(socket, { type: "room_full" });
          socket.close(1000, "Room already has this role");
          return;
        }
        roomId = requestedRoomId;
        role = requestedRole;
        room = roomFor(roomId);
        room.sockets.add(socket);
        safeSend(socket, { type: "ready", connectionId });
      } catch {
        if (roomId && role) await getRedis()?.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [`together:active:${roomId}:${role}`], [leaseValue]).catch(() => {});
        roomId = null;
        role = null;
        safeSend(socket, { type: "unavailable" });
        socket.close(1011, "Room relay unavailable");
      }
      return;
    }

    if (message?.type === "rotate" && room && !rotating) {
      rotating = true;
      try {
        await getRedis().eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [`together:active:${roomId}:${role}`], [leaseValue]);
        safeSend(socket, { type: "rotating" });
        socket.close(1000, "rotate");
      } catch {
        rotating = false;
        socket.close(1011, "Rotation failed");
      }
      return;
    }

    if (message?.type === "relay" && room && isValidRelay(message.packet)) {
      const relay = { instance: instanceId, from: connectionId, packet: message.packet };
      broadcastLocal(room, { type: "relay", from: connectionId, packet: message.packet }, socket);
      try { await getRedis()?.publish(`together:${roomId}`, JSON.stringify(relay)); }
      catch { socket.close(1011, "Room relay unavailable"); }
      return;
    }

    socket.close(1008, "Invalid session message");
  }

  const leave = () => {
    if (closed) return;
    closed = true;
    if (!room || !roomId) return;
    room.sockets.delete(socket);
    const redis = getRedis();
    if (redis && role) {
      if (!rotating) void redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [`together:active:${roomId}:${role}`], [leaseValue]).catch(() => {});
      if (!rotating) {
        const relay = { instance: instanceId, from: connectionId, packet: { type: "close" } };
        broadcastLocal(room, { type: "relay", from: connectionId, packet: relay.packet }, socket);
        void redis.publish(`together:${roomId}`, JSON.stringify(relay)).catch(() => {});
      }
    }
    if (room.sockets.size === 0) {
      room.subscription?.unsubscribe().catch(() => {});
      rooms.delete(roomId);
    }
  };
  socket.on("close", leave);
  socket.on("error", leave);
});

export default server;
