// memory.js — session store + user profile memory for Gossip Taro
//
// Session keys:
//   dm_<userId>                    → DM session (per user, private)
//   group_<groupId>                → shared group context
//   groupuser_<groupId>_<userId>   → per user inside a specific group
//
// Profile keys:
//   profile_<userId>               → facts Taro has learned about this user

const MAX_HISTORY = 20; // max message pairs per session

const store = new Map();       // conversation history
const profiles = new Map();    // user facts/profile data

// ── Key helpers ───────────────────────────────────────────────────────────────
function getKey(type, ...ids) {
  if (type === "dm") return `dm_${ids[0]}`;
  if (type === "group") return `group_${ids[0]}`;
  if (type === "groupuser") return `groupuser_${ids[0]}_${ids[1]}`;
}

// ── Session helpers ───────────────────────────────────────────────────────────
function getSession(key) {
  if (!store.has(key)) store.set(key, []);
  return store.get(key);
}

function trimHistory(history) {
  if (history.length > MAX_HISTORY * 2) {
    return history.slice(-MAX_HISTORY * 2);
  }
  return history;
}

function addMessage(key, role, content) {
  const session = getSession(key);
  session.push({ role, content });
  const trimmed = trimHistory(session);
  store.set(key, trimmed);
}

function clearSession(key) {
  store.delete(key);
}

// ── User Profile (facts Taro learns about a user) ─────────────────────────────
//
// Facts are stored as a flat array of strings, max 20.
// They are extracted from messages where users share personal info.
// Examples: "my name is Dev", "i'm 19", "i study CS", "i hate onions"

const MAX_FACTS = 20;

function getProfile(userId) {
  if (!profiles.has(userId)) profiles.set(userId, []);
  return profiles.get(userId);
}

function saveProfile(userId, facts) {
  profiles.set(userId, facts);
}

// Keywords that signal a user is sharing personal info
const PERSONAL_TRIGGERS = [
  /\bi('m| am)\b/i,
  /\bmy (name|age|job|college|school|hobby|fav|favorite|city|country|birthday|bday|major|field|passion|dream|goal|pet|sister|brother|mom|dad|family)\b/i,
  /\bi (study|work|live|love|hate|play|watch|like|prefer|do|go to|attend)\b/i,
  /\bcall me\b/i,
  /\bpeople call me\b/i,
  /\bi'm from\b/i,
  /\bi was born\b/i,
];

function looksPersonal(text) {
  return PERSONAL_TRIGGERS.some((rx) => rx.test(text));
}

// Extract a compact fact from the user message.
// We just store the cleaned message as-is — no AI extraction needed.
// Taro sees them injected as context and uses them naturally.
function extractFact(userMessage) {
  // Strip group context prefix if present
  const clean = userMessage.replace(/^\[Recent group chat context:[\s\S]*?\]\n\n/, "");
  // Strip "[Name says]: " prefix from group messages
  const stripped = clean.replace(/^\[.+? says\]: /, "").trim();

  // Only keep it if it's a reasonably short personal statement
  if (stripped.length > 200) return null;
  return stripped;
}

function maybeSaveFact(userId, userMessage) {
  if (!looksPersonal(userMessage)) return;

  const fact = extractFact(userMessage);
  if (!fact) return;

  const facts = getProfile(userId);

  // Avoid exact duplicates
  if (facts.includes(fact)) return;

  facts.push(fact);

  // Keep only the most recent MAX_FACTS facts
  if (facts.length > MAX_FACTS) facts.splice(0, facts.length - MAX_FACTS);

  saveProfile(userId, facts);
  console.log(`[Memory] Saved fact for user ${userId}: "${fact}"`);
}

function clearProfile(userId) {
  profiles.delete(userId);
  console.log(`[Memory] Cleared profile for user ${userId}`);
}

// Build the profile context string to inject into messages
function buildProfileContext(userId) {
  const facts = getProfile(userId);
  if (facts.length === 0) return "";

  return `[What you know about this person:\n${facts.map((f) => `• ${f}`).join("\n")}]\n\n`;
}

// ── DM Messages ───────────────────────────────────────────────────────────────
function buildDmMessages(userId, newUserMessage) {
  const key = getKey("dm", userId);
  const history = getSession(key);
  const messages = [...trimHistory(history)];

  // Inject profile knowledge into the current message
  const profileCtx = buildProfileContext(userId);
  const enrichedMessage = profileCtx
    ? `${profileCtx}${newUserMessage}`
    : newUserMessage;

  messages.push({ role: "user", content: enrichedMessage });
  return messages;
}

function saveDmExchange(userId, userMessage, assistantMessage) {
  const key = getKey("dm", userId);
  addMessage(key, "user", userMessage);
  addMessage(key, "assistant", assistantMessage);

  // Try to learn something about the user
  maybeSaveFact(userId, userMessage);
}

// ── Group Messages ────────────────────────────────────────────────────────────
function buildGroupMessages(groupId, userId, newUserMessage) {
  const groupKey = getKey("group", groupId);
  const userKey = getKey("groupuser", groupId, userId);

  const groupHistory = getSession(groupKey);
  const userHistory = getSession(userKey);

  const recentGroup = groupHistory.slice(-10);

  const groupContext =
    recentGroup.length > 0
      ? `[Recent group chat context:\n${recentGroup
          .map((m) => `${m.role === "user" ? "Someone" : "Taro"}: ${m.content}`)
          .join("\n")}]\n\n`
      : "";

  // Inject profile knowledge
  const profileCtx = buildProfileContext(userId);

  const messages = [...trimHistory(userHistory)];

  const enrichedMessage = `${profileCtx}${groupContext}${newUserMessage}`;

  messages.push({ role: "user", content: enrichedMessage });
  return messages;
}

function saveGroupExchange(groupId, userId, userMessage, assistantMessage) {
  const groupKey = getKey("group", groupId);
  const userKey = getKey("groupuser", groupId, userId);

  addMessage(groupKey, "user", userMessage);
  addMessage(groupKey, "assistant", assistantMessage);

  addMessage(userKey, "user", userMessage);
  addMessage(userKey, "assistant", assistantMessage);

  // Try to learn something about the user from group messages too
  maybeSaveFact(userId, userMessage);
}

// ── Clear ─────────────────────────────────────────────────────────────────────
function clearDm(userId) {
  clearSession(getKey("dm", userId));
  // Note: we intentionally do NOT clear the profile on /reset
  // so Taro still remembers facts even after memory wipe
}

function clearGroup(groupId, userId) {
  clearSession(getKey("group", groupId));
  if (userId) clearSession(getKey("groupuser", groupId, userId));
}

module.exports = {
  buildDmMessages,
  saveDmExchange,
  buildGroupMessages,
  saveGroupExchange,
  clearDm,
  clearGroup,
  clearProfile,
  getProfile,
};