const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const Dom = require("../extension/content/fb-dom.js");

function load(file, url) {
  const html = fs.readFileSync(file, "utf8");
  const dom = new JSDOM(html, { url });
  return { doc: dom.window.document, loc: dom.window.location };
}

const NOW = new Date(2026, 11, 10, 12, 0, 0); // 2026-12-10 local
const feed = () => load(path.join(__dirname, "data/synthetic-feed.html"), "https://www.facebook.com/groups/pnwmushrooms/");

test("finds only posts with photos, not covers, avatars or comments", () => {
  const { doc, loc } = feed();
  const units = Dom.findPhotoPosts(doc, loc);
  assert.deepEqual(units.map((u) => u.getAttribute("aria-posinset")), ["1", "3"]);
});

test("post 1: id, group, text, comments, photos and hidden count", () => {
  const { doc, loc } = feed();
  const unit = doc.querySelector('[aria-posinset="1"]');
  const info = Dom.postInfo(unit, loc, doc, NOW);
  assert.equal(info.postId, "987654321");
  assert.equal(info.groupId, "pnwmushrooms");
  assert.match(info.text, /Eugene, Oregon/);
  assert.doesNotMatch(info.text, /See more/);
  assert.equal(info.photos.length, 3);
  assert.ok(info.photos.every((p) => !/comment_photo/.test(p)));
  assert.equal(info.hiddenCount, 2);
  assert.equal(info.comments.length, 2);
  assert.match(info.comments[0], /^Sam Sample: Looks like a Russula/);
  assert.equal(info.date, "2026-12-08");
});

test("group name falls back to the page title on a group page", () => {
  const { doc, loc } = feed();
  const info = Dom.postInfo(doc.querySelector('[aria-posinset="1"]'), loc, doc, NOW);
  assert.equal(info.groupName, "PNW Mushroom ID");
});

test("post 3: group from the header link, permalink id, written date", () => {
  const { doc, loc } = feed();
  const info = Dom.postInfo(doc.querySelector('[aria-posinset="3"]'), loc, doc, NOW);
  assert.equal(info.groupId, "123456789");
  assert.equal(info.groupName, "Mushroom Identification Forum");
  assert.equal(info.postId, "555");
  assert.equal(info.date, "2026-12-03");
  assert.equal(info.text, "");
});

test("See more is clicked inside the post's own message", () => {
  const { doc } = feed();
  const unit = doc.querySelector('[aria-posinset="1"]');
  let clicked = false;
  unit.querySelector('[role="button"]').addEventListener("click", () => (clicked = true));
  assert.equal(Dom.expandSeeMore(unit), true);
  assert.equal(clicked, true);
});

test("the button goes above the photos, below the text", () => {
  const { doc, loc } = feed();
  const unit = doc.querySelector('[aria-posinset="1"]');
  const anchor = Dom.barAnchor(unit, Dom.postPhotos(unit, loc));
  assert.ok(anchor.classList.contains("grid"));
});

test("feed posts under a permalink-looking page URL keep their own ids", () => {
  const html = fs.readFileSync(path.join(__dirname, "data/synthetic-feed.html"), "utf8");
  const dom = new JSDOM(html, { url: "https://www.facebook.com/groups/pnwmushrooms/?multi_permalinks=999" });
  const { document: doc, location: loc } = dom.window;
  const ids = Dom.findPhotoPosts(doc, loc).map((u) => Dom.postInfo(u, loc, doc, NOW).postId);
  assert.deepEqual(ids, ["987654321", "555"]);
});

test("parseFbDate handles Facebook's formats and never guesses", () => {
  const p = (t) => Dom.parseFbDate(t, NOW);
  assert.equal(p("Just now"), "2026-12-10");
  assert.equal(p("3h"), "2026-12-10");
  assert.equal(p("2d"), "2026-12-08");
  assert.equal(p("1w"), "2026-12-03");
  assert.equal(p("Yesterday at 5:01 PM"), "2026-12-09");
  assert.equal(p("Monday at 9:00 AM"), "2026-12-07");
  assert.equal(p("December 3 at 5:00 PM"), "2026-12-03");
  assert.equal(p("3 December 2024"), "2024-12-03");
  assert.equal(p("December 25"), "2025-12-25");
  assert.equal(p("Pat Example"), null);
  assert.equal(p("s2ndopoet"), null);
  assert.equal(p(""), null);
});

