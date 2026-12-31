// The Chromium (MV3) build, and the background script under Chromium's rules: no
// document, and onMessage replies through sendResponse.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { build } = require("../scripts/build-chromium.js");

const EXT = path.join(__dirname, "../extension");
const FF = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));

test("Chromium build: MV3 manifest from Firefox's, every referenced file present", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fbv-chromium-"));
  const out = build(tmp);
  try {
    assert.equal(out, tmp, "builds where it's told, not into dist/chromium");
    const m = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
    assert.equal(m.manifest_version, 3);
    assert.equal(m.version, FF.version);
    assert.deepEqual(m.permissions, ["storage", "nativeMessaging"]);
    assert.ok(m.host_permissions.includes("https://vision.mycomap.org/*"));
    assert.equal(m.host_permissions.length + m.permissions.length, FF.permissions.length);
    assert.equal(m.browser_specific_settings, undefined);
    assert.deepEqual(m.action, FF.browser_action);
    assert.equal(m.background.service_worker, "sw.js");
    m.content_scripts.forEach((cs, i) => {
      const own = FF.content_scripts[i].world === "MAIN" ? [] : ["compat.js"];
      assert.equal(cs.world, FF.content_scripts[i].world);
      assert.deepEqual(cs.js, [...own, ...FF.content_scripts[i].js]);
      assert.deepEqual(cs.matches, FF.content_scripts[i].matches);
    });
    const sw = fs.readFileSync(path.join(out, "sw.js"), "utf8");
    const imported = JSON.parse("[" + sw.match(/importScripts\((.*)\)/)[1] + "]");
    assert.deepEqual(imported, ["compat.js", ...FF.background.scripts]);
    const files = [...imported, ...m.content_scripts.flatMap((cs) => cs.js), m.options_ui.page, ...Object.values(m.icons)];
    for (const f of files) assert.ok(fs.existsSync(path.join(out, f)), f);
    assert.ok(!fs.readdirSync(out).some((f) => f.startsWith(".") && f !== ".build-files.json"), "no dotfiles copied");
    assert.match(fs.readFileSync(path.join(out, "options.html"), "utf8"), /<script src="compat.js"><\/script>\s*<script src="options.js">/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("Chromium build: refuses destinations it would wreck (checked without building)", () => {
  const { checkDestination } = require("../scripts/build-chromium.js");
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "fbv-other-"));
  fs.writeFileSync(path.join(other, "keep.txt"), "mine");
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "fbv-empty-"));
  try {
    assert.throws(() => checkDestination(EXT), /contains extension/);
    assert.throws(() => checkDestination(path.join(__dirname, "..")), /contains extension/);
    assert.throws(() => checkDestination("/"), /contains extension/);
    assert.throws(() => checkDestination(path.join(EXT, "dist")), /inside extension/);
    assert.throws(() => checkDestination(path.join(EXT, "..cache")), /inside extension/);
    // A symlink to the repo is the repo.
    fs.symlinkSync(path.join(__dirname, ".."), path.join(empty, "link"));
    assert.throws(() => checkDestination(path.join(empty, "link")), /contains extension/);
    assert.throws(() => checkDestination(path.join(empty, "link", "extension", "x")), /inside extension/);
    fs.unlinkSync(path.join(empty, "link"));
    assert.throws(() => checkDestination(other), /aren't an earlier Chromium build/);
    assert.doesNotThrow(() => checkDestination(empty));
    // Only empty folders inside is still somebody's tree, not an empty folder.
    const dirsOnly = path.join(empty, "dirs-only");
    fs.mkdirSync(path.join(dirsOnly, "notes", "drafts"), { recursive: true });
    assert.throws(() => checkDestination(dirsOnly), /aren't an earlier Chromium build/);
    // Symlink loops are listed, not followed.
    const loops = path.join(empty, "loops");
    fs.mkdirSync(loops);
    fs.symlinkSync(".", path.join(loops, "a"));
    fs.symlinkSync(".", path.join(loops, "b"));
    assert.throws(() => checkDestination(loops), /aren't an earlier Chromium build/);
    fs.rmSync(dirsOnly, { recursive: true, force: true });
    fs.rmSync(loops, { recursive: true, force: true });
    assert.doesNotThrow(() => checkDestination(path.join(empty, "not-yet")));
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("Chromium build: replaces an earlier build, but not files added to it", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "fbv-rebuild-"));
  const out = path.join(parent, "chromium");
  try {
    build(out);
    assert.equal(build(out), out);
    assert.deepEqual(fs.readdirSync(parent), ["chromium"], "no temporary folders left");
    fs.mkdirSync(path.join(out, "drafts"));
    assert.throws(() => build(out), /didn't write drafts\//);
    fs.rmdirSync(path.join(out, "drafts"));
    fs.writeFileSync(path.join(out, "notes.txt"), "mine");
    assert.throws(() => build(out), /didn't write notes\.txt/);
    assert.equal(fs.readFileSync(path.join(out, "notes.txt"), "utf8"), "mine");
    assert.ok(fs.existsSync(path.join(out, "manifest.json")), "refused build leaves the old one");
    fs.unlinkSync(path.join(out, "notes.txt"));
    // Building through a symlink updates its target and keeps the link.
    const link = path.join(parent, "link");
    fs.symlinkSync(out, link);
    fs.writeFileSync(path.join(out, "sw.js"), fs.readFileSync(path.join(out, "sw.js"), "utf8") + "// stale\n");
    assert.equal(build(link), out);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.doesNotMatch(fs.readFileSync(path.join(out, "sw.js"), "utf8"), /stale/);
    assert.deepEqual(fs.readdirSync(parent).sort(), ["chromium", "link"], "no temporary or backup folders left");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("Chromium build: the key gives the id that install-host.sh allows", () => {
  const { KEY } = require("../scripts/build-chromium.js");
  const der = Buffer.from(KEY, "base64");
  const hex = require("node:crypto").createHash("sha256").update(der).digest("hex").slice(0, 32);
  const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  assert.match(fs.readFileSync(path.join(__dirname, "../host/install-host.sh"), "utf8"), new RegExp(`CHROME_ID="${id}"`));
});

function loadWorker() {
  // A service-worker-like global: chrome.* but no browser and no document.
  const listeners = {};
  const ev = (name) => ({ addListener: (f) => (listeners[name] = f) });
  const chrome = {
    storage: { local: { get: async () => ({}) } },
    runtime: { onConnect: ev("connect"), onMessage: ev("message"), openOptionsPage: async () => {}, getPlatformInfo: async () => ({}) },
    action: { onClicked: ev("action") },
  };
  const fetched = [];
  const ctx = {
    chrome,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    encodeURIComponent,
    AbortSignal,
    fetch: async (url) => {
      fetched.push(url);
      return { ok: true, json: async () => [{ display_name: "Santa Cruz", lat: "36.97", lon: "-122.03" }] };
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ["compat.js", ...FF.background.scripts]) vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx, { filename: f });
  return { listeners, fetched, ctx };
}

test("background in a Chromium worker: replies through sendResponse and returns true", async () => {
  const { listeners, fetched } = loadWorker();
  assert.ok(listeners.action, "action.onClicked used when browserAction is absent");
  const reply = await new Promise((resolve) => {
    const kept = listeners.message({ type: "geocode", q: "Santa Cruz" }, {}, resolve);
    assert.equal(kept, true, "keeps the channel open for an async reply");
  });
  assert.deepEqual(JSON.parse(JSON.stringify(reply)), { ok: true, results: [{ label: "Santa Cruz", lat: 36.97, lng: -122.03 }] });
  assert.match(fetched[0], /nominatim/);
  assert.equal(listeners.message({ type: "nonsense" }, {}, () => assert.fail("no reply expected")), false);
});

test("two letters are looked up as a US state", async () => {
  const { listeners, fetched } = loadWorker();
  const ask = (q) => new Promise((resolve) => listeners.message({ type: "geocode", q }, {}, resolve));
  for (const q of ["WA", " ny ", "zz", "Ore"]) await ask(q);
  assert.match(fetched[0], /&country=United%20States&state=Washington$/);
  assert.match(fetched[1], /&state=New%20York$/);
  assert.match(fetched[2], /&q=zz$/, "not a state: an ordinary search");
  assert.match(fetched[3], /&q=Ore$/);
});

test("Vision turned away: a short wait is passed on, a used-up allowance or a long wait is an error", async () => {
  const { ctx } = loadWorker();
  ctx.FormData = FormData;
  vm.runInContext('resized = async () => new Blob(["x"]); settings = async () => ({ visionKey: "k" });', Object.assign(ctx, { Blob }));
  const ask = (status, body) => {
    ctx.fetch = async () => ({ ok: false, status, json: async () => body, headers: { get: () => null } });
    return ctx.identifyVision({ postId: "1", photos: ["u"] });
  };
  assert.equal((await ask(429, { code: "rate_limited", retry_after_seconds: 36 })).retryIn, 36);
  assert.equal((await ask(429, { code: "rate_limited", retry_after_seconds: 36 })).limited, true);
  assert.equal((await ask(503, { code: "busy", retry_after_seconds: 5 })).limited, false);
  assert.equal((await ask(503, { code: "busy", retry_after_seconds: 5 })).retryIn, 5);
  assert.equal((await ask(429, { code: "quota_exceeded", retry_after_seconds: 36 })).retryIn, undefined);
  assert.equal((await ask(429, { code: "rate_limited", retry_after_seconds: 5000 })).retryIn, undefined);
  assert.equal((await ask(400, {})).retryIn, undefined);
});

test("a name is opened at its own iNaturalist page, else in the search, beside its tab", async () => {
  const { listeners, ctx } = loadWorker();
  const tabs = [];
  const asked = [];
  ctx.chrome.tabs = { create: async (t) => { tabs.push(JSON.parse(JSON.stringify(t))); } };
  let answer;
  ctx.fetch = async (url) => { asked.push(url); return answer(); };
  const results = (...list) => () => ({ ok: true, json: async () => ({ results: list }) });
  const search = (n) => "https://www.inaturalist.org/taxa/search?q=" + encodeURIComponent(n);
  const open = async (name, how, opts = {}) => {
    answer = how;
    const before = tabs.length;
    await new Promise((resolve) => listeners.message(Object.assign({ type: "openTaxon", name }, opts), { tab: { id: 7, windowId: 2, index: 3 } }, resolve));
    assert.equal(tabs.length, before + 1, "one tab per click");
    return tabs.at(-1);
  };
  const P = "Hygrocybe sp. 'flavescens-PNW06'";
  const taxon = { id: 1678606, name: P, matched_term: P };
  assert.deepEqual(await open(P, results(taxon)), { url: "https://www.inaturalist.org/taxa/1678606", active: true, openerTabId: 7, windowId: 2, index: 4 });
  assert.equal(asked[0], "https://api.inaturalist.org/v1/taxa?per_page=30&q=" + encodeURIComponent(P));
  assert.equal((await open(P, results(taxon), { behind: true })).active, false);
  // Others that merely contain the name don't count.
  const ca = "Russula sp. 'CA01'";
  assert.match((await open(ca, results({ id: 2, name: "Russula sp. 'brevipes-CA01'", matched_term: "Russula sp. 'brevipes-CA01'" }, { id: 1, name: ca, matched_term: ca }))).url, /\/1$/);
  assert.match((await open("Tricholoma sp. 'moseri-CA01'", results({ id: 875184, name: "Tricholoma triste", matched_term: "Tricholoma sp. 'moseri-CA01'" }))).url, /\/875184$/, "since moved");
  assert.match((await open("Amanita muscaria subsp. flavivolvata", results({ id: 335932, name: "Amanita muscaria flavivolvata" }))).url, /\/335932$/);
  assert.match(asked.at(-1), /q=Amanita%20muscaria%20flavivolvata$/, "the API finds nothing with the rank in it");
  for (const how of [results(), results({ id: 3, name: "Hygrocybe" }), results(taxon, { id: 4, name: P }), () => ({ ok: false, status: 429 }), () => { throw new Error("offline"); }]) {
    assert.equal((await open(P, how)).url, search(P));
  }
});

test("fitTaxon: names are looked up once each; one iNaturalist lacks counts as its genus, or not at all", async () => {
  const { listeners, ctx } = loadWorker();
  const DB = [
    { id: 55922, name: "Mycena", rank: "genus", ancestor_ids: [1, 55922] },
    { id: 1513663, name: "Mycena", rank: "section", ancestor_ids: [1, 55922, 1513663] },
    { id: 7, name: "Mycena galericulata", rank: "species", ancestor_ids: [1, 55922, 1513663, 7] },
    { id: 8, name: "Mycena maculata", rank: "species", ancestor_ids: [1, 55922, 1513663, 8] },
  ];
  const asked = [];
  let down = false;
  ctx.fetch = async (url) => {
    asked.push(url);
    if (down) return { ok: false, status: 429 };
    const id = /\/taxa\/(\d+)$/.exec(url);
    if (id) return { ok: true, json: async () => ({ results: DB.filter((t) => t.id === Number(id[1])).map((t) => ({ ...t, rank_level: 13, ancestors: [{ rank: "genus", name: "Mycena" }] })) }) };
    const q = new URL(url).searchParams.get("q");
    return { ok: true, json: async () => ({ results: DB.filter((t) => t.name.includes(q)) }) };
  };
  const fit = async (...names) => JSON.parse(JSON.stringify(await new Promise((r) => listeners.message({ type: "fitTaxon", names }, {}, r))));
  const sp = (name) => ({ name, rank: "species" });
  const two = await fit(sp("Mycena galericulata"), sp("Mycena maculata"));
  assert.deepEqual(two, { ok: true, taxon: { id: 1513663, name: "Mycena", rank: "section", level: 13, label: "Mycena (section Mycena)" }, missing: [], asGenus: [] });
  assert.equal(asked.length, 3);
  // The genus row, and a provisional name that isn't there.
  const third = await fit(sp("Mycena galericulata"), sp("Mycena sp. 'XX99'"));
  assert.equal(third.taxon.id, 55922);
  assert.deepEqual(third.asGenus, [{ name: "Mycena sp. 'XX99'", genus: "Mycena" }]);
  assert.ok(!asked.slice(3).some((u) => u.includes("galericulata")), "not asked again");
  assert.equal((await fit({ name: "Mycena", rank: "genus" }, sp("Mycena maculata"))).taxon.id, 55922);
  const none = await fit(sp("Nonesuch alba"));
  assert.deepEqual(none, { ok: true, taxon: null, missing: ["Nonesuch alba"], asGenus: [] });
  assert.equal((await fit({ name: "x", rank: "species", ids: [1, 55922, 9] }, sp("Mycena maculata"))).taxon.id, 55922, "ids sent along need no lookup");
  down = true;
  assert.match((await fit(sp("Mycena alba"))).error, /too many requests/);
  down = false;
  assert.equal((await fit(sp("Mycena alba"))).ok, true, "a failure isn't kept");
  // Only a section has the first word's name: that isn't its genus.
  DB.push({ id: 11, name: "Calodontes", rank: "section", ancestor_ids: [1, 55922, 11] });
  assert.deepEqual((await fit(sp("Calodontes alba"))).missing, ["Calodontes alba"]);
  // An empty answer for the taxon isn't kept either.
  const known = { name: "x", rank: "genus", ids: [1, 12] };
  assert.match((await fit(known)).error, /didn't return/);
  DB.push({ id: 12, name: "Xus", rank: "genus", ancestor_ids: [1, 12] });
  assert.equal((await fit(known)).taxon.id, 12);
});

test("Vision on this computer is asked first; the site when it's off, loading, failing or refuses", async () => {
  const { ctx } = loadWorker();
  ctx.FormData = FormData;
  Object.assign(ctx, { Blob, keys: { visionKey: "site", visionLocalKey: "here" } });
  vm.runInContext('resized = async () => new Blob(["x"]); settings = async () => keys;', ctx);
  const reply = (status, body) => ({ ok: status === 200, status, json: async () => body, headers: { get: () => null } });
  const ready = () => reply(200, { preload: { state: "ready" } });
  let health, local, calls;
  ctx.fetch = async (url, init) => {
    const what = url.startsWith("http://127.0.0.1:8020/") ? (url.endsWith("/health") ? "health" : "local") : "site";
    calls.push(what);
    if (what === "health") return health();
    assert.equal(init.headers.Authorization, what === "local" ? "Bearer here" : "Bearer site", "each gets its own key only");
    assert.equal(init.body.get("client_ref"), "inat:5", "the number the local server checks");
    return what === "local" ? local() : reply(200, { from: "site" });
  };
  const run = async (h, l, more) => {
    [health, local, calls] = [h, l, []];
    const r = JSON.parse(JSON.stringify(await ctx.identifyVision(Object.assign({ postId: "inat:5", photos: ["u"] }, more))));
    return [calls.join(), r];
  };
  const down = () => { throw new TypeError("refused"); };
  const slow = () => { throw Object.assign(new Error(), { name: "TimeoutError" }); };
  const yes = () => reply(200, { from: "here" });

  assert.deepEqual(await run(ready, yes), ["health,local", { ok: true, data: { from: "here" }, local: true }]);
  const site = async (args, asked, why) => {
    const [seen, r] = await run(...args);
    assert.equal(seen, asked);
    assert.equal(r.data.from, "site");
    assert.match(r.notLocal, why);
  };
  await site([down], "health,site", /isn't running/);
  await site([slow], "health,site", /in time/);
  await site([() => reply(200, { preload: { state: "loading" } })], "health,site", /still loading/);
  await site([() => reply(200, {})], "health,site", /isn't ready/);
  await site([ready, () => reply(409, { code: "not_local", detail: "5 has DNA data (DNA Barcode ITS): ask vision.mycomap.org instead" })], "health,local,site", /^5 has DNA data \(DNA Barcode ITS\)$/);
  await site([ready, () => reply(401, {})], "health,local,site", /rejected its key/);
  await site([ready, () => reply(503, {})], "health,local,site", /HTTP 503/);
  await site([ready, slow], "health,local,site", /in time/);
  await site([ready, yes, { notLocal: "it has a DNA barcode" }], "site", /DNA barcode/);

  // A server that hangs is given up at these deadlines.
  const waits = [];
  const hang = () => new Promise((_, reject) => waits.at(-1).reject = reject);
  const real = ctx.AbortSignal;
  ctx.AbortSignal = { timeout: (ms) => {
    const w = { ms };
    waits.push(w);
    setTimeout(() => w.reject && w.reject(Object.assign(new Error(), { name: "TimeoutError" })), 0);
    return w;
  } };
  await site([hang], "health,site", /in time/);
  await site([ready, hang], "health,local,site", /in time/);
  assert.deepEqual(waits.map((w) => w.ms), [2000, 2000, 30000]);
  ctx.AbortSignal = real;

  // Not running: the helper is asked to start it, for finds that may run here only.
  const sent = [];
  let helper = async () => ({ type: "vision_start", data: { why: "it's starting up" } });
  ctx.chrome.runtime.sendNativeMessage = (name, m) => { sent.push(m.type); return helper(); };
  await site([down], "health,site", /^it's starting up$/);
  await site([ready, yes, { notLocal: "it has a DNA barcode" }], "site", /DNA barcode/);
  await site([slow], "health,site", /in time/);
  assert.deepEqual(sent, ["vision_start"]);
  health = down;
  assert.equal((await ctx.localUp()).up, false);
  assert.deepEqual(await run(down, yes, { localOnly: true, unasked: true }), ["health", { ok: false, notLocal: "it isn't running" }]);
  assert.deepEqual(sent, ["vision_start"], "neither looking nor a look-up nobody pressed for starts it");
  helper = async () => ({ type: "error", message: "Unknown request 'vision_start'." }); // an older helper
  await site([down], "health,site", /^it isn't running$/);

  assert.deepEqual(await run(down, yes, { localOnly: true }), ["health", { ok: false, notLocal: "it isn't running" }]);
  assert.deepEqual(await run(ready, yes, { localOnly: true, notLocal: "it has a DNA barcode" }), ["", { ok: false, notLocal: "it has a DNA barcode" }]);

  ctx.keys = { visionLocalKey: "here" }; // no key for the site
  assert.equal((await run(ready, yes))[1].local, true);
  const [seen, r] = await run(down, yes);
  assert.deepEqual([seen, r.ok, r.needsKey], ["health", false, true]);
  assert.match(r.error, /isn't running.*Add your MycoMap Vision key/);

  ctx.keys = { visionKey: "site" }; // no local one: never contacted
  assert.deepEqual(await run(ready, yes), ["site", { ok: true, data: { from: "site" } }]);
});
