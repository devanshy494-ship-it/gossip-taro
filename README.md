# Gossip Taro 👾

Witty. Unhinged. Chill. An AI Telegram bot that knows everything and forgets nothing.

**AI Stack:** Gemini 2.5 Flash-Lite (primary, free) → Groq Llama 3.3 70B (fallback, free)

---

## Features

- 💬 Works in DMs and group chats
- 🧠 Multi-layer memory (DM memory, group memory, per-user-in-group memory)
- ⚡ Auto-fallback from Gemini → Groq when rate limit hits
- 🎯 Group triggers: "taro" keyword / @mention / reply to bot
- 🚀 Render-ready with keep-alive self-ping

---

## Group Trigger Behaviour

| Trigger | Example |
|---------|---------|
| Say "taro" | "yo taro what do you think" |
| Mention bot | "@GossipTaroBot explain this" |
| Reply to bot | Reply to any of Taro's messages |

In DMs — every message gets a response, no trigger needed.

---

## Memory Architecture

| Session Type | Key | Scope |
|-------------|-----|-------|
| DM | `dm_<userId>` | Private, per user |
| Group shared | `group_<groupId>` | Everyone in the group |
| User in group | `groupuser_<groupId>_<userId>` | Per person, per group |

DM memory and group memory are **completely separate** — never shared.

---

## Setup

### 1. Get your API keys

**Telegram token:**
- Message `@BotFather` on Telegram
- `/newbot` → follow prompts → copy token
- Also do `/setprivacy` → `Disable` so the bot can read group messages

**Gemini key (free):**
- Go to [aistudio.google.com](https://aistudio.google.com)
- Click "Get API Key" → Create API key

**Groq key (free):**
- Go to [console.groq.com](https://console.groq.com)
- Create account → API Keys → Create

### 2. Local dev

```bash
git clone <your-repo>
cd gossip-taro
npm install
cp .env.example .env
# Fill in your keys in .env
npm run dev
```

---

## Deploy to Render

### Step 1 — Push to GitHub
```bash
git init
git add .
git commit -m "gossip taro init"
git remote add origin <your-github-repo-url>
git push -u origin main
```

### Step 2 — Create Render service
1. Go to [render.com](https://render.com) → New → Web Service
2. Connect your GitHub repo
3. Render auto-detects `render.yaml` — settings are pre-configured

### Step 3 — Add environment variables
In Render dashboard → Environment → Add:
- `TELEGRAM_BOT_TOKEN`
- `GEMINI_API_KEY`
- `GROQ_API_KEY`

> `RENDER_EXTERNAL_URL` is set automatically by Render. Don't touch it.

### Step 4 — Deploy
Hit Deploy. Render builds and starts the bot. Done.

> ⚠️ **Free tier note:** Render free tier sleeps after 15 min. The bot has a built-in self-ping every 14 min to prevent this. It works, but the very first request after a cold start may be slow (~30s). Upgrade to Render Starter ($7/mo) for guaranteed always-on.

---

## Commands

| Command | What it does |
|---------|-------------|
| `/start` | Wake Taro up, reset DM memory |
| `/reset` | Clear memory (DM or group) |
| `/help` | Show commands + trigger info |

---

## AI Fallback Logic

```
User sends message
       ↓
  Gemini 2.5 Flash-Lite
       ↓ (if 429 / quota / any error)
  Groq Llama 3.3 70B
       ↓ (if Groq also fails)
  Funny error message to user
```

The switch is automatic, silent, and seamless — users never know it happened.

---

## File Structure

```
gossip-taro/
├── src/
│   ├── index.js      # Main bot + message routing
│   ├── ai.js         # Gemini + Groq with fallback
│   ├── memory.js     # Session management (DM / group / user-in-group)
│   └── triggers.js   # Group trigger detection
├── .env.example
├── .gitignore
├── package.json
├── render.yaml
└── README.md
```

---

## Extending Later

- **Persistent memory** → Replace in-memory Map in `memory.js` with Turso/Redis reads/writes
- **Rate limiting per user** → Add cooldown Map in `index.js` before calling `getAIResponse`
- **Image support** → Gemini natively handles images — pass `msg.photo` to the API
- **Voice messages** → Transcribe with Groq Whisper, then pass text to normal flow
