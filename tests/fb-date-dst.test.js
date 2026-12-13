// "Yesterday" and "2d" across a daylight-saving change, in a zone that has one.
// Own file: TZ is set before any Date work in this process.
process.env.TZ = "America/Los_Angeles";
const test = require("node:test");
const assert = require("node:assert/strict");
const Dom = require("../extension/content/fb-dom.js");

test("dates count calendar days, not 24-hour steps, across a DST change", () => {
  const now = new Date(2026, 2, 9, 0, 30); // 00:30 on 9 March 2026, the day after clocks went forward
  assert.equal(now.getTimezoneOffset(), 420, "test needs a zone with DST");
  assert.equal(Dom.parseFbDate("Yesterday at 5:01 PM", now), "2026-03-08");
  assert.equal(Dom.parseFbDate("1d", now), "2026-03-08");
  assert.equal(Dom.parseFbDate("Sunday at 9:00 AM", now), "2026-03-08");
  assert.equal(Dom.parseFbDate("1w", now), "2026-03-02");
  assert.equal(Dom.parseFbDate("3h", now), "2026-03-08");
});
