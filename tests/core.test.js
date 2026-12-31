// The shared per-post actions in content/core.js, with a fake `browser` whose
// Vision answers we release by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { captureCards, cardRoot } = require("./card-root");
const { JSDOM } = require("jsdom");

const EXT = path.join(__dirname, "../extension");
const SCRIPTS = ["lib/vision-view.js", "content/ui.js", "content/core.js"].map((f) => fs.readFileSync(path.join(EXT, f), "utf8"));
const ANSWER = JSON.parse(fs.readFileSync(path.join(__dirname, "data/vision-answer.json"), "utf8"));
const tick = () => new Promise((r) => setTimeout(r, 0));

// Closed at the end: a request left unanswered has a 3-minute timer that would keep the process going.
const windows = [];
test.after(() => { for (const w of windows) w.close(); });

function setup(site, stored) {
  const w = new JSDOM("<!DOCTYPE html><body></body>", { url: "https://www.facebook.com/", runScripts: "outside-only" }).window;
  windows.push(w);
  const vision = []; // { msg, resolve } per Vision request
  w.browser = {
    storage: {
      local: { get: async () => structuredClone(stored || {}), set: async () => {} },
      onChanged: { addListener: (f) => storageListeners.push(f) },
    },
    runtime: {
      sendMessage: (m) => (m.type === "vision" ? new Promise((resolve) => vision.push({ msg: m, resolve })) : Promise.resolve()),
      connect: () => {
        connects.push(1);
        return { onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} };
      },
    },
  };
  const connects = [];
  const storageListeners = [];
  captureCards(w);
  for (const src of SCRIPTS) w.eval(src);
  const core = w.FBVCore.makeCore(site || {});
  const post = (id, groupId) => core.newState({ postId: id, photos: ["https://scontent.fbcdn.net/a.jpg"], date: "2026-12-01", text: "", comments: [], groupId: groupId || "" }, null);
  const st = post("fb:1");
  const storageChanged = (changes) => storageListeners.forEach((f) => f(changes, "local"));
  return { w, core, st, vision, connects, post, storageChanged };
}

test("a place changed while Vision runs is sent in a second request, and only its answer is kept", async () => {
  const { core, st, vision } = setup();
  core.act.runVision(st);
  await tick();
  assert.equal(vision.length, 1);
  assert.equal(vision[0].msg.place, null);

  core.act.setPlace(st, { label: "Marin", lat: 38, lng: -122.6 });
  assert.equal(vision.length, 1, "no second request while the first is out");
  vision[0].resolve({ ok: true, data: { answer: "old" } });
  await tick();
  await tick();
  assert.equal(vision.length, 2, "re-run after the first answer");
  assert.equal(vision[1].msg.place.label, "Marin");
  assert.equal(vision[1].msg.postId, "fb:1", "same client_ref, so not charged twice");
  assert.equal(st.vision.status, "running", "the stale answer isn't shown as done");

  vision[1].resolve({ ok: true, data: { answer: "new" } });
  await tick();
  assert.equal(st.vision.status, "done");
  assert.equal(st.vision.data.answer, "new");
});

test("a place cleared while Vision runs is re-run without the place", async () => {
  const { core, st, vision } = setup();
  await core.act.setPlace(st, { label: "Santa Cruz", lat: 36.97, lng: -122.03 });
  core.act.runVision(st);
  await tick();
  assert.equal(vision[0].msg.place.label, "Santa Cruz");
  core.act.clearPlace(st);
  vision[0].resolve({ ok: true, data: { answer: "with place" } });
  await tick();
  await tick();
  assert.equal(vision.length, 2);
  assert.equal(vision[1].msg.place, null);
});

test("clicking Vision twice quickly sends one request", async () => {
  const { core, st, vision } = setup();
  core.act.runVision(st);
  core.act.runVision(st);
  await tick();
  assert.equal(vision.length, 1);
});

