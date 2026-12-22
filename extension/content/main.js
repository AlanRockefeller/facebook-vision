// Facebook: find photo posts as Facebook renders them and add the split button.
// The per-post state and the actions live in core.js.
(function () {
  "use strict";

  const Dom = window.FBVDom;
  const unitIds = new WeakMap(); // post element -> postId

  // Re-read the post (Facebook may have loaded more, or "See more" expanded).
  async function reload(st, expand) {
    if (!st.unit || !st.unit.isConnected) return;
    // Facebook can recycle a feed element while a rerun is queued.
    if (expand && Dom.postInfo(st.unit).postId !== st.id) return;
    if (expand && Dom.expandSeeMore(st.unit)) await sleep(600);
    const info = Dom.postInfo(st.unit);
    if (info.postId === st.id && info.photos.length) {
      // Keep the edited set fixed, even if Facebook loads more photos.
      if (st.originalPhotos) info.photos = st.info.photos;
      st.info = info;
      // The post's date replaces the "today" fallback, or fills an empty date,
      // but never a date you set or cleared on the card.
      if (info.date && (st.dateFrom === "today" || (!st.date && st.dateFrom !== "you"))) {
        st.date = info.date;
        st.dateFrom = "post";
      }
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const core = window.FBVCore.makeCore({
    reload,
    // A highlight counts only in the post's element while it still shows this
    // post: read its id now, since Facebook recycles feed elements.
    highlightScope: (st, el) => {
      const unit = el || st.unit; // the pressed button's own post element (the post can also be open in a popup)
      return unit && unit.isConnected && Dom.postInfo(unit).postId === st.id ? unit : null;
    },
  });
  const { posts, act } = core;

  function stateFor(unit) {
    const info = Dom.postInfo(unit);
    if (!info.postId || !info.photos.length) return null;
    return core.newState(info, unit);
  }

  // ------------------------------------------------------------ decorate loop

  let lastReport = "";
  function decorate() {
    const units = Dom.findPhotoPosts(document);
    let added = 0;
    for (const unit of units) {
      const known = unitIds.get(unit);
      if (known) {
        const st = posts.get(known);
        if (st && [...st.bars].some((b) => b.host.isConnected && unit.contains(b.host))) continue;
      }
      const st = stateFor(unit);
      if (!st) continue;
      unitIds.set(unit, st.id);
      const anchor = Dom.barAnchor(unit, Dom.postPhotos(unit));
      const bar = window.FBVUi.createBar(st, act, unit);
      try {
        if (anchor && anchor.parentElement) anchor.parentElement.insertBefore(bar.host, anchor);
        else unit.prepend(bar.host);
      } catch {
        continue;
      }
      st.bars.add(bar);
      added++;
    }
    const report = `${units.length} photo posts, ${document.querySelectorAll("fbv-bar").length} buttons`;
    if (added || report !== lastReport) console.info(`Facebook Vision: ${report} (${added} added)`);
    lastReport = report;
    window.FBVUi.syncTheme(document);
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(() => requestAnimationFrame(() => {
      pending = false;
      try {
        decorate();
      } catch (e) {
        console.warn("Facebook Vision:", e);
      }
    }), 400);
  }

  const ours = (n) => n.nodeName === "FBV-BAR" || n.nodeName === "FBV-CARD";
  function start() {
    new MutationObserver((muts) => {
      // Ignore batches that only add our own elements; removals always count
      // (React may have thrown our buttons away).
      if (muts.every((m) => m.removedNodes.length === 0 && [...m.addedNodes].every(ours))) return;
      schedule();
    }).observe(document.body, { childList: true, subtree: true });
    schedule();
    // Safety net for re-renders that replace nodes without us noticing.
    setInterval(schedule, 3000);
  }

  console.info("Facebook Vision: loaded on", location.href);
  // Facebook renders the feed on its server, then React takes it over in the
  // browser. Touching the DOM before that finishes makes React throw it away
  // (React error #418). Wait for the page to finish loading, then a little more.
  const begin = () => setTimeout(start, 2000);
  if (document.readyState === "complete") begin();
  else window.addEventListener("load", begin, { once: true });
})();
