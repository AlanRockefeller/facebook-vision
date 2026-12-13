const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("../extension/lib/vision-view.js");
const answer = require("./data/vision-answer.json");

test("view: answer, ranks, place notes, context and usage", () => {
  const v = V.view(answer);
  assert.deepEqual(v.answer, { rank: "genus", name: "Panaeolus", pct: 97 });
  assert.equal(v.verdict, null);
  assert.equal(v.species[0].name, "Panaeolus acuminatus");
  assert.match(v.species[0].note, /far from known records/);
  assert.ok(v.species.length <= 5 && v.genus.length <= 3);
  assert.match(v.context, /place 29.6, -82.3 \(entered\)/);
  assert.match(v.context, /date 2026-12-08/);
  assert.match(v.usage, /used this month/);
  assert.ok(v.hints[0].startsWith("One photo isn't enough"));
  assert.ok(v.specimens.every((s) => s.recordUrl));
});

test("view: not-a-fungus verdict and no answer", () => {
  const v = V.view({ gate: { verdict: "not_fungus", message: null }, answer: null, ranks: {} });
  assert.equal(v.verdict.level, "bad");
  assert.equal(v.answer, null);
  assert.match(V.summaryText(v), /no confident answer/);
});

test("errors map to plain messages", () => {
  assert.match(V.errorMessage(401, { code: "invalid_token" }), /rejected the key/);
  assert.match(V.errorMessage(403, { code: "key_inactive" }), /pending approval/);
  assert.match(V.errorMessage(429, { code: "quota_exceeded" }), /allowance is used up/);
  assert.match(V.errorMessage(503, { code: "busy", retry_after_seconds: 7 }), /about 7 seconds/);
  assert.match(V.errorMessage(500, null), /HTTP 500/);
});

test("summary text for copying", () => {
  const s = V.summaryText(V.view(answer));
  assert.match(s, /^MycoMap Vision: Panaeolus \(genus, 97%\)/);
});
