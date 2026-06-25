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
  getProfile,
  clearProfile,
} = require("./memory");
const { isDM, isGroup, shouldRespondInGroup, cleanMessage } = require("./triggers");

// ── Bot setup ────────────────────────────────────────────────────────────────
const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);
let BOT_ID = null;
let BOT_USERNAME = null;

// Admin user IDs — add your Telegram user ID here
// Get your ID by messaging @userinfobot on Telegram
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map((id) => parseInt(id.trim()))
  .filter(Boolean);

// ── Stats tracking ────────────────────────────────────────────────────────────
const stats = {
  totalMessages: 0,
  messagesPerProvider: { gemini: 0, groq: 0, openrouter: 0, cloudflare: 0 },
  uniqueUsers: new Set(),
  uniqueGroups: new Set(),
  messagesPerUser: new Map(),   // userId → count
  startTime: Date.now(),
};

function trackMessage(ctx, provider) {
  stats.totalMessages++;
  if (provider) stats.messagesPerProvider[provider] = (stats.messagesPerProvider[provider] || 0) + 1;
  stats.uniqueUsers.add(ctx.from.id);
  if (isGroup(ctx.message)) stats.uniqueGroups.add(ctx.chat.id);
  const prev = stats.messagesPerUser.get(ctx.from.id) || 0;
  stats.messagesPerUser.set(ctx.from.id, prev + 1);
}

// All users who've ever messaged (for broadcast)
const allUserIds = new Set();

// ── Logger ────────────────────────────────────────────────────────────────────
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
  msg: (ctx, type, text, trigger = null) => {
    const triggerStr = trigger ? ` [${trigger}]` : "";
    const preview = text.length > 60 ? text.slice(0, 60) + "…" : text;
    console.log(`[${timestamp()}] [${type}]${" ".repeat(Math.max(1, 7 - type.length))}${userTag(ctx)} in ${chatTag(ctx)}${triggerStr} → "${preview}"`);
  },
  reply: (ctx, type, provider, ms) => {
    console.log(`[${timestamp()}] [${type}]${" ".repeat(Math.max(1, 7 - type.length))}${userTag(ctx)} in ${chatTag(ctx)} ← ${provider} replied (${ms}ms)`);
  },
  fail: (ctx, type, reason) => {
    console.log(`[${timestamp()}] [FAIL]   ${userTag(ctx)} in ${chatTag(ctx)} — ${reason}`);
  },
  cmd: (ctx, command) => {
    const where = isDM(ctx.message) ? "DM" : `group ${chatTag(ctx)}`;
    console.log(`[${timestamp()}] [CMD]    ${userTag(ctx)} used ${command} in ${where}`);
  },
  spam: (ctx, count) => {
    const where = isDM(ctx.message) ? "DM" : `group ${chatTag(ctx)}`;
    console.log(`[${timestamp()}] [SPAM]   ${userTag(ctx)} rate limited in ${where} (${count} msgs/min)`);
  },
  sys: (msg) => {
    console.log(`[${timestamp()}] [SYS]    ${msg}`);
  },
};

// ── Per-user rate limiting ────────────────────────────────────────────────────
const rateLimitMap = new Map();
const RATE_LIMIT_DM = 10;
const RATE_LIMIT_GROUP = 15;

function isRateLimited(userId, isDmChat) {
  const now = Date.now();
  const limit = isDmChat ? RATE_LIMIT_DM : RATE_LIMIT_GROUP;
  const entry = rateLimitMap.get(userId) || { count: 0, windowStart: now };
  if (now - entry.windowStart > 60_000) { entry.count = 0; entry.windowStart = now; }
  entry.count++;
  rateLimitMap.set(userId, entry);
  return entry.count > limit ? entry.count : false;
}

setInterval(() => {
  const now = Date.now();
  for (const [userId, entry] of rateLimitMap.entries()) {
    if (now - entry.windowStart > 60_000) rateLimitMap.delete(userId);
  }
}, 5 * 60 * 1000);

// ── Keep-alive server ─────────────────────────────────────────────────────────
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

function isAdmin(ctx) {
  return ADMIN_IDS.includes(ctx.from.id);
}

function uptimeString() {
  const ms = Date.now() - stats.startTime;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return `${h}h ${m}m`;
}

// ── AI helper for commands ─────────────────────────────────────────────────────
async function quickAI(prompt) {
  const messages = [{ role: "user", content: prompt }];
  const { reply } = await getAIResponse(messages);
  return reply;
}

