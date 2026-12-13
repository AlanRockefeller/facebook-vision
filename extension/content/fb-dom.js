// Everything the extension knows about Facebook's page structure lives here, so a
// Facebook redesign means changing this one file. Facebook's class names are
// obfuscated and change constantly; we match on roles, data attributes, link shapes
// and image sizes instead.
(function (root) {
  "use strict";

  const PHOTO_MIN = 120; // px: smaller images are avatars, emoji, reactions
  const MESSAGE_SEL = [
    '[data-ad-rendering-role="story_message"]',
    '[data-ad-comet-preview="message"]',
    '[data-ad-preview="message"]',
  ].join(",");
  const HEADER_SEL = 'h2, h3, h4, [data-ad-rendering-role="profile_name"]';
  const POST_PATH = /\/(posts|permalink)\/|story_fbid=|multi_permalinks=|\/photo\/?\?fbid=|\/photos\//;

  function isFbImageUrl(src) {
    if (!src) return false;
    try {
      const u = new URL(src, "https://www.facebook.com/");
      return /(^|\.)fbcdn\.net$/.test(u.hostname) || /^scontent/.test(u.hostname);
    } catch {
      return false;
    }
  }

  function imgSize(img) {
    let w = 0, h = 0;
    if (img.getBoundingClientRect) {
      const r = img.getBoundingClientRect();
      w = r.width; h = r.height;
    }
    w = Math.max(w, Number(img.getAttribute("width")) || 0);
    h = Math.max(h, Number(img.getAttribute("height")) || 0);
    return { w, h };
  }

  function isPhotoImg(img) {
    if (!isFbImageUrl(img.currentSrc || img.getAttribute("src"))) return false;
    if (img.closest("svg")) return false;
    const { w, h } = imgSize(img);
    return w >= PHOTO_MIN && h >= PHOTO_MIN;
  }

  function isCommentArticle(el) {
    const label = el.getAttribute("aria-label") || "";
    if (/^(comment|reply)\b/i.test(label)) return true;
    const outer = el.parentElement && el.parentElement.closest('[role="article"]');
    return !!outer;
  }

  function isPermalinkUrl(loc) {
    return POST_PATH.test((loc.pathname || "") + (loc.search || ""));
  }

  // The post that contains `el`, or null if `el` is in a comment, a story tray,
  // a cover photo or anything else that isn't a post.
  function postUnitOf(el, loc) {
    loc = loc || root.location;
    for (let node = el.parentElement; node && node.tagName !== "BODY"; node = node.parentElement) {
      const role = node.getAttribute("role");
      if (role === "article") return isCommentArticle(node) ? null : node;
      if (node.hasAttribute("aria-posinset")) return node;
      const parentRole = node.parentElement && node.parentElement.getAttribute("role");
      if (parentRole === "feed") return node;
      if (role === "dialog" || role === "main") {
        // A post opened on its own page or in a popup. Elsewhere in main (group
        // cover photos, story trays) there is no post.
        if (node.querySelector('[role="feed"]')) return null;
        if (role === "dialog" ? !!node.querySelector(MESSAGE_SEL) : isPermalinkUrl(loc)) return node;
        return null;
      }
      if (role === "feed") return null;
    }
    return null;
  }

  function findPhotoPosts(doc, loc) {
    const units = new Set();
    for (const img of doc.querySelectorAll("img")) {
      if (!isPhotoImg(img)) continue;
      const unit = postUnitOf(img, loc);
      if (unit) units.add(unit);
    }
    return [...units];
  }

  function postPhotos(unit, loc) {
    const seen = new Set();
    const out = [];
    for (const img of unit.querySelectorAll("img")) {
      if (!isPhotoImg(img) || postUnitOf(img, loc) !== unit) continue;
      const src = img.currentSrc || img.getAttribute("src");
      const key = photoKey(src);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ src, el: img });
    }
    return out;
  }

  function photoKey(src) {
    try {
      return new URL(src).pathname.split("/").pop();
    } catch {
      return src;
    }
  }

  function messageEl(unit) {
    for (const el of unit.querySelectorAll(MESSAGE_SEL)) {
      const art = el.closest('[role="article"]');
      if (!art || art === unit || !isCommentArticle(art)) return el;
    }
    return null;
  }

  function cleanText(text) {
    return (text || "")
      .replace(/ /g, " ")
      .replace(/\s*(…\s*)?See more\s*$/i, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function textOf(el) {
    if (!el) return "";
    // innerText keeps line breaks, but jsdom has none; fall back to textContent.
    return cleanText(typeof el.innerText === "string" && el.innerText ? el.innerText : el.textContent);
  }

  // Click the post's own "See more" so the whole text is in the page. Returns
  // true when it clicked (the caller then waits a moment before reading).
  function expandSeeMore(unit) {
    const msg = messageEl(unit);
    if (!msg) return false;
    for (const b of msg.querySelectorAll('[role="button"]')) {
      if (/^see more$/i.test((b.textContent || "").trim())) {
        b.click();
        return true;
      }
    }
    return false;
  }

  function comments(unit, max) {
    const out = [];
    for (const art of unit.querySelectorAll('[role="article"]')) {
      if (art === unit || !isCommentArticle(art)) continue;
      const parts = [];
      for (const d of art.querySelectorAll('div[dir="auto"], span[dir="auto"]')) {
        if (d.closest('[role="article"]') !== art) continue; // a reply's text: it's listed on its own
        if (d.parentElement && d.parentElement.closest('[dir="auto"]') && art.contains(d.parentElement.closest('[dir="auto"]'))) continue;
        const t = cleanText(d.textContent);
        if (t) parts.push(t);
      }
      const label = (art.getAttribute("aria-label") || "").replace(/^(comment|reply) by\s+/i, "").replace(/\s+\d.*$/, "");
      const body = parts.join(" ").trim();
      if (body) out.push(label ? `${label}: ${body}` : body);
      if (out.length >= (max || 10)) break;
    }
    return out;
  }

  function hiddenCount(unit, photos) {
    if (!photos.length) return 0;
    let n = 0;
    const area = commonAncestor(photos.map((p) => p.el)) || unit;
    for (const el of area.querySelectorAll("div, span")) {
      if (el.children.length) continue;
      const m = /^\+\s?(\d{1,3})$/.exec((el.textContent || "").trim());
      if (m) n = Math.max(n, Number(m[1]));
    }
    return n;
  }

  function commonAncestor(els) {
    if (!els.length) return null;
    let a = els[0].parentElement;
    while (a && !els.every((e) => a.contains(e))) a = a.parentElement;
    return a;
  }

  // Where to put the button bar: just above the photos, outside any link, below
  // the header and the post text.
  function barAnchor(unit, photos) {
    if (!photos.length) return null;
    const stopAt = [messageEl(unit), ...unit.querySelectorAll(HEADER_SEL)].filter(Boolean);
    let block = commonAncestor(photos.map((p) => p.el)) || photos[0].el;
    if (block === unit) return null;
    while (block.parentElement && block.parentElement !== unit) {
      const parent = block.parentElement;
      if (stopAt.some((s) => parent.contains(s))) break;
      block = parent;
    }
    const link = block.closest("a");
    if (link && unit.contains(link)) block = link;
    return block;
  }

  function groupOf(unit, loc, doc) {
    let groupId = "", groupName = "";
    const re = /\/groups\/([^/?#]+)\/?(?:$|\?)/;
    for (const a of unit.querySelectorAll('a[href*="/groups/"]')) {
      const href = a.getAttribute("href") || "";
      let path;
      try {
        path = new URL(href, "https://www.facebook.com/").pathname;
      } catch {
        continue;
      }
      const m = re.exec(path);
      const name = (a.textContent || "").trim();
      if (m && name) {
        groupId = m[1];
        groupName = name;
        break;
      }
    }
    if (!groupId) {
      const m = /\/groups\/([^/?#]+)/.exec(loc.pathname || "");
      if (m) {
        groupId = m[1];
        const title = ((doc && doc.title) || "").replace(/^\(\d+\)\s*/, "").replace(/\s*\|\s*Facebook\s*$/i, "").trim();
        if (title && !/^facebook$/i.test(title)) groupName = title;
      }
    }
    return { groupId, groupName };
  }

  function postIdOf(unit, loc, photos) {
    const tries = [
      [/\/posts\/([\w]+)/, ""],
      [/\/permalink\/(\d+)/, ""],
      [/[?&]story_fbid=([\w]+)/, ""],
      [/[?&]multi_permalinks=(\d+)/, ""],
      [/[?&]set=(?:pcb|gm)\.(\d+)/, ""],
    ];
    // The post's own links (its timestamp, its photos) come first. Links in the
    // message text may point at other posts, so they're only a fallback.
    const msg = messageEl(unit);
    const hrefs = [];
    const quoted = [];
    for (const a of unit.querySelectorAll("a[href]")) {
      const art = a.closest('[role="article"]');
      if (art && art !== unit && isCommentArticle(art)) continue;
      const href = a.getAttribute("href");
      if (/comment_id=/.test(href)) continue;
      (msg && msg.contains(a) ? quoted : hrefs).push(href);
    }
    // The page URL names this post only when the post is the page (or the popup):
    // a feed under ?multi_permalinks= or behind a photo viewer has many posts.
    const role = unit.getAttribute("role");
    if ((role === "main" || role === "dialog") && isPermalinkUrl(loc)) hrefs.unshift((loc.pathname || "") + (loc.search || ""));
    for (const list of [hrefs, quoted]) {
      for (const [re] of tries) {
        for (const h of list) {
          const m = re.exec(h);
          if (m) return m[1];
        }
      }
    }
    for (const h of hrefs) {
      const m = /[?&]fbid=(\d+)/.exec(h);
      if (m) return "photo" + m[1];
    }
    if (photos.length) return "img" + hash(photoKey(photos[0].src));
    return "";
  }

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

  // Calendar days, not 24-hour steps: a day across a daylight-saving change isn't 24 h.
  function daysBefore(now, n) {
    const d = new Date(now.getTime());
    d.setDate(d.getDate() - n);
    return d;
  }

  function ymd(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // Facebook's timestamps: "Just now", "5m", "3h", "2d", "1w", "Yesterday at 5:01 PM",
  // "Monday at 9:00 AM", "December 3 at 5:00 PM", "December 3", "3 December 2024".
  // Returns YYYY-MM-DD, or null when the text isn't a timestamp. Never guesses.
  function parseFbDate(text, now) {
    now = now || new Date();
    const t = (text || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!t || t.length > 60) return null;
    if (/^just now$/.test(t)) return ymd(now);
    let m = /^(\d{1,3}) ?(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|wks|weeks?)( ago)?$/.exec(t);
    if (m) {
      const n = Number(m[1]);
      const unit = m[2][0];
      if (unit === "m" || unit === "h") return ymd(new Date(now.getTime() - n * (unit === "m" ? 60e3 : 3600e3)));
      return ymd(daysBefore(now, unit === "w" ? 7 * n : n));
    }
    if (/^yesterday\b/.test(t)) return ymd(daysBefore(now, 1));
    m = /^(sunday|monday|tuesday|wednesday|thursday|friday|saturday) at\b/.exec(t);
    if (m) {
      let back = (now.getDay() - DAYS.indexOf(m[1]) + 7) % 7;
      if (back === 0) back = 7;
      return ymd(daysBefore(now, back));
    }
    const mon = "(" + MONTHS.join("|") + ")";
    let day, month, year;
    m = new RegExp("^" + mon + " (\\d{1,2})(?:, (\\d{4}))?(?: at .*)?$").exec(t);
    if (m) [month, day, year] = [MONTHS.indexOf(m[1]), Number(m[2]), m[3] && Number(m[3])];
    if (!m) {
      m = new RegExp("^(\\d{1,2}) " + mon + "(?: (\\d{4}))?(?: at .*)?$").exec(t);
      if (m) [day, month, year] = [Number(m[1]), MONTHS.indexOf(m[2]), m[3] && Number(m[3])];
    }
    if (!m || day < 1 || day > 31) return null;
    if (!year) {
      year = now.getFullYear();
      if (new Date(year, month, day) > now) year -= 1; // "December 3" seen in January
    }
    return ymd(new Date(year, month, day));
  }

  function postDate(unit, now) {
    const cands = [];
    for (const a of unit.querySelectorAll("a[href]")) {
      const art = a.closest('[role="article"]');
      if (art && art !== unit && isCommentArticle(art)) continue;
      if (!/\/(posts|permalink)\/|story_fbid=|multi_permalinks=/.test(a.getAttribute("href"))) continue;
      cands.push(a.getAttribute("aria-label"), a.textContent);
    }
    for (const el of unit.querySelectorAll("abbr[data-utime]")) {
      const art = el.closest('[role="article"]');
      if (art && art !== unit && isCommentArticle(art)) continue;
      const s = Number(el.getAttribute("data-utime"));
      if (s) return ymd(new Date(s * 1000));
    }
    for (const c of cands) {
      const d = parseFbDate(c, now);
      if (d) return d;
    }
    return null;
  }

  function postInfo(unit, loc, doc, now) {
    loc = loc || root.location;
    doc = doc || root.document;
    const photos = postPhotos(unit, loc);
    if (unit.closest('[role="log"]')) {
      // A message in a Messenger chat (often a shared post): the whole bubble is the text.
      return {
        postId: postIdOf(unit, loc, photos), groupId: "", groupName: "", chat: true,
        text: textOf(unit).slice(0, 4000), comments: [], photos: photos.map((p) => p.src),
        hiddenCount: hiddenCount(unit, photos), date: null,
      };
    }
    const { groupId, groupName } = groupOf(unit, loc, doc);
    return {
      postId: postIdOf(unit, loc, photos),
      groupId,
      groupName,
      text: textOf(messageEl(unit)),
      comments: comments(unit, 10),
      photos: photos.map((p) => p.src),
      hiddenCount: hiddenCount(unit, photos),
      date: postDate(unit, now),
    };
  }

  const api = {
    PHOTO_MIN, isFbImageUrl, isPhotoImg, postUnitOf, findPhotoPosts, postPhotos,
    postInfo, postIdOf, expandSeeMore, barAnchor, parseFbDate, messageEl, comments,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FBVDom = api;
})(typeof window !== "undefined" ? window : globalThis);
