// iNaturalist: put the split button on the observation open in Identify's modal
// (or on an observation's own page), and keep the button and the card on the
// observation shown as you move with next/previous. The observation's photos,
// place, date and text come from the public API via the background page.
(function () {
  "use strict";

  const Inat = window.FBVInat;
  let current = null; // { id, modal, anchor } from the last scan
  const loading = new Map(); // obs id -> Promise
  const failedAt = new Map(); // obs id -> time of the last failed load
  const RETRY_MS = 15000;
  let shown = null; // { st, bar } for the bar we put in
  // Arrowing quickly through Identify shouldn't call the API for every observation
  // that flashes by: load one only after it has been open this long.
  const SETTLE_MS = 800;
  const SETTLE_OPEN_MS = 200; // with the card left open, when Vision is on this computer
  let seen = { id: null, at: 0 };
  let localUp = false; // the Vision on this computer is running
  let localAsked = { at: 0 }; // the latest question whether it is
  const LOCAL_FRESH_MS = 10000; // it can start or stop while you stay on an observation
  let lookAlong = true; // setting
  let cardOpen = false; // you left the card open on the observation shown last
  let skipOpen = null; // when skipping ahead: whether it was open before the press that opened it
  let arrived = { id: null, at: 0 };

  // Look up each observation you come to, without a press? Only with the card left
  // open, and only while the Vision on this computer answers.
  const looksAlong = () => lookAlong && localUp && cardOpen && !!(current && current.modal);

  function arrive(id) {
    if (arrived.id !== id) arrived = { id, at: Date.now() };
    else if (document.hidden || Date.now() - localAsked.at < LOCAL_FRESH_MS) return;
    const asked = (localAsked = { at: Date.now() });
    browser.runtime.sendMessage({ type: "localUp" }).catch(() => null).then((r) => {
      if (asked !== localAsked) return; // a later question's answer counts
      const was = localUp;
      localUp = !!(r && r.up);
      if (localUp !== was) schedule();
    });
  }

  // The card stays open on this observation, and Vision looks at it once it has been
  // open for a moment, not at every one that flashes by.
  function lookHere(st) {
    if (st.vision.status !== "idle" || st.vision.refused) return;
    const wait = arrived.at + SETTLE_OPEN_MS - Date.now();
    if (wait > 0) return void setTimeout(scanNow, wait);
    if (st.lookedAt === arrived.at) return; // once per visit
    st.lookedAt = arrived.at;
    core.lookLocally(st).then(() => {
      // Read the next one now, so the card needn't close while it loads.
      if (!looksAlong() || current.id !== st.info.obsId) return;
      const order = Inat.gridTiles(document).map((t) => t.id);
      const next = order[order.indexOf(current.id) + 1];
      if (next && order.includes(current.id) && !posts.has(`inat:${next}`)) load(next);
    });
  }

  // Before each Vision or Codex run, re-read the observation, so new IDs, comments
  // or photos added while you work in Identify reach Codex. The background page
  // caches each observation for 10 minutes, so this costs nothing in between.
  // A place you changed on the card is kept.
  async function reload(st) {
    let r;
    try {
      r = await browser.runtime.sendMessage({ type: "inatObservation", id: st.info.obsId });
    } catch {
      return;
    }
    if (!r || !r.ok || !r.info.photos.length) return; // keep what we had
    const old = st.info;
    st.info = r.info;
    if (!st.placeCleared && st.place === old.place) st.place = r.info.place || null;
    st.date = r.info.date || null;
  }

  // A name's copy icon: put it in the ID form, which Identify opens first if need be.
  // On an observation's own page the form is filled only if its tab is open.
  // While you're writing a comment the name is for that, so the form is left alone;
  // force (the v key, which copies nothing) fills it anyway. taxonId: the taxon to
  // pick, when it's known and not just its name.
  let fillPress = 0; // only the latest press may write
  async function fillName(st, name, force, taxonId) {
    const press = ++fillPress;
    const shownNow = () => {
      const cur = Inat.currentObservation(document, location);
      return cur && `inat:${cur.id}` === st.id ? cur : null;
    };
    let cur = shownNow();
    if (!cur || (!force && Inat.writingComment(cur.modal || document))) return;
    if (cur.modal && !Inat.idFormShown(cur.modal)) {
      if (!Inat.openIdForm(cur.modal)) return;
      for (let i = 0; i < 20 && !Inat.idFormShown(cur.modal); i++) {
        await new Promise((r) => setTimeout(r, 50));
        cur = shownNow();
        if (!cur || !cur.modal || press !== fillPress) return;
      }
      if (!Inat.idFormShown(cur.modal)) return;
    }
    const scope = cur.modal || document;
    if (!Inat.fillTaxonName(scope, name)) return;
    // Then pick it from iNaturalist's list, as ↓ and Enter would. Not at once: until
    // its own delay after typing (250 ms) is over, a pick would reopen the list.
    const box = document.activeElement;
    const typed = box.value;
    await new Promise((r) => setTimeout(r, 400));
    for (let i = 0; i < 100; i++) {
      // You typed, left the box, moved on or pressed another name: it's yours.
      if (press !== fillPress || !shownNow() || document.activeElement !== box || box.value !== typed) return;
      const choice = Inat.taxonChoice(document, name, taxonId);
      if (choice) return choice.click();
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  const core = window.FBVCore.makeCore({
    // A highlight counts only inside Identify's modal while it shows this
    // observation (React reuses the modal). On an observation's own page it's off.
    highlightScope: (st) => {
      const cur = Inat.currentObservation(document, location);
      return cur && cur.modal && `inat:${cur.id}` === st.id ? cur.modal : null;
    },
    // Identify's modal takes focus back from anything outside it, so the card's
    // inputs only work when the card lives inside the modal.
    cardParent: () => (current && current.modal) || document.body,
    reload,
    tag,
    fillName: (st, name, id) => fillName(st, name, false, id),
    changed: (st) => queueChanged(st),
    barNote: (st) => queueNote(st),
  });
  const { posts, act } = core;

  // ------------------------------------------------------------ skipping ahead

  // Starting Vision or Codex in Identify moves on to the next observation. The run
  // carries on, and once it has an answer the next → (or ›) opens that observation;
  // the → after that goes on from where you left off. Nothing moves without a press.
  // iNaturalist's own list isn't touched: a jump is a click on the observation's
  // tile in the grid behind the modal, and without that tile everything is as usual.
  // On a later page of results the tile is gone, but what a click on it did is kept
  // by inat-page.js, so an answer can still be opened there.
  let skipAhead = true; // setting
  const queue = new Map(); // obs id -> { st, starting, readyAt }: skipped, its answer not seen yet
  let readyCount = 0; // orders answers by when they came
  let detour = null; // { id, resume, last, seen }: an answer opened out of order; resume: the id to go on with (null: page done); seen: the answers opened since leaving off
  let held = null; // the last observation, where → has already said it's waiting
  // The observations you've seen, each once, in the order you last came to them. ←
  // and → go back and forth along it; from its end → goes on (see nextStep).
  let trail = []; // obs ids
  let pos = -1; // the one you're on
  const TRAIL_MAX = 200;
  const kept = new Set(); // obs ids inat-page.js can open without their tile
  let ourClick = false; // a ‹, › or tile we press ourselves
  let runningWanted = false;

  browser.storage.local.get(["skipAhead", "lookAlong"]).then((s) => {
    skipAhead = s.skipAhead !== false;
    lookAlong = s.lookAlong !== false;
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.lookAlong) lookAlong = changes.lookAlong.newValue !== false;
    if (area === "local" && changes.skipAhead) {
      skipAhead = changes.skipAhead.newValue !== false;
      if (skipAhead) return;
      // Off: → is iNaturalist's own at once. Runs still going finish on their observations.
      queue.clear();
      detour = held = null;
      trail = [];
      pos = -1;
      dropUnused();
      if (shown) shown.bar.update();
    }
  });

  const busy = (e) => e.starting > 0 || e.st.vision.status === "running" || e.st.codex.status === "running";

  function queueChanged(st) {
    const id = st.info.obsId;
    const e = queue.get(id);
    if (e) {
      if (busy(e)) e.readyAt = 0;
      else if (st.vision.status === "idle" && st.codex.status === "idle") queue.delete(id); // cancelled: nothing to come back to
      else if (!e.readyAt) e.readyAt = ++readyCount;
      seeAnswer();
    }
    if (shown && shown.st !== st) shown.bar.update();
  }

  // An answer on the observation you're looking at needn't come back.
  function seeAnswer() {
    const cur = Inat.currentObservation(document, location);
    const e = cur && queue.get(cur.id);
    if (e && !busy(e)) queue.delete(cur.id);
  }

  const ask = (target, type, id) => !target.dispatchEvent(new CustomEvent(type, { detail: id, bubbles: true, cancelable: true }));

  // Keep what a click on the observation's tile does, for when the tile is gone.
  function keep(id) {
    const tile = Inat.gridTiles(document).find((t) => t.id === id);
    if (tile && ask(tile.link, "fbv-keep", id)) kept.add(id);
  }

  // Let go of the ones neither the trail nor a run needs any more.
  function dropUnused() {
    const seen = new Set(trail);
    for (const id of kept) {
      if (seen.has(id) || queue.has(id)) continue;
      kept.delete(id);
      ask(document, "fbv-drop", id);
    }
  }

  const canOpen = (id) => kept.has(id) || Inat.gridTiles(document).some((t) => t.id === id);

  // You're on this observation. Reached along the trail it's already the current
  // one; any other way, it goes to the trail's end.
  function visit(id) {
    if (!skipAhead || trail[pos] === id) return;
    trail = trail.filter((t) => t !== id);
    trail.push(id);
    if (trail.length > TRAIL_MAX) trail.shift();
    pos = trail.length - 1;
    keep(id);
    dropUnused();
  }

  // One step back (-1) or forth (1) along the trail, past any that can't be opened.
  // False when it ends here.
  function flip(d, cur) {
    visit(cur.id);
    for (;;) {
      let id = trail[pos + d];
      if (!id && d < 0) {
        // Before the first one: the one before it on the page.
        const order = Inat.gridTiles(document).map((t) => t.id);
        id = order[order.indexOf(cur.id) - 1];
        if (id) {
          trail = [id, ...trail.filter((t) => t !== id)].slice(0, TRAIL_MAX);
          keep(id);
          dropUnused();
        }
      }
      if (!id) return false;
      pos = trail.indexOf(id);
      if (canOpen(id) && openObservation(id, cur)) {
        moved();
        return true;
      }
      trail = trail.filter((t) => t !== id);
      pos = trail.indexOf(cur.id);
    }
  }

  // What's queued that we can open: answers ready elsewhere (oldest first), and runs still going.
  function queued(curId, order) {
    const here = [...queue].filter(([id]) => order.includes(id) || kept.has(id));
    return {
      ready: here.filter(([id, e]) => id !== curId && e.readyAt).sort((a, b) => a[1].readyAt - b[1].readyAt).map(([id]) => id),
      waiting: here.filter(([, e]) => busy(e)).length,
    };
  }

  function queueNote(st) {
    if (!queue.size) return "";
    const id = st.info.obsId;
    const { ready, waiting } = queued(id, Inat.gridTiles(document).map((t) => t.id));
    const answers = (n) => `${n} answer${n === 1 ? "" : "s"}`;
    if (ready.length) return `${answers(ready.length)} ready${pos < trail.length - 1 ? ", once → is back where you left off" : ": press →"}`;
    if (!waiting) return "";
    return held === id ? `Waiting for ${answers(waiting)}. → again moves on.` : `${waiting} running`;
  }

  // Where → goes from here: { go: id }, { hold }, { finish }, or null for
  // iNaturalist's own next.
  function nextStep(cur) {
    const order = Inat.gridTiles(document).map((t) => t.id);
    const at = order.indexOf(cur.id);
    // Not on this page: an answer from an earlier one, after which → starts the page.
    if (!order.length || (at < 0 && !kept.has(cur.id))) return null;
    const { ready, waiting } = queued(cur.id, order);
    const from = detour && detour.id === cur.id ? detour : null; // looking at an answer that came back
    if (ready.length) {
      const back = from || { resume: order[at + 1] || null, last: order[order.length - 1], seen: [] };
      const seen = [...back.seen, ready[0]];
      let { resume } = back;
      while (seen.includes(resume)) resume = order[order.indexOf(resume) + 1] || null; // its turn is now
      return { go: ready[0], detour: { id: ready[0], resume, last: back.last, seen } };
    }
    if (from && order.includes(from.resume)) return { go: from.resume, detour: null };
    const atEnd = from ? from.resume === null : at === order.length - 1;
    if (atEnd && waiting && held !== cur.id) return { hold: true };
    if (from && atEnd && order.includes(from.last)) return { finish: from.last };
    return null;
  }

  // Not button.click(): inside a click() on the same button that does nothing.
  const press = (button) => button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

  function clickNav(button) {
    if (!button) return;
    ourClick = true;
    try {
      press(button);
    } finally {
      ourClick = false;
    }
  }

  const clickNext = (modal) => clickNav(Inat.navButtons(modal).next);

  // By ‹ or › when it's next to the one shown, else by its tile. False if it can't be opened.
  function openObservation(id, cur) {
    const order = Inat.gridTiles(document).map((t) => t.id);
    const at = order.indexOf(cur.id);
    const { prev, next } = Inat.navButtons(cur.modal);
    const button = at < 0 ? null : order[at + 1] === id ? next : order[at - 1] === id ? prev : null;
    if (!button) return openTile(id, cur.modal);
    clickNav(button);
    return true;
  }

  // False when it can't be opened.
  function openTile(id, modal) {
    const tile = Inat.gridTiles(document).find((t) => t.id === id);
    const { prev } = Inat.navButtons(modal);
    if (!tile) {
      if (!ask(document, "fbv-open", id)) {
        // Can't be opened after all: forget it, so → works as usual.
        kept.delete(id);
        queue.delete(id);
        return false;
      }
      clickNav(prev); // empties the comment box, see below; from here it leads nowhere
      return true;
    }
    // Unlike the arrows, a tile leaves a half-typed comment in the box, where it
    // would sit on the wrong observation. ‹ empties it, and never ends the page.
    // The tile is a link to a new tab; iNaturalist stops that, and so do we.
    const noTab = (e) => e.preventDefault();
    ourClick = true;
    try {
      if (prev) press(prev);
      window.addEventListener("click", noTab, { once: true });
      tile.link.click();
    } finally {
      window.removeEventListener("click", noTab);
      ourClick = false;
    }
    return true;
  }

  function take(step, cur) {
    if (step.hold) {
      held = cur.id;
      if (shown) shown.bar.update();
      return;
    }
    if (step.finish) {
      detour = null;
      openTile(step.finish, cur.modal);
      const now = Inat.currentObservation(document, location);
      if (now && now.modal) clickNext(now.modal); // iNaturalist's "finished" box
    } else {
      detour = openTile(step.go, cur.modal) ? step.detour : null;
    }
    moved();
  }

  // Show the new observation's button and card now, not at the next scan.
  function moved() {
    held = null;
    seeAnswer();
    if (!runningWanted) scan();
  }

  // Can we leave this observation and come back to it?
  function canSkip(cur) {
    if (!cur || !cur.modal) return false;
    const { prev, next } = Inat.navButtons(cur.modal);
    return !!(prev && next) && canOpen(cur.id);
  }

  const closed = act.closed;
  act.closed = (st) => {
    cardOpen = false;
    closed(st);
  };

  // The button and the keys. (Run on the card stays on the observation.)
  const clickTool = act.clickTool;
  act.clickTool = async (st, tool, highlight) => {
    const id = st.info.obsId;
    const t = st[tool];
    const starts = tool !== "dna" && (t.status === "idle" || t.status === "error" || (t.status === "running" && t.unasked && !t.pressed));
    const cur = Inat.currentObservation(document, location);
    const here = !!cur && cur.id === id;
    const wasOpen = !!core.cardState();
    // Not here any more: the second of two keys pressed before it loaded.
    if (!skipAhead || !starts || !(here ? canSkip(cur) : queue.has(id))) return clickTool(st, tool, highlight);
    const e = queue.get(id) || { st, starting: 0, readyAt: 0 };
    queue.set(id, e);
    e.starting++; // a highlighted place is looked up before the run starts
    e.readyAt = 0;
    const started = clickTool(st, tool, highlight).finally(() => {
      e.starting--;
      queueChanged(st);
    });
    // The Vision on this computer answers in a moment: stay and see it. If you move on
    // first, it comes back like the others.
    if (here && tool === "vision" && localUp && !FBVVision.notLocal(st.info)) return started;
    if (here) {
      visit(id);
      keep(id);
      const step = pos < trail.length - 1 ? null : nextStep(cur);
      if (!step || !step.hold) skipOpen = wasOpen;
      if (!step && flip(1, cur)) {
        // you had gone back: on to the one after it
      } else if (!step) {
        clickNext(cur.modal);
        moved();
      } else if (!step.hold) {
        take(step, cur);
      } // the last one, with nothing else ready: stay on it
    }
    return started;
  };

  // ← → (Identify acts on their keyup) and the ‹ › buttons.
  function onMove(e, d) {
    const cur = Inat.currentObservation(document, location);
    if (!skipAhead || !cur || !cur.modal) return;
    if (!flip(d, cur)) {
      const step = d > 0 && (queue.size || (detour && detour.id === cur.id)) ? nextStep(cur) : null;
      if (!step) return;
      take(step, cur);
    }
    e.stopPropagation();
    e.preventDefault();
  }

  // Opening a tile (the way back in after closing) ends a detour: from there → is as
  // usual, even on the answer itself. Going back doesn't: → returns to it.
  window.addEventListener("keyup", (e) => {
    if ((e.key !== "ArrowRight" && e.key !== "ArrowLeft") || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || typing(e)) return;
    onMove(e, e.key === "ArrowRight" ? 1 : -1);
  }, true);
  window.addEventListener("click", (e) => {
    if (ourClick || !e.target.closest) return;
    const nav = e.target.closest(".ObservationModal .nav-buttons .nav-button");
    const cur = Inat.currentObservation(document, location);
    if (cur && cur.modal) visit(cur.id); // before the click leaves it
    if (nav) {
      if (!nav.classList.contains("close-button")) onMove(e, nav.classList.contains("next") ? 1 : -1);
    } else if (e.target.closest(".ObservationsGrid")) detour = null;
  }, true);

  function load(id) {
    if (loading.has(id)) return;
    if (Date.now() - (failedAt.get(id) || 0) < RETRY_MS) return;
    const p = browser.runtime.sendMessage({ type: "inatObservation", id })
      .catch((e) => ({ ok: false, error: e.message || String(e) }))
      .then((r) => {
        loading.delete(id);
        if (!r || !r.ok) {
          failedAt.set(id, Date.now());
          console.warn("iNat Vision: couldn't load observation", id, r && r.error);
        } else if (!r.info.photos.length) {
          failedAt.set(id, Infinity); // no photos (sounds only): no button
        } else {
          core.newState(r.info, null);
        }
        if (looksAlong()) scanNow();
        else schedule();
      });
    loading.set(id, p);
  }

  function removeBar() {
    if (shown) {
      shown.bar.host.remove();
      shown.st.bars.delete(shown.bar);
    }
    shown = null;
  }

  function placeBar(st) {
    const bar = window.FBVUi.createBar(st, act);
    if (current.anchor) {
      current.anchor.append(bar.host); // last child: React leaves it alone
    } else {
      Object.assign(bar.host.style, { position: "fixed", right: "16px", bottom: "16px", zIndex: "2147482000" });
      document.body.append(bar.host);
    }
    st.bars.add(bar);
    shown = { st, bar };
    const [v, c] = bar.host.shadowRoot.querySelectorAll(".split button");
    if (v) v.title += " · key: v (again: put its top species in the ID form)";
    if (c) c.title += " · key: Shift+C";
  }

  function scan() {
    current = Inat.currentObservation(document, location);
    if (skipOpen !== null) cardOpen = skipOpen;
    else if (core.cardState()) cardOpen = true;
    skipOpen = null;
    if (!current) {
      wanted = null;
      return removeBar();
    }
    if (held !== current.id) held = null;
    seeAnswer();
    if (current.modal) {
      visit(current.id);
      arrive(current.id);
    }
    const st = posts.get(`inat:${current.id}`);
    if (wanted && wanted.id !== current.id) wanted = null; // moved on before it loaded
    if (!st) {
      // A shortcut was pressed: no need to wait for the observation to settle.
      if (wanted) load(current.id);
      removeBar(); // never leave the previous observation's button up
      // Nor its card: its result and Copy comment would sit beside the wrong
      // observation while this one loads, or for good if it fails to load.
      if (core.cardState()) core.hideCard();
      const settle = looksAlong() ? SETTLE_OPEN_MS : SETTLE_MS;
      if (seen.id !== current.id) {
        seen = { id: current.id, at: Date.now() };
        setTimeout(looksAlong() ? scanNow : schedule, settle + 50);
      } else if (Date.now() - seen.at >= settle) {
        load(current.id);
      }
      return;
    }
    st.unit = current.modal;
    const wantParent = current.anchor || document.body;
    if (!shown || shown.st !== st || !shown.bar.host.isConnected || shown.bar.host.parentElement !== wantParent) {
      removeBar();
      placeBar(st);
    }
    // Next/previous in Identify: the card shows only on observations where Vision
    // or Codex has run (or is running), so flipping back to one brings its result
    // back, and an observation you haven't asked about shows just the button.
    // A card closed with × stays closed on that observation until its button is
    // pressed again. With Vision on this computer, a card left open stays open, and
    // each observation is looked up as you come to it (lookHere).
    if (wanted) {
      const { tools } = wanted;
      wanted = null;
      runningWanted = true;
      try {
        for (const { tool, highlight } of tools.values()) act.clickTool(st, tool, highlight);
      } finally {
        runningWanted = false;
      }
      const now = Inat.currentObservation(document, location);
      if (!now || now.id !== current.id) return scan(); // skipped ahead
    }
    const cardSt = core.cardState();
    if (cardSt !== st) {
      if ((hasRun(st) || looksAlong()) && !st.dismissed) core.showCard(st);
      else if (cardSt) core.hideCard();
    }
    cardOpen = core.cardState() === st;
    if (looksAlong()) lookHere(st);
    window.FBVUi.syncTheme(document);
  }

  // ------------------------------------------------------------ tagging

  // The card's T: @mention, in the text box you're writing in, everyone who commented on or
  // identified the observation, except you and anyone whose standing ID is already
  // your name or finer. Your name is the taxon chosen in the ID form, or, when none
  // is chosen, your latest ID. Only adds text; you post it yourself.
  let tagPress = 0; // only the latest press of T may write
  let lastFocus = null; // the text box you were last in (Inat.boxFocus)

  document.addEventListener("focusin", (e) => {
    const cur = Inat.currentObservation(document, location);
    lastFocus = (cur && Inat.boxFocus(cur.modal || document, e.target)) || lastFocus;
  }, true);

  async function tag(st) {
    const press = ++tagPress;
    const shownNow = () => {
      const cur = Inat.currentObservation(document, location);
      return cur && `inat:${cur.id}` === st.id ? cur : null;
    };
    let cur = shownNow();
    if (!cur) return "This isn't the observation shown.";
    const me = Inat.currentUser(document);
    if (!me) return "Sign in to iNaturalist first.";
    // Editing an ID or comment you've posted: the mentions go there, and a name
    // chosen in the form for a new ID isn't what that text is about.
    const active = Inat.activeBox(cur.modal || document, lastFocus);
    const editing = Inat.editBoxes(cur.modal || document).includes(active) ? active : null;
    const proposing = editing ? null : Inat.proposedTaxon(cur.modal || document);
    let r;
    try {
      // Fresh, so an ID or comment added a moment ago counts.
      r = await browser.runtime.sendMessage({ type: "inatObservation", id: st.info.obsId, fresh: true });
    } catch (e) {
      r = { ok: false, error: e.message || String(e) };
    }
    if (!r || !r.ok) return `Couldn't load the observation (${(r && r.error) || "no answer"}).`;
    if (!(cur = shownNow())) return "This isn't the observation shown.";
    if (editing && !Inat.editBoxes(cur.modal || document).includes(editing)) return "The text box was closed. Press T again.";
    const target = proposing || Inat.lastTaxonOf(r.info.activity, me);
    if (!target) return editing ? "You have no standing ID here to compare with. Add one first." : "Choose a name in the ID form first.";
    // Named in the note, so an ID saved too recently to be in the API (and so an
    // older name used instead) shows before you post.
    const logins = Inat.mentionTargets(r.info.activity, me, target.id);
    if (!logins.length) return `Everyone has said ${target.name}.`;
    const scope = cur.modal || document;
    let box = editing || Inat.commentBox(scope);
    if (!box && Inat.openCommentBox(scope)) {
      for (let i = 0; i < 10 && !box; i++) {
        await new Promise((res) => setTimeout(res, 100));
        if (!shownNow()) return "This isn't the observation shown.";
        box = Inat.commentBox(scope);
      }
    }
    if (!box) return "Open the comment box first.";
    // Identify reuses its modal for the next observation: don't write one
    // observation's names into another's draft.
    if (!shownNow() || !box.isConnected || !scope.contains(box)) return "This isn't the observation shown.";
    // The mentions and the note must be about the name chosen when T was pressed.
    const nowPicked = editing ? null : Inat.proposedTaxon(scope);
    if (((proposing && proposing.id) || null) !== ((nowPicked && nowPicked.id) || null)) return "The chosen name changed. Press T again.";
    // A later press read the observation again; its answer wins, even if this one finished last.
    if (press !== tagPress) return null;
    const n = Inat.addMentions(box, logins);
    return n ? `Tagged ${n} who haven't said ${target.name}.` : `Already tagged for ${target.name}.`;
  }

  const hasRun = (st) => [st.vision, st.codex, st.dna].some((t) => t.status !== "idle");

  // ------------------------------------------------------------ keyboard

  // v opens Vision and Shift+C (capital C) opens Codex on the observation shown,
  // like pressing the button. With Vision's answer on the card, v puts its top
  // species in the ID form instead. Identify never sees either key, so lower-case c
  // still comments, but its "Leaves" annotation keys (v n, v b, v g, v c) no
  // longer work: otherwise v then c, pressed quickly, would add "Colored Leaves"
  // instead of opening the comment box.
  let wanted = null; // { id, tools: Map "tool|highlight" -> { tool, highlight } } pressed before the observation had loaded

  function typing(e) {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (!t || t.nodeType !== 1) return false;
    if (t.isContentEditable) return true;
    const tag = t.tagName;
    // The closed card hides its input from the window capture listener.
    if (tag === "FBV-CARD") return true;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") return !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(t.type || "");
    return false;
  }

  // trusted: a real key press, which may send what you highlighted.
  function openTool(tool, trusted) {
    current = Inat.currentObservation(document, location);
    if (!current) return;
    const highlight = trusted && current.modal ? act.selectionIn(current.modal) : null;
    const st = posts.get(`inat:${current.id}`);
    if (st) {
      const top = tool === "vision" && !highlight && st.vision.status === "done" && core.cardState() === st
        ? FBVVision.view(st.vision.data).species[0] : null;
      if (top) fillName(st, top.name, true);
      else act.clickTool(st, tool, highlight);
    } else {
      // Run it once the observation has loaded; v then Shift+C runs both.
      // Each press keeps its own highlight (or none); a new highlight retires the
      // presses made with a different one, as it does once loaded.
      if (!wanted || wanted.id !== current.id) wanted = { id: current.id, tools: new Map() };
      // Each press is its own request, keyed by tool and highlight.
      if (highlight) for (const [k, e] of wanted.tools) if (e.highlight && e.highlight !== highlight) wanted.tools.delete(k);
      wanted.tools.set(`${tool}|${highlight || ""}`, { tool, highlight });
      load(current.id);
    }
  }

  const TOOL_KEYS = { v: "vision", C: "codex" };

  function ourKey(e) {
    if (!(e.key in TOOL_KEYS) || e.ctrlKey || e.altKey || e.metaKey || typing(e)) return false;
    // Shift+C, not Caps Lock's C: Caps Lock then c is still Identify's comment key.
    if (e.key === "C" && !e.shiftKey) return false;
    return !!Inat.currentObservation(document, location);
  }

  let keyDown = null; // our key, while it's held
  // Identify (Mousetrap) listens to keypress and keyup as well as keydown.
  for (const type of ["keydown", "keypress", "keyup"]) {
    window.addEventListener(type, (e) => {
      // v can move the focus to the species box: held down, it mustn't type there.
      const held = type === "keydown" && e.repeat && e.key === keyDown;
      if (type === "keyup" || (type === "keydown" && !e.repeat)) keyDown = null;
      if (!held && !ourKey(e)) return;
      if (type === "keydown") keyDown = e.key;
      e.stopPropagation();
      e.preventDefault();
      if (type === "keydown" && !e.repeat) openTool(TOOL_KEYS[e.key], window.FBVUi.trusted(e));
    }, true);
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      scanNow();
    }, 250);
  }

  function scanNow() {
    try {
      scan();
    } catch (e) {
      console.warn("iNat Vision:", e);
    }
  }

  const ours = (n) => n.nodeName === "FBV-BAR" || n.nodeName === "FBV-CARD";
  new MutationObserver((muts) => {
    if (muts.every((m) => m.type === "childList" && m.removedNodes.length === 0 && [...m.addedNodes].every(ours))) return;
    schedule();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
  setInterval(schedule, 2000);
  schedule();
  console.info("iNat Vision: loaded on", location.href);
})();