// ── Handle DM ─────────────────────────────────────────────────────────────────
async function handleDM(ctx) {
  const userId = ctx.from.id;
  const text = ctx.message.text;

  allUserIds.add(userId);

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
    trackMessage(ctx, provider);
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

  allUserIds.add(userId);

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
    trackMessage(ctx, provider);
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
  allUserIds.add(ctx.from.id);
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
  await ctx.reply(
    `/start — wake me up\n/reset — wipe my memory\n/help — this thing\n/roast — get roasted\n/vibe — chaotic life advice\n/fortune — unhinged fortune cookie\n/ask [question] — ask me anything\n/debate [topic] — i argue both sides\n/ship [person1] [person2] — i rate the ship${groupInfo}`
  );
});

// /roast — roasts the user based on their memory profile
bot.command("roast", async (ctx) => {
  log.cmd(ctx, "/roast");
  await ctx.sendChatAction("typing");

  const userId = ctx.from.id;
  const firstName = ctx.from.first_name || "this person";
  const facts = getProfile(userId);

  const factStr = facts.length > 0
    ? `Here's what you know about them:\n${facts.map(f => `• ${f}`).join("\n")}`
    : `You don't know much about them yet. Roast them for being mysterious and not sharing anything.`;

  const prompt = `You are Gossip Taro — witty, sarcastic, gen-z chaos gremlin. 
Roast ${firstName} in your signature style. Affectionate but merciless. 3-5 punchy lines. No essays.
${factStr}
Make it personal if you have facts. Make it absurdly generic if you don't. Either way, commit.`;

  try {
    const reply = await quickAI(prompt);
    await sendReply(ctx, reply, isGroup(ctx.message) ? ctx.message.message_id : null);
  } catch {
    await sendReply(ctx, "bro i tried to roast you and my brain short-circuited. you're so unroastable it broke me.");
  }
});

// /vibe — random unhinged life advice
bot.command("vibe", async (ctx) => {
  log.cmd(ctx, "/vibe");
  await ctx.sendChatAction("typing");

  const prompt = `You are Gossip Taro — witty, sarcastic, gen-z chaos gremlin.
Give one piece of unhinged but accidentally profound life advice. 
2-3 sentences max. Make it weird. Make it oddly true. No hashtags, no emojis spam, max 1 emoji.`;

  try {
    const reply = await quickAI(prompt);
    await sendReply(ctx, reply, isGroup(ctx.message) ? ctx.message.message_id : null);
  } catch {
    await sendReply(ctx, "the vibe today is: chaos. you already knew that.");
  }
});

// /fortune — chaotic fortune cookie
bot.command("fortune", async (ctx) => {
  log.cmd(ctx, "/fortune");
  await ctx.sendChatAction("typing");

  const prompt = `You are Gossip Taro — witty, sarcastic, gen-z chaos gremlin.
Give a fortune cookie prediction in your style. 1-2 sentences. 
Make it cryptic, slightly unhinged, and oddly specific. Like a fortune cookie written by someone who knows too much.`;

  try {
    const reply = await quickAI(prompt);
    await sendReply(ctx, `🔮 ${reply}`, isGroup(ctx.message) ? ctx.message.message_id : null);
  } catch {
    await sendReply(ctx, "🔮 the future is blurry rn. try again when mercury isn't in retrograde.");
  }
});

// /ask [question] — explicit question command (good for groups)
bot.command("ask", async (ctx) => {
  log.cmd(ctx, "/ask");
  const userId = ctx.from.id;
  const question = ctx.message.text.replace(/^\/ask\s*/i, "").trim();

  if (!question) {
    await sendReply(ctx, "bro you forgot the actual question 💀 try /ask [your question]");
    return;
  }

  await ctx.sendChatAction("typing");
  log.msg(ctx, "CMD", `/ask ${question}`);

  const start = Date.now();
  try {
    const messages = buildDmMessages(userId, question);
    const { reply, provider } = await getAIResponse(messages);
    saveDmExchange(userId, question, reply);
    trackMessage(ctx, provider);
    log.reply(ctx, "CMD", provider, Date.now() - start);
    await sendReply(ctx, reply, isGroup(ctx.message) ? ctx.message.message_id : null);
  } catch {
    await sendReply(ctx, randomFrom(ERROR_MESSAGES), isGroup(ctx.message) ? ctx.message.message_id : null);
  }
});

