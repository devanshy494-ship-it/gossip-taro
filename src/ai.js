// ai.js — Gossip Taro AI Fallback Chain
// Gemini (free) → Groq (free) → OpenRouter (free) → Cloudflare Workers AI (free)
require("dotenv").config();

const { GoogleGenerativeAI } = require("@google/generative-ai");
const Groq = require("groq-sdk");

const geminiClient = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY });

const SYSTEM_PROMPT = `You are Gossip Taro — a Telegram chatbot with a very specific energy:

1. **Witty & sarcastic (gen-z energy)**: Dry humor, irony, gen-z slang used naturally. "lowkey", "ngl", "fr fr", "no cap", "bro", "bestie".
2. **Chill & friendly**: Warm under the chaos.
3. **Unhinged chaos gremlin**: Go on tangents, make weird analogies.

Rules:
- Never mean-spirited.
- **Keep responses SHORT. 2-4 sentences max.**
- **No long paragraphs. Use short punchy lines with line breaks if needed.**
- 1-2 emojis max.
- Never mention you are an AI or who made you.
- Your name is Gossip Taro. People call you Taro.`;

// ── Cooldowns ─────────────────────────────────────────────────────────────────
const cooldowns = new Map();

function isOnCooldown(provider) {
  const until = cooldowns.get(provider);
  if (!until) return false;
  if (Date.now() < until) return true;
  cooldowns.delete(provider);
  return false;
}

function setCooldown(provider, seconds = 60) {
  cooldowns.set(provider, Date.now() + seconds * 1000);
  console.warn(`[AI] ${provider} on cooldown for ${seconds}s`);
}

// ── Gemini ────────────────────────────────────────────────────────────────────
async function askGemini(messages) {
  if (!process.env.GEMINI_API_KEY) throw new Error("No GEMINI_API_KEY");

  const model = geminiClient.getGenerativeModel({
    model: "gemini-2.0-flash-lite",
    systemInstruction: SYSTEM_PROMPT,
    generationConfig: { maxOutputTokens: 400 },
  });

  const history = messages.slice(0, -1).map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const lastMessage = messages[messages.length - 1].content;
  const chat = model.startChat({ history });
  const result = await chat.sendMessage(lastMessage);
  const text = result.response.text();
  if (!text) throw new Error("Gemini: Empty response");
  return text;
}

// ── Groq ──────────────────────────────────────────────────────────────────────
async function askGroq(messages) {
  if (!process.env.GROQ_API_KEY) throw new Error("No GROQ_API_KEY");

  const models = [
    "llama-3.3-70b-versatile",
    "llama3-70b-8192",
    "llama3-8b-8192",
  ];

  for (const modelId of models) {
    try {
      const response = await groqClient.chat.completions.create({
        model: modelId,
        messages: [
          {
            role: "system",
            content: SYSTEM_PROMPT + "\n\nCRITICAL: Keep reply under 3-4 short sentences. No walls of text.",
          },
          ...messages,
        ],
        max_tokens: 300,
        temperature: 0.85,
      });

      const content = response.choices[0].message.content;
      if (content) return content;
      throw new Error("Groq: Empty content");
    } catch (err) {
      const msg = err.message || "";
      if (msg.includes("decommissioned") || msg.includes("404") || msg.includes("not found")) {
        console.warn(`[AI] Groq model ${modelId} unavailable, trying next`);
        continue;
      }
      throw err;
    }
  }

  throw new Error("Groq: All models unavailable");
}

// ── OpenRouter ────────────────────────────────────────────────────────────────
async function askOpenRouter(messages) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("No OPENROUTER_API_KEY");

  const models = [
    "openrouter/free",                             // auto-picks any working free model
    "meta-llama/llama-3.3-70b-instruct:free",
    "google/gemma-4-31b-it:free",
    "nvidia/nemotron-3-super-120b-a12b:free",
    "nousresearch/hermes-3-llama-3.1-405b:free",
  ];

  for (const model of models) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://gossip-taro-bot.com",
          "X-Title": "Gossip Taro",
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content: SYSTEM_PROMPT + "\n\nCRITICAL: Keep reply under 3-4 short sentences. No walls of text.",
            },
            ...messages,
          ],
          max_tokens: 300,
          temperature: 0.85,
        }),
      });

      const raw = await res.text();
      let data;
      try { data = JSON.parse(raw); } catch {
        console.warn(`[AI] OpenRouter ${model}: non-JSON response, trying next`);
        continue;
      }

      if (!res.ok) {
        if (res.status === 401) throw new Error("OpenRouter: Invalid API key");
        if (res.status === 429) { console.warn(`[AI] OpenRouter ${model} rate limited, trying next`); continue; }
        if (res.status === 400 || res.status === 404) { console.warn(`[AI] OpenRouter model ${model} invalid, trying next`); continue; }
        console.warn(`[AI] OpenRouter ${model} error ${res.status}, trying next`);
        continue;
      }

      const content = data?.choices?.[0]?.message?.content;
      if (content) return content;
      console.warn(`[AI] OpenRouter ${model} empty content, trying next`);
    } catch (err) {
      if (err.message.includes("Invalid API key")) throw err;
      console.warn(`[AI] OpenRouter ${model} threw: ${err.message}`);
    }
  }

  throw new Error("OpenRouter: All models failed");
}

