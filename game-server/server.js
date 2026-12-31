#!/usr/bin/env node
'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 30150);
const MAX_PLAYERS = 12;
const MAX_MESSAGES_PER_SECOND = 35;
const players = new Map();
const sockets = new Map();

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    const body = JSON.stringify({ ok: true, players: players.size, capacity: MAX_PLAYERS });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store'
    });
    res.end(body);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 4096,
  perMessageDeflate: false
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws/') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

function send(ws, value) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
}

function normalNumber(value, fallback = 0, min = -100, max = 100) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

function normalizeState(input) {
  const vehicleModel = ['sedan', 'hatch', 'truck'].includes(input.vehicleModel)
    ? input.vehicleModel : 'sedan';
  return {
    x: normalNumber(input.x),
    z: normalNumber(input.z),
    rotation: normalNumber(input.rotation, 0, -Math.PI * 8, Math.PI * 8),
    inVehicle: input.inVehicle === true,
    carX: normalNumber(input.carX),
    carZ: normalNumber(input.carZ),
    carRotation: normalNumber(input.carRotation, 0, -Math.PI * 8, Math.PI * 8),
    vehicleModel
  };
}

wss.on('connection', ws => {
  if (players.size >= MAX_PLAYERS) {
    send(ws, { type: 'full', capacity: MAX_PLAYERS });
    ws.close(1013, 'Room is full');
    return;
  }

  const id = randomUUID();
  const player = {
    id,
    name: 'Игрок ' + String(players.size + 1),
    state: {
      x: 0, z: 0, rotation: 0,
      inVehicle: false, carX: 0, carZ: 0,
      carRotation: 0, vehicleModel: 'sedan'
    }
  };

  players.set(id, player);
  sockets.set(ws, id);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  send(ws, {
    type: 'welcome',
    id,
    maxPlayers: MAX_PLAYERS,
    players: [...players.values()].filter(item => item.id !== id)
  });

  ws.messageWindowStart = Date.now();
  ws.messageCount = 0;

  ws.on('message', raw => {
    const now = Date.now();
    if (now - ws.messageWindowStart >= 1000) {
      ws.messageWindowStart = now;
      ws.messageCount = 0;
    }
    ws.messageCount += 1;
    if (ws.messageCount > MAX_MESSAGES_PER_SECOND) {
      ws.close(1008, 'Rate limit');
      return;
    }

    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message || message.type !== 'state' || !message.state || typeof message.state !== 'object') return;
    player.state = normalizeState(message.state);
  });

  ws.on('close', () => {
    const playerId = sockets.get(ws);
    sockets.delete(ws);
    if (playerId) players.delete(playerId);
  });

  ws.on('error', () => {
    const playerId = sockets.get(ws);
    sockets.delete(ws);
    if (playerId) players.delete(playerId);
  });
});

const broadcast = setInterval(() => {
  if (players.size === 0) return;
  const snapshot = JSON.stringify({
    type: 'snapshot',
    players: [...players.values()]
  });
  for (const ws of wss.clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(snapshot);
  }
}, 100);

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
}, 20000);

function shutdown() {
  clearInterval(broadcast);
  clearInterval(heartbeat);
  for (const ws of wss.clients) ws.close(1001, 'Server restarting');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  process.stdout.write('AUTO_EMPIRE_MULTIPLAYER_LISTENING=' + HOST + ':' + PORT + '\n');
});