test("posts using their group's place follow when it changes or is removed", async () => {
  const { core, post } = setup();
  const a = post("fb:a", "g1");
  const b = post("fb:b", "g1");
  const own = post("fb:own", "g1");
  await core.act.setPlace(own, { label: "My spot", lat: 1, lng: 1 });
  await core.act.setPlace(a, { label: "Marin", lat: 38, lng: -122.6 }, { group: true });
  assert.equal(b.place.label, "Marin", "another post in the group takes it");
  assert.equal(own.place.label, "My spot", "a post's own place is kept");

  await core.act.setPlace(a, { label: "Sonoma", lat: 38.4, lng: -122.7 }, { group: true });
  assert.equal(b.place.label, "Sonoma", "and follows a change");
  assert.equal(own.place.label, "My spot");

  core.act.clearPlace(b);
  await core.act.setPlace(a, { label: "Napa", lat: 38.3, lng: -122.3 }, { group: true });
  assert.equal(b.place, null, "a place cleared on the post stays cleared");

  await core.act.forgetGroupPlace(a);
  const c = post("fb:c", "g1");
  assert.equal(c.place, null, "no group place left");
  assert.equal(own.place.label, "My spot");
});

test("Codex cancelled while the post is re-read never starts", async () => {
  const { w, core, st, connects } = setup({ reload: () => new Promise((r) => setTimeout(r, 30)) });
  try {
    core.act.runCodex(st);
    core.act.cancelCodex(st);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(connects.length, 0, "no connection to the helper");
    assert.equal(st.codex.status, "idle");
  } finally {
    w.close(); // clears the elapsed-time timer a wrongly started run would leave
  }
});

test("a group place change re-runs Vision on other posts that have an answer", async () => {
  const { core, post, vision } = setup();
  const a = post("fb:a", "g1");
  const b = post("fb:b", "g1");
  const own = post("fb:own", "g1");
  const idle = post("fb:idle", "g1");
  await core.act.setPlace(own, { label: "My spot", lat: 1, lng: 1 });
  for (const st of [b, own]) {
    core.act.runVision(st);
    await tick();
    vision[vision.length - 1].resolve({ ok: true, data: { answer: "first" } });
    await tick();
  }
  const before = vision.length;
  await core.act.setPlace(a, { label: "Japan", lat: 36, lng: 138 }, { group: true });
  await tick();
  const rerun = vision.slice(before);
  assert.deepEqual(rerun.map((v) => v.msg.postId), ["fb:b"], "only B: own place unchanged, idle has no answer");
  assert.equal(rerun[0].msg.place.label, "Japan");
  assert.equal(idle.place.label, "Japan");
  rerun[0].resolve({ ok: true, data: { answer: "japan" } });
  await tick();

  await core.act.forgetGroupPlace(a);
  await tick();
  const last = vision[vision.length - 1];
  assert.equal(last.msg.postId, "fb:b");
  assert.equal(last.msg.place, null, "re-run without the removed group place");
});

test("a group place changed outside the page (settings, another tab) reaches posts already shown", async () => {
  const marin = { label: "Marin", lat: 38, lng: -122.6, name: "Marin fungi" };
  const { core, post, vision, storageChanged } = setup({}, { groupPlaces: { g1: marin } });
  await tick();
  const b = post("fb:b", "g1");
  assert.equal(b.place.label, "Marin");
  core.act.runVision(b);
  await tick();
  vision[0].resolve({ ok: true, data: { answer: "marin" } });
  await tick();

  storageChanged({ groupPlaces: { oldValue: { g1: marin }, newValue: {} } }); // removed in settings
  await tick();
  assert.equal(b.place, null);
  assert.equal(vision.length, 2, "Vision asked again");
  assert.equal(vision[1].msg.place, null);
  vision[1].resolve({ ok: true, data: { answer: "none" } });
  await tick();

  const sonoma = { label: "Sonoma", lat: 38.4, lng: -122.7, name: "Marin fungi" };
  storageChanged({ groupPlaces: { oldValue: {}, newValue: { g1: sonoma } } }); // set in another tab
  await tick();
  assert.equal(b.place.label, "Sonoma");
  assert.equal(vision[2].msg.place.label, "Sonoma");
});

