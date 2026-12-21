require("dotenv").config();

const { Telegraf, Markup } = require("telegraf");
const fs = require("node:fs/promises");
const path = require("node:path");

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error("BOT_TOKEN is missing. Copy .env.example to .env and set BOT_TOKEN.");
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "favorites.json");
const sessions = new Map();

const CATEGORIES = {
  account: "👤 Личные аккаунты",
  channel: "📢 Каналы",
  bot: "🤖 Боты"
};
const STYLES = {
  short: "⚡ SHORT",
  aesthetic: "🌙 AESTHETIC",
  rare: "💎 RARE",
  all: "🌟 ALL"
};

let favorites = {};

async function loadFavorites() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await fs.readFile(DATA_FILE, "utf8");
    favorites = JSON.parse(raw);
    if (!favorites || typeof favorites !== "object" || Array.isArray(favorites)) favorites = {};
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    favorites = {};
    await saveFavorites();
  }
}

let saveQueue = Promise.resolve();
function saveFavorites() {
  saveQueue = saveQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const temp = DATA_FILE + ".tmp";
    await fs.writeFile(temp, JSON.stringify(favorites, null, 2), "utf8");
    await fs.rename(temp, DATA_FILE);
  });
  return saveQueue;
}

function userFavorites(userId) {
  if (!Array.isArray(favorites[userId])) favorites[userId] = [];
  return favorites[userId];
}

function mainKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("🔍 Поиск", "menu_search"), Markup.button.callback("✨ Генератор", "menu_generate")],
    [Markup.button.callback("⭐ Избранное", "menu_favorites"), Markup.button.callback("ℹ️ Помощь", "menu_help")]
  ]);
}

function categoryKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback(CATEGORIES.account, "cat_account")],
    [Markup.button.callback(CATEGORIES.channel, "cat_channel")],
    [Markup.button.callback(CATEGORIES.bot, "cat_bot")],
    [Markup.button.callback("⬅️ Назад", "menu_home")]
  ]);
}

function styleKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback(STYLES.short, "style_short")],
    [Markup.button.callback(STYLES.aesthetic, "style_aesthetic")],
    [Markup.button.callback(STYLES.rare, "style_rare")],
    [Markup.button.callback(STYLES.all, "style_all")],
    [Markup.button.callback("⬅️ Назад", "menu_categories")]
  ]);
}

function cleanSeed(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18);
}

function normalizeUsername(value) {
  return value.replace(/^@/, "").replace(/[^a-zA-Z0-9_]/g, "").toLowerCase();
}

function validLength(value) {
  return value.length >= 5 && value.length <= 32;
}

function uniqueUsernames(items) {
  return [...new Set(items.map(normalizeUsername).filter(validLength))];
}

function generate(seed, style) {
  const word = cleanSeed(seed);
  if (!word) return [];
  const short = [
    word, word + "hq", "its" + word, "the" + word, word + "io",
    word + "x", "hey" + word, word + "hub", word + "lab"
  ];
  const aesthetic = [
    "soft" + word, word + "diary", word + "dream", "moon" + word,
    word + "cloud", word + "aura", word + "glow", "only" + word,
    word + "verse", word + "world"
  ];
  const rare = [
    "neo" + word, word + "nova", "void" + word, word + "zenith",
    "ultra" + word, word + "orbit", "meta" + word, word + "echo",
    "vanta" + word, word + "nexus"
  ];

  let pool;
  if (style === "short") pool = short;
  else if (style === "aesthetic") pool = aesthetic;
  else if (style === "rare") pool = rare;
  else pool = [...short, ...aesthetic, ...rare];

  // Keep the original keyword-based ideas, but never claim they are available.
  return uniqueUsernames(pool).slice(0, 12);
}

function resultKeyboard(names) {
  const rows = names.map((name) => [
    Markup.button.callback("⭐ " + name, "favorite_add:" + name)
  ]);
  rows.push([Markup.button.callback("🔄 Другой стиль", "menu_styles")]);
  rows.push([Markup.button.callback("🏠 Главное меню", "menu_home")]);
  return Markup.inlineKeyboard(rows);
}

async function safeEdit(ctx, text, extra = {}) {
  try {
    await ctx.editMessageText(text, extra);
  } catch (error) {
    if (!String(error.description || error.message).includes("message is not modified")) {
      await ctx.reply(text, extra);
    }
  }
}

bot.start(async (ctx) => {
  sessions.set(ctx.from.id, {});
  await ctx.reply(
    "👋 Добро пожаловать в Username Hunter!\n\nГенерируй идеи username для аккаунтов, каналов и ботов, сохраняй понравившиеся варианты.",
    mainKeyboard()
  );
});

bot.command("menu", (ctx) => ctx.reply("Главное меню:", mainKeyboard()));

bot.action("menu_home", async (ctx) => {
  await ctx.answerCbQuery();
  sessions.set(ctx.from.id, {});
  await safeEdit(ctx, "🏠 Главное меню\n\nВыбери действие:", mainKeyboard());
});

bot.action("menu_search", async (ctx) => {
  await ctx.answerCbQuery();
  sessions.set(ctx.from.id, { mode: "search" });
  await safeEdit(ctx, "🔍 Поиск идей\n\nСначала выбери, для чего нужен username:", categoryKeyboard());
});

bot.action("menu_generate", async (ctx) => {
  await ctx.answerCbQuery();
  sessions.set(ctx.from.id, { mode: "generate" });
  await safeEdit(ctx, "✨ Генератор username\n\nВыбери категорию:", categoryKeyboard());
});

