require("dotenv").config();

const { Telegraf, Markup } = require("telegraf");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { generate } = require("./generator");

const BOT_TOKEN = process.env.BOT_TOKEN?.trim();
const API_ID = Number.parseInt(process.env.API_ID?.trim() || "", 10);
const API_HASH = process.env.API_HASH?.trim();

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
let resolverClient = null;
let resolverStatus = "Проверка ещё не запускалась.";
const usernameCheckCache = new Map();
let resolverCooldownUntil = 0;
let lastUsernameCheckAt = 0;

function telegramLimitedResult(errorText) {
  const match = String(errorText).match(/FLOOD_WAIT[_ ](\\d+)/i);
  const seconds = match ? Number(match[1]) : 60;
  resolverCooldownUntil = Math.max(resolverCooldownUntil, Date.now() + seconds * 1000);
  return {
    status: "limited",
    label: "Telegram временно ограничил проверки",
    detail: errorText,
    retryAfterSeconds: seconds
  };
}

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

async function initResolver() {
  if (!Number.isInteger(API_ID) || API_ID <= 0 || !API_HASH) {
    resolverStatus = "Не заданы или некорректны API_ID/API_HASH. В Render → Environment проверь, что API_ID — числовой ID приложения, а API_HASH — соответствующий hash с my.telegram.org/apps. Значения не отправляй в чат.";
    console.error("MTProto lookup disabled: set API_ID and API_HASH to enable it.");
    return;
  }

  try {
    const { TelegramClient } = await import("@mtcute/node");
    resolverClient = new TelegramClient({
      apiId: API_ID,
      apiHash: API_HASH,
      storage: path.join(DATA_DIR, "mtcute-session"),
      disableUpdates: true
    });
    await resolverClient.start({ botToken: BOT_TOKEN });
    resolverStatus = "Подключение к Telegram через MTProto активно.";
    console.log("MTProto username lookup is ready.");
  } catch (error) {
    resolverClient = null;
    const errorText = String(error?.errorMessage || error?.message || error || "");
    const floodWait = errorText.match(/FLOOD_WAIT[_ ](\\d+)/i);
    if (floodWait) {
      const seconds = Number(floodWait[1]);
      const minutes = Math.ceil(seconds / 60);
      resolverStatus = "Telegram временно ограничил подключение (FLOOD_WAIT). Нужно подождать примерно " + minutes + " мин. Не перезапускай сервис и не запускай повторные проверки до окончания ожидания.";
      console.warn("MTProto startup rate-limited by Telegram; retry after", seconds, "seconds.");
    } else {
      resolverStatus = "Ошибка подключения MTProto: " + errorText + ". Проверь API_ID/API_HASH и сетевое подключение Render к Telegram.";
      console.error("MTProto lookup could not start:", error);
    }
  }
}

function rpcErrorText(error) {
  return String(error?.errorMessage || error?.message || error || "").toUpperCase();
}

