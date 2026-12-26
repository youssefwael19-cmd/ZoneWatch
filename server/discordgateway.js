/**
 * Keep the /ask Discord bot online.
 *
 * Slash commands arrive through the public HTTPS interactions endpoint, so the
 * command itself needs no gateway. But Discord only shows an application as
 * online when its bot user holds a Gateway connection with an online presence.
 * Without one the bot sits in the member list as offline even while /ask works.
 *
 * This module opens that connection with the saved bot token (HTTP interactions
 * are unchanged), asks for no privileged intents and requests nothing beyond
 * the presence state. It reconnects on its own after a drop, and stops trying
 * when Discord rejects the token. The token never appears in logs or status.
 */

const settings = require("./settings");

const GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
const FATAL_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

let ws = null;
let token = "";
let stopped = true;
let heartbeatTimer = null;
let reconnectTimer = null;
let attempts = 0;
let seq = null;
let acked = true;

const state = {
  status: "stopped",
  username: null,
  botId: null,
  connectedAt: null,
  lastHeartbeatAckAt: null,
  lastError: null,
};

function status() {
  return {
    status: state.status,
    online: state.status === "online" && ws !== null,
    username: state.username,
    botId: state.botId,
    connectedAt: state.connectedAt,
    lastHeartbeatAckAt: state.lastHeartbeatAckAt,
    lastError: state.lastError,
    reconnectAttempts: attempts,
  };
}

function clearHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function clearReconnect() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function send(socket, payload) {
  if (!socket || socket.readyState !== 1) return false;
  try {
    socket.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function heartbeat(socket) {
  if (!send(socket, { op: 1, d: seq })) return;
  acked = false;
}

function startHeartbeat(socket, interval) {
  clearHeartbeat();
  acked = true;
  heartbeatTimer = setInterval(() => {
    if (socket !== ws) return;
    if (!acked) {
      // No heartbeat acknowledgement before the next beat: the link is dead.
      try {
        socket.close(4000, "heartbeat timeout");
      } catch {}
      return;
    }
    heartbeat(socket);
  }, Math.max(1000, Number(interval) || 41250));
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function identify(socket) {
  send(socket, {
    op: 2,
    d: {
      token,
      intents: 0,
      properties: { os: "linux", browser: "zone-watch", device: "zone-watch" },
      presence: { since: null, activities: [], status: "online", afk: false },
    },
  });
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  attempts += 1;
  const delay = Math.min(60000, 2000 * 2 ** Math.min(attempts - 1, 5));
  state.status = "reconnecting";
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (stopped) return;
    const current = settings.getDiscordCommand().botToken;
    if (!current) {
      state.status = "stopped";
      return;
    }
    token = current;
    connect();
  }, delay);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

function onMessage(socket, raw) {
  if (socket !== ws) return;
  let msg;
  try {
    msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
  } catch {
    return;
  }
  if (msg.s != null) seq = msg.s;

  switch (msg.op) {
    case 10: {
      const interval = msg.d && msg.d.heartbeat_interval;
      startHeartbeat(socket, interval);
      identify(socket);
      break;
    }
    case 11:
      acked = true;
      state.lastHeartbeatAckAt = new Date().toISOString();
      break;
    case 1:
      heartbeat(socket);
      break;
    case 7:
      try {
        socket.close(4000, "reconnect requested");
      } catch {}
      break;
    case 9:
      // Session is no longer valid: identify again on a fresh connection.
      try {
        socket.close(4000, "invalid session");
      } catch {}
      break;
    case 0:
      if (msg.t === "READY") {
        const user = (msg.d && msg.d.user) || {};
        state.status = "online";
        state.username = user.username || null;
        state.botId = user.id || null;
        state.connectedAt = new Date().toISOString();
        state.lastError = null;
        attempts = 0;
        // Restate the presence after READY so the member list refreshes now.
        send(socket, {
          op: 3,
          d: { since: null, activities: [], status: "online", afk: false },
        });
        console.log(`Discord bot online${state.username ? `: ${state.username}` : ""}`);
      }
      break;
    default:
      break;
  }
}

function onClose(socket, code, reason) {
  if (socket !== ws) return;
  ws = null;
  clearHeartbeat();
  if (stopped) {
    state.status = "stopped";
    return;
  }
  if (FATAL_CODES.has(code)) {
    state.status = "error";
    state.lastError = `Discord closed the gateway (${code}${reason ? `: ${reason}` : ""}). Check the bot token.`;
    console.error("[discord] gateway stopped:", state.lastError);
    return;
  }
  state.lastError = `gateway closed (${code})`;
  scheduleReconnect();
}

function connect() {
  clearReconnect();
  clearHeartbeat();
  if (typeof WebSocket !== "function") {
    state.status = "error";
    state.lastError = "This Node.js build has no WebSocket client (Node 22 or newer is needed).";
    return;
  }
  state.status = "connecting";
  seq = null;
  let socket;
  try {
    socket = new WebSocket(GATEWAY_URL);
  } catch (err) {
    state.status = "error";
    state.lastError = `could not open gateway: ${err.message}`;
    scheduleReconnect();
    return;
  }
  ws = socket;
  socket.addEventListener("message", (ev) => onMessage(socket, ev.data));
  socket.addEventListener("close", (ev) => onClose(socket, ev.code, ev.reason));
  socket.addEventListener("error", () => {
    if (socket === ws) state.lastError = "gateway socket error";
  });
}

function start() {
  stopped = false;
  clearReconnect();
  const cfg = settings.getDiscordCommand();
  const current = cfg.botToken;
  if (!current) {
    token = "";
    state.status = "stopped";
    state.lastError = null;
    return status();
  }
  if (ws) {
    try {
      ws.close(1000, "restart");
    } catch {}
    ws = null;
  }
  clearHeartbeat();
  token = current;
  attempts = 0;
  connect();
  return status();
}

function stop() {
  stopped = true;
  clearReconnect();
  clearHeartbeat();
  if (ws) {
    const socket = ws;
    ws = null;
    try {
      socket.close(1000, "shutdown");
    } catch {}
  }
  state.status = "stopped";
  state.username = null;
  state.botId = null;
  state.connectedAt = null;
  return status();
}

function restart() {
  stop();
  return start();
}

module.exports = { start, stop, restart, status };
