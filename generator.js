const TRANSLITERATION = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo",
  ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u",
  ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya"
};

function cleanSeed(value) {
  const transliterated = Array.from(String(value || "").toLowerCase())
    .map((char) => TRANSLITERATION[char] ?? char)
    .join("");

  let cleaned = transliterated
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 20);

  if (cleaned && !/^[a-z]/.test(cleaned)) cleaned = "x" + cleaned;
  return cleaned.replace(/_+$/g, "");
}

function normalizeUsername(value) {
  return String(value).replace(/^@/, "").toLowerCase();
}

function validUsername(value) {
  return /^[a-z][a-z0-9_]{4,31}$/.test(value) && !value.includes("__");
}

function generate(seed, style = "all", category = "account") {
  const word = cleanSeed(seed);
  if (!word) return [];

  const pools = {
    short: [
      word, word + "hq", "its" + word, "the" + word, word + "io",
      word + "x", "hey" + word, word + "hub", word + "lab"
    ],
    aesthetic: [
      "soft" + word, word + "diary", word + "dream", "moon" + word,
      word + "cloud", word + "aura", word + "glow", "only" + word,
      word + "verse", word + "world"
    ],
    rare: [
      "neo" + word, word + "nova", "void" + word, word + "zenith",
      "ultra" + word, word + "orbit", "meta" + word, word + "echo",
      "vanta" + word, word + "nexus"
    ]
  };

  const pool = style === "all"
    ? [...pools.short, ...pools.aesthetic, ...pools.rare]
    : (pools[style] || pools.short);

  const candidates = pool.map((candidate) => {
    if (category === "bot" && !candidate.endsWith("bot")) return candidate + "bot";
    return candidate;
  });

  return [...new Set(candidates.map(normalizeUsername).filter(validUsername))].slice(0, 12);
}

module.exports = { cleanSeed, generate, validUsername };
