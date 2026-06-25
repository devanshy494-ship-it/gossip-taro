// triggers.js — Telegraf compatible

function hasTaroKeyword(text) {
  if (!text) return false;
  return /\btaro\b/i.test(text);
}

function isBotMentioned(msg, botUsername) {
  if (!msg.text || !botUsername) return false;
  // Check entities for @mention
  if (msg.entities) {
    for (const entity of msg.entities) {
      if (entity.type === "mention") {
        const mention = msg.text.substring(entity.offset, entity.offset + entity.length);
        if (mention.toLowerCase() === `@${botUsername.toLowerCase()}`) return true;
      }
    }
  }
  // Fallback text check
  return msg.text.toLowerCase().includes(`@${botUsername.toLowerCase()}`);
}

function isReplyToBot(msg, botId) {
  return (
    msg.reply_to_message &&
    msg.reply_to_message.from &&
    msg.reply_to_message.from.id === botId
  );
}

function isDM(msg) {
  return msg.chat.type === "private";
}

function isGroup(msg) {
  return msg.chat.type === "group" || msg.chat.type === "supergroup";
}

function shouldRespondInGroup(msg, botUsername, botId) {
  const text = msg.text || "";

  if (hasTaroKeyword(text)) return { shouldRespond: true, trigger: "keyword" };
  if (isBotMentioned(msg, botUsername)) return { shouldRespond: true, trigger: "mention" };
  if (isReplyToBot(msg, botId)) return { shouldRespond: true, trigger: "reply" };

  return { shouldRespond: false, trigger: null };
}

function cleanMessage(text, botUsername) {
  if (!text) return text;
  return text.replace(new RegExp(`@${botUsername}`, "gi"), "").trim();
}

module.exports = { isDM, isGroup, shouldRespondInGroup, cleanMessage, hasTaroKeyword };
