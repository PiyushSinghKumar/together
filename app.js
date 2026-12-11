import { createHandshake, randomRoomId, randomInviteSecret } from "./crypto.js";

const $ = selector => document.querySelector(selector);
const views = ["home-view", "waiting-view", "lobby-view", "game-view", "ended-view"].map(id => document.getElementById(id));
const games = {
  same: {
    name: "SAME WAVELENGTH",
    title: "Same wavelength",
    rounds: [
      { prompt: "A perfect slow morning starts with…", choices: [["coffee", "Coffee and a long chat"], ["walk", "A walk before the day begins"], ["sleep", "A little more sleep together"]] },
      { prompt: "Pick a tiny date-night upgrade.", choices: [["music", "A playlist made for tonight"], ["dessert", "Dessert before dinner"], ["cozy", "Blankets and no plans"]] },
      { prompt: "Our ideal spontaneous plan is…", choices: [["drive", "Go for a drive somewhere new"], ["food", "Find a place to eat"], ["home", "Stay in and make something"]] },
      { prompt: "A small thing that always makes a day better…", choices: [["note", "A sweet message"], ["laugh", "A ridiculous inside joke"], ["touch", "A long hug"]] },
      { prompt: "Choose a shared superpower.", choices: [["time", "Pause time for one more hour"], ["travel", "Teleport anywhere for a day"], ["sleep", "Wake up fully rested every day"]] }
    ]
  },
  likely: {
    name: "WHO’S MORE LIKELY?",
    title: "Who’s more likely?",
    rounds: [
      { prompt: "Who would start dancing first if a good song came on?" },
      { prompt: "Who would pack snacks for a trip nobody planned?" },
      { prompt: "Who is more likely to suggest a last-minute adventure?" },
      { prompt: "Who would remember a tiny detail from a conversation months ago?" },
      { prompt: "Who would turn a small mistake into a funny story?" }
    ]
  },
  either: {
    name: "THIS OR THAT",
    title: "This or that",
    rounds: [
      { prompt: "A weekend together: cabin in the woods or a little city hotel?", choices: [["woods", "Cabin in the woods"], ["city", "A little city hotel"]] },
      { prompt: "A shared meal: breakfast for dinner or dessert first?", choices: [["breakfast", "Breakfast for dinner"], ["dessert", "Dessert first"]] },
      { prompt: "A free afternoon: explore somewhere new or revisit a favorite place?", choices: [["new", "Explore somewhere new"], ["favorite", "Revisit a favorite"]] },
      { prompt: "A cosy evening: a film you both know or a new series?", choices: [["film", "A familiar film"], ["series", "A new series"]] },
      { prompt: "A little surprise: a handwritten note or a planned date?", choices: [["note", "A handwritten note"], ["date", "A planned date"]] }
    ]
  }
};

let socket = null;
let handshake = null;
let roomId = "";
let role = "";
let localName = "";
let partnerName = "";
let localConnectionId = "";
let partnerConnectionId = "";
let partnerRole = "";
let partnerPublicKey = "";
let authenticated = false;
let inviteSecret = "";
let profileTimer = null;
let helloTimer = null;
let pendingCipher = [];
let currentGame = "";
let roundIndex = 0;
let ownAnswer = null;
let partnerAnswer = null;
let isEnding = false;
let renewalTimer = null;
let renewalWatchdog = null;
let renewing = false;
let rotationAcknowledged = false;
let peerRenewing = false;
let outgoing = Promise.resolve();
let incoming = Promise.resolve();
let recovering = false;
let recoveryTimer = null;
let retryTimer = null;
let retryCount = 0;
let lastPeerActivity = 0;
let nextMessageId = 1;
let expectedMessageId = 1;
const unacknowledged = new Map();
const pendingReliable = new Map();

function enterRecovery() {
  if (isEnding || recovering) return;
  recovering = true;
  renewing = false;
  rotationAcknowledged = false;
  peerRenewing = false;
  window.clearTimeout(renewalTimer);
  window.clearTimeout(renewalWatchdog);
  pauseForRenewal(true);
  setStatus("Connection interrupted. Reconnecting securely…", true);
  const banner = $("#recovery-status");
  if (banner) banner.classList.remove("hidden");
  recoveryTimer = window.setTimeout(() => void endSession("The connection could not be restored. The session was cleared."), 120000);
}