async function checkUsername(username) {
  if (!resolverClient) return { status: "unknown", label: "не удалось проверить", detail: resolverStatus };
  if (Date.now() < resolverCooldownUntil) {
    return {
      status: "limited",
      label: "Telegram временно ограничил проверки",
      retryAfterSeconds: Math.ceil((resolverCooldownUntil - Date.now()) / 1000)
    };
  }
  const normalized = String(username || "").replace(/^@/, "").toLowerCase();
  const cached = usernameCheckCache.get(normalized);
  if (cached && Date.now() - cached.checkedAt < 5 * 60 * 1000) return cached.result;

  try {
    // Keep requests spaced out to reduce the chance of Telegram rate limits.
    const spacing = 1500 - (Date.now() - lastUsernameCheckAt);
    if (spacing > 0) await new Promise((resolve) => setTimeout(resolve, spacing));
    lastUsernameCheckAt = Date.now();
    const result = await resolverClient.call({
      _: "contacts.resolveUsername",
      username
    });

    if (result?._ === "rpc_error") {
      const errorText = rpcErrorText(result);
      let checked;
      if (errorText.includes("USERNAME_NOT_OCCUPIED")) checked = { status: "unoccupied", label: "не занят · возможно свободен" };
      else if (errorText.includes("USERNAME_INVALID")) checked = { status: "invalid", label: "недопустимое имя" };
      else if (/FLOOD_WAIT|SLOWMODE_WAIT|TOO_MANY_REQUESTS/.test(errorText)) checked = telegramLimitedResult(errorText);
      else checked = { status: "unknown", label: "не удалось проверить", detail: errorText };
      usernameCheckCache.set(normalized, { result: checked, checkedAt: Date.now() });
      return checked;
    }

    const checked = { status: "occupied", label: "занят" };
    usernameCheckCache.set(normalized, { result: checked, checkedAt: Date.now() });
    return checked;
  } catch (error) {
    const errorText = rpcErrorText(error);
    let checked;
    if (errorText.includes("USERNAME_NOT_OCCUPIED")) checked = { status: "unoccupied", label: "не занят · возможно свободен" };
    else if (errorText.includes("USERNAME_INVALID")) checked = { status: "invalid", label: "недопустимое имя" };
    else if (/FLOOD_WAIT|SLOWMODE_WAIT|TOO_MANY_REQUESTS/.test(errorText)) checked = { status: "limited", label: "Telegram временно ограничил проверки", detail: errorText };
    else checked = { status: "unknown", label: "не удалось проверить", detail: errorText };
    if (checked.status !== "unknown") usernameCheckCache.set(normalized, { result: checked, checkedAt: Date.now() });
    if (checked.status === "unknown") console.warn("Username check failed:", username, error);
    return checked;
  }
}

function mainKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("🔎 Поиск username", "menu_search")]
  ]);
}

function searchCriteriaKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("🌸 Красивые", "search_beautiful")],
    [Markup.button.callback("💎 Дорогостоящие", "search_expensive")],
    [Markup.button.callback("🦄 Редкие", "search_rare")],
    [Markup.button.callback("🏠 Главное меню", "menu_home")]
  ]);
}

