// @ts-nocheck (vendored by scripts/vendor-solid.mjs)
import { CONFIG_HELD, NOT_PENDING, CONFIG_GUESS } from "../core/constants.js";

import { forEachDependent } from "../core/async.js";

import { context, read, untrack } from "../core/core.js";

import { link } from "../core/graph.js";

import { signalHook } from "../core/identities.js";

import { resolveTx, txOf } from "../core/scheduler.js";

import { thinGuessed as guessed, carries, keyNode, thinPeek as peek, thinUserWrite as userWrite, thinUnder as under, thinPut as put, thinEcho as echo, thinGuess as guess, thinKeyOf as keyOf, isThin, thinReplace as replace, thinWrap, ABSENT_THIN as ABSENT, thinNodeOf as nodeOf, DELEGATE, thinWriting as writing, frameRead, inDraft, CHAINED, thinInner as inner, unwrapThin, subChain, stageRow, thinChild as child, noteParent, placed } from "./thin.js";

import { isWrappable, $THIN } from "./types.js";

/**
 * An optimistic family's lists. A list's rows in order (its arrangement)
 * are one core node, `k`: a setter's structural writes are one guess on it,
 * and the derive's landing is one truth beneath (D-33, D-34). A row keeps
 * its own field nodes. Installed by thinOptimistic.ts, so a bundle without
 * optimistic stores carries none of this.
 */ const isObj = e => e !== null && typeof e === "object";

/** A list key's index: -1 for `length`, -2 for any other key. */ const ix = e => typeof e === "number" ? e : e === "length" ? -1 : typeof e === "string" && "" + (+e >>> 0) === e ? +e : -2;

const protoOf = Object.getPrototypeOf;

function same(e, n, t) {
    if (n === t) return true;
    if (!Array.isArray(n) || !Array.isArray(t)) return false;
    if (n === CHAINED) n = untrack(() => allRows(e, n));
    if (t === CHAINED) t = untrack(() => allRows(e, t));
    if (n.length !== t.length) return false;
    for (let e = 0; e < n.length; e++) if (!Object.is(n[e], t[e])) return false;
    return true;
}

/** Row `i` of `r` (its length for -1), read through the chain for CHAINED. */ function rowAt(e, n, t) {
    if (n === CHAINED && e.c !== null) {
        if (t < 0) return inner(e, () => e.c.length);
        const n = inner(e, () => t in e.c ? e.c[t] : ABSENT);
        return isThin(n) && n[$THIN].rr !== e.rr ? unwrapThin(subChain(e, t, n)) : n;
    }
    if (t < 0) return n.length;
    const r = n[t];
    return r === undefined && !(t in n) ? ABSENT : r;
}

function allRows(e, n) {
    if (n !== CHAINED) return n;
    const t = [];
    for (let r = 0, i = rowAt(e, n, -1); r < i; r++) t[r] = rowAt(e, n, r);
    return t;
}

/** The rows in the reader's frame: the open setter's copy, else the node's
 * (the raw's while nothing wrote it). */ function rowsOf(e) {
    if (e.da !== null && inDraft(e)) return e.da;
    if (e.k === null) return e.c !== null ? CHAINED : e.v;
    const n = peek(e.k, e);
    return Array.isArray(n) ? n : [];
}

/** A user setter's read of a guessed list. A row the guess moved or made is
 * navigation (`placed`: what the setter reads of the row decides); a length
 * or a plain value the guess changed is a read of the guess (D-33). */ function navigated(e, n, t) {
    const r = e.k;
    if (!userWrite || context !== null || r === null || !(r.l & CONFIG_GUESS)) return;
    const i = rowAt(e, under(r), n);
    if (Object.is(t, i)) return;
    if (n >= 0 && isWrappable(t)) placed.set(t, [ r, i ]); else read(r);
}

/** An index a plain value was guessed at, over the row beneath. */ function cellOf(e, n, t) {
    return t >= 0 && e.n !== null && t < rowAt(e, n, -1) ? e.n[t] : undefined;
}

function value(e, n, t) {
    const r = rowsOf(e);
    if (r !== e.da) {
        const i = cellOf(e, r, n);
        if (i !== undefined) {
            const n = peek(i, e, t || 1);
            if (n !== DELEGATE) return n;
        }
    }
    const i = rowAt(e, r, n);
    if (r !== e.da && inDraft(e)) navigated(e, n, i);
    return i;
}

function get(e, n, t) {
    const r = e.k;
    if (r !== null && (r.l & (CONFIG_HELD | CONFIG_GUESS)) === CONFIG_HELD) pairLate(e, r);
    if (!t) {
        const t = value(e, n, 1);
        return t === ABSENT ? undefined : shown(e, n, t);
    }
    const i = frameRead(e, keyNode(e), true);
    const s = cellOf(e, i, n);
    if (s !== undefined) {
        const n = frameRead(e, s, true);
        if (n !== DELEGATE) return n;
    }
    const o = rowAt(e, i, n);
    return o === ABSENT ? undefined : shown(e, n, o);
}

function shown(e, n, t) {
    if (!isObj(t)) return t;
    const r = child(e, t);
    if (signalHook !== null) noteParent(r, e, n);
    return r;
}

function has(e, n, t) {
    return n < 0 || rowAt(e, t ? read(keyNode(e)) : rowsOf(e), n) !== ABSENT;
}

/** A user's guess on a list (thinOptimistic.ts keeps its edit, D-34). */ let listGuess = null;

const onListGuess = e => void (listGuess = e);

/** The open setters' list copies, written when each closes. */ const drafts = [];