function resumeRecovery() {
  if (!recovering) return;
  recovering = false;
  retryCount = 0;
  lastPeerActivity = Date.now();
  window.clearTimeout(recoveryTimer);
  const banner = $("#recovery-status");
  if (banner) banner.classList.add("hidden");
  pauseForRenewal(false);
  scheduleRenewal();
  for (const payload of unacknowledged.values()) void transmitCipher(payload);
}

function retryConnection() {
  if (isEnding) return;
  window.clearTimeout(retryTimer);
  const delay = Math.min(1000 * (2 ** Math.min(retryCount++, 3)), 8000);
  retryTimer = window.setTimeout(connectSocket, delay);
}

function pauseForRenewal(paused) {
  for (const selector of ["#game-list", "#choice-list", "#next-round"]) {
    const element = $(selector);
    if (element) element.inert = paused;
  }
  const hint = $("#game-hint");
  if (hint && paused) hint.textContent = "Reconnecting securely…";
  if (!paused && currentGame) renderGameRound();
}

function scheduleRenewal() {
  window.clearTimeout(renewalTimer);
  renewalTimer = window.setTimeout(() => { void beginRenewal(); }, role === "host" ? 210000 : 240000);
}

async function beginRenewal() {
  if (isEnding) return;
  if (peerRenewing || renewing) {
    renewalTimer = window.setTimeout(() => { void beginRenewal(); }, 5000);
    return;
  }
  renewing = true;
  rotationAcknowledged = false;
  pauseForRenewal(true);
  renewalWatchdog = window.setTimeout(() => void endSession("The private connection could not be renewed."), 20000);
  if (!authenticated || !partnerName) {
    socket.send(JSON.stringify({ type: "rotate" }));
    return;
  }
  await sendCipher({ type: "renew-request" });
}

function connectSocket() {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const current = new WebSocket(`${protocol}//${location.host}/api/ws`);
  socket = current;
  current.addEventListener("open", () => current.send(JSON.stringify({ type: "join", roomId, role, connectionId: localConnectionId })));
  current.addEventListener("message", event => {
    incoming = incoming.then(() => handleSocketMessage(event)).catch(() => endSession("The private connection ended."));
  });
  current.addEventListener("error", () => setStatus("Could not reach the private relay.", true));
  current.addEventListener("close", () => {
    if (isEnding || current !== socket) return;
    if (renewing && rotationAcknowledged) connectSocket();
    else { enterRecovery(); retryConnection(); }
  });
}

function showView(id) {
  for (const view of views) view.classList.toggle("hidden", view.id !== id);
}

function setStatus(message, isError = false) {
  const status = $("#connection-status");
  status.textContent = message;
  status.classList.toggle("error", isError);
}

function normalizeRoom(value) {
  return String(value || "").trim();
}

function parseInviteCode(value) {
  const match = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(value);
  return match ? { roomId: match[1], secret: match[2] } : null;
}

function clearInviteFragment() {
  history.replaceState(null, "", `${location.pathname}${location.search}`);
}

const initialHash = new URLSearchParams(location.hash.slice(1));
const inviteFromLink = initialHash.get("invite");
if (inviteFromLink) {
  const invite = parseInviteCode(inviteFromLink);
  $("#invite-notice").classList.remove("hidden");
  if (invite) {
    $("#room-code").value = inviteFromLink;
    document.querySelector(".join-row").classList.remove("hidden");
    inviteSecret = invite.secret;
    $("#create-room").closest(".actions").classList.add("hidden");
    document.querySelector(".divider").classList.add("hidden");
    $("#join-room").textContent = "Join your partner";
    $("#display-name").focus({ preventScroll: true });
  } else {
    $("#invite-notice").textContent = "This invite is incomplete or out of date. Ask your partner for a fresh invite.";
  }
  clearInviteFragment();
}

function setInvite(room, secret) {
  const inviteCode = `${room}.${secret}`;
  $("#invite-code").textContent = inviteCode;
  $("#invite-link").textContent = `${location.origin}${location.pathname}#invite=${inviteCode}`;
}