async function apiTonPost(method, body) {
  const response = await fetch("https://app.apiton.org/v2." + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error("apiTON HTTP " + response.status);
  return response.json();
}

async function fetchMarketUsernames(sort = "price_desc") {
  const payload = await apiTonPost("Catalog/List", {
    kind: "username",
    statuses: ["sale", "auction"],
    sort,
    limit: 30
  });
  const items = Array.isArray(payload.items) ? payload.items : [];
  return items.filter((item) =>
    item && typeof item.name === "string" &&
    Number.isFinite(Number(item.price)) && Number(item.price) > 0
  );
}

async function fetchRecentUsernameSales() {
  try {
    const payload = await apiTonPost("Catalog/Events", {
      kind: "username",
      types: ["sold"],
      limit: 100
    });
    return Array.isArray(payload.events) ? payload.events :
      Array.isArray(payload.items) ? payload.items : [];
  } catch (error) {
    console.warn("Could not load recent username sales:", error.message);
    return [];
  }
}

function marketPrice(value) {
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " TON";
}

function marketItemUrl(item) {
  return "https://fragment.com/username/" + encodeURIComponent(item.name);
}

function marketScore(item) {
  const name = String(item.name || "").toLowerCase();
  let score = 4;
  if (name.length <= 4) score += 3;
  else if (name.length <= 6) score += 2;
  else if (name.length <= 8) score += 1;
  if (/^[a-z]+$/.test(name)) score += 1;
  if (!/[0-9_]/.test(name)) score += 1;
  if (/(xo|ai|tv|io|fx|hq)$/.test(name)) score += 0.5;
  return Math.min(10, Math.round(score * 10) / 10);
}

function estimatedMarketRange(item, sales) {
  const length = item.name.length;
  const comparable = sales
    .filter((sale) => typeof sale.name === "string" &&
      sale.name.length === length &&
      Number.isFinite(Number(sale.price)) && Number(sale.price) > 0)
    .map((sale) => Number(sale.price))
    .sort((a, b) => a - b);

  if (comparable.length >= 5) {
    const lower = comparable[Math.floor((comparable.length - 1) * 0.25)];
    const upper = comparable[Math.ceil((comparable.length - 1) * 0.75)];
    return {
      low: Math.min(lower, upper),
      high: Math.max(lower, upper),
      basis: "25–75-й процентили недавних продаж username той же длины (" + comparable.length + " сделок)"
    };
  }

  // With too few completed-sale comparables, keep the estimate close to the live ask.
  const ask = Number(item.price);
  return {
    low: ask * 0.9,
    high: ask * 1.1,
    basis: "ориентир ±10% от текущей цены объявления; недостаточно сопоставимых продаж"
  };
}

function estimateAvailableValue(name, marketItems, sales) {
  const sold = sales
    .filter((sale) => typeof sale.name === "string" &&
      sale.name.length === name.length &&
      Number.isFinite(Number(sale.price)) && Number(sale.price) > 0)
    .map((sale) => Number(sale.price))
    .sort((a, b) => a - b);

  if (sold.length >= 5) {
    return {
      low: sold[Math.floor((sold.length - 1) * 0.25)],
      high: sold[Math.ceil((sold.length - 1) * 0.75)],
      basis: "диапазон недавних продаж username той же длины"
    };
  }

  const asks = marketItems
    .filter((item) => typeof item.name === "string" &&
      item.name.length === name.length &&
      Number.isFinite(Number(item.price)) && Number(item.price) > 0)
    .map((item) => Number(item.price))
    .sort((a, b) => a - b);

  if (asks.length >= 5) {
    return {
      low: asks[Math.floor((asks.length - 1) * 0.25)],
      high: asks[Math.ceil((asks.length - 1) * 0.75)],
      basis: "цены активных объявлений username той же длины, не завершённые сделки"
    };
  }
  return null;
}

async function showAvailableMarket(ctx, mode) {
  const isExpensive = mode === "expensive";
  const style = mode === "beautiful" ? "aesthetic" : mode === "rare" ? "rare" : "all";
  const heading = mode === "beautiful"
    ? "🌸 Красивые возможные свободные username"
    : isExpensive
      ? "💎 Возможные свободные username с ценовым потенциалом"
      : "🦄 Редкие возможные свободные username";

  if (ctx.update?.callback_query) {
    await ctx.answerCbQuery("Ищу и проверяю username...");
  }

  if (!resolverClient) {
    await ctx.reply("Проверка Telegram сейчас недоступна.\n\nПричина: " + resolverStatus + "\n\nИсправь настройки по команде /status. Не отправляй токены и API_HASH в чат.", mainKeyboard());
    return;
  }

  const roots = [
    "nova", "luna", "vibe", "nexo", "zyra", "aero", "mira", "zeno",
    "lyra", "orbi", "kairo", "velox", "pixel", "cosmo", "raven", "astro",
    "echo", "blaze", "nox", "sora", "aura", "onyx", "zen", "lux",
    "gold", "prime", "royal", "mint", "moon", "star", "fox", "wolf",
    "ace", "club", "rich", "vip", "boss", "king", "queen", "max",
    "cloud", "flora", "bella", "dream", "glow", "silk", "pearl", "mist",
    "void", "vanta", "orbit", "nexus", "myth", "lilac", "ivory", "velvet"
  ];
  const candidates = [...new Set(roots.flatMap((root) => generate(root, style, "account")))]
    .sort((a, b) => {
      if (mode === "beautiful") {
        const beauty = (name) => (/^[a-z]+$/.test(name) ? 2 : 0) + (name.length <= 9 ? 2 : 0) + (!/[0-9_]/.test(name) ? 2 : 0);
        return beauty(b) - beauty(a);
      }
      if (mode === "rare") {
        const rarity = (name) => (name.length <= 8 ? 2 : 0) + (/(x|z|v|q)/.test(name) ? 2 : 0) + (!/[0-9_]/.test(name) ? 1 : 0);
        return rarity(b) - rarity(a);
      }
      return marketScore({ name: b }) - marketScore({ name: a });
    })
    .slice(0, 240);

  const available = [];
  let limited = false;
  for (const name of candidates) {
    const result = await checkUsername(name);
    if (result.status === "unoccupied") available.push(name);
    if (result.status === "limited") {
      limited = true;
      break;
    }
    if (available.length >= 10) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  if (available.length < 5) {
    await ctx.reply(
      limited
        ? "⏳ Telegram временно ограничил проверки. Нашлось " + available.length + " возможных свободных имён. Подожди примерно " + Math.ceil((resolverCooldownUntil - Date.now()) / 60000) + " мин. и попробуй снова."
        : available.length
          ? "Нашлось только " + available.length + " возможных свободных username. Не буду добавлять занятые или непроверенные имена. Попробуй запустить поиск ещё раз."
          : "Пока не удалось найти свободные варианты. Попробуй ещё раз немного позже.",
      mainKeyboard()
    );
    return;
  }

  let marketItems = [];
  let sales = [];
  if (isExpensive) {
    try {
      [marketItems, sales] = await Promise.all([
        fetchMarketUsernames("price_desc"),
        fetchRecentUsernameSales()
      ]);
    } catch (error) {
      console.warn("Could not load market benchmarks:", error.message);
    }
  }

  const ranked = available.map((name) => ({
    name,
    score: marketScore({ name }),
    estimate: isExpensive ? estimateAvailableValue(name, marketItems, sales) : null
  }));

  if (isExpensive) {
    ranked.sort((a, b) => (b.estimate?.high ?? 0) - (a.estimate?.high ?? 0) || b.score - a.score);
  }

  const lines = ranked.map((item, index) => {
    const details = isExpensive
      ? item.estimate
        ? "\nОриентир: " + marketPrice(item.estimate.low) + " – " + marketPrice(item.estimate.high) +
          "\nОснова: " + item.estimate.basis
        : "\nОценка цены: недостаточно рыночных данных"
      : mode === "rare"
        ? "\nКритерий: необычное сочетание букв"
        : "\nКритерий: визуально приятное написание";
    return (index + 1) + ". @" + item.name + details;
  });

  await ctx.reply(
    heading + "\n\n" + lines.join("\n\n") +
    "\n\nНайдено не менее пяти имён, которые Telegram не определил как занятые на момент проверки. Это предварительная проверка, а не гарантия, что Telegram позволит закрепить username. Оценка цены — ориентир по похожим рыночным данным, а не гарантированная стоимость.",
    resultKeyboard(ranked.map((item) => item.name))
  );
}

async function showMarket(ctx, mode) {
  await ctx.answerCbQuery("Получаю актуальные данные о ценах...");
  try {
    const [items, sales] = await Promise.all([
      fetchMarketUsernames("price_desc"),
      fetchRecentUsernameSales()
    ]);
    const selected = mode === "expensive"
      ? items.sort((a, b) => Number(b.price) - Number(a.price)).slice(0, 12)
      : items.sort((a, b) => marketScore(b) - marketScore(a) || Number(b.price) - Number(a.price)).slice(0, 12);

    if (!selected.length) {
      await ctx.reply("На маркетплейсе сейчас не удалось получить активные предложения с подтверждённой ценой. Попробуй позже.", mainKeyboard());
      return;
    }

    const heading = mode === "expensive" ? "💎 Самые дорогие username на рынке" : "📈 Перспективные username с активными предложениями";
    const lines = selected.map((item, index) => {
      const status = item.status === "auction" ? "Аукцион" : "Продажа";
      const priceLabel = item.status === "auction"
        ? "Текущая ставка: " + marketPrice(item.price)
        : "Цена объявления: " + marketPrice(item.price);
      const range = estimatedMarketRange(item, sales);
      const score = mode === "promising" ? "\nОценка привлекательности: " + marketScore(item) + "/10" : "";
      const rangeLabel = "\nОриентир по рынку: " + marketPrice(range.low) + " – " + marketPrice(range.high) +
        "\nОснова оценки: " + range.basis;
      return (index + 1) + ". @" + item.name + "\n" + priceLabel + rangeLabel + "\nСтатус: " + status + score + "\n" + marketItemUrl(item);
    });

    await ctx.reply(
      heading + "\n\n" + lines.join("\n\n") +
      "\n\nИсточник: apiTON и Fragment. Цена объявления — текущая цена предложения, не гарантированная цена сделки. Диапазон — оценка по недавним сопоставимым продажам, а при нехватке данных — ориентир от цены объявления. Перед покупкой проверь актуальную сумму на Fragment.",
      mainKeyboard()
    );
  } catch (error) {
    console.error("Username market lookup failed:", error.message);
    await ctx.reply("Не получилось получить рыночные цены прямо сейчас. Я не буду показывать выдуманные суммы. Попробуй ещё раз позже.", mainKeyboard());
  }
}

function categoryKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("👤 Для личного аккаунта", "cat_account")],
    [Markup.button.callback("📢 Для канала", "cat_channel")],
    [Markup.button.callback("🤖 Для бота", "cat_bot")],
    [Markup.button.callback("🏠 Главное меню", "menu_home")]
  ]);
}

function styleKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("⚡ Короткие", "style_short")],
    [Markup.button.callback("🌙 Красивые", "style_aesthetic")],
    [Markup.button.callback("💎 Необычные", "style_rare")],
    [Markup.button.callback("🌟 Все варианты", "style_all")],
    [Markup.button.callback("⬅️ К выбору типа", "menu_categories")],
    [Markup.button.callback("🏠 Главное меню", "menu_home")]
  ]);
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
    if (!String(error.description || error.message).toLowerCase().includes("message is not modified")) {
      await ctx.reply(text, extra);
    }
  }
}

bot.start(async (ctx) => {
  sessions.set(ctx.from.id, {});
  await ctx.reply(
    "👋 Привет! Это Username Hunter.\n\nЗдесь можно найти свободный username, придумать новый или посмотреть варианты с потенциалом.\n\n👇 Просто выбери, что хочешь сделать. Занятые и непроверенные имена мы не показываем.",
    mainKeyboard()
  );
});

bot.command("menu", (ctx) => ctx.reply("Главное меню:", mainKeyboard()));

bot.command("status", (ctx) => ctx.reply(
  "🛠 СТАТУС ПРОВЕРКИ USERNAME\n\n" + resolverStatus +
  (resolverClient ? "\n\nМожно запускать поиск." : "\n\nПоиск свободных имён не заработает, пока MTProto не подключится.") +
  "\n\nЕсли проверка недоступна, отправь сюда текст этого статуса (без секретов). Проверь API_ID и API_HASH в Render → Environment. Не отправляй сами значения в чат.",
  mainKeyboard()
));

