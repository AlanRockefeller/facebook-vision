// jsdom tests need to drive controls inside the extension's closed card.
const roots = new WeakMap();

function captureCards(w) {
  const attach = w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow = function (options) {
    const root = attach.call(this, options);
    if (this.localName === "fbv-card") roots.set(this, root);
    return root;
  };
}

module.exports = { captureCards, cardRoot: (host) => roots.get(host) };