function startSocket(nextRole, nextRoom, name, nextSecret) {
  if (!window.isSecureContext || !window.crypto?.subtle) {
    setStatus("A secure HTTPS connection is required.", true);
    showView("home-view");
    return;
  }
  role = nextRole;
  roomId = nextRoom;
  inviteSecret = nextSecret;
  localName = name.trim().slice(0, 28);
  isEnding = false;
  recovering = false;
  retryCount = 0;
  lastPeerActivity = 0;
  nextMessageId = 1;
  expectedMessageId = 1;
  unacknowledged.clear();
  pendingReliable.clear();
  partnerName = "";
  localConnectionId = crypto.randomUUID();
  partnerConnectionId = "";
  partnerRole = "";
  partnerPublicKey = "";
  authenticated = false;
  pendingCipher = [];
  handshake = null;
  $("#waiting-title").textContent = role === "host" ? "Your room is ready." : "Joining your room…";
  $("#waiting-copy").textContent = role === "host"
    ? "Share this private link with your partner to play together."
    : "Connecting to the room. Your name and answers will be encrypted before they are sent.";
  if (role === "host") setInvite(roomId, inviteSecret);
  else { $("#invite-code").textContent = `${roomId}.${inviteSecret}`; $("#invite-link").textContent = ""; }
  setStatus("Connecting to the private relay…");
  showView("waiting-view");

  connectSocket();
}

async function handleSocketMessage(event) {
  let message;
  try { message = JSON.parse(event.data); } catch { endSession("The room returned an invalid response. Start a new session."); return; }
  if (message.type === "room_full") {
    if (recovering) { socket.close(); return; }
    endSession("That invite is already in use by another device. Ask your partner to start a fresh room.");
    return;
  }
  if (message.type === "unavailable") {
    if (recovering) { socket.close(); return; }
    endSession("The private relay is not configured. No local-only fallback was used.");
    return;
  }
  if (message.type === "ready") {
    localConnectionId = message.connectionId;
    if (recovering && handshake) {
      retryCount = 0;
      if (handshake && authenticated) await transmitCipher({ type: "recover-ping" });
      else { resumeRecovery(); void sendHello(); }
      return;
    }
    if (recovering) resumeRecovery();
    if (renewing && rotationAcknowledged && !authenticated) {
      renewing = false;
      rotationAcknowledged = false;
      window.clearTimeout(renewalWatchdog);
      pauseForRenewal(false);
      scheduleRenewal();
      if (handshake) void sendHello();
      return;
    }
    if (renewing && rotationAcknowledged && handshake && authenticated) {
      await sendCipher({ type: "renew-complete" });
      return;
    }
    setStatus("Private relay connected. Authenticating invite…");
    try {
      handshake = await createHandshake(roomId, inviteSecret);
      scheduleRenewal();
      void sendHello();
      helloTimer = window.setInterval(() => { if (!partnerName) void sendHello(); }, 1300);
    } catch {
      endSession("This browser could not create an encrypted session.");
    }
    return;
  }
  if (message.type === "rotating") {
    rotationAcknowledged = true;
    return;
  }
  if (message.type !== "relay" || !message.from || !message.packet) return;
  if (message.from === localConnectionId) return;
  if (message.packet?.type === "close") {
    if (message.from === partnerConnectionId) enterRecovery();
    return;
  }
  if (partnerConnectionId && message.from !== partnerConnectionId) {
    endSession("More than one other device entered this one-time room. It was closed for safety.");
    return;
  }
  const packet = message.packet;
  if (packet.type === "hello") {
    await receiveHello(message.from, packet);
  } else if (packet.type === "cipher") {
    if (!partnerConnectionId || !authenticated) {
      if (pendingCipher.length < 12) pendingCipher.push({ from: message.from, packet });
      return;
    }
    if (message.from !== partnerConnectionId) {
      endSession("Unexpected device activity. The room was closed.");
      return;
    }
    await receiveCipher(packet);
  }
}

function relay(packet) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify({ type: "relay", packet }));
  return true;
}

async function sendHello() {
  if (!handshake || partnerName) return;
  const proof = await handshake.createProof(role);
  relay({ type: "hello", role, pub: handshake.publicKey, proof });
}

