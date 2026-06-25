// index.js — Gossip Taro 👾
require("dotenv").config();
const { Telegraf } = require("telegraf");
const http = require("http");
const { getAIResponse } = require("./ai");
const {
  buildDmMessages,
  saveDmExchange,
  buildGroupMessages,
  saveGroupExchange,
  clearDm,
  clearGroup,
} = require("./memory");
const { isDM, isGroup, shouldRespondInGroup, cleanMessage } = require("./triggers");

// ── Bot setup ────────────────────────────────────────────────────────────────
const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);
let BOT_ID = null;
let BOT_USERNAME = null;

// ── Logger ────────────────────────────────────────────────────────────────────
// Every log line looks like:
// [2025-06-21 14:32:01] [DM]    Dev (123456789) → "yo taro whats up"
// [2025-06-21 14:32:02] [DM]    Dev (123456789) ← gemini replied (312ms)
// [2025-06-21 14:32:05] [GROUP] Dev (123456789) in "Squad Chat" (-100123) [keyword] → "taro explain quantum"
// [2025-06-21 14:32:06] [GROUP] Dev (123456789) in "Squad Chat" (-100123) ← groq replied (891ms)
// [2025-06-21 14:32:10] [CMD]   Dev (123456789) used /reset in DM
// [2025-06-21 14:32:15] [SPAM]  Dev (123456789) rate limited in DM (8 msgs/min)

function timestamp() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function userTag(ctx) {
  const u = ctx.from;
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ");
  const handle = u.username ? ` @${u.username}` : "";
  return `${name}${handle} (${u.id})`;
}

function chatTag(ctx) {
  const c = ctx.chat;
  if (c.type === "private") return "DM";
  const title = c.title || "unknown group";
  return `"${title}" (${c.id})`;
}

const log = {
  // User sent a message Taro is responding to
  msg: (ctx, type, text, trigger = null) => {
    const triggerStr = trigger ? ` [${trigger}]` : "";
    const preview = text.length > 60 ? text.slice(0, 60) + "…" : text;
    console.log(`[${timestamp()}] [${type}]${" ".repeat(Math.max(1, 7 - type.length))}${userTag(ctx)} in ${chatTag(ctx)}${triggerStr} → "${preview}"`);
  },

  // Taro replied successfully
  reply: (ctx, type, provider, ms) => {
    console.log(`[${timestamp()}] [${type}]${" ".repeat(Math.max(1, 7 - type.length))}${userTag(ctx)} in ${chatTag(ctx)} ← ${provider} replied (${ms}ms)`);
  },

  // AI failed to respond
  fail: (ctx, type, reason) => {
    console.log(`[${timestamp()}] [FAIL]   ${userTag(ctx)} in ${chatTag(ctx)} — ${reason}`);
  },

  // Command used
  cmd: (ctx, command) => {
    const where = isDM(ctx.message) ? "DM" : `group ${chatTag(ctx)}`;
    console.log(`[${timestamp()}] [CMD]    ${userTag(ctx)} used ${command} in ${where}`);
  },

  // Rate limited
  spam: (ctx, count) => {
    const where = isDM(ctx.message) ? "DM" : `group ${chatTag(ctx)}`;
    console.log(`[${timestamp()}] [SPAM]   ${userTag(ctx)} rate limited in ${where} (${count} msgs/min)`);
  },

  // Bot triggered in group but ignored (not a trigger)
  ignore: (chatId, userId, reason) => {
    // silent — don't log ignored messages, too noisy
  },

  // Bot startup / system events
  sys: (msg) => {
    console.log(`[${timestamp()}] [SYS]    ${msg}`);
  },
};

// ── Per-user rate limiting ────────────────────────────────────────────────────
// Tracks message counts per user per minute window
const rateLimitMap = new Map(); // userId → { count, windowStart }
const RATE_LIMIT_DM = 10;      // max msgs per minute in DM
const RATE_LIMIT_GROUP = 15;   // max msgs per minute in groups (shared across groups)

