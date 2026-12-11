// A keyed element pool for one SVG group. Each frame asks for the elements
// it needs by key (a point id, a path id); an element whose key and tag are
// unchanged is reused, and an attribute is written only when its value
// differs from the last value written. Elements not asked for in a frame are
// removed. So a drag that moves 20 points of a 500-node glyph writes about
// 20 elements, not 1,500.
//
// New elements are appended, so after the point list changes (insert,
// delete) paint order follows creation order until the next full rebuild.
// The canvas does not rely on paint order within a group.

const NS = 'http://www.w3.org/2000/svg';

export function createKeyed(group) {
  const map = new Map();
  let gen = 0;
  let writes = 0;
  return {
    /** Start a frame. */
    begin() { gen++; writes = 0; },
    /** The record for key, creating its element when the key or tag is new. */
    get(key, tag) {
      let r = map.get(key);
      if (!r || r.tag !== tag) {
        if (r) r.el.remove();
        const el = group.ownerDocument.createElementNS(NS, tag);
        group.appendChild(el);
        r = { el, tag, gen, attrs: Object.create(null) };
        map.set(key, r);
        writes++;
      }
      r.gen = gen;
      return r;
    },
    /**
     * Keep the element for key alive this frame without touching its attributes.
     * Returns false when there is no element for key with that tag.
     */
    keep(key, tag) {
      const r = map.get(key);
      if (!r || r.tag !== tag) return false;
      r.gen = gen;
      return true;
    },
    /** Write an attribute if it changed. */
    set(r, name, value) {
      if (r.attrs[name] === value) return;
      r.attrs[name] = value;
      r.el.setAttribute(name, value);
      writes++;
    },
    /** End a frame: remove elements not asked for since begin(). Returns the number of DOM writes. */
    end() {
      for (const [k, r] of map) {
        if (r.gen !== gen) { r.el.remove(); map.delete(k); writes++; }
      }
      return writes;
    },
    /** Drop every element. */
    clear() { for (const r of map.values()) r.el.remove(); map.clear(); },
    get size() { return map.size; },
  };
}