// A site whose re-read moves the post's place (an iNat observation edited while
// it's open). Codex's re-read (expand) is slower than Vision's.
function movingSite() {
  const now = { place: null, date: "2026-12-01" };
  const reload = (st, expand) => new Promise((r) => setTimeout(() => {
    st.place = now.place;
    st.date = now.date;
    r();
  }, expand ? 30 : 5));
  return { now, site: { reload } };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("Codex's re-read moving the place or date re-runs the Vision answer shown", async () => {
  const { now, site } = movingSite();
  const { w, core, st, vision } = setup(site);
  st.info.site = "inat"; // a Facebook post's date is always today
  try {
    core.act.clickTool(st, "vision"); // opens the card and runs Vision
    await wait(10);
    vision[0].resolve({ ok: true, data: ANSWER });
    await tick();
    assert.equal(st.vision.status, "done");
    const vsec = () => [...cardRoot(w.document.querySelector("fbv-card")).querySelectorAll(".sec")].find((s) => /MycoMap Vision/.test(s.textContent));
    assert.match(vsec().textContent, /Panaeolus/);
    assert.equal(vsec().querySelector(".prev"), null, "a finished answer isn't marked old");

    now.place = { label: "Santa Cruz", lat: 37, lng: -122 };
    now.date = "2026-11-30";
    core.act.runCodex(st);
    await wait(50);
    assert.equal(vision.length, 2, "Vision asked again");
    assert.deepEqual([vision[1].msg.place.lat, vision[1].msg.date], [37, "2026-11-30"]);
    assert.equal(st.vision.status, "running");
    // The card keeps the old answer until the new one comes, marked as the previous one.
    const note = vsec().querySelector(".prev");
    assert.ok(note, "the old answer is marked as the previous one");
    assert.match(note.textContent, /previous/);
    const answer = vsec().querySelector(".answer");
    assert.ok(note.compareDocumentPosition(answer) & w.Node.DOCUMENT_POSITION_FOLLOWING, "the note comes before the old answer it dims");

    vision[1].resolve({ ok: true, data: ANSWER });
    await tick();
    assert.equal(st.vision.status, "done");
    assert.equal(vsec().querySelector(".prev"), null, "the new answer isn't marked old");
  } finally {
    w.close(); // Codex's elapsed-time timer would keep the test running
  }
});

test("Vision's own re-read moving the place doesn't make Codex ask Vision twice", async () => {
  const { now, site } = movingSite();
  const { w, core, st, vision } = setup(site);
  try {
    core.act.runVision(st);
    await wait(10);
    vision[0].resolve({ ok: true, data: { answer: "for no place" } });
    await tick();

    now.place = { label: "Santa Cruz", lat: 37, lng: -122 };
    core.act.runCodex(st); // its re-read lands after Vision's
    core.act.runVision(st); // re-reads quickly and asks with the new place
    await wait(50);
    assert.equal(vision.length, 2);
    assert.equal(vision[1].msg.place.lat, 37);
    vision[1].resolve({ ok: true, data: { answer: "for Santa Cruz" } });
    await tick();
    await tick();
    assert.equal(vision.length, 2, "no third request");
    assert.equal(st.vision.status, "done");
  } finally {
    w.close();
  }
});

test("removing a thumbnail preserves photos beyond the first ten and restore resets the selection", () => {
  const { w, core, st } = setup();
  try {
    const photos = Array.from({ length: 12 }, (_, i) => `https://scontent.fbcdn.net/${i}.jpg`);
    st.info.photos = photos;
    core.showCard(st);
    const card = cardRoot(w.document.querySelector("fbv-card"));
    card.querySelector(".thumbs button").click();
    assert.deepEqual(st.info.photos, photos.slice(1));
    assert.equal(card.querySelector(".thumbs button:last-child img").src, photos[10]);
    [...card.querySelectorAll("button")].find((b) => b.textContent === "Restore all photos").click();
    assert.deepEqual(st.info.photos, photos);
  } finally {
    w.close();
  }
});

test("a late Vision response cannot overwrite the edited photo result", async () => {
  const { w, core, st, vision } = setup();
  try {
    st.info.photos = ["a", "b"];
    const first = core.act.runVision(st);
    await tick();
    core.act.editPhotos(st, 0);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.deepEqual(vision[1].msg.photos, ["b"]);
    vision[1].resolve({ ok: true, data: { answer: "new" } });
    await tick();
    vision[0].resolve({ ok: true, data: { answer: "old" } });
    await first;
    assert.equal(st.vision.data.answer, "new");
  } finally {
    w.close();
  }
});

test("Place accepts direct typing, survives a refresh and selects the current value for replacement", () => {
  const { w, core, st } = setup();
  try {
    core.showCard(st);
    const root = cardRoot(w.document.querySelector("fbv-card"));
    const field = () => root.querySelector('input[aria-label="Place"]');
    const press = (key) => field().dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true }));
    field().focus();
    field().value = "45, -122";
    core.refresh(st, "meta");
    assert.equal(root.activeElement, field());
    press("Enter");
    assert.equal(st.place.lat, 45);
    field().focus();
    assert.equal(field().value, "45, -122");
    assert.equal(field().selectionStart, 0);
    assert.equal(field().selectionEnd, field().value.length);
    field().value = "another place";
    press("Escape");
    assert.equal(field().value, "45, -122");
  } finally {
    w.close();
  }
});