// /debate [topic] — taro argues both sides
bot.command("debate", async (ctx) => {
  log.cmd(ctx, "/debate");
  const topic = ctx.message.text.replace(/^\/debate\s*/i, "").trim();

  if (!topic) {
    await sendReply(ctx, "debate what bestie 💀 try /debate [topic]");
    return;
  }

  await ctx.sendChatAction("typing");

  const prompt = `You are Gossip Taro — witty, sarcastic, gen-z chaos gremlin.
Debate both sides of this topic: "${topic}"
Format:
🟢 FOR: [2 sentences max, genuinely compelling]
🔴 AGAINST: [2 sentences max, equally compelling]
💀 TARO'S TAKE: [1 sentence of your actual chaotic opinion]
Keep it punchy. No walls of text.`;

  try {
    const reply = await quickAI(prompt);
    await sendReply(ctx, reply, isGroup(ctx.message) ? ctx.message.message_id : null);
  } catch {
    await sendReply(ctx, "my debate brain exploded. both sides bad. moving on.");
  }
});

// /ship [person1] [person2] — rates the ship
bot.command("ship", async (ctx) => {
  log.cmd(ctx, "/ship");
  const args = ctx.message.text.replace(/^\/ship\s*/i, "").trim();

  if (!args) {
    await sendReply(ctx, "ship WHO bestie 💀 try /ship [person1] [person2]");
    return;
  }

  await ctx.sendChatAction("typing");

  const prompt = `You are Gossip Taro — witty, sarcastic, gen-z chaos gremlin.
Rate and roast this ship: "${args}"
Give a compatibility score out of 100 (be dramatic about it), then 2-3 sentences of chaotic analysis.
Format: [score]% compatible — then your take. Keep it fun and unhinged.`;

  try {
    const reply = await quickAI(prompt);
    await sendReply(ctx, `💘 ${reply}`, isGroup(ctx.message) ? ctx.message.message_id : null);
  } catch {
    await sendReply(ctx, "💘 the ship sailed and immediately hit an iceberg. iconic.");
  }
});

// /stats — admin only
bot.command("stats", async (ctx) => {
  log.cmd(ctx, "/stats");

  if (!isAdmin(ctx)) {
    await sendReply(ctx, "nah that's admin only bestie 👀");
    return;
  }

  const providerStats = Object.entries(stats.messagesPerProvider)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `  ${name}: ${count}`)
    .join("\n") || "  none yet";

  // top 5 users by message count
  const topUsers = [...stats.messagesPerUser.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, count], i) => `  ${i + 1}. user ${id}: ${count} msgs`)
    .join("\n") || "  none yet";

  const text = `📊 Gossip Taro Stats\n\n` +
    `⏱ Uptime: ${uptimeString()}\n` +
    `💬 Total messages: ${stats.totalMessages}\n` +
    `👤 Unique users: ${stats.uniqueUsers.size}\n` +
    `👥 Unique groups: ${stats.uniqueGroups.size}\n\n` +
    `🤖 Provider usage:\n${providerStats}\n\n` +
    `🏆 Top users:\n${topUsers}`;

  await sendReply(ctx, text);
});

// /broadcast — admin only, sends message to all known users
bot.command("broadcast", async (ctx) => {
  log.cmd(ctx, "/broadcast");

  if (!isAdmin(ctx)) {
    await sendReply(ctx, "nah that's admin only bestie 👀");
    return;
  }

  if (!isDM(ctx.message)) {
    await sendReply(ctx, "use /broadcast in DM only");
    return;
  }

  const message = ctx.message.text.replace(/^\/broadcast\s*/i, "").trim();
  if (!message) {
    await sendReply(ctx, "what am i broadcasting? try /broadcast [your message]");
    return;
  }

  const userList = [...allUserIds];
  if (userList.length === 0) {
    await sendReply(ctx, "no users to broadcast to yet.");
    return;
  }

  await sendReply(ctx, `broadcasting to ${userList.length} users...`);

  let sent = 0;
  let failed = 0;
  for (const userId of userList) {
    try {
      await bot.telegram.sendMessage(userId, `📢 ${message}`);
      sent++;
    } catch {
      failed++;
    }
    // small delay to avoid Telegram flood limits
    await new Promise((r) => setTimeout(r, 50));
  }

  log.sys(`Broadcast sent: ${sent} delivered, ${failed} failed`);
  await sendReply(ctx, `done. sent: ${sent} ✅  failed: ${failed} ❌`);
});

// /clearall — admin only, nuclear memory wipe
bot.command("clearall", async (ctx) => {
  log.cmd(ctx, "/clearall");

  if (!isAdmin(ctx)) {
    await sendReply(ctx, "nah that's admin only bestie 👀");
    return;
  }

  if (!isDM(ctx.message)) {
    await sendReply(ctx, "use /clearall in DM only");
    return;
  }

  // Clear all known users' DM memory and profiles
  for (const userId of allUserIds) {
    clearDm(userId);
    clearProfile(userId);
  }

  log.sys(`Nuclear memory wipe by admin ${ctx.from.id}`);
  await sendReply(ctx, `💣 all memory wiped for ${allUserIds.size} users. we start fresh.`);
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