bot.action("menu_home", async (ctx) => {
  await ctx.answerCbQuery();
  sessions.set(ctx.from.id, {});
  await safeEdit(ctx, "🏠 Главное меню\n\nВыбери действие:", mainKeyboard());
});

bot.action("market_expensive", (ctx) => showAvailableMarket(ctx, "expensive"));
bot.action("market_promising", (ctx) => showAvailableMarket(ctx, "rare"));

bot.action("menu_search", async (ctx) => {
  await ctx.answerCbQuery();
  sessions.set(ctx.from.id, { mode: "choose_criteria" });
  await safeEdit(ctx, "🔎 ПОИСК USERNAME\n\nВыбери, какие имена искать. Поиск начнётся сразу после нажатия:", searchCriteriaKeyboard());
});

bot.action("search_beautiful", (ctx) => showAvailableMarket(ctx, "beautiful"));
bot.action("search_expensive", (ctx) => showAvailableMarket(ctx, "expensive"));
bot.action("search_rare", (ctx) => showAvailableMarket(ctx, "rare"));

async function showInstantGenerated(ctx) {
  const roots = [
    "nova", "luna", "vibe", "nexo", "zyra", "aero", "mira", "zeno",
    "lyra", "orbi", "kairo", "velox", "pixel", "cosmo", "raven", "astro",
    "echo", "blaze", "nox", "sora", "aura", "onyx", "zen", "lux",
    "gold", "prime", "royal", "mint", "moon", "star", "fox", "wolf"
  ];
  const candidates = [...new Set(roots.flatMap((root) => generate(root, "all", "account")))].slice(0, 40);
  if (!resolverClient) {
    await ctx.reply("Проверка Telegram сейчас недоступна.\n\nПричина: " + resolverStatus + "\n\nИсправь настройки по команде /status. Не отправляй токены и API_HASH в чат.", mainKeyboard());
    return;
  }
  const available = [];
  let limited = false;
  for (const name of candidates) {
    const result = await checkUsername(name);
    if (result.status === "unoccupied") available.push(name);
    if (result.status === "limited") { limited = true; break; }
    if (available.length >= 15) break;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  if (!available.length) {
    await ctx.reply(limited
      ? "Telegram временно ограничил проверки. Попробуй ещё раз чуть позже."
      : "Среди проверенных вариантов пока не нашлось свободных. Нажми «Придумать username» ещё раз.", mainKeyboard());
    return;
  }
  const message = "✨ СВОБОДНЫЕ ИДЕИ ДЛЯ USERNAME\n\n" +
    available.map((name, index) => (index + 1) + ". @" + name).join("\n") +
    "\n\nПоказаны только имена, которые Telegram не определил как занятые. Возможность закрепить имя нужно проверить в самом Telegram.";
  await ctx.reply(message, resultKeyboard(available));
}

bot.action("menu_generate", async (ctx) => {
  await ctx.answerCbQuery("Подбираю свободные username...");
  sessions.set(ctx.from.id, { mode: "done", flow: "generate", category: "account", style: "all" });
  await showInstantGenerated(ctx);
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
  await safeEdit(ctx, "Категория: " + CATEGORIES[session.category] + "\n\nВыбери стиль:", styleKeyboard());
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
    "ГОТОВО! Осталось выбрать идею.\n\nТип: " + CATEGORIES[session.category || "account"] +
    "\nСтиль: " + STYLES[session.style] +
    "\n\n✍️ Напиши одно слово или тему.\nНапример: star, music, fox или звезда.\n\nНе знаешь, что написать? Нажми кнопку — бот сам подберёт варианты.",
    Markup.inlineKeyboard([
      [Markup.button.callback("🎲 Подобрать без слова", "random_names")]
    ])
  );
});

