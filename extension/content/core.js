// Per-post state and the actions behind the button and the card, shared by every
// site. A site script (main.js for Facebook, inat-main.js for iNaturalist) finds
// the posts, makes their state with core.newState and puts in the buttons.
(function (root) {
  "use strict";

  // site.reload(st, expand): re-read the post (optional).
  // site.cardParent(): where to mount the card (optional; default document.body).
  // site.changed(st): something about the post was redrawn (optional).
  // site.barNote(st): a short text beside the post's button (optional).
  // site.fillName(st, name, id): a name was copied; put it where one is being typed
  // (optional). id: its iNaturalist taxon, when known.
  // site.tag(st): the card's T (optional; iNaturalist): a short note on what it did.
  function makeCore(site) {
    site = site || {};
    const posts = new Map(); // postId -> state
    let prefs = { groupPlaces: {}, savedPlaces: [], local: false }; // local: a Vision on this computer is set up

    // Group places can change outside this page (the settings page, another tab):
    // posts already shown follow, as they do for a change made on a card here.
    function setGroupPlaces(next) {
      const before = prefs.groupPlaces;
      prefs.groupPlaces = next || {};
      for (const id of new Set([...Object.keys(before), ...Object.keys(prefs.groupPlaces)])) {
        if (JSON.stringify(before[id]) !== JSON.stringify(prefs.groupPlaces[id])) followGroup(id, null);
      }
    }

    browser.storage.local.get(["groupPlaces", "savedPlaces", "visionLocalKey"]).then((r) => {
      prefs.local = !!r.visionLocalKey;
      prefs.savedPlaces = r.savedPlaces || [];
      setGroupPlaces(r.groupPlaces);
    });
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.groupPlaces) setGroupPlaces(changes.groupPlaces.newValue);
      if (changes.visionLocalKey) prefs.local = !!changes.visionLocalKey.newValue;
      if (changes.savedPlaces) prefs.savedPlaces = changes.savedPlaces.newValue || [];
    });

    const idle = () => ({ status: "idle" });

    // info.place: a place the post itself gives (iNaturalist coordinates).
    // info.date: when an iNaturalist observation was made. Facebook posts always go as today.
    function newState(info, unit) {
      let st = posts.get(info.postId);
      if (!st) {
        st = {
          id: info.postId, unit, info, bars: new Set(),
          vision: idle(), codex: idle(), dna: idle(),
          fit: { picks: new Map(), status: "idle" }, // see runFit
          place: info.place || null, placeCleared: false,
          date: info.site === "inat" ? info.date || null : today(),
        };
        posts.set(info.postId, st);
        applyGroupPlace(st);
      } else {
        syncGroupPlace(st); // a post already shown: a changed place re-runs its answer
      }
      st.unit = unit;
      return st;
    }

    // A post without a place of its own takes its group's place, as the group's
    // setting stands now: changed or removed since, it follows. A place set on the
    // post itself, or cleared on it, is left alone.
    function applyGroupPlace(st) {
      if (st.placeCleared || !st.info.groupId) return;
      if (st.place && st.place.source !== "group") return;
      const g = prefs.groupPlaces[st.info.groupId];
      st.place = g ? { label: g.label, lat: g.lat, lng: g.lng, source: "group" } : null;
    }

    // Callers have already shown "running", so a failure here must not escape:
    // keep the post as it was last read.
    async function reload(st, expand) {
      if (st.info.site !== "inat") st.date = today(); // the tab may have been open since yesterday
      if (!site.reload) return;
      const before = barcodeKey(st);
      try {
        await site.reload(st, expand);
      } catch (e) {
        console.warn("Vision: couldn't re-read the post", e);
      }
      // The barcode was added, changed or removed: the old answer isn't about it. A
      // database download carries on, and looks up what's there when it ends.
      if (barcodeKey(st) !== before && !st.dna.phase) {
        st.dna = idle();
        refresh(st, "dna");
        runDna(st);
      }
    }

    const barcodeKey = (st) => (st.info.barcodes || []).map((b) => b.bases).join();

    // ------------------------------------------------------------ redraw

    let card = null;

    function refresh(st, part) {
      for (const bar of st.bars) {
        if (bar.host.isConnected) bar.update();
        else st.bars.delete(bar);
      }
      if (card && card.isShowing(st)) {
        if (!part || part === "meta") card.renderMeta();
        if (!part || part === "vision") card.renderVision();
        if (part === "fit") card.renderFit(); // renderVision does it too
        if (!part || part === "codex") card.renderCodex();
        if (!part || part === "dna") card.renderDna();
      }
      if (site.changed) site.changed(st);
    }

    // ------------------------------------------------------------ actions

    function editPhotos(st, index) {
      if (index == null) {
        st.info.photos = st.originalPhotos;
        st.originalPhotos = null;
      } else {
        if (st.info.photos.length <= 1) return;
        st.originalPhotos ||= st.info.photos;
        st.info.photos = st.info.photos.filter((_, i) => i !== index);
      }

      // Replace active runs immediately so late replies cannot win the race.
      clearTimeout(st.photoTimer);
      const vision = st.vision.status !== "idle";
      const codex = st.codex.status !== "idle";
      if (vision) st.vision = { status: "running" };
      if (codex) {
        stopCodex(st);
        st.codex = { status: "running", phase: "Waiting for photo selection…" };
      }
      const pendingCodex = st.codex;
      refresh(st);
      st.photoTimer = setTimeout(() => {
        if (vision) {
          st.vision = idle();
          runVision(st);
        }
        if (codex && st.codex === pendingCodex) {
          st.codex = idle();
          runCodex(st);
        }
      }, 1000);
    }

    // Vision takes 20 photos a minute, over all your use of it. A run it turns away
    // for now waits as long as it says and is sent again, as often as it takes: given
    // up early, it would come back in Identify as if it had been answered. While any
    // run waits, the others line up behind it, so they go one at a time and in order.
    const VISION_PATIENCE = 15 * 60e3; // from a run's turn in the line, so one that can never pass doesn't block the rest
    const VISION_ANSWER = 3 * 60e3; // a request with no reply by then has failed; it mustn't block the line
    let visionHold = 0; // when Vision said it takes photos again
    let visionLimited = false; // that wait is for the photo limit, not for a busy server
    let visionWaiting = 0;
    let visionLine = Promise.resolve();

    async function sendVision(st, notLocal, localOnly, unasked) {
      st.visionRerun = false; // this request carries the place and date as they are now
      st.visionAsked = askedFor(st);
      let timer;
      try {
        return await Promise.race([
          browser.runtime.sendMessage(Object.assign({
            type: "vision", postId: st.id, photos: st.info.visionPhotos || st.info.photos, place: st.place, date: st.date,
          }, notLocal && { notLocal }, localOnly && { localOnly }, unasked && { unasked })),
          new Promise((res) => (timer = setTimeout(res, VISION_ANSWER, { ok: false, error: "MycoMap Vision didn't answer. Try again." }))),
        ]);
      } catch (e) {
        return { ok: false, error: e.message || String(e) };
      } finally {
        clearTimeout(timer);
      }
    }

    // Vision's reply, or null when the run was replaced meanwhile.
    async function askVision(st, run) {
      let leave = null; // set while in line
      let giveUp = 0;
      const say = (waiting) => { // why it waits; "" while it's being asked
        if ((run.waiting || "") === waiting) return;
        run.waiting = waiting;
        refresh(st, "vision");
      };
      let refused = ""; // why the Vision here didn't answer this run
      // Read anew for each request, since the post may be re-read while this waits.
      // Always sent: a Facebook post is checked nowhere else.
      const siteOnly = () => refused || FBVVision.notLocal(st.info);
      try {
        // The line and the wait are the site's. The Vision on this computer has
        // neither, so a find it may take doesn't stand in them.
        if (prefs.local && !siteOnly() && (visionWaiting || Date.now() < visionHold)) {
          const r = await sendVision(st, siteOnly(), true);
          if (st.vision !== run) return null;
          if (r && r.ok) return r;
          refused = (r && r.notLocal) || "";
        }
        for (;;) {
          if (!leave && (visionWaiting || Date.now() < visionHold)) {
            const ahead = visionLine;
            visionWaiting++;
            visionLine = new Promise((r) => (leave = r));
            say("In line: another observation goes to Vision first.");
            await ahead;
          }
          giveUp ||= Date.now() + VISION_PATIENCE;
          if (st.vision === run && Date.now() < visionHold) {
            const at = new Date(visionHold).toLocaleTimeString();
            say(visionLimited
              ? `Vision's limit of 20 photos a minute is reached (all your use of Vision counts). Trying again at ${at}.`
              : `Vision is busy. Trying again at ${at}.`);
          }
          while (st.vision === run && Date.now() < visionHold) {
            await new Promise((r) => setTimeout(r, Math.min(1000, visionHold - Date.now())));
          }
          if (st.vision !== run) return null;
          say("");
          const r = await sendVision(st, siteOnly(), false);
          if (r && r.notLocal) refused = r.notLocal; // known now: the next try goes straight to the site
          // Its wait is rounded, so allow a little more.
          const again = r && !r.ok && r.retryIn > 0;
          if (again) {
            visionHold = Math.max(visionHold, Date.now() + r.retryIn * 1000 + 500);
            visionLimited = !!r.limited;
          }
          if (st.vision !== run) return null;
          if (!again || visionHold > giveUp) return r || { ok: false };
        }
      } finally {
        if (leave) {
          visionWaiting--;
          leave();
        }
      }
    }

    async function runVision(st) {
      if (st.vision.status === "running") return;
      const { data, local, notLocal } = st.vision; // the last answer stays shown, with which Vision gave it
      st.vision = { status: "running", data, local, notLocal };
      const run = st.vision;
      refresh(st, "vision");
      await reload(st, false);
      if (st.vision !== run) return;
      applyGroupPlace(st);
      refresh(st, "meta"); // the re-read may have brought a place or more photos
      const r = await askVision(st, run);
      if (!r) return;
      st.vision = r.ok ? { status: "done", data: r.data, local: r.local, notLocal: r.notLocal } : { status: "error", error: r.error || "Vision failed.", needsKey: r.needsKey };
      // The place or date changed while this request was out: its answer is for the
      // old ones, so ask again (same client_ref, so it isn't charged twice).
      if (st.visionRerun) return runVision(st);
      refresh(st, "vision");
    }

    // A look nobody pressed for (Identify, with the card left open): only the Vision on
    // this computer is asked. What it may not or can't answer waits for a press.
    async function lookLocally(st) {
      if (st.vision.status !== "idle") return;
      const waits = (why, refused) => {
        st.vision = Object.assign(idle(), { refused, note: `Not looked up by itself: ${why || "the Vision on this computer didn't answer"}. Run asks vision.mycomap.org.` });
        refresh(st, "vision");
      };
      const run = (st.vision = { status: "running", unasked: true });
      refresh(st, "vision");
      await reload(st, false); // it may have been read long ago, and marked for sequencing since
      if (st.vision !== run) return;
      refresh(st, "meta");
      const notLocal = FBVVision.notLocal(st.info);
      if (notLocal && run.pressed) {
        st.vision = idle();
        return runVision(st);
      }
      if (notLocal) return waits(notLocal, true);
      const r = await sendVision(st, "", true, true);
      if (st.vision !== run) return;
      if (run.pressed || st.visionRerun) { // Vision was pressed meanwhile, or the place changed
        st.vision = r && r.ok && !st.visionRerun ? { status: "done", data: r.data, local: true, unasked: !run.pressed } : idle();
        if (st.vision.status === "idle") return run.pressed ? runVision(st) : lookLocally(st);
      } else if (r && r.ok) {
        st.vision = { status: "done", data: r.data, local: true, unasked: true };
      } else {
        return waits(r && (r.notLocal || r.error), !!(r && r.refused));
      }
      refresh(st, "vision");
    }

    async function runCodex(st) {
      if (st.codex.status === "running") return;
      const run = { status: "running", phase: "Reading the post…", elapsed: null };
      st.codex = run;
      refresh(st, "codex");
      await reload(st, true);
      // Cancelled (or replaced) while the post was re-read: don't start Codex.
      if (st.codex !== run) return;
      syncGroupPlace(st);
      refresh(st, "meta");
      // The re-read can move the place or date (an iNat observation edited since it
      // was opened): a Vision answer for the old ones is asked again.
      if (askedFor(st) !== st.visionAsked) rerunVisionIfShown(st);
      const port = browser.runtime.connect({ name: "codex" });
      const askedPlace = placeKey(st.place);
      run.askedPlace = askedPlace; // the place this run sends, see clickTool
      const started = Date.now();
      const timer = setInterval(() => {
        if (st.codex.port !== port) return clearInterval(timer);
        st.codex.elapsed = Math.round((Date.now() - started) / 1000);
        refresh(st, "codex");
      }, 1000);
      st.codex.port = port;
      const finish = (next) => {
        clearInterval(timer);
        if (st.codex.port !== port) return;
        st.codex = next;
        try {
          port.disconnect();
        } catch {
          /* gone */
        }
        refresh(st, "codex");
      };
      port.onMessage.addListener((m) => {
        if (st.codex.port !== port) return;
        if (m.type === "status") {
          if (m.phase) st.codex.phase = m.phase;
        } else if (m.type === "result") finish({ status: "done", data: m.data, askedPlace });
        else if (m.type === "error") finish({ status: "error", error: m.message });
      });
      port.onDisconnect.addListener(() => {
        if (st.codex.port === port && st.codex.status === "running") finish({ status: "error", error: "The connection to the Codex helper closed." });
      });
      port.postMessage({
        type: "start",
        photos: st.info.photos,
        context: Object.assign({
          post_text: st.info.text,
          group_name: st.info.groupName,
          comments: st.info.comments,
          post_date: st.date || "",
          place: st.place ? st.place.label : "",
        }, st.info.codexExtra || {}),
      });
    }

    // Look the observation's ITS barcodes up in the local copy of MycoMap's validated
    // sequences (host/barcodes.py). Nothing leaves this computer.
    async function runDna(st) {
      if (st.dna.status === "running" || !hasDna(st)) return;
      const run = { status: "running" };
      st.dna = run;
      refresh(st, "dna");
      const results = [];
      let failed = null;
      for (const b of st.info.barcodes) {
        const r = await ask({ type: "barcode", sequence: b.bases, observation: st.id });
        if (st.dna !== run) return;
        if (!r.ok) {
          failed = r;
          break;
        }
        results.push(Object.assign({ field: b.field }, r.data));
      }
      st.dna = failed ? { status: "error", error: failed.error, setup: failed.setup } : { status: "done", results };
      refresh(st, "dna");
    }

    // Download MycoMap's sequences (and BLAST+ the first time), then look up again.
    async function updateDna(st) {
      if (st.dna.status === "running") return;
      const run = { status: "running", phase: "Downloading MycoMap's barcodes…" };
      st.dna = run;
      refresh(st, "dna");
      const r = await ask({ type: "barcodeUpdate" });
      if (st.dna !== run) return;
      st.dna = r.ok ? idle() : { status: "error", error: r.error, setup: true };
      if (r.ok) return runDna(st);
      refresh(st, "dna");
    }

    async function ask(message) {
      try {
        return (await browser.runtime.sendMessage(message)) || { ok: false, error: "The extension didn't answer." };
      } catch (e) {
        return { ok: false, error: e.message || String(e) };
      }
    }

    const hasDna = (st) => !!(st.info.barcodes && st.info.barcodes.length);

    // The Cancel button: also retires a Codex press still waiting on its
    // highlight's lookup. Internal restarts (photo edits) use stopCodex.
    function cancelCodex(st) {
      st.codexCancels = (st.codexCancels || 0) + 1;
      stopCodex(st);
    }

    function stopCodex(st) {
      const port = st.codex.port;
      st.codex = idle();
      if (port) {
        try {
          port.postMessage({ type: "cancel" });
          port.disconnect();
        } catch {
          /* gone */
        }
      }
      refresh(st, "codex");
    }

    const LOOKUP_MS = 8000;
    const placeKey = (p) => (p ? `${p.lat},${p.lng}` : "");

    // The place and date a Vision request carries.
    function askedFor(st) {
      return JSON.stringify([st.place ? [st.place.lat, st.place.lng] : null, st.date || null]);
    }

    function rerunVisionIfShown(st) {
      if (st.vision.status === "running") st.visionRerun = true;
      else if (st.vision.status === "done" && st.vision.unasked) {
        st.vision = idle(); // nobody pressed for it, so nor does this one go to the site
        lookLocally(st);
      } else if (st.vision.status === "done" || st.vision.status === "error") runVision(st);
    }

    // Counts the times the post's place was replaced by hand or by a highlight
    // (a failed lookup replaces nothing), so a slow save can tell it lost the card.
    function placeChanged(st) {
      st.placeVersion = (st.placeVersion || 0) + 1;
      return st.placeVersion;
    }

    // A place set or cleared by hand wins over a highlight still being looked up.
    function dropLookup(st) {
      st.lookupToken = (st.lookupToken || 0) + 1;
      st.placeLookup = null;
      st.placeAlternatives = null;
    }

    // The × on a post without a place: only a highlight still being looked up is
    // left to retire. Unlike clearPlace, the group's place still applies later.
    function cancelLookup(st) {
      dropLookup(st);
      refresh(st, "meta");
    }

    async function setPlace(st, place, opts) {
      dropLookup(st);
      const version = placeChanged(st);
      st.place = place;
      st.placeCleared = false;
      if (opts && opts.group && st.info.groupId) {
        const groupPlaces = Object.assign({}, prefs.groupPlaces, {
          [st.info.groupId]: { label: place.label, lat: place.lat, lng: place.lng, name: st.info.groupName || "" },
        });
        prefs.groupPlaces = groupPlaces;
        await browser.storage.local.set({ groupPlaces });
        // A highlight or another place set while saving owns the card now.
        if (st.placeVersion === version) st.place = Object.assign({}, place, { source: "group" });
        followGroup(st.info.groupId, st);
      }
      if (opts && opts.save && !prefs.savedPlaces.some((p) => p.label === place.label)) {
        const savedPlaces = prefs.savedPlaces.concat([{ label: place.label, lat: place.lat, lng: place.lng }]);
        prefs.savedPlaces = savedPlaces;
        await browser.storage.local.set({ savedPlaces });
      }
      refresh(st, "meta");
      refresh(st, "codex");
      rerunVisionIfShown(st);
    }

    function clearPlace(st) {
      dropLookup(st);
      placeChanged(st);
      st.place = null;
      st.placeCleared = true;
      refresh(st, "meta");
      refresh(st, "codex");
      rerunVisionIfShown(st);
    }

    async function forgetGroupPlace(st) {
      const groupPlaces = Object.assign({}, prefs.groupPlaces);
      delete groupPlaces[st.info.groupId];
      prefs.groupPlaces = groupPlaces;
      await browser.storage.local.set({ groupPlaces });
      followGroup(st.info.groupId, null);
    }

    // The group's place changed or went: every other post using it moves with it,
    // and a Vision answer for the old place is asked again (a running one queues).
    function followGroup(groupId, except) {
      for (const other of posts.values()) {
        if (other !== except && other.info.groupId === groupId) syncGroupPlace(other);
      }
    }

    // Apply the group's current place to one post; if that changes its place,
    // redraw it and ask Vision again.
    function syncGroupPlace(st) {
      const key = (p) => (p ? `${p.lat},${p.lng}` : "");
      const before = key(st.place);
      applyGroupPlace(st);
      if (key(st.place) === before) return;
      refresh(st, "meta");
      refresh(st, "codex");
      rerunVisionIfShown(st);
    }

    // "Use for Vision" on Codex's place guess: a place chosen by hand when clicked,
    // so it retires a highlight still being looked up; a newer choice made while
    // its own lookup is out wins over it.
    async function useCodexPlace(st, text, button) {
      const press = {};
      st.codexPlacePress = press; // the newest press owns the button's label
      if (button) button.textContent = "Looking up…";
      dropLookup(st);
      refresh(st, "meta");
      const version = st.placeVersion || 0;
      const token = st.lookupToken || 0;
      const r = await geocodeWithin(text);
      if ((st.placeVersion || 0) !== version || (st.lookupToken || 0) !== token) {
        if (button && st.codexPlacePress === press) button.textContent = "Use for Vision";
        return;
      }
      if (!r.ok || !r.results.length) {
        if (button) button.textContent = r.ok ? "Not found on the map" : "Lookup failed";
        return;
      }
      const best = r.results[0];
      setPlace(st, { label: best.label, lat: best.lat, lng: best.lng, source: "codex", query: text });
    }

    // A lookup that gives up after a while, so a stalled one can't hold anything back.
    async function geocodeWithin(q) {
      let timer;
      const r = await Promise.race([geocode(q), new Promise((res) => {
        timer = setTimeout(() => res({ ok: false, error: "no answer in time" }), site.lookupMs || LOOKUP_MS);
      })]);
      clearTimeout(timer);
      return r;
    }

    function geocode(q) {
      return browser.runtime.sendMessage({ type: "geocode", q }).catch((e) => ({ ok: false, error: e.message || String(e) }));
    }

    async function copy(text, button) {
      try {
        await navigator.clipboard.writeText(text);
        if (button) {
          const old = button.textContent;
          button.textContent = "Copied";
          setTimeout(() => (button.textContent = old), 1200);
        }
      } catch {
        if (button) button.textContent = "Copy failed";
      }
    }

    // The icon beside a name. Resolves to whether it reached the clipboard.
    // taxon: { id, name } when it's known; its name is what the form gets.
    async function copyName(st, name, taxon) {
      if (site.fillName) site.fillName(st, taxon ? taxon.name : name, taxon && taxon.id);
      try {
        await navigator.clipboard.writeText(name);
        return true;
      } catch {
        return false;
      }
    }

    // ------------------------------------------------------------ the taxon that fits them all

    // st.fit.picks: key -> { name, rank, ids, typed, on }: the names ticked on the
    // card, and those you added (typed), which stay listed when unticked. ids: the
    // ancestors' and its own, for one you added: two taxa can share name and rank.
    // rowIds: the same, for one you added that is ticked on Vision's own row.
    const pickKey = (p) => (p.ids ? `id|${p.ids[p.ids.length - 1]}` : `${p.rank}|${p.name}`);

    function pickName(st, p, on) {
      const { picks } = st.fit;
      const old = picks.get(pickKey(p));
      if (on || (old && old.typed)) picks.set(pickKey(p), Object.assign({}, old, p, { on }));
      else picks.delete(pickKey(p));
      return runFit(st);
    }

    async function runFit(st) {
      const names = [...st.fit.picks.values()].filter((p) => p.on).map(({ name, rank, ids, rowIds }) => ({ name, rank, ids: ids || rowIds }));
      const fit = (st.fit = { picks: st.fit.picks, status: names.length ? "running" : "idle", count: names.length });
      refresh(st, "fit");
      if (!names.length) return;
      const r = await ask({ type: "fitTaxon", names });
      if (st.fit !== fit) return; // another box since
      Object.assign(fit, r.ok ? { status: "done", data: r } : { status: "error", error: r.error });
      refresh(st, "fit");
    }

    const suggestTaxa = (q) => ask({ type: "suggestTaxa", q });

    // ------------------------------------------------------------ highlighted place

    // Where a highlight for this post may be: what the site says (its element,
    // checked to still show this post), else the post's element.
    // el: the element of the button pressed, when it has one (a post can show twice).
    function highlightScope(st, el) {
      const scope = site.highlightScope ? site.highlightScope(st, el) : el || st.unit;
      return scope && scope.isConnected ? scope : null;
    }

    // Text highlighted inside scope: on one line and 2 to 100 characters.
    // Anything else is a stray selection and is ignored.
    function selectionIn(scope) {
      if (!scope) return null;
      const sel = document.getSelection && document.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
      const raw = sel.toString().trim();
      if (!raw || /[\r\n]/.test(raw)) return null;
      const text = raw.replace(/\s+/g, " ");
      if (text.length < 2 || text.length > 100) return null;
      for (let i = 0; i < sel.rangeCount; i++) {
        if (!scope.contains(sel.getRangeAt(i).commonAncestorContainer)) return null;
      }
      return text;
    }

    // Text you highlighted in this post before pressing its button.
    const highlightedText = (st, el) => selectionIn(highlightScope(st, el));

    // Look the highlight up and make it this post's place, before the run that
    // follows, so its first request carries it. Resolves false when a newer
    // highlight or a place set by hand has taken over. Clicks with the same
    // highlight while it's looked up (Vision, then Codex) share the lookup, so
    // each still runs.
    function placeFromHighlight(st, text) {
      const pending = st.highlightLookup;
      if (pending && pending.text === text && pending.token === st.lookupToken) return pending.promise;
      dropLookup(st);
      const token = st.lookupToken;
      const promise = lookUpHighlight(st, text, token);
      const entry = { text, token, promise };
      st.highlightLookup = entry;
      // Shared only while pending: a later click with the same text looks it up again.
      const release = () => { if (st.highlightLookup === entry) st.highlightLookup = null; };
      promise.then(release, release);
      return promise;
    }

    async function lookUpHighlight(st, text, token) {
      st.placeLookup = { query: text, status: "looking" };
      refresh(st, "meta");
      let place = null;
      let failure = null;
      let others = [];
      const coords = root.FBVUi.parseCoords(text);
      if (coords) {
        place = { label: `${coords.lat}, ${coords.lng}`, lat: coords.lat, lng: coords.lng };
      } else {
        // A stalled lookup mustn't hold the run back: give up after a while.
        const r = await geocodeWithin(text);
        if (r && r.ok && r.results.length) {
          place = { label: r.results[0].label, lat: r.results[0].lat, lng: r.results[0].lng };
          others = r.results.slice(1); // "Santa Cruz" has many: offer the rest as one-click fixes
        }
        else failure = r && r.ok ? { status: "notfound" } : { status: "failed", error: (r && r.error) || "lookup failed" };
      }
      if (st.lookupToken !== token) return false;
      if (!place) {
        st.placeLookup = Object.assign({ query: text }, failure);
        refresh(st, "meta");
        return "failed";
      }
      st.placeLookup = null;
      st.placeAlternatives = others.length ? others.map((x) => ({ label: x.label, lat: x.lat, lng: x.lng, source: "highlight", query: text })) : null;
      const before = askedFor(st);
      placeChanged(st);
      st.place = Object.assign(place, { source: "highlight", query: text });
      st.placeCleared = false;
      refresh(st, "meta");
      refresh(st, "codex");
      if (askedFor(st) === before) return "same";
      rerunVisionIfShown(st);
      return "changed";
    }

    // highlight: text you highlighted in the post (see highlightedText), or null.
    async function clickTool(st, tool, highlight) {
      st.dismissed = false; // see act.closed
      syncGroupPlace(st); // the group's place may have changed since this post was decorated
      showCard(st);
      const cancels = st.codexCancels || 0;
      const looked = highlight ? await placeFromHighlight(st, highlight) : null;
      if (looked === false) return; // a newer highlight or a place set by hand took over
      if (tool === "codex" && (st.codexCancels || 0) !== cancels) return; // Codex was cancelled during the lookup
      const t = st[tool];
      // Codex is running or done with another place (another press got there
      // during the lookup): this press asked for the highlighted one, so run again.
      if (tool === "codex" && (looked === "changed" || looked === "same") && t.askedPlace !== undefined && t.askedPlace !== placeKey(st.place)) {
        stopCodex(st);
        runCodex(st);
        return;
      }
      if (t.unasked && t.status === "running") t.pressed = true; // if it can't be answered here, the site is asked after all
      if (t.status === "idle" || t.status === "error") ({ vision: runVision, codex: runCodex, dna: runDna })[tool](st);
    }

    const act = {
      clickTool, runVision, runCodex, runDna, updateDna, hasDna, cancelCodex, setPlace, clearPlace, cancelLookup, forgetGroupPlace,
      editPhotos, useCodexPlace, geocode, copy, copyName, pickKey, pickName, runFit, suggestTaxa, highlightedText, selectionIn,
      savedPlaces: () => prefs.savedPlaces,
      openOptions: () => browser.runtime.sendMessage({ type: "openOptions" }),
      // The card's × was pressed on this post: on iNaturalist it then stays closed
      // there until its button is pressed again.
      closed: (st) => { if (st) st.dismissed = true; },
      cardParent: () => (site.cardParent && site.cardParent()) || document.body,
      tag: site.tag || null,
      barNote: site.barNote || null,
    };

    function showCard(st) {
      if (!card) card = new root.FBVUi.Card(act);
      card.show(st);
      if (st.dna.status === "idle") runDna(st); // local and quick, so it needs no press of its own
    }

    // The post the open card shows, or null when the card is closed.
    const cardState = () => (card && card.host.isConnected ? card.st : null);

    const hideCard = () => card && card.hide();

    return { posts, act, refresh, newState, showCard, hideCard, cardState, lookLocally };
  }

  function today() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  root.FBVCore = { makeCore, today };
})(window);