bot.action("menu_categories", async (ctx) => {
  await ctx.answerCbQuery();
  await safeEdit(ctx, "Выбери категорию:", categoryKeyboard());
});

bot.action(/^cat_(account|channel|bot)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const session = sessions.get(ctx.from.id) || {};
  session.category = ctx.match[1];
  session.mode = session.mode || "generate";
  sessions.set(ctx.from.id, session);
  await safeEdit(ctx, "Категория: " + CATEGORIES[session.category] + "\n\nВыбери стиль генерации:", styleKeyboard());
});

bot.action("menu_styles", async (ctx) => {
  await ctx.answerCbQuery();
  await safeEdit(ctx, "Выбери стиль:", styleKeyboard());
});

bot.action(/^style_(short|aesthetic|rare|all)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const session = sessions.get(ctx.from.id) || {};
  session.style = ctx.match[1];
  session.mode = "awaiting_keyword";
  sessions.set(ctx.from.id, session);
  await safeEdit(
    ctx,
    "Стиль: " + STYLES[session.style] + "\nКатегория: " + CATEGORIES[session.category || "account"] +
    "\n\nТеперь отправь слово или тему, на основе которой придумать username.\nНапример: star, music, fox, luna."
  );
});

bot.action(/^favorite_add:([a-z0-9_]{5,32})$/, async (ctx) => {
  const name = ctx.match[1];
  const list = userFavorites(String(ctx.from.id));
  if (!list.includes(name)) {
    list.push(name);
    await saveFavorites();
  }
  await ctx.answerCbQuery(list.includes(name) ? "Сохранено в избранное ⭐" : "Готово");
});

bot.action("menu_favorites", async (ctx) => {
  await ctx.answerCbQuery();
  const list = userFavorites(String(ctx.from.id));
  if (!list.length) {
    await safeEdit(ctx, "⭐ Избранное пока пусто.\n\nНажми «Генератор», чтобы придумать варианты.", mainKeyboard());
    return;
  }
  const rows = list.slice(-30).map((name) => [
    Markup.button.url("@" + name, "https://t.me/" + name),
    Markup.button.callback("✖️", "favorite_remove:" + name)
  ]);
  rows.push([Markup.button.callback("⬅️ В меню", "menu_home")]);
  await safeEdit(ctx, "⭐ Твоё избранное:\n\nНажми на username, чтобы открыть его в Telegram. Доступность не гарантируется.", Markup.inlineKeyboard(rows));
});

bot.action(/^favorite_remove:([a-z0-9_]{5,32})$/, async (ctx) => {
  const name = ctx.match[1];
  favorites[String(ctx.from.id)] = userFavorites(String(ctx.from.id)).filter((item) => item !== name);
  await saveFavorites();
  await ctx.answerCbQuery("Удалено");
  const list = userFavorites(String(ctx.from.id));
  if (!list.length) {
    await safeEdit(ctx, "⭐ Избранное пусто.", mainKeyboard());
  } else {
    const rows = list.slice(-30).map((item) => [
      Markup.button.url("@" + item, "https://t.me/" + item),
      Markup.button.callback("✖️", "favorite_remove:" + item)
    ]);
    rows.push([Markup.button.callback("⬅️ В меню", "menu_home")]);
    await safeEdit(ctx, "⭐ Твоё избранное:", Markup.inlineKeyboard(rows));
  }
});

bot.action("menu_help", async (ctx) => {
  await ctx.answerCbQuery();
  await safeEdit(
    ctx,
    "ℹ️ Как пользоваться\n\n1. Нажми «Генератор».\n2. Выбери тип: аккаунт, канал или бот.\n3. Выбери стиль: SHORT, AESTHETIC, RARE или ALL.\n4. Отправь ключевое слово.\n5. Нажимай ⭐ рядом с вариантом, чтобы сохранить его.\n\nВажно: бот генерирует идеи, но не может достоверно проверить занятость username для всех типов. Проверяй и регистрируй имя непосредственно в Telegram.",
    mainKeyboard()
  );
});

bot.on("text", async (ctx) => {
  const session = sessions.get(ctx.from.id);
  if (!session || session.mode !== "awaiting_keyword") {
    await ctx.reply("Выбери действие в меню:", mainKeyboard());
    return;
  }

  const seed = ctx.message.text.trim();
  if (seed.length < 2 || seed.length > 40) {
    await ctx.reply("Отправь слово длиной от 2 до 40 символов.");
    return;
  }

  const names = generate(seed, session.style || "all");
  if (!names.length) {
    await ctx.reply("Не получилось составить username из этого слова. Попробуй другое.");
    return;
  }

  session.mode = "done";
  sessions.set(ctx.from.id, session);
  const list = names.map((name, index) => (index + 1) + ". @" + name).join("\n");
  await ctx.reply(
    "✨ Варианты для " + CATEGORIES[session.category || "account"] +
    " · " + STYLES[session.style || "all"] + "\n\n" + list +
    "\n\n⚠️ Это идеи, а не подтверждение свободного username. Проверяй доступность в самом Telegram.",
    resultKeyboard(names)
  );
});

bot.catch((error, ctx) => {
  console.error("Bot error:", error);
  if (ctx) ctx.reply("Произошла ошибка. Попробуй ещё раз через меню.").catch(() => {});
});

loadFavorites()
  .then(() => bot.launch())
  .then(() => console.log("Username Hunter bot started"))
  .catch((error) => {
    console.error("Startup failed:", error);
    process.exit(1);
  });

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