test("the × in the Place box clears typed text, or the post's place", async () => {
  const { w, core, st } = setup();
  try {
    core.showCard(st);
    const root = cardRoot(w.document.querySelector("fbv-card"));
    const field = () => root.querySelector('input[aria-label="Place"]');
    const x = () => root.querySelector(".field .clear");
    field().value = "Santa";
    x().click();
    assert.equal(field().value, "");
    assert.equal(root.activeElement, field(), "ready to type another");

    await core.act.setPlace(st, { label: "Marin", lat: 38, lng: -122.6, source: "typed" });
    assert.equal(field().value, "Marin");
    field().value = ""; // text deleted by hand: the place still applies, so the × stays
    assert.notEqual(w.getComputedStyle(x()).display, "none");
    x().click();
    assert.equal(st.place, null);
    assert.equal(field().value, "");
    assert.equal(root.activeElement, field());
    assert.equal(w.getComputedStyle(x()).display, "none", "nothing left to clear");
    assert.ok(![...root.querySelectorAll("button")].some((b) => b.textContent === "Clear"));
    assert.equal(root.querySelector('input[type="date"]'), null, "no date field");
  } finally {
    w.close();
  }
});

test("a Facebook post goes with today's date, whatever its own; an observation with its own", async () => {
  const { w, core, st, vision } = setup();
  st.date = "2020-01-01"; // a tab left open since then
  core.act.runVision(st);
  await tick();
  assert.equal(vision[0].msg.date, w.FBVCore.today());
  const obs = core.newState({ postId: "inat:1", site: "inat", photos: ["a"], date: "2026-07-04", text: "", comments: [] }, null);
  core.act.runVision(obs);
  await tick();
  assert.equal(vision[1].msg.date, "2026-07-04");
});

const until = async (ok) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), "timed out");
};
const LIMITED = { ok: false, error: "too many photos in the last minute", retryIn: 0.05 };

test("Vision's per-minute limit: waits and sends again, others in line behind it, in order", async () => {
  const { core, st, vision, post } = setup();
  const b = post("fb:2"), c = post("fb:3");
  core.act.clickTool(st, "vision");
  await tick();
  vision[0].resolve(Object.assign({}, LIMITED, { retryIn: 1.5 })); // long enough that a slow machine still sees the wait
  await tick();
  await tick();
  assert.equal(st.vision.status, "running", "no error shown");
  assert.match(st.vision.waiting, /Trying again at/);
  core.act.runVision(b);
  core.act.runVision(c);
  core.act.setPlace(st, { label: "Marin", lat: 38, lng: -122.6 });
  await tick();
  assert.equal(vision.length, 1, "nothing is sent during the wait");
  assert.match(b.vision.waiting, /^In line/, "not called a limit");
  await until(() => vision.length === 2);
  assert.equal(vision[1].msg.postId, "fb:1");
  assert.equal(vision[1].msg.place.label, "Marin", "sent with the place as it is now");
  vision[1].resolve({ ok: true, data: ANSWER });
  await until(() => vision.length === 3);
  assert.equal(st.vision.status, "done");
  assert.equal(vision[2].msg.postId, "fb:2");
  vision[2].resolve({ ok: false, error: "broken" });
  await until(() => vision.length === 4);
  assert.equal(b.vision.status, "error", "a real error is shown, and the line moves on");
  assert.equal(vision[3].msg.postId, "fb:3");
  vision[3].resolve({ ok: true, data: ANSWER });
  await until(() => c.vision.status === "done");
  core.act.runVision(b);
  await tick();
  assert.equal(vision.length, 5, "with the line empty, sent at once");
});