test("a permalink page: the post is role=main, comments excluded", () => {
  const html = `<html><body><div role="main">
    <div><h2>Someone</h2></div>
    <img src="https://scontent.xx.fbcdn.net/v/a_n.jpg" width="700" height="500">
    <div role="article" aria-label="Comment by X"><img src="https://scontent.xx.fbcdn.net/v/c_n.jpg" width="300" height="300"></div>
  </div></body></html>`;
  const dom = new JSDOM(html, { url: "https://www.facebook.com/groups/1/posts/42/" });
  const units = Dom.findPhotoPosts(dom.window.document, dom.window.location);
  assert.equal(units.length, 1);
  const info = Dom.postInfo(units[0], dom.window.location, dom.window.document, NOW);
  assert.equal(info.postId, "42");
  assert.equal(info.photos.length, 1);
});

// Real pages you saved from Facebook (git-ignored): every post found must have photos
// and an id, and no photo may come from a comment.
const fixtures = path.join(__dirname, "fixtures");
for (const f of fs.existsSync(fixtures) ? fs.readdirSync(fixtures).filter((x) => x.endsWith(".html")) : []) {
  test(`fixture ${f}: posts look sane`, () => {
    const { doc, loc } = load(path.join(fixtures, f), "https://www.facebook.com/groups/fixture/");
    const units = Dom.findPhotoPosts(doc, loc);
    console.log(`${f}: ${units.length} photo posts`);
    for (const u of units) {
      const info = Dom.postInfo(u, loc, doc, NOW);
      console.log(" ", info.postId, info.photos.length, "+" + info.hiddenCount, info.date, JSON.stringify(info.text.slice(0, 60)));
      assert.ok(info.postId);
      assert.ok(info.photos.length > 0);
    }
  });
}

// Small hand-made posts for cases the synthetic feed doesn't have.
function post(inner) {
  const dom = new JSDOM(`<!DOCTYPE html><body><div role="feed"><div aria-posinset="1">${inner}</div></div></body>`,
    { url: "https://www.facebook.com/groups/pnwmushrooms/" });
  const doc = dom.window.document;
  return { unit: doc.querySelector('[aria-posinset="1"]'), loc: dom.window.location, doc };
}
const PHOTO = '<a href="https://www.facebook.com/photo/?fbid=1"><img src="https://scontent.xx.fbcdn.net/v/p_n.jpg" width="400" height="300"></a>';

test("a reply nested in a comment isn't folded into the parent comment", () => {
  const { unit, loc, doc } = post(`
    <div data-ad-rendering-role="story_message"><div dir="auto">What is this?</div></div>${PHOTO}
    <div role="article" aria-label="Comment by Sam Sample 1 day ago"><div dir="auto">Russula</div>
      <div role="article" aria-label="Reply by Pat Example 1 day ago"><div dir="auto">Smells fishy</div></div>
    </div>`);
  const info = Dom.postInfo(unit, loc, doc, NOW);
  assert.deepEqual(info.comments, ["Sam Sample: Russula", "Pat Example: Smells fishy"]);
});

test("the post's own permalink wins over a post linked in its text", () => {
  const { unit, loc, doc } = post(`
    <a href="https://www.facebook.com/permalink.php?story_fbid=123&id=9" aria-label="2d">2d</a>
    <div data-ad-rendering-role="story_message"><div dir="auto">Same as
      <a href="https://www.facebook.com/groups/pnwmushrooms/posts/999/">this one</a></div></div>${PHOTO}`);
  assert.equal(Dom.postInfo(unit, loc, doc, NOW).postId, "123");
  // With no link of its own, a linked post is still better than nothing.
  const bare = post(`<div data-ad-rendering-role="story_message"><div dir="auto">
    <a href="https://www.facebook.com/groups/pnwmushrooms/posts/999/">see</a></div></div>
    <img src="https://scontent.xx.fbcdn.net/v/p_n.jpg" width="400" height="300">`);
  assert.equal(Dom.postInfo(bare.unit, bare.loc, bare.doc, NOW).postId, "999");
});

test("a timestamp inside a comment isn't taken as the post's date", () => {
  const { unit, loc, doc } = post(`
    <a href="https://www.facebook.com/groups/pnwmushrooms/posts/987/" aria-label="2d">2d</a>${PHOTO}
    <div role="article" aria-label="Comment by Sam Sample"><div dir="auto">Nice</div>
      <abbr data-utime="${Date.UTC(2025, 0, 1) / 1000}">Jan 1, 2025</abbr></div>`);
  assert.equal(Dom.postInfo(unit, loc, doc, NOW).date, "2026-12-08");
});
