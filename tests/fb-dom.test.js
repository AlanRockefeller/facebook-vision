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

const feed = () => load(path.join(__dirname, "data/synthetic-feed.html"), "https://www.facebook.com/groups/pnwmushrooms/");

test("finds only posts with photos, not covers, avatars or comments", () => {
  const { doc, loc } = feed();
  const units = Dom.findPhotoPosts(doc, loc);
  assert.deepEqual(units.map((u) => u.getAttribute("aria-posinset")), ["1", "3"]);
});

test("post 1: id, group, text, comments, photos and hidden count", () => {
  const { doc, loc } = feed();
  const unit = doc.querySelector('[aria-posinset="1"]');
  const info = Dom.postInfo(unit, loc, doc);
  assert.equal(info.postId, "987654321");
  assert.equal(info.groupId, "pnwmushrooms");
  assert.match(info.text, /Eugene, Oregon/);
  assert.doesNotMatch(info.text, /See more/);
  assert.equal(info.photos.length, 3);
  assert.ok(info.photos.every((p) => !/comment_photo/.test(p)));
  assert.equal(info.hiddenCount, 2);
  assert.equal(info.comments.length, 2);
  assert.match(info.comments[0], /^Sam Sample: Looks like a Russula/);
});

test("group name falls back to the page title on a group page", () => {
  const { doc, loc } = feed();
  const info = Dom.postInfo(doc.querySelector('[aria-posinset="1"]'), loc, doc);
  assert.equal(info.groupName, "PNW Mushroom ID");
});

test("post 3: group from the header link, permalink id", () => {
  const { doc, loc } = feed();
  const info = Dom.postInfo(doc.querySelector('[aria-posinset="3"]'), loc, doc);
  assert.equal(info.groupId, "123456789");
  assert.equal(info.groupName, "Mushroom Identification Forum");
  assert.equal(info.postId, "555");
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
  const ids = Dom.findPhotoPosts(doc, loc).map((u) => Dom.postInfo(u, loc, doc).postId);
  assert.deepEqual(ids, ["987654321", "555"]);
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
  const info = Dom.postInfo(units[0], dom.window.location, dom.window.document);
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
      const info = Dom.postInfo(u, loc, doc);
      console.log(" ", info.postId, info.photos.length, "+" + info.hiddenCount, JSON.stringify(info.text.slice(0, 60)));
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
  const info = Dom.postInfo(unit, loc, doc);
  assert.deepEqual(info.comments, ["Sam Sample: Russula", "Pat Example: Smells fishy"]);
});

test("the post's own permalink wins over a post linked in its text", () => {
  const { unit, loc, doc } = post(`
    <a href="https://www.facebook.com/permalink.php?story_fbid=123&id=9" aria-label="2d">2d</a>
    <div data-ad-rendering-role="story_message"><div dir="auto">Same as
      <a href="https://www.facebook.com/groups/pnwmushrooms/posts/999/">this one</a></div></div>${PHOTO}`);
  assert.equal(Dom.postInfo(unit, loc, doc).postId, "123");
  // With no link of its own, a linked post is still better than nothing.
  const bare = post(`<div data-ad-rendering-role="story_message"><div dir="auto">
    <a href="https://www.facebook.com/groups/pnwmushrooms/posts/999/">see</a></div></div>
    <img src="https://scontent.xx.fbcdn.net/v/p_n.jpg" width="400" height="300">`);
  assert.equal(Dom.postInfo(bare.unit, bare.loc, bare.doc).postId, "999");
});

test("links out: previews and comments too, through Facebook's redirect, and not Facebook's own", () => {
  const inat = "https://www.inaturalist.org/observations/123";
  const { document: doc, location: loc } = new JSDOM(`<div role="article" id="u">
    <div data-ad-comet-preview="message"><a href="https://l.facebook.com/l.php?u=${encodeURIComponent(inat + "?fbclid=x")}&h=AT0">My observation</a></div>
    <a href="/groups/1/posts/2/">2h</a><a href="https://www.facebook.com/someone">Someone</a><a href="#">x</a><a href="https://l.facebook.com/l.php">broken</a>
    <div role="article" aria-label="Comment by Sam"><a href="https://mushroomobserver.org/55">this one</a></div></div>`, { url: "https://www.facebook.com/groups/1/" }).window;
  const info = Dom.postInfo(doc.getElementById("u"), loc, doc);
  assert.deepEqual(info.routeText.filter((t) => /^http/.test(t)), [inat, "https://mushroomobserver.org/55"]);
  const { notLocal } = require("../extension/lib/vision-view.js");
  assert.match(notLocal(info), /links to an observation/);
});

test("every visible comment counts for where Vision runs, though Codex gets ten", () => {
  const said = (t) => `<div role="article" aria-label="Comment by Sam"><div dir="auto">${t}</div></div>`;
  const { document: doc, location: loc } = new JSDOM(`<div role="article" id="u">${said("Nice").repeat(10)}${said("Will be sequenced")}</div>`, { url: "https://www.facebook.com/groups/1/" }).window;
  const info = Dom.postInfo(doc.getElementById("u"), loc, doc);
  assert.equal(info.comments.length, 10);
  assert.match(require("../extension/lib/vision-view.js").notLocal(info), /may be sequenced/);
});