function write(e, n, t) {
    const r = rowsOf(e);
    const i = e.k;
    // The truth lands beneath a guess even when it says the same (D-34).
        const s = !userWrite && r !== e.da && carries(i);
    if (n < 0) {
        if (rowAt(e, r, -1) === t && !s) return;
    } else {
        const o = rowAt(e, r, n);
        // A row the truth echoes is the truth's row (#3672), unless that row is
        // the one shown: then the value is a rewrite of it under its own key,
        // its fields' guesses below (#5326).
                if (echo !== null && userWrite && isWrappable(t)) {
            const s = rowAt(e, i === null ? r : i.l & CONFIG_GUESS ? under(i) : i.le, n);
            if (s !== t && s !== o && isWrappable(s) && echo(s, t)) t = s;
        }
        if (userWrite && guess !== null && n < rowAt(e, r, -1)) {
            // A row rewritten under its own key is its fields' guesses, and a
            // value that is no row is its index's: neither moves the list (D-33).
            const r = e.rr.key;
            const s = r && isWrappable(o) ? keyOf(e.rr.map, r, o) : undefined;
            if (s !== undefined && o !== t && isWrappable(t) && !isThin(t) && r(t) === s) return replace(thinWrap(o, e.rr, e)[$THIN], t);
            if (e.da === null && !isObj(o) && !isObj(t) && o !== ABSENT && t !== ABSENT) {
                let r = e.n?.[n];
                if (Object.is(r !== undefined ? peek(r, e, 1) : o, t)) return;
                if (r === undefined) {
                    r = nodeOf(e, n, DELEGATE);
                    if (i !== null) forEachDependent(i, e => link(r, e));
                }
                return put(e, r, () => Object.is(t, o) ? DELEGATE : t);
            }
        }
        if (Object.is(o, t) && !s) {
            // A write another action's guess already made is a read of it (D-33).
            if (userWrite && context === null && r !== e.da && carries(i)) read(i);
            return;
        }
    }
    let o = e.da;
    if (o === null) {
        o = e.da = allRows(e, r).slice();
        for (let e = 0; e < o.length; e++) if (!(e in o)) o[e] = ABSENT;
        drafts.push(e);
    }
    if (t === ABSENT) e.gone = true;
    if (n < 0) {
        const e = o.length;
        o.length = t;
        for (let n = e; n < t; n++) o[n] = ABSENT;
    } else {
        for (let e = o.length; e < n; e++) o[e] = ABSENT;
        o[n] = t;
    }
    e.w = true;
    if (writing === 0) close(0);
}

function close(e) {
    while (drafts.length > e) {
        const e = drafts.pop();
        const n = e.da;
        const t = keyNode(e);
        const r = peek(t, e, 1);
        e.da = null;
        const i = (t.l & CONFIG_GUESS) !== 0;
        // The truth lands beneath a guess even when it says the same (D-34).
                if (same(e, r, n) && (userWrite || !i)) continue;
        const s = userWrite && listGuess !== null ? allRows(e, i ? under(t) : t.le) : null;
        put(e, t, () => n);
        if (s !== null) listGuess(e, allRows(e, r), n, s, i);
    }
}

/** The held rows that are the committed rows' keys, slot by slot, paired at
 * the list's first read under the hold as the adoption would have (#3712). */ function pairLate(e, n) {
    const t = n.le;
    const r = n.ue;
    const i = e.rr;
    const s = i.key;
    if (e.s || !s || !Array.isArray(r) || t === CHAINED || r === CHAINED) return;
    let o = null;
    for (let e = 0, u = Math.min(t.length, r.length); e < u; e++) {
        const u = t[e];
        const l = r[e];
        if (u === l || !isWrappable(u) || !isWrappable(l) || Array.isArray(u) !== Array.isArray(l) || protoOf(u) !== protoOf(l) || s(u) !== s(l) || i.map.has(u) || i.map.has(l) || r.includes(u) || t.includes(l)) continue;
        if (stageRow(i, u, l, n)) (o ??= r.slice())[e] = u;
    }
    if (o === null) return;
    if (same(e, t, o)) {
        n.ue = NOT_PENDING;
        n.l &= ~CONFIG_HELD;
    } else n.ue = o;
}

/** The rows the screen shows while they are not the truth: a live guess, or
 * a corrected one until its hold commits (D-34). */ function screen(e) {
    const n = e.k;
    if (guessed === null || n === null) return null;
    const t = carries(n) ? guessed(n) : n.l & CONFIG_HELD && n.ue !== NOT_PENDING ? n.le : null;
    return t === null ? null : allRows(e, t);
}

/** Leaving a chain: the rows it showed are the list's own. */ function unchain(e, n, t) {
    const r = [];
    for (const e of n) {
        const n = ix(e);
        if (n >= 0) r[n] = t(e);
    }
    const i = keyNode(e);
    if (i.le === CHAINED) i.le = r;
    if (i.ue === CHAINED) i.ue = r;
}

const eq = e => (n, t) => same(e, n, t);

/** A record that became a list: its key node is its arrangement. */ function root(e) {
    if (e.k !== null) e.k.ye = eq(e), put(e, e.k, () => e.v)
    /** The rows a guess made answer the truth's rows of their keys: a row
 * keeps its proxy and readers (D-34). */;
}

function made(e, n, t) {
    const r = screen(e);
    let i = null;
    if (r !== null) for (const e of r) {
        const r = t(e);
        if (r !== undefined && !n.has(r)) n.set(r, e), (i ??= new Set).add(e);
    }
    return i;
}

const hold = e => resolveTx(txOf(e.k)._parent ?? txOf(e.k));

const thinList = {
    ix: ix,
    eq: eq,
    unchain: unchain,
    root: root,
    made: made,
    hold: hold,
    value: value,
    get: get,
    has: has,
    write: write,
    mark: () => drafts.length,
    close: close,
    screen: screen
};

export { onListGuess, thinList };