bot.action("random_names", async (ctx) => {
  await ctx.answerCbQuery("Подбираю случайные варианты...");
  const session = sessions.get(ctx.from.id) || {};
  if (!session.category || !session.style || !session.flow) {
    await ctx.reply("Сначала выбери «Поиск» или «Генератор», категорию и стиль.", mainKeyboard());
    return;
  }

  const roots = [
    "nova", "luna", "vibe", "nexo", "zyra", "aero", "kairo", "mira",
    "zeno", "orbi", "lyra", "velox", "pixel", "cosmo", "raven", "astro",
    "echo", "blaze", "nox", "sora", "cloud", "myst", "aura", "fox"
  ];
  const shuffled = [...roots].sort(() => Math.random() - 0.5);
  const candidates = [...new Set(shuffled.flatMap((root) =>
    generate(root, session.style || "all", session.category || "account")
  ))].slice(0, 30);

  if (session.flow === "search") {
    const statusMessage = await ctx.reply("⏳ Проверяю случайные варианты через Telegram...");
    const checked = [];
    for (const name of candidates) {
      const result = await checkUsername(name);
      checked.push({ name, result });
      if (result.status === "limited") break;
      await new Promise((resolve) => setTimeout(resolve, 650));
    }
    const available = checked
      .filter(({ result }) => result.status === "unoccupied")
      .map(({ name }) => name);
    if (!available.length) {
      const wasLimited = checked.some(({ result }) => result.status === "limited");
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMessage.message_id,
        undefined,
        wasLimited
          ? "⏳ Telegram временно ограничил частые проверки. Подожди немного и попробуй снова."
          : resolverClient
            ? "🔍 Среди проверенных случайных вариантов свободных имён не нашлось. Нажми кнопку ещё раз или выбери другой стиль."
            : "🔍 Проверка Telegram недоступна: " + resolverStatus
      );
      return;
    }
    const message = "🎲 Случайные возможные свободные username для " + CATEGORIES[session.category] +
      " · " + STYLES[session.style] + "\n\n" +
      available.map((name, i) => (i + 1) + ". @" + name).join("\n") +
      "\n\nПоказаны только имена, которые Telegram не определил как занятые. Это не гарантия, что их разрешат закрепить.";
    await ctx.telegram.editMessageText(
      ctx.chat.id,
      statusMessage.message_id,
      undefined,
      message,
      resultKeyboard(available)
    );
    return;
  }

  const checked = [];
  for (const name of candidates) {
    const result = await checkUsername(name);
    checked.push({ name, result });
    if (result.status === "limited") break;
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  const available = checked
    .filter(({ result }) => result.status === "unoccupied")
    .map(({ name }) => name);
  if (!available.length) {
    const wasLimited = checked.some(({ result }) => result.status === "limited");
    await ctx.reply(
      wasLimited
        ? "⏳ Telegram временно ограничил частые проверки. Подожди немного и попробуй снова."
        : resolverClient
          ? "🎲 Среди проверенных случайных вариантов свободных имён не нашлось. Попробуй ещё раз."
          : "🎲 Проверка Telegram недоступна: " + resolverStatus
    );
    return;
  }
  await ctx.reply(
    "🎲 Случайные возможные свободные username для " + CATEGORIES[session.category] +
    " · " + STYLES[session.style] + "\n\n" +
    available.map((name, i) => (i + 1) + ". @" + name).join("\n") +
    "\n\nПоказаны только имена, которые Telegram не определил как занятые. Это не гарантия, что их разрешат закрепить.",
    resultKeyboard(available)
  );
});

