// Loads the real Facebook content scripts into jsdom with a fake `browser` and
// works the card on the synthetic feed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { captureCards, cardRoot } = require("./card-root");
const { JSDOM } = require("jsdom");

const EXT = path.join(__dirname, "../extension");
const SCRIPTS = ["content/fb-dom.js", "lib/vision-view.js", "content/ui.js", "content/core.js", "content/main.js"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("Vision keeps date and photo edits across post re-reads and batches removals", async () => {
  const html = fs.readFileSync(path.join(__dirname, "data/synthetic-feed.html"), "utf8");
  const dom = new JSDOM(html, { url: "https://www.facebook.com/groups/pnwmushrooms/", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const sent = [];
  w.browser = {
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        return m.type === "vision" ? { ok: false, error: "fake vision" } : undefined;
      },
      connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
    },
  };
  w.console.info = () => {};
  try {
    captureCards(w);
    for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
    await sleep(2600); // main.js starts 2 s after load
    const bar = w.document.querySelector('[aria-posinset="1"] fbv-bar');
    assert.ok(bar, "button on the photo post");
    bar.shadowRoot.querySelector("button").click(); // Vision
    await sleep(50);
    const visions = () => sent.filter((m) => m.type === "vision");
    assert.ok(visions()[0].date, "the post's date is sent at first");

    const card = w.document.querySelector("fbv-card");
    assert.equal(card.shadowRoot, null, "page scripts cannot access selection controls");
    assert.equal(cardRoot(card).querySelector("button.tag").style.display, "none", "the T is iNaturalist's only");
    const input = cardRoot(card).querySelector('input[type="date"]');
    input.value = "";
    input.dispatchEvent(new w.Event("change"));
    await sleep(50);
    assert.equal(visions().length, 2, "clearing the date re-runs Vision");
    assert.equal(visions()[1].date, null, "and the post's date doesn't come back");
    assert.equal(cardRoot(card).querySelector('input[type="date"]').value, "");

    const thumb = () => cardRoot(card).querySelector(".thumbs button");
    const menu = new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    thumb().dispatchEvent(menu);
    assert.ok(menu.defaultPrevented);
    await sleep(500);
    thumb().click();
    assert.equal(thumb(), null, "the last photo cannot be removed");
    await sleep(650);
    assert.equal(visions().length, 2, "second removal resets the delay");
    const unit = w.document.querySelector('[aria-posinset="1"]');
    unit.querySelector('a[href*="/posts/"]').href = "/groups/pnwmushrooms/posts/123456789/";
    unit.querySelector('[data-ad-rendering-role="story_message"]').textContent = "Another post";
    await sleep(450);
    assert.match(cardRoot(card).textContent, /Found under Doug fir/, "ignore context from a recycled feed element");
    assert.equal(visions().length, 3);
    assert.deepEqual([...visions()[2].photos], [visions()[0].photos[2]]);
    assert.equal(visions()[2].date, null);
  } finally {
    w.close();
  }
});