async function receiveHello(from, packet) {
  if (!handshake || (packet.role !== "host" && packet.role !== "guest") || packet.role === role || typeof packet.pub !== "string" || typeof packet.proof !== "string") {
    endSession("The room handshake was invalid. Start a new session.");
    return;
  }
  if (!await handshake.verifyProof(packet.role, packet.pub, packet.proof)) {
    endSession("The invite could not authenticate this device. Check that both people used the complete private invite code.");
    return;
  }
  if (partnerConnectionId && (partnerConnectionId !== from || partnerPublicKey !== packet.pub)) {
    endSession("The room handshake changed unexpectedly. It was closed for safety.");
    return;
  }
  if (authenticated) return;
  partnerConnectionId = from;
  partnerRole = packet.role;
  partnerPublicKey = packet.pub;
  try {
    await handshake.establish(packet.pub);
    authenticated = true;
    setStatus("Invite authenticated. Waiting for your partner…");
    await sendCipher({ type: "profile", name: localName });
    profileTimer = window.setInterval(() => { if (!partnerName) void sendCipher({ type: "profile", name: localName }); }, 1400);
    const queued = pendingCipher;
    pendingCipher = [];
    for (const item of queued) {
      if (item.from !== partnerConnectionId) {
        endSession("Unexpected device activity. The room was closed.");
        return;
      }
      await receiveCipher(item.packet);
    }
  } catch {
    endSession("Could not verify the other device. The room was closed.");
  }
}

let testDropNext = false;
async function transmitCipher(payload) {
  if (testDropNext && payload.type === "reliable") { testDropNext = false; socket.close(4001, "Test lost action"); return; }
  outgoing = outgoing.then(async () => {
    if (!handshake || !authenticated) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const envelope = await handshake.encrypt(payload);
    if (!relay({ type: "cipher", ...envelope })) throw new Error("Relay unavailable");
  }).catch(() => enterRecovery());
  await outgoing;
}

async function sendCipher(payload) {
  if (["start", "answer", "next", "finish"].includes(payload.type)) {
    payload = { type: "reliable", id: nextMessageId++, payload };
    unacknowledged.set(payload.id, payload);
  }
  await transmitCipher(payload);
}

async function receiveCipher(packet) {
  try {
    let message = await handshake.decrypt(packet);
    if (!message || typeof message.type !== "string") return;
    lastPeerActivity = Date.now();
    if (message.type === "heartbeat") { await transmitCipher({ type: "heartbeat-ack" }); return; }
    if (message.type === "heartbeat-ack") return;
    if (message.type === "recover-ping") {
      await transmitCipher({ type: "recover-pong" });
      resumeRecovery();
      return;
    }
    if (message.type === "recover-pong") { resumeRecovery(); return; }
    if (message.type === "reliable-ack") { unacknowledged.delete(message.id); return; }
    if (message.type === "reliable") {
      if (!Number.isSafeInteger(message.id) || message.id < 1 || !message.payload || typeof message.payload !== "object") return;
      if (message.id > expectedMessageId && !pendingReliable.has(message.id) && pendingReliable.size >= 32) return;
      await transmitCipher({ type: "reliable-ack", id: message.id });
      if (message.id < expectedMessageId) return;
      if (message.id > expectedMessageId) { if (pendingReliable.size < 32) pendingReliable.set(message.id, message.payload); return; }
      expectedMessageId++;
      await applyGameMessage(message.payload);
      while (pendingReliable.has(expectedMessageId)) {
        const next = pendingReliable.get(expectedMessageId);
        pendingReliable.delete(expectedMessageId++);
        await applyGameMessage(next);
      }
      return;
    }
    await applyGameMessage(message);
  } catch {
    endSession("Encrypted data did not verify. The room was closed.");
  }
}

