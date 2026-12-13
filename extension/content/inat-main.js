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
  let seen = { id: null, at: 0 };
  // The card was open when Identify moved on to an observation we hadn't loaded:
  // it's hidden while that loads, and comes back on the new observation.
  let followCard = false;

  // Before each Vision or Codex run, re-read the observation, so new IDs, comments
  // or photos added while you work in Identify reach Codex. The background page
  // caches each observation for 10 minutes, so this costs nothing in between.
  // A place or date you changed on the card is kept.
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
    if (st.dateFrom === "observed" || (!st.date && st.dateFrom !== "you")) {
      st.date = r.info.date || null;
      st.dateFrom = r.info.date ? "observed" : null;
    }
  }

  const core = window.FBVCore.makeCore({
    // Identify's modal takes focus back from anything outside it, so the card's
    // inputs only work when the card lives inside the modal.
    cardParent: () => (current && current.modal) || document.body,
    reload,
  });
  const { posts, act } = core;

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
        schedule();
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
  }

  function scan() {
    current = Inat.currentObservation(document, location);
    if (!current) {
      followCard = false;
      return removeBar();
    }
    const st = posts.get(`inat:${current.id}`);
    if (!st) {
      removeBar(); // never leave the previous observation's button up
      // Nor its card: its result and Copy comment would sit beside the wrong
      // observation while this one loads, or for good if it fails to load.
      if (core.cardState()) {
        core.hideCard();
        followCard = true;
      }
      if (seen.id !== current.id) {
        seen = { id: current.id, at: Date.now() };
        setTimeout(schedule, SETTLE_MS + 50);
      } else if (Date.now() - seen.at >= SETTLE_MS) {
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
    // Next/previous in Identify: an open card follows to the new observation.
    const cardSt = core.cardState();
    if (followCard || (cardSt && cardSt !== st)) core.showCard(st);
    followCard = false;
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      try {
        scan();
      } catch (e) {
        console.warn("iNat Vision:", e);
      }
    }, 250);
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