test("Vision keeps turning a run away: it goes on waiting, and gives up after 15 minutes", async () => {
  const { w, core, st, vision } = setup();
  core.act.runVision(st);
  for (let n = 1; n <= 4; n++) {
    await until(() => vision.length === n);
    vision[n - 1].resolve(Object.assign({ limited: n % 2 === 1 }, LIMITED));
    await until(() => st.vision.waiting);
    assert.match(st.vision.waiting, n % 2 ? /20 photos a minute.*Trying again at/ : /^Vision is busy/);
  }
  await until(() => vision.length === 5);
  assert.equal(st.vision.status, "running");
  assert.equal(st.vision.waiting, "");
  const real = w.Date.now;
  w.Date.now = () => real() + 16 * 60e3;
  vision[4].resolve(LIMITED);
  await until(() => st.vision.status === "error");
  assert.match(st.vision.error, /too many photos/);
});

test("Vision's next try would be after the 15 minutes: gives up now, not after the wait", async () => {
  const { w, core, st, vision } = setup();
  core.act.runVision(st);
  await tick();
  vision[0].resolve(LIMITED);
  await until(() => vision.length === 2);
  const real = w.Date.now;
  w.Date.now = () => real() + 14 * 60e3;
  vision[1].resolve(Object.assign({}, LIMITED, { retryIn: 299 }));
  await until(() => st.vision.status === "error");
});