function isRateLimited(userId, isDmChat) {
  const now = Date.now();
  const limit = isDmChat ? RATE_LIMIT_DM : RATE_LIMIT_GROUP;
  const entry = rateLimitMap.get(userId) || { count: 0, windowStart: now };

  // Reset window if 60s has passed
  if (now - entry.windowStart > 60_000) {
    entry.count = 0;
    entry.windowStart = now;
  }

  entry.count++;
  rateLimitMap.set(userId, entry);

  return entry.count > limit ? entry.count : false;
}

// Clean up rate limit map every 5 min to avoid memory leak
setInterval(() => {
  const now = Date.now();
  for (const [userId, entry] of rateLimitMap.entries()) {
    if (now - entry.windowStart > 60_000) rateLimitMap.delete(userId);
  }
}, 5 * 60 * 1000);

// ── Keep-alive server (Render free tier) ─────────────────────────────────────
const PORT = process.env.PORT || 3000;
const RENDER_URL = process.env.RENDER_EXTERNAL_URL;

http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Gossip Taro is alive 👾");
  })
  .listen(PORT, () => log.sys(`Keep-alive server on port ${PORT}`));

if (RENDER_URL) {
  setInterval(() => {
    http
      .get(RENDER_URL, (res) => log.sys(`Self-ping: ${res.statusCode}`))
      .on("error", (e) => log.sys(`Self-ping failed: ${e.message}`));
  }, 14 * 60 * 1000);
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const RATE_LIMIT_MESSAGES = [
  "bro chill 💀 you're speedrunning my brain cells. slow down.",
  "okay bestie you need to breathe. one message at a time.",
  "ngl you're going too fast even for me. 60 seconds. sit.",
  "rate limited. yes, you did this. take a break fr.",
];

const ERROR_MESSAGES = [
  "bro i literally just exploded trying to process that. try again?",
  "my brain cells went on strike. one sec. or maybe try again.",
  "i crashed. very embarrassing. anyway try again.",
  "ngl something broke on my end. not your fault. maybe. try again.",
  "all my AI brains are tired rn 😭 give it a sec and try again.",
];

function randomFrom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

async function sendReply(ctx, text, replyToId = null) {
  const options = replyToId ? { reply_parameters: { message_id: replyToId } } : {};
  if (text.length <= 4096) return ctx.reply(text, options);
  const chunks = text.match(/.{1,4096}/gs) || [text];
  for (const chunk of chunks) await ctx.reply(chunk, options);
}

// ── Handle DM ─────────────────────────────────────────────────────────────────
async function handleDM(ctx) {
  const userId = ctx.from.id;
  const text = ctx.message.text;

  // Rate limit check
  const count = isRateLimited(userId, true);
  if (count) {
    log.spam(ctx, count);
    await sendReply(ctx, randomFrom(RATE_LIMIT_MESSAGES));
    return;
  }

  log.msg(ctx, "DM", text);
  await ctx.sendChatAction("typing");

  const start = Date.now();
  try {
    const messages = buildDmMessages(userId, text);
    const { reply, provider } = await getAIResponse(messages);
    saveDmExchange(userId, text, reply);
    log.reply(ctx, "DM", provider, Date.now() - start);
    await sendReply(ctx, reply);
  } catch (err) {
    log.fail(ctx, "DM", err.message);
    await sendReply(ctx, randomFrom(ERROR_MESSAGES));
  }
}

// ── Handle Group ──────────────────────────────────────────────────────────────
async function handleGroup(ctx, trigger) {
  const chatId = ctx.chat.id;
  const userId = ctx.from.id;
  const userName = ctx.from.first_name || "someone";
  const rawText = ctx.message.text;
  const text = cleanMessage(rawText, BOT_USERNAME);

  // Rate limit check
  const count = isRateLimited(userId, false);
  if (count) {
    log.spam(ctx, count);
    await sendReply(ctx, randomFrom(RATE_LIMIT_MESSAGES), ctx.message.message_id);
    return;
  }

  log.msg(ctx, "GROUP", text, trigger);
  await ctx.sendChatAction("typing");

  const enrichedText = `[${userName} says]: ${text}`;
  const start = Date.now();

  try {
    const messages = buildGroupMessages(chatId, userId, enrichedText);
    const { reply, provider } = await getAIResponse(messages);
    saveGroupExchange(chatId, userId, enrichedText, reply);
    log.reply(ctx, "GROUP", provider, Date.now() - start);
    await sendReply(ctx, reply, ctx.message.message_id);
  } catch (err) {
    log.fail(ctx, "GROUP", err.message);
    await sendReply(ctx, randomFrom(ERROR_MESSAGES), ctx.message.message_id);
  }
}

// ── Commands ──────────────────────────────────────────────────────────────────
bot.command("start", async (ctx) => {
  log.cmd(ctx, "/start");
  const firstName = ctx.from?.first_name || "human";

  if (isDM(ctx.message)) {
    clearDm(ctx.from.id);
    await ctx.reply(
      `yo ${firstName} 👾\n\ngossip taro online. your new favorite unhinged AI bestie.\n\nask me anything. or just vibe. i'm here either way.`
    );
  } else {
    await ctx.reply(
      `gossip taro has entered the chat 👾\n\ncall me by saying "taro", mentioning @${BOT_USERNAME}, or replying to my messages.\n\ni know everything. i remember everything. choose your words wisely.`
    );
  }
});

bot.command("reset", async (ctx) => {
  log.cmd(ctx, "/reset");
  if (isDM(ctx.message)) {
    clearDm(ctx.from.id);
    await ctx.reply("memory wiped 🧹 we're strangers again. very dramatic. i love it.");
  } else {
    clearGroup(ctx.chat.id, ctx.from.id);
    await ctx.reply("group memory wiped 🧹 fresh start. what drama? never heard of it.");
  }
});

bot.command("help", async (ctx) => {
  log.cmd(ctx, "/help");
  const isGroupChat = isGroup(ctx.message);
  const groupInfo = isGroupChat
    ? `\n\nin groups i respond when:\n• you say "taro" anywhere\n• you mention @${BOT_USERNAME}\n• you reply to one of my messages`
    : "";
  await ctx.reply(`/start — wake me up\n/reset — wipe my memory\n/help — this thing${groupInfo}`);
});

// ── Main message handler ──────────────────────────────────────────────────────
bot.on("text", async (ctx) => {
  if (ctx.message.text.startsWith("/")) return;
  if (!BOT_ID || !BOT_USERNAME) return;

  if (isDM(ctx.message)) {
    await handleDM(ctx);
    return;
  }

  if (isGroup(ctx.message)) {
    const { shouldRespond, trigger } = shouldRespondInGroup(ctx.message, BOT_USERNAME, BOT_ID);
    if (shouldRespond) await handleGroup(ctx, trigger);
  }
});

// Non-text in DM
bot.on("message", async (ctx) => {
  if (ctx.message.text) return;
  if (isDM(ctx.message)) {
    log.msg(ctx, "DM", "[non-text message]");
    await ctx.reply("bro i'm a text-only bot 💀 words only pls");
  }
});

// ── Launch ────────────────────────────────────────────────────────────────────
async function start() {
  try {
    const me = await bot.telegram.getMe();
    BOT_ID = me.id;
    BOT_USERNAME = me.username;
    log.sys(`Bot info loaded: @${BOT_USERNAME} (id: ${BOT_ID})`);
    await bot.launch();
    log.sys(`Online as @${BOT_USERNAME} 👾`);
  } catch (err) {
    log.sys(`Failed to start: ${err.message}`);
    process.exit(1);
  }
}

start();

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
process.on("unhandledRejection", (err) => console.error("[Unhandled]", err));

log.sys("Starting up...");