async function applyGameMessage(message) {
  try {
    if (message.type === "renew-request") {
      if (renewing) { await sendCipher({ type: "renew-busy" }); return; }
      peerRenewing = true;
      pauseForRenewal(true);
      window.clearTimeout(renewalWatchdog);
      renewalWatchdog = window.setTimeout(() => void endSession("Your partner's connection could not be renewed."), 20000);
      await sendCipher({ type: "renew-ack" });
    } else if (message.type === "renew-busy") {
      renewing = false;
      window.clearTimeout(renewalWatchdog);
      if (!peerRenewing) pauseForRenewal(false);
      scheduleRenewal();
    } else if (message.type === "renew-ack" && renewing && !rotationAcknowledged) {
      socket.send(JSON.stringify({ type: "rotate" }));
    } else if (message.type === "renew-complete" && peerRenewing) {
      await sendCipher({ type: "renew-done" });
      peerRenewing = false;
      window.clearTimeout(renewalWatchdog);
      pauseForRenewal(false);
    } else if (message.type === "renew-done" && renewing && rotationAcknowledged) {
      renewing = false;
      rotationAcknowledged = false;
      window.clearTimeout(renewalWatchdog);
      pauseForRenewal(false);
      scheduleRenewal();
    } else if (message.type === "profile") {
      if (typeof message.name !== "string" || message.name.length > 28) return;
      partnerName = message.name;
      $("#partner-chip").textContent = partnerName || "Partner";
      if (profileTimer) { window.clearInterval(profileTimer); profileTimer = null; }
      if (helloTimer) { window.clearInterval(helloTimer); helloTimer = null; }
      updateVerificationState();
    } else if (message.type === "start" && role === "guest" && games[message.game]) {
      startGameView(message.game, 0);
    } else if (message.type === "answer" && currentGame && message.round === roundIndex && typeof message.answer === "string") {
      partnerAnswer = message.answer;
      renderGameRound();
    } else if (message.type === "next" && role === "guest" && currentGame && Number.isInteger(message.round) && message.round > roundIndex) {
      startGameView(currentGame, message.round);
    } else if (message.type === "finish") {
      showLobby();
    } else if (message.type === "end") {
      endSession("Your partner ended the session. Names and answers were cleared.");
    }
  } catch {
    endSession("Encrypted data did not verify. The room was closed.");
  }
}

function updateVerificationState() {
  if (authenticated && partnerName) showLobby();
}

function showLobby() {
  $("#you-chip").textContent = localName || "You";
  $("#partner-chip").textContent = partnerName || "Partner";
  $("#lobby-title").textContent = role === "host" ? "What shall we play?" : "You’re connected.";
  $("#lobby-copy").textContent = role === "host" ? "Pick a game. Your answers stay hidden until you’ve both answered." : "Your partner is choosing a game. Your answers will stay hidden until you’ve both answered.";
  for (const button of document.querySelectorAll(".game-option")) button.disabled = role !== "host";
  showView("lobby-view");
}

async function chooseGame(gameKey) {
  if (role !== "host" || !games[gameKey]) return;
  await sendCipher({ type: "start", game: gameKey });
  startGameView(gameKey, 0);
}

document.querySelectorAll(".game-option").forEach(button => {
  button.addEventListener("click", () => { void chooseGame(button.dataset.game); });
});

function startGameView(gameKey, index) {
  currentGame = gameKey;
  roundIndex = index;
  ownAnswer = null;
  partnerAnswer = null;
  renderGameRound();
  showView("game-view");
}

function getChoiceLabel(value, perspective) {
  if (currentGame === "likely") {
    if (value === "self") return perspective === "local" ? localName || "You" : partnerName || "Partner";
    if (value === "partner") return perspective === "local" ? partnerName || "Partner" : localName || "You";
    if (value === "both") return "Both of you";
    return "Skipped";
  }
  const round = games[currentGame]?.rounds[roundIndex];
  return round?.choices?.find(([key]) => key === value)?.[1] || (value === "skip" ? "Skipped this one" : "No answer");
}

function makeButton(label, value, isSelected, onClick, extraClass = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `choice ${isSelected ? "chosen" : ""} ${extraClass}`;
  button.disabled = Boolean(ownAnswer);
  const title = document.createElement("span");
  title.textContent = label;
  const icon = document.createElement("span");
  icon.className = "choice-arrow";
  icon.textContent = ownAnswer && isSelected ? "✓" : "↗";
  button.append(title, icon);
  button.addEventListener("click", onClick);
  button.dataset.answer = value;
  return button;
}