test("a Vision request that never answers fails, and the line behind it moves on", async () => {
  const { w, core, st, vision, post } = setup();
  const b = post("fb:2");
  core.act.runVision(st);
  await tick();
  vision[0].resolve(LIMITED);
  await until(() => st.vision.waiting);
  core.act.runVision(b);
  const real = w.setTimeout;
  w.setTimeout = (f, ms, ...a) => real(f, ms === 3 * 60e3 ? 30 : ms, ...a);
  await until(() => vision.length === 2);
  await until(() => st.vision.status === "error");
  assert.match(st.vision.error, /didn't answer/);
  await until(() => vision.length === 3);
  assert.equal(vision[2].msg.postId, "fb:2");
  vision[2].resolve({ ok: true, data: ANSWER });
  await until(() => b.vision.status === "done");
  vision[1].resolve({ ok: true, data: ANSWER });
  await tick();
  assert.equal(st.vision.status, "error", "a late answer changes nothing");
});

test("a Vision on this computer: finds it may take don't wait in the site's line, the others do", async () => {
  const { core, st, vision, post } = setup({}, { visionLocalKey: "k" });
  await tick();
  core.act.runVision(st);
  await tick();
  assert.deepEqual([vision[0].msg.localOnly, vision[0].msg.notLocal], [undefined, undefined]);
  vision[0].resolve({ ok: false, error: "too many", retryIn: 60, limited: true, notLocal: "it isn't running" });
  await tick();
  assert.match(st.vision.waiting, /20 photos a minute/);

  const b = post("fb:2");
  core.act.runVision(b);
  await tick();
  assert.equal(vision[1].msg.localOnly, true, "asked here although the site is in a wait");
  vision[1].resolve({ ok: true, data: ANSWER, local: true });
  await tick();
  assert.deepEqual([b.vision.status, b.vision.local], ["done", true]);

  const c = post("fb:3"); // refused here: it takes its place in the line
  core.act.runVision(c);
  await tick();
  vision[2].resolve({ ok: false, notLocal: "3 has DNA data" });
  await tick();
  assert.match(c.vision.waiting, /In line/);

  const d = post("fb:4");
  d.info.text = "Will be sequenced";
  core.act.runVision(d);
  await tick();
  assert.equal(vision.length, 3, "known to be the site's: not asked here");
  assert.match(d.vision.waiting, /In line/);
});

test("a post that mentions sequencing says so even before the settings are read", async () => {
  const { core, st, vision } = setup();
  st.info.text = "Will be sequenced";
  core.act.runVision(st);
  await tick();
  assert.match(vision[0].msg.notLocal, /may be sequenced/);
});

test("the card says which Vision answered, and why it wasn't the one here", async () => {
  const { w, core, st, vision } = setup();
  core.act.clickTool(st, "vision");
  await tick();
  const text = () => cardRoot(w.document.querySelector("fbv-card")).textContent;
  vision[0].resolve({ ok: true, data: ANSWER, local: true });
  await tick();
  assert.match(text(), /Answered on this computer/);
  core.act.runVision(st);
  await tick();
  assert.match(text(), /previous one[^]*Answered on this computer/, "the dimmed answer keeps its source");
  vision[1].resolve({ ok: true, data: ANSWER, notLocal: "1 has DNA data" });
  await tick();
  assert.match(text(), /Answered by vision\.mycomap\.org\. Not on this computer: 1 has DNA data\./);
  core.act.runVision(st);
  await tick();
  vision[2].resolve({ ok: true, data: ANSWER });
  await tick();
  assert.doesNotMatch(text(), /Answered/, "no local Vision set up: nothing to say");
});

test("a post re-read while it waits in line: a new mention of sequencing counts", async () => {
  const { core, st, vision } = setup();
  core.act.runVision(st);
  await tick();
  assert.equal(vision[0].msg.notLocal, undefined);
  st.info.text = "Will be sequenced";
  vision[0].resolve({ ok: false, error: "too many", retryIn: 0.01, limited: true });
  while (vision.length < 2) await new Promise((r) => setTimeout(r, 50));
  assert.match(vision[1].msg.notLocal, /may be sequenced/);
});

test("an answer nobody pressed for is asked again here only; one you pressed for may go to the site", async () => {
  const { core, st, vision } = setup();
  core.lookLocally(st);
  await tick();
  vision[0].resolve({ ok: true, data: ANSWER, local: true });
  await tick();
  await core.act.setPlace(st, { label: "Marin", lat: 38, lng: -122.6 });
  await tick();
  assert.deepEqual([vision[1].msg.localOnly, vision[1].msg.unasked, vision[1].msg.place.label], [true, true, "Marin"]);
  vision[1].resolve({ ok: false, notLocal: "it isn't running" });
  await tick();
  assert.equal(st.vision.status, "idle");
  assert.match(st.vision.note, /Not looked up by itself: it isn't running/);
  core.act.runVision(st);
  await tick();
  vision[2].resolve({ ok: true, data: ANSWER });
  await tick();
  await core.act.clearPlace(st);
  await tick();
  assert.equal(vision[3].msg.localOnly, undefined);
});

test("a look-up nobody pressed for reads the post again first: a find marked for sequencing since isn't asked", async () => {
  let add = "";
  const { core, st, vision, post } = setup({ reload: async (s) => { s.info = Object.assign({}, s.info, { text: add, photos: ["https://scontent.fbcdn.net/new.jpg"] }); } });
  core.lookLocally(st);
  await tick();
  assert.deepEqual(Array.from(vision[0].msg.photos), ["https://scontent.fbcdn.net/new.jpg"]);
  add = "Will be sequenced";
  const later = post("fb:2");
  core.lookLocally(later);
  await tick();
  assert.equal(vision.length, 1);
  assert.match(later.vision.note, /Not looked up by itself: its text[^]*sequenced/);
  const pressed = post("fb:3");
  core.lookLocally(pressed);
  core.act.clickTool(pressed, "vision"); // pressed while it's being read
  await tick();
  await tick();
  assert.equal(vision.length, 2);
  assert.equal(vision[1].msg.localOnly, undefined, "goes to the site");
  assert.match(vision[1].msg.notLocal, /sequenced/);
});