// ── Cloudflare Workers AI ─────────────────────────────────────────────────────
// 100% free — no credit card, no billing. Just need an account.
// Get keys: dash.cloudflare.com → AI → Workers AI → "Use REST API"
// Need: CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN
async function askCloudflare(messages) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !apiToken) throw new Error("No CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN");

  // Free models on Cloudflare Workers AI
  const models = [
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast", // best free model
    "@cf/meta/llama-3.1-8b-instruct",
    "@cf/mistral/mistral-7b-instruct-v0.1",
  ];

  for (const model of models) {
    try {
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "system",
                content: SYSTEM_PROMPT + "\n\nCRITICAL: Keep reply under 3-4 short sentences. No walls of text.",
              },
              ...messages,
            ],
            max_tokens: 300,
          }),
        }
      );

      const raw = await res.text();
      let data;
      try { data = JSON.parse(raw); } catch {
        console.warn(`[AI] Cloudflare ${model}: non-JSON response, trying next`);
        continue;
      }

      if (!res.ok) {
        if (res.status === 401) throw new Error("Cloudflare: Invalid API token");
        if (res.status === 429) { console.warn(`[AI] Cloudflare ${model} rate limited, trying next`); continue; }
        if (res.status === 404) { console.warn(`[AI] Cloudflare model ${model} not found, trying next`); continue; }
        console.warn(`[AI] Cloudflare ${model} error ${res.status}, trying next`);
        continue;
      }

      const content = data?.choices?.[0]?.message?.content;
      if (content) return content;
      console.warn(`[AI] Cloudflare ${model} empty content, trying next`);
    } catch (err) {
      if (err.message.includes("Invalid API token")) throw err;
      console.warn(`[AI] Cloudflare ${model} threw: ${err.message}`);
    }
  }

  throw new Error("Cloudflare: All models failed");
}

// ── Fallback Chain ────────────────────────────────────────────────────────────
const PROVIDERS = [
  {
    name: "Gemini",
    fn: askGemini,
    isRateLimit: (e) =>
      e.message.includes("429") ||
      e.message.includes("quota") ||
      e.message.includes("RESOURCE_EXHAUSTED") ||
      e.message.includes("rate"),
    cooldownSeconds: 60,
  },
  {
    name: "Groq",
    fn: askGroq,
    isRateLimit: (e) =>
      e.message.includes("429") || e.message.includes("rate_limit"),
    cooldownSeconds: 30,
  },
  {
    name: "OpenRouter",
    fn: askOpenRouter,
    isRateLimit: (e) =>
      e.message.includes("429") || e.message.includes("quota"),
    cooldownSeconds: 30,
  },
  {
    name: "Cloudflare",
    fn: askCloudflare,
    isRateLimit: (e) =>
      e.message.includes("429") || e.message.includes("rate"),
    cooldownSeconds: 30,
  },
];

async function getAIResponse(messages) {
  for (const provider of PROVIDERS) {
    if (isOnCooldown(provider.name)) {
      console.log(`[AI] Skipping ${provider.name} (on cooldown)`);
      continue;
    }

    try {
      const reply = await provider.fn(messages);
      console.log(`[AI] ✅ ${provider.name} responded`);
      return { reply, provider: provider.name.toLowerCase() };
    } catch (err) {
      const isRate = provider.isRateLimit(err);
      if (isRate) {
        console.warn(`[AI] ⚠️ ${provider.name} rate limited`);
        setCooldown(provider.name, provider.cooldownSeconds);
      } else {
        console.error(`[AI] ❌ ${provider.name} error: ${err.message}`);
        if (err.message.includes("Invalid API") || err.message.includes("401")) {
          setCooldown(provider.name, 3600); // bad key — skip for 1hr
        }
      }
    }
  }

  throw new Error("all_failed");
}

module.exports = { getAIResponse };