function renderGameRound() {
  if (!currentGame || !games[currentGame]) return;
  const game = games[currentGame];
  const round = game.rounds[roundIndex];
  $("#game-name").textContent = game.name;
  $("#round-label").textContent = `ROUND ${roundIndex + 1} OF ${game.rounds.length}`;
  $("#prompt").textContent = round.prompt;
  const progress = $("#progress-fill");
  progress.className = `progress-${roundIndex + 1}`;
  const list = $("#choice-list");
  list.replaceChildren();
  let choices;
  if (currentGame === "likely") choices = [["self", localName || "Me"], ["partner", partnerName || "My partner"], ["both", "Both of us"]];
  else choices = round.choices;
  for (const [key, label] of choices) {
    list.append(makeButton(label, key, ownAnswer === key, () => chooseAnswer(key)));
  }
  list.append(makeButton("Skip this one", "skip", ownAnswer === "skip", () => chooseAnswer("skip"), "skip-choice"));
  const reveal = $("#reveal");
  reveal.replaceChildren();
  if (ownAnswer && partnerAnswer !== null) {
    reveal.classList.remove("hidden");
    const normalizedOwn = getChoiceLabel(ownAnswer, "local");
    const normalizedPartner = getChoiceLabel(partnerAnswer, "partner");
    const same = ownAnswer === partnerAnswer && ownAnswer !== "skip";
    const headline = document.createElement("strong");
    headline.textContent = currentGame === "likely" ? (same ? "You see it the same way." : "Different guesses make a good story.") : (same ? "Same wavelength ✨" : "Different picks, good story.");
    const detail = document.createElement("div");
    detail.textContent = `${localName || "You"}: ${normalizedOwn} · ${partnerName || "Partner"}: ${normalizedPartner}`;
    reveal.append(headline, detail);
  } else {
    reveal.classList.add("hidden");
  }
  const hint = $("#game-hint");
  if (!ownAnswer && !partnerAnswer) hint.textContent = "Choose privately. Your answer is encrypted before it leaves your device.";
  else if (ownAnswer && partnerAnswer === null) hint.textContent = "Your answer is locked for this question. Waiting for your partner…";
  else if (!ownAnswer && partnerAnswer) hint.textContent = "Your partner has answered. Your answer is still private until you choose.";
  else hint.textContent = role === "host" ? "You can move to the next question when you’re ready." : "Your partner will move to the next question when you’re both ready.";

  const next = $("#next-round");
  const complete = ownAnswer !== null && partnerAnswer !== null;
  const finalRound = roundIndex === game.rounds.length - 1;
  next.classList.toggle("hidden", role !== "host" || !complete);
  next.textContent = finalRound ? "Back to games" : "Next question";
  next.dataset.action = finalRound ? "finish" : "next";
  next.replaceChildren(document.createTextNode(finalRound ? "Back to games " : "Next question "));
  const arrow = document.createElement("span");
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "↗";
  next.append(arrow);
}

async function chooseAnswer(answer) {
  if (ownAnswer !== null || !currentGame) return;
  ownAnswer = answer;
  renderGameRound();
  await sendCipher({ type: "answer", round: roundIndex, answer });
}

$("#next-round").addEventListener("click", async event => {
  if (role !== "host" || ownAnswer === null || partnerAnswer === null) return;
  if (event.currentTarget.dataset.action === "finish") {
    await sendCipher({ type: "finish" });
    showLobby();
    return;
  }
  const nextIndex = roundIndex + 1;
  await sendCipher({ type: "next", round: nextIndex });
  startGameView(currentGame, nextIndex);
});