bot.action(/^favorite_add:([a-z0-9_]{5,32})$/, async (ctx) => {
  const name = ctx.match[1];
  const list = userFavorites(String(ctx.from.id));
  const exists = list.includes(name);
  if (!exists) {
    list.push(name);
    await saveFavorites();
  }
  await ctx.answerCbQuery(exists ? "Уже в избранном ⭐" : "Сохранено в избранное ⭐");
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
  await safeEdit(ctx, "⭐ Твоё избранное:\n\nНажми на username, чтобы открыть его в Telegram.", Markup.inlineKeyboard(rows));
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
    "❔ КАК ПОЛЬЗОВАТЬСЯ БОТОМ\n\n🔎 Найти свободный — проверит варианты по твоему слову.\n✨ Придумать username — создаст идеи по выбранному стилю.\n💎 Дорогие — подберёт свободные имена с высоким ценовым ориентиром.\n📈 Перспективные — покажет свободные имена с хорошими характеристиками.\n\nКАК НАЧАТЬ:\n1. Выбери действие в главном меню.\n2. Укажи: аккаунт, канал или бот.\n3. Выбери стиль.\n4. Напиши слово или нажми «Подобрать без слова».\n5. Сохрани понравившееся имя кнопкой ⭐.\n\nМы скрываем занятые и непроверенные имена. Проверка предварительная: Telegram может ограничивать отдельные имена. Цена — оценка, а не обещание продажи.",
    mainKeyboard()
  );
});

