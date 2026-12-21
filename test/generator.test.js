const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanSeed, generate, validUsername } = require("../generator");

test("transliterates Russian keywords", () => {
  assert.equal(cleanSeed("звезда"), "zvezda");
});

test("creates valid unique usernames for every style", () => {
  for (const style of ["short", "aesthetic", "rare", "all"]) {
    const names = generate("star", style, "account");
    assert.ok(names.length > 0);
    assert.equal(new Set(names).size, names.length);
    assert.ok(names.every(validUsername));
  }
});

test("bot usernames end in bot", () => {
  const names = generate("star", "all", "bot");
  assert.ok(names.length > 0);
  assert.ok(names.every((name) => name.endsWith("bot")));
  assert.ok(names.every(validUsername));
});

test("rejects usernames outside Telegram basic length and character rules", () => {
  assert.equal(validUsername("abc"), false);
  assert.equal(validUsername("a".repeat(33)), false);
  assert.equal(validUsername("bad__name"), false);
  assert.equal(validUsername("1start"), false);
});