async function endSession(message = "The session ended. Nothing from it was saved.", notifyPeer = false) {
  if (isEnding) return;
  isEnding = true;
  window.clearTimeout(retryTimer);
  window.clearTimeout(recoveryTimer);
  recovering = false;
  const banner = $("#recovery-status");
  if (banner) banner.classList.add("hidden");
  unacknowledged.clear();
  pendingReliable.clear();
  window.clearTimeout(renewalTimer);
  window.clearTimeout(renewalWatchdog);
  renewing = false;
  rotationAcknowledged = false;
  peerRenewing = false;
  pauseForRenewal(false);
  if (notifyPeer && handshake && authenticated && socket?.readyState === WebSocket.OPEN) {
    try {
      const envelope = await handshake.encrypt({ type: "end" });
      socket.send(JSON.stringify({ type: "relay", packet: { type: "cipher", ...envelope } }));
    } catch { /* the session still closes locally */ }
  }
  if (helloTimer) window.clearInterval(helloTimer);
  if (profileTimer) window.clearInterval(profileTimer);
  helloTimer = null;
  profileTimer = null;
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Session ended");
  socket = null;
  handshake?.clear();
  handshake = null;
  roomId = "";
  role = "";
  localName = "";
  partnerName = "";
  localConnectionId = "";
  partnerConnectionId = "";
  partnerRole = "";
  partnerPublicKey = "";
  authenticated = false;
  inviteSecret = "";
  pendingCipher = [];
  ownAnswer = null;
  partnerAnswer = null;
  currentGame = "";
  roundIndex = 0;
  $("#display-name").value = "";
  $("#room-code").value = "";
  $("#invite-code").textContent = "";
  $("#invite-link").textContent = "";
  $("#you-chip").textContent = "";
  $("#partner-chip").textContent = "";
  $("#prompt").textContent = "";
  $("#choice-list").replaceChildren();
  $("#reveal").replaceChildren();
  clearInviteFragment();
  $("#ended-view").querySelector("p").textContent = message;
  showView("ended-view");
}

const reliabilityTimer = window.setInterval(() => {
  if (isEnding || !authenticated || !socket || socket.readyState !== WebSocket.OPEN) return;
  if (recovering) void transmitCipher({ type: "recover-ping" });
  for (const payload of unacknowledged.values()) void transmitCipher(payload);
}, 1500);

const heartbeatTimer = window.setInterval(() => {
  if (isEnding || !authenticated || !partnerName || recovering || renewing || peerRenewing) return;
  if (lastPeerActivity && Date.now() - lastPeerActivity > 25000) {
    enterRecovery();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    return;
  }
  void transmitCipher({ type: "heartbeat" });
}, 5000);

$("#create-room").addEventListener("click", () => {
  const name = $("#display-name").value.trim();
  if (!name) { $("#display-name").focus(); return; }
  startSocket("host", randomRoomId(), name, randomInviteSecret());
});

$("#join-room").addEventListener("click", () => {
  const name = $("#display-name").value.trim();
  const invite = parseInviteCode(normalizeRoom($("#room-code").value));
  if (!name) { $("#display-name").focus(); return; }
  if (!invite) {
    $("#room-code").setCustomValidity("Paste the complete private invite code from your partner.");
    $("#room-code").reportValidity();
    return;
  }
  $("#room-code").setCustomValidity("");
  startSocket("guest", invite.roomId, name, invite.secret);
});

$("#room-code").addEventListener("input", event => event.currentTarget.setCustomValidity(""));

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    const old = button.textContent;
    button.textContent = "Copied";
    window.setTimeout(() => { button.textContent = old; }, 1300);
  } catch {
    setStatus("Could not copy. Select and copy the text manually.", true);
  }
}

$("#copy-code").addEventListener("click", event => void copyText($("#invite-code").textContent, event.currentTarget));
$("#copy-link").addEventListener("click", event => void copyText($("#invite-link").textContent, event.currentTarget));
$("#cancel-room").addEventListener("click", () => void endSession("Room closed. Names and answers were cleared."));
$("#end-lobby").addEventListener("click", () => void endSession("Session ended. Names and answers were cleared.", true));
$("#end-game").addEventListener("click", () => void endSession("Session ended. Names and answers were cleared.", true));
$("#back-home").addEventListener("click", () => { isEnding = false; showView("home-view"); });
window.addEventListener("pagehide", () => {
  isEnding = true;
  if (helloTimer) window.clearInterval(helloTimer);
  if (profileTimer) window.clearInterval(profileTimer);
  handshake?.clear();
  try { socket?.close(1000, "Page closed"); } catch { /* browser is closing */ }
});

const dialog = $("#privacy-dialog");
$("#privacy-open").addEventListener("click", () => dialog.showModal());
$("#privacy-close").addEventListener("click", () => dialog.close());
$("#privacy-done").addEventListener("click", () => dialog.close());

$("#test-drop").addEventListener("click", () => { testDropNext = true; });