bot.on("text", async (ctx) => {
  const text = ctx.message.text.trim();
  const normalizedText = text.toLowerCase().replace(/ё/g, "е").replace(/[.!?]/g, "").replace(/\\s+/g, " ");
  if (/^(дорогие свободные|дорогие|свободные дорогие|💎 дорогие)$/.test(normalizedText)) {
    await showAvailableMarket(ctx, "expensive");
    return;
  }
  if (/^(перспективные свободные|перспективные|свободные перспективные|📈 перспективные)$/.test(normalizedText)) {
    await showAvailableMarket(ctx, "promising");
    return;
  }

  const session = sessions.get(ctx.from.id);
  if (!session || session.mode !== "awaiting_keyword") {
    await ctx.reply("Выбери действие в меню или напиши «дорогие свободные» / «перспективные свободные».", mainKeyboard());
    return;
  }

  const seed = text;
  if (seed.length < 2 || seed.length > 40) {
    await ctx.reply("Отправь слово длиной от 2 до 40 символов.");
    return;
  }

  const category = session.category || "account";
  const names = generate(seed, session.style || "all", category);
  if (!names.length) {
    await ctx.reply("Не получилось составить username из этого слова. Попробуй другое.");
    return;
  }

  session.mode = "done";
  sessions.set(ctx.from.id, session);

  let lines;
  let summary;

  if (session.flow === "search") {
    const statusMessage = await ctx.reply("⏳ Проверяю варианты через Telegram...");
    const checked = [];
    for (const name of names) {
      const result = await checkUsername(name);
      checked.push({ name, result });
      if (result.status === "limited") break;
      await new Promise((resolve) => setTimeout(resolve, 650));
    }

    // Show only usernames Telegram reports as not occupied.
    const available = checked
      .filter(({ result }) => result.status === "unoccupied")
      .map(({ name }) => name);

    if (!available.length) {
      const wasLimited = checked.some(({ result }) => result.status === "limited");
      const message = wasLimited
        ? "⏳ Telegram временно ограничил частые проверки. Подожди немного и запусти поиск снова."
        : resolverClient
          ? "🔍 Среди проверенных вариантов свободных имён не нашлось. Попробуй другое слово или стиль."
          : "🔍 Не удалось проверить username: " + resolverStatus;
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMessage.message_id,
        undefined,
        message
      );
      return;
    }

    lines = available.map((name, index) => (index + 1) + ". @" + name);
    summary = "\n\nПоказаны только имена, которые Telegram не определил как занятые. Это не гарантия, что их разрешат закрепить: возможны резервы и collectible usernames.";
    const message = "🔍 Возможные свободные username для " + CATEGORIES[category] + " · " + STYLES[session.style || "all"] +
      "\n\n" + lines.join("\n") + summary;
    try {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMessage.message_id,
        undefined,
        message,
        resultKeyboard(available)
      );
    } catch (error) {
      console.error("Could not update results message:", error.message);
      await ctx.reply(message, resultKeyboard(available));
    }
    return;
  }

  const generatedChecks = [];
  for (const name of names) {
    const result = await checkUsername(name);
    generatedChecks.push({ name, result });
    if (result.status === "limited") break;
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  const availableGenerated = generatedChecks
    .filter(({ result }) => result.status === "unoccupied")
    .map(({ name }) => name);

  if (!availableGenerated.length) {
    await ctx.reply(
      generatedChecks.some(({ result }) => result.status === "limited")
        ? "⏳ Telegram временно ограничил частые проверки. Подожди немного и попробуй снова."
        : resolverClient
          ? "✨ Среди проверенных вариантов свободных username не нашлось. Попробуй другое слово или стиль."
          : "✨ Проверка Telegram недоступна: " + resolverStatus
    );
    return;
  }

  lines = availableGenerated.map((name, index) => (index + 1) + ". @" + name);
  summary = "\n\nПоказаны только имена, которые Telegram не определил как занятые. Это не гарантия, что их разрешат закрепить.";
  await ctx.reply(
    "✨ Возможные свободные username для " + CATEGORIES[category] + " · " + STYLES[session.style || "all"] +
    "\n\n" + lines.join("\n") + summary,
    resultKeyboard(availableGenerated)
  );
});

bot.catch((error, ctx) => {
  console.error("Bot error:", error);
  if (ctx) ctx.reply("Произошла ошибка. Попробуй ещё раз через меню.").catch(() => {});
});

async function shutdown(signal) {
  try {
    bot.stop(signal);
  } catch {}
  if (resolverClient) {
    try {
      await resolverClient.destroy();
    } catch (error) {
      console.error("MTProto shutdown error:", error.message);
    }
  }
  process.exit(0);
}

async function main() {
  await loadFavorites();

  // Start the Telegram bot first. MTProto username lookup is optional and
  // must never prevent /start or menu buttons from responding.
  const publicUrl = process.env.RENDER_EXTERNAL_URL;
  if (publicUrl) {
    const domain = new URL(publicUrl).hostname;
    const port = Number(process.env.PORT) || 10000;
    const webhookSecret = randomBytes(32).toString("hex");
    await bot.launch({
      webhook: {
        domain,
        port,
        path: "/telegram",
        secretToken: webhookSecret,
        maxConnections: 10
      }
    });
    console.log("Username Hunter bot started in webhook mode:", domain);
  } else {
    await bot.launch();
    console.log("Username Hunter bot started in polling mode.");
  }

  // Connect the optional username checker in the background.
  void initResolver();
}

main().catch((error) => {
  console.error("Startup failed:", error);
  process.exit(1);
});

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
