// Chromium has `chrome` but no `browser`. Its MV3 APIs return promises, so the
// rest of the code can use `browser` everywhere. Firefox already has `browser`.
if (typeof globalThis.browser === "undefined" && typeof globalThis.chrome !== "undefined") {
  globalThis.browser = globalThis.chrome;
}
