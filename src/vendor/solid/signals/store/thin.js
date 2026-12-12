// @ts-nocheck (vendored by scripts/vendor-solid.mjs)
import { forEachDependent } from "../core/async.js";

import { NOT_PENDING, CONFIG_GUESS, CONFIG_HELD, CONFIG_OVERRIDE, CONFIG_NO_SNAPSHOT, STATUS_UNINITIALIZED, $REFRESH, CONFIG_MANUAL_WRITE, STATUS_PENDING, STATUS_ERROR, CONFIG_STAGED_ERROR, EFFECT_RENDER, CONFIG_VERDICT, REACTIVE_RECOMPUTING_DEPS, REACTIVE_DIRTY, REACTIVE_CHECK } from "../core/constants.js";

import { untrack, writeHook, read, context, tracking, verdict, isEqual, setSignal, slotSignal, pullComputed } from "../core/core.js";

import { emitDiagnostic } from "../core/dev.js";

import { link, setSlotUnobserved } from "../core/graph.js";

import { getObserver } from "../core/owner.js";

import { insertIntoHeap } from "../core/heap.js";

import { txOf, list, queuePendingNode, question, flushTransaction, holdNode, joinFuture, observeFlightHook, staleReader, laneStageHook, passLane, installStoreHooks, GlobalQueue, dirtyQueue, schedule } from "../core/scheduler.js";

import { thinParents } from "./thinParents.js";

import { signalHook } from "../core/identities.js";

import { affectsHooks } from "./hooks.js";

import { $THIN, isWrappable, markRaw, writeOverride, isRawValue, $PROXY, $TRACK, $TARGET, $RECORD, installStoreKeys } from "./types.js";

/**
 * The store engine: a signal per touched key.
 *
 * The raw object is the seed and the identity; it is never mutated. Every key
 * that is tracked or written gets one core signal, and that signal is the
 * key's whole state: committed value, staging, holds and lanes are core's.
 */
/** The proxy shell's back-reference to its target (one shared handler). */ const $S = Symbol();

/** The key of a plain target's deep() node (`dv`). */ const $DEEP = Symbol();

setSlotUnobserved(release);

let staged = null;

// The commit seam (core `storeCommitHook`, once per flush): the nodes a
// staged write kept try again; one still uncommitted goes back in the set.
// A store build has a park hook too: core asks a derived store's family of
// a status that reached its derive by propagation (`_fam.st`).
installStoreHooks(() => {}, () => {
    const e = staged;
    staged = null;
    if (e !== null) for (const n of e) release(n);
});

/** A node whose last reader let go leaves its target when the raw already
 * says what it says (#3351): nothing is lost, the next read re-creates it
 * from the seed. A target with no node leaves its family's live index. A
 * written node, or one a frame still carries, stays. */ function release(e, n) {
    if (e.o !== null) return;
    // A staged write or a guess the node still carries: released at its
    // commit.
        if (e.ue !== NOT_PENDING || e.l & (CONFIG_OVERRIDE | CONFIG_HELD | CONFIG_GUESS)) return void (staged ??= new Set).add(e);
    // One a lane carried may come back while anything is still out (a
    // revert's kept guess, #4336): released once everything settled (S7).
        if (e.T !== null && !n) return void (laneCarried ??= new Set).add(e);
    const t = e.O;
    const i = e.Xe;
    if (i === $TRACK) {
        if (t.k !== e || t.l && e.le !== t.v) return;
        t.k = null;
    } else if (i === $DEEP) {
        if (t.dv !== e) return;
        t.dv = null;
    } else if (t.n?.[i] === e) {
        if (!Object.is(e.le, seed(t, i))) return;
        delete t.n[i];
        t.q--;
    } else if (t.h?.[i] === e) {
        // A chained target's presence is the chain's: not released here.
        if (t.c !== null || e.le !== (valueOf(t, i) !== ABSENT)) return;
        delete t.h[i];
        t.q--;
    } else return;
    // A count, not an enumeration: a wide map deleted key by key goes
    // dictionary-mode, and a `for…in` per release was quadratic (clear).
        if (t.q === 0) {
        // Emptied dictionaries are dropped (#5024): the target outlives its
        // readers while the app holds the raw.
        t.n = t.h = null;
        if (t.rr !== null && t.k === null) t.rr.live.delete(t);
    }
}

let laneCarried = null;

/** At a commit: release the lane-carried nodes nobody reads that no live
 * transaction or lane still lists (thinOptimistic.ts). A derive's family
 * keeps them: its re-run can bring a displaced guess back (#4336). */ function releaseSettled(e) {
    const n = laneCarried;
    if (n !== null) {
        laneCarried = null;
        for (const t of n) e(t) || t.O.rr?.node ? (laneCarried ??= new Set).add(t) : release(t, true);
    }
}

const ABSENT = Symbol(0);

/** A chained target's key with no own value reads the chained store. */ const DELEGATE = {};

const targets = new WeakMap;

const hasOwn = Object.prototype.hasOwnProperty;

const lookupGetter = Object.prototype.__lookupGetter__;

const propertyIsEnumerable = Object.prototype.propertyIsEnumerable;

let writing = 0;

/** Optimistic families' guess hooks (thinOptimistic.ts installs them), so a
 * bundle without optimistic stores carries no guess engine. */ let guess = null;

let guessed = null;

let under = null;

let echo = null;

function installThinGuesses(e, n, t, i) {
    echo = i;
    guess = e;
    guessed = n;
    under = t;
}

/** The open setter is a user's (not the derive's draft or landing). */ let userWrite = false;

/** A derive's first, synchronous pass: its writes are the seed. */ let directCommit = false;

/** A thin store proxy (asked without a trap: another engine's proxy would
 * answer a symbol read with a node). */ const isThin = e => e !== null && typeof e === "object" && e[$THIN] !== undefined;

function thinWrap(e, n = null, t = null) {
    const i = n?.map ?? targets;
    let r = i.get(e);
    if (r === undefined) {
        // A store a plain store holds is that store: one identity everywhere
        // (CS-R2; a derived store's view of it is its own, `chainSlot`).
        if (isThin(e)) {
            // A proxy inside a written value: this family's own row is itself;
            // another store's is this family's chained view of it (CS-R3).
            const i = e[$THIN].rr;
            if (n === null || i === n || t === null) return e;
            return n.map.get(chainSlot(t, e, false)).p;
        }
        const l = Array.isArray(e);
        r = {
            v: e,
            n: null,
            h: null,
            k: null,
            p: null,
            r: l,
            rr: n,
            dk: null,
            gone: false,
            pl: undefined,
            mk: null,
            dv: null,
            s: false,
            c: null,
            cv: null,
            hd: null,
            // Every field up front: one hidden class for every target.
            w: false,
            ws: 0,
            rt: null,
            x: false,
            q: 0,
            o: null,
            l: l && !!n?.opt,
            da: null,
            ks: null,
            over: false,
            lg: null,
            u: t,
            d: false,
            sv: null
        };
        const o = l ? [] : {};
        o[$S] = r;
        r.rt = t === null ? r : t.rt;
        r.p = new Proxy(o, BASE);
        i.set(e, r);
    }
    return r.p;
}

const wrap = thinWrap;

/** What a slot of `t` holds for `v`: a plain store's proxy as its raw
 * (the raw resolves to that one proxy again); a derived store's proxy in a
 * plain store stays the proxy. */ const held = (e, n) => !isThin(n) ? n : e.rr === null ? n[$THIN].rr === null ? n[$THIN].v : n : n[$THIN].rr === e.rr ? n[$THIN].v : chainSlot(e, n);

/** A plain row the open setter reached is its draft's. */ function reach(e, n) {
    if (writing !== 0 && e.rr === null && e.ws === session) {
        const e = n[$THIN];
        if (e) e.ws = session;
    }
    return n;
}

function child(e, n) {
    if (e.s) {
        // A shallow slot serves verbatim; a store placed in it is served
        // through the slot's chain to it (#2932: each level its own proxies).
        // A derived store's seed that holds a store is its view of it too (CS-R3).
        const t = e.rr === null || !isWrappable(n) ? undefined : e.rr.map.get(isThin(n) && n[$THIN].rr !== e.rr ? chainSlot(e, n, false) : n);
        return t !== undefined && t.c !== null ? t.p : n;
    }
    if (!isWrappable(n) || isRawValue(n)) return n;
    const t = wrap(n, e.rr, e);
    reach(e, t);
    return t;
}

/** The scopes with an open setter: a family, or a plain store's root. A
 * read of a store outside the open scopes is an ordinary read (a derive
 * reading another store tracks it). */ let scopes = [];

/** The innermost open setter. Plain stores share one raw-to-target map, so
 * a row another plain store reached first is in the draft by reach: read
 * through the setter's own draft. */ let session = 0, sessions = 0;

const scopeOf = e => e.rr ?? e.rt;

function inDraft(e) {
    if (writing !== 0) {
        const n = scopeOf(e);
        if (scopes[0] === n || scopes.includes(n) || e.rr === null && e.ws === session) return true;
        // A store with a setter is written from any store's open setter; an
        // optimistic setter's writes are its own store's guesses.
                if (userWrite && e.rr?.ow && !scopes[scopes.length - 1].opt) return true;
    }
    return writeOverride && e.rr !== null;
}

const unwrapThin = e => isThin(e) ? e[$THIN].v : e;

/** The reader's frame of a node: the draft reads its own staging; everyone
 * else reads through core (tracked or not: a pass joins a hold either way). */
/** The `affects()` walk reads the writer's view (the tick's guesses too). */ let writerView = false;

/** A row a list guess put where the truth has another (or none), with the
 * list's node and the row it replaced: reading the index is navigation;
 * what the setter reads of the row says whether its write is computed from
 * the guess (D-33). */ const placed = new WeakMap;

/** A hold whose staging the open user setter read from its draft. */ let draftRead = null;

function peek(e, n, t = 0) {
    if (writerView && guessed !== null && n.rr?.opt) return guessed(e);
    // An optimistic family's user draft composes on what the user sees.
        if (guessed !== null && n.rr?.opt && inDraft(n)) {
        if (userWrite) {
            // An action's read of a live guess is noted (#4788, D-33): core's
            // read does it outside a computation.
            // A presence read (mode 2) notes only a guess that changed presence (#4812).
            const i = guessed(e);
            if (t && context === null) {
                const r = t === 1 ? placed.get(n.v) : undefined;
                if (r !== undefined) {
                    const n = isWrappable(r[1]) ? r[1][e.Xe] : undefined;
                    if (isWrappable(i)) i !== n && placed.set(i, [ r[0], n ]); else if (!Object.is(i, n)) read(r[0]);
                }
                if (e.l & CONFIG_GUESS && (t === 1 || i === ABSENT !== (under(e) === ABSENT))) read(e);
            }
            return i;
        }
        // The derive writes the truth: it composes on the truth beneath a guess.
                if (e.l & CONFIG_GUESS) return under(e);
    }
    if (inDraft(n)) {
        if (e.ue === NOT_PENDING) return e.le;
        // A user setter that reads a held write joins its hold at its exit (D-33).
                if (t === 1 && userWrite && (e.l & (CONFIG_HELD | CONFIG_OVERRIDE)) === CONFIG_HELD) draftRead = txOf(e);
        return e.ue;
    }
    // Dev: a read after an await is reported by the trap, once per store
    // (core's per-node report is skipped under untrack).
        return tracking || false ? untrack(() => read(e)) : read(e);
}

function seed(e, n) {
    return e.c !== null ? DELEGATE : hasOwn.call(e.v, n) ? e.v[n] : ABSENT;
}

/** A chained target's node compares a read-through as the chain's value:
 * a guess the chain now says ends silently (A17, #3672). */ const chainEq = (e, n) => (t, i) => {
    const through = t => t === DELEGATE ? untrack(() => innerValue(e, n)) : t;
    return Object.is(through(t), through(i));
};

/** The chained store's raw value of `key` (ABSENT when not own). */ const innerValue = (e, n) => inner(e, () => valueOf(e.c[$THIN], n));

function nodeOf(e, n, t = seed(e, n)) {
    const i = e.n ??= Object.create(null);
    let r = i[n];
    if (r === undefined) {
        // The store's one-literal slot node (px/pxv wrap cache pre-shaped).
        r = i[n] = slot(e, t, e.c !== null ? chainEq(e, n) : Object.is, n);
        e.q = (e.q || 0) + 1;
        if (!hasOwn.call(e.v, n)) e.x = true;
        if (e.rr !== null) e.rr.live.add(e);
    }
    return r;
}

/** The reader linked the key-set node in this pass (store.ts
 * `observerHoldsContainer`). */ function holdsKeys(e) {
    const n = e.k;
    const t = getObserver();
    if (n === null || t === null || inDraft(e)) return false;
    const i = n.Ze;
    return i !== null && i.u === t && (!(t.R & REACTIVE_RECOMPUTING_DEPS) || i.Ne === t.de);
}

/** A target's node. A derived store's are the derive's own work: a write
 * to one during hydration's capture is no client write to hold (core
 * `captureWriteSnapshot`; the deep engine's leaves never reach it). */
// Observe: a target's first parent and key (the path attribution names it
// by), the root's declared name and loc.
const obsParent = thinParents;

function rootOf(e) {
    for (let n; (n = obsParent.get(e)) !== undefined; ) e = n[0];
    return e;
}

function noteParent(e, n, t) {
    const i = e?.[$THIN];
    if (i !== undefined && i !== n && !obsParent.has(i) && rootOf(n) !== i) obsParent.set(i, [ n, t ]);
}

function slot(e, n, t, i) {
    for (let n = e; n !== null && !n.d; n = n.u) n.d = true;
    const r = slotSignal(n, t, e, i, false);
    if (e.rr !== null) r.l |= CONFIG_NO_SNAPSHOT;
    // A node born on a record a live `affects()` mark covers inherits it.
        if (affectsHooks !== null) affectsHooks.ro(e, r, i);
    return r;
}

/** The engine's half of `affects(store)`: store/affects.ts walks with it,
 * so a program with stores that declares no mark carries no walk. A Box
 * value is not wrappable, so `target` drops it. */ GlobalQueue.so = {
    node: (e, n) => e.l && L.ix(n) !== -2 ? keyNode(e) : nodeOf(e, n),
    target: (e, n) => isThin(e) ? e[$THIN] : isWrappable(e) ? (n?.map ?? targets).get(e) : undefined,
    keys: keysOf,
    value: valueOf,
    sub: e => subChains.get(e)?.values() ?? [],
    view: e => void (writerView = e)
};

/** The logical value of `key` in the reader's frame (ABSENT when not own). */ function valueOf(e, n, t = 0) {
    if (e.l) {
        const i = L.ix(n);
        if (i !== -2) return L.value(e, i, t);
    }
    const i = e.n?.[n];
    const r = i !== undefined ? peek(i, e, t) : seed(e, n);
    return r === DELEGATE ? innerValue(e, n) : r;
}

function keysOf(e) {
    const n = e.n;
    if (e.r) {
        // Unwritten, no node off the raw: the raw's keys are the keys.
        if (!e.w && !e.x && e.c === null && e.k === null) return ownOf(e.v);
        const t = valueOf(e, "length");
        const i = [];
        for (let n = 0; n < t; n++) if (valueOf(e, n) !== ABSENT) i.push("" + n);
        i.push("length");
        // Non-index metadata (symbols, named keys) of the array.
                const meta = e => e !== "length" && (typeof e === "symbol" || "" + (+e >>> 0) !== e);
        for (const n of e.mk ??= Reflect.ownKeys(e.v).filter(meta)) if (valueOf(e, n) !== ABSENT) i.push(n);
        if (n !== null) for (const t of Reflect.ownKeys(n)) if (meta(t) && !hasOwn.call(e.v, t) && peek(n[t], e, 2) !== ABSENT) i.push(t);
        return i;
    }
    if (e.c !== null) {
        const t = keysOf(e.c[$THIN]).filter(n => valueOf(e, n) !== ABSENT);
        if (n !== null) for (const i of Reflect.ownKeys(n)) if (!t.includes(i) && valueOf(e, i) !== ABSENT) t.push(i);
        return t;
    }
    const t = ownOf(e.v);
    if (n === null || !(e.gone || e.x)) return t;
    const i = e.gone ? t.filter(t => n[t] === undefined || peek(n[t], e, 2) !== ABSENT) : t;
    if (e.x) for (const t of Reflect.ownKeys(n)) if (!hasOwn.call(e.v, t) && peek(n[t], e, 2) !== ABSENT) i.push(t);
    return i;
}

/** A chained list's rows are the chain's while nothing of its own covers them. */ const CHAINED = [];

/** An optimistic family's lists (thinList.ts; thinOptimistic.ts installs
 * it, so a bundle without optimistic stores carries none of it). */ let L = null;

const installThinList = e => void (L = e);

function keyNode(e) {
    if (e.k === null) {
        e.k = e.l ? slot(e, e.c !== null ? CHAINED : e.v, L.eq(e), $TRACK) : slot(e, 0, isEqual, $TRACK);
        if (e.rr !== null) e.rr.live.add(e);
    }
    return e.k;
}

/** An index (>= 0), "length" (-1), or neither (-2). */ function track(e) {
    if (!inDraft(e) && getObserver() !== null) {
        read(keyNode(e));
        if (e.ks) for (const [n, t] of e.ks) t.l & (CONFIG_GUESS | CONFIG_OVERRIDE) || n === question ? read(t) : e.ks.delete(n);
    }
}

/** One node write: core stages it. A derive's own write is its derive's
 * (held with it, or a lane's work) — `holdWithDerive`, as in store.ts. */ function put(e, n, t) {
    for (let n = e; n !== null && n.sv !== null; n = n.u) n.sv = null;
    if (directCommit) {
        n.le = typeof t === "function" ? t(n.le) : t;
        return;
    }
    // An optimistic family's user write is a guess (core's, per node: two
    // actions writing different keys never entangle); the derive's writes are
    // the truth beneath.
        if (guess !== null && userWrite && e.rr?.opt) {
        guess(n, t);
        (e.rr.g ??= new Set).add(n);
    } else {
        // A34 (3), #3612: a user write to a derivation another transaction
        // holds is the draft's prior state; the hold re-derives over it.
        if (userWrite && e.rr?.node && (n.l & (CONFIG_HELD | CONFIG_MANUAL_WRITE)) === CONFIG_HELD && txOf(n) !== flushTransaction) heldHit = e.rr.node;
        setSignal(n, t);
        if (e.dv !== null && n !== e.dv) setSignal(e.dv, e => e + 1);
        // The derive's write is a derivation; a user setter's a proposal.
                if (e.rr !== null) userWrite ? n.l |= CONFIG_MANUAL_WRITE : (n.l &= ~CONFIG_MANUAL_WRITE, 
        holdWithDerive(e, n));
        if (holdIn !== null && n.ue !== NOT_PENDING && !(n.l & (CONFIG_HELD | CONFIG_OVERRIDE))) holdNode(n, holdIn);
        // A continuation's write held with the derive: its readers re-run in
        // the hold's flush, staged with it (F-10; store.ts `notifyContainer`).
                if (!userWrite && !e.rr?.opt && flushTransaction === null && n.l & CONFIG_HELD) joinFuture(txOf(n));
    }
}

/** The hold a landing's writes into a guess-made row wait in. */ let holdIn = null;

// A plain store list's reconcile pass bumps its structure node once, at the
// end, not once per slot it writes (`reconcileTarget`).
let bumpFor = null;

let bumped = false;

// `cur`: the caller's draft read of the key (`curOf`), on a plain store.
function write(e, n, t, i = write) {
    // A user's write on a view of another store: remembered for the
    // derive's next answer; a list becomes the view's own.
    if (userWrite && e.c !== null && e.rr !== null && !e.rr.opt) e.r ? privatize(e) : overlays(e.rr).has(e) || overlays(e.rr).set(e, null);
    if (e.l) {
        const i = L.ix(n);
        if (i !== -2) return L.write(e, i, t);
    }
    // No write has moved this target off its raw: every node holds the seed.
        const r = e.n?.[n];
    if ((!e.w || r === undefined) && Object.is(seed(e, n), t)) return;
    if (t === ABSENT) e.gone = true;
    const l = r ?? nodeOf(e, n);
    let o = i !== write ? i : peek(l, e);
    if (o === DELEGATE) o = innerValue(e, n);
    // A guess of an object the truth beneath echoes is that object (#3672):
    // its end compares against the truth's live value, not a copy's identity.
        if (echo !== null && userWrite && e.rr?.opt && isWrappable(t)) {
        const e = l.l & CONFIG_GUESS ? under(l) : l.le;
        if (e !== t && echo(e, t)) t = e;
    }
    // A derive's landing on a guess is its truth even when the truth beneath
    // was already this (A18): the guess is judged with the rest of the
    // landing, not left over a key set the landing moved.
        if (Object.is(o, t) && (userWrite || !(l.l & CONFIG_GUESS))) {
        // A user write another action's guess already made is a read of that
        // guess: the setter depends on it landing (D-33).
        if (userWrite && guessed !== null && l.l & CONFIG_GUESS && context === null) read(l);
        return;
    }
    // A function value is set as itself, not run as an updater.
        put(e, l, typeof t === "function" ? () => t : t);
    e.w = true;
    const u = e.h?.[n];
    if (u !== undefined) put(e, u, t !== ABSENT);
    // Structure: membership for records; position is content for arrays.
        if (e.k !== null && !e.l && (e.r ? n !== "length" : o === ABSENT || t === ABSENT)) {
        if (bumpFor === e) return void (bumped = true);
        // A key a guess adds to or takes from a record is that key's slot (point
        // of write): the key node another action's guess carries is not a slot
        // the two share (D-33). This action's bump goes to a key node of its
        // own, which the readers read beside it.
                let n = e.k;
        if (userWrite && guess !== null && !e.r && e.rr?.opt && n.l & CONFIG_GUESS && n.T.ce !== question) {
            const t = e.ks ??= new Map;
            let i = t.get(question);
            if (i === undefined) {
                t.set(question, i = slot(e, 0, isEqual, $TRACK));
                forEachDependent(n, e => link(i, e));
            }
            n = i;
        }
        put(e, n, e => e + 1);
    }
}

// ---------------------------------------------------------------------------
// derived stores: ported from store.ts as-is (they speak core nodes only)
function linkedTo(e, n) {
    for (let t = n.o; t !== null; t = t.t) if (t.u === e) return true;
    return false;
}

/** Does `n` read `c`, through any chain of computations? Only a chain of
 * nodes above `c` can reach it, so the walk stops at `c`'s height (a signal
 * has no height and ends it too). */ function feeds(e, n) {
    for (let t = e.C; t; t = t.G) {
        const e = t.S;
        if (e === n || e.he > n.he && feeds(e, n)) return true;
    }
    return false;
}

/** store.ts `pullFamily`: bring the derive up to date before serving. */
/** The optimistic engine's judgement (thinOptimistic.ts): the family's
 * guesses stand in for its flight (A17). */ let stands = () => false;

/** A pass in a frame's hold served a list guess's values like lane work
 * (#4561): its reads of guessed leaves this pass are the guess. */ let serving = null;

let standing = null;

function installThinStands(e) {
    stands = e;
}

function pullFamily(e) {
    const n = e.rr.node;
    if (n === null || inDraft(e)) return;
    // A reader the derive itself reads through (its row handed back into its
    // own source, #4970 / #4972) is the derive's input, not its reader: it
    // reads the leaves as the derive last wrote them, like any signal. Pulling
    // or linking the derive from it would be a cycle.
        const t = context;
    if (t?.o && feeds(n, t)) return;
    if (n.m & (STATUS_PENDING | STATUS_ERROR) || n.l & CONFIG_STAGED_ERROR) {
        // Guesses that stand in for the flight (A17) are the display: a reader
        // is served the leaves and does not suspend on the derive.
        if (verdict === null && n.m & STATUS_PENDING) {
            const n = stands(e);
            if (n) return void (n === 2 ? serving = context : n === 3 && (standing = context));
        }
        if (t !== null && t.i === EFFECT_RENDER && n.m & STATUS_PENDING && n.l & CONFIG_HELD && flushTransaction !== txOf(n) && !linkedTo(t, n)) return;
        if (t?.C !== undefined && n.l & CONFIG_STAGED_ERROR) link(n, t);
        if (observeFlightHook && n.l & CONFIG_VERDICT && !(n.R & EFFECT_RENDER << 21) && tracking) for (let e = n.C; e; e = e.G) if (e.S.m & STATUS_PENDING) read(e.S);
        read(n);
    } else {
        let t = context;
        if (t?.Qe) t = t.Ke;
        if (t) pullComputed(n, t);
        untrack(() => read(n));
        if (observeFlightHook && n.l & CONFIG_VERDICT && !(n.R & EFFECT_RENDER << 21) && tracking) {
            const t = e.rr;
            t.w = 0;
            for (let e = n.C; e; e = e.G) if (e.S.m & STATUS_PENDING) t.w = 1, read(e.S);
        }
    }
}

/** store.ts `holdWithDerive`: a derive's staging is its derive's. */ function holdWithDerive(e, n) {
    const t = e.rr.node;
    if (laneStageHook && passLane !== null && n.ue !== NOT_PENDING && !(n.l & CONFIG_OVERRIDE)) {
        list(n, passLane);
        n.l |= CONFIG_OVERRIDE;
        return;
    }
    if (t !== null && t.l & CONFIG_HELD && n.ue !== NOT_PENDING && !(n.l & (CONFIG_HELD | CONFIG_OVERRIDE))) {
        holdNode(n, txOf(t));
        n.T.Ve = t.T.Ve;
    }
}

/** A held adoption's slot whose old and new values are the same row that
 * nothing had proxied when the adoption ran: paired at its first read, as
 * the adoption would have paired it (#3712, store.ts `adoptChild`). One
 * target over the old raw, the new raw's differing leaves staged on it
 * under the same hold; the slot reads as unchanged, so the row's own
 * leaves decide (`id` the same in both frames holds no one, #3706). */ function pairLate(e, n) {
    const t = n.le;
    const i = n.ue;
    const r = e.rr;
    const l = e.r ? r.key : null;
    if (e.s || l === undefined || !isWrappable(t) || !isWrappable(i) || Array.isArray(t) !== Array.isArray(i) || protoOf(t) !== protoOf(i) || l !== null && l(t) !== l(i) || r.map.has(t) || r.map.has(i)) return;
    // A raw in both frames (rows swapped or reordered) is its own row.
        for (const n of Reflect.ownKeys({
        ...e.v,
        ...e.n
    })) {
        const r = e.n[n];
        const l = r ? r.le : e.v[n];
        if (l === i || (r && r.ue !== NOT_PENDING ? r.ue : l) === t) return;
    }
    if (!stageRow(r, t, i, n)) return;
    // The slot itself is unchanged: no longer held.
        n.ue = NOT_PENDING;
    n.l &= ~CONFIG_HELD;
}

/** One target over the old raw, the new raw's differing leaves staged on it
 * under `node`'s hold. Another store's row is not this store's to stage on:
 * the write stays in the view (CS-R4). */ function stageRow(e, n, t, i) {
    const r = wrap(n, e)[$THIN];
    if (r.rr !== e) return false;
    const l = i.T;
    for (const e of Reflect.ownKeys({
        ...n,
        ...t
    })) {
        const i = hasOwn.call(t, e) ? t[e] : ABSENT;
        if (!Object.is(hasOwn.call(n, e) ? n[e] : ABSENT, i)) {
            const n = nodeOf(r, e);
            n.ue = i;
            holdNode(n, l.Re);
            n.T.Ve = l.Ve;
        }
    }
    r.w = r.gone = true;
    return true;
}

function thinRunDirect(e) {
    const n = directCommit;
    directCommit = true;
    try {
        e();
    } finally {
        directCommit = n;
    }
}

/** A draft assignment: an array's length follows its indices. */ function writeSlot(e, n, t) {
    if (e.r) {
        const i = valueOf(e, "length");
        if (n === "length") {
            for (let n = t; n < i; n++) write(e, n, ABSENT);
        } else if (typeof n === "string" && "" + (+n >>> 0) === n) {
            if (+n >= i) write(e, "length", +n + 1);
        }
    }
    write(e, n, t);
}

/** An optimistic family with a guess out. */ function famGuessing(e) {
    if (e.g) for (const n of e.g) if (carries(n)) return true;
    return false;
}

/** A property defined through a draft with a getter or non-default attributes. */ class Box {
    d;
    constructor(e) {
        this.d = e;
    }
}

const carries = e => e != null && (e.l & CONFIG_OVERRIDE) !== 0;

function hasGuess(e) {
    if (carries(e.k)) return true;
    if (e.n !== null) for (const n of Reflect.ownKeys(e.n)) if (carries(e.n[n])) return true;
    return false;
}

/** Pollution guard; `constructor` withheld from drafts only (#4670). */ const polluting = (e, n) => n === "__proto__" || n === "prototype" || n === "constructor" && inDraft(e);

const protoOf = Object.getPrototypeOf;

const arraySlice = Array.prototype.slice;

/** A whole-list copy (`mapArray`'s `slice(0)`) reads each slot once: the
 * spec's `slice` asks presence (`has`) first, a second read per slot. */ function thinSlice(e, n) {
    if (e || n !== undefined) return arraySlice.call(this, e, n);
    const t = this[$THIN], i = this.length, r = new Array(i), 
    // A plain list: a slot with a node is the get trap's read, without the
    // trap (its other arms are a family's, a draft's, or an observer-less
    // read's witness and dev checks).
    l = tracking && context !== null, o = t.rr === null && t.c === null && (!l || standing === null) && (getObserver() !== null || (verdict === null || affectsHooks === null) && true) && !inDraft(t);
    for (let e = 0, n, u; e < i; e++) {
        if (o && (u = t.n?.[e]) !== undefined) {
            n = l ? read(u) : peek(u, t, 1);
            if (n === null || typeof n !== "object") {
                if (n !== ABSENT) {
                    r[e] = n;
                    continue;
                }
            } else if (u.pxv === n) {
                r[e] = u.px;
                continue;
            } else if (!(n instanceof Box)) {
                const i = child(t, n);
                if (signalHook !== null) noteParent(i, t, e);
                r[e] = u.px = i;
                u.pxv = n;
                continue;
            }
        }
        if ((n = this[e]) !== undefined || e in this) r[e] = n;
    }
    return r;
}

function frameRead(e, n, t) {
    let i;
    // A pass a refresh's re-ask holds while guesses stand in (D-34 ¶3, A17)
    // sees the screen plus the guesses: a leaf another write holds is its
    // committed value, read as a stale reader of that hold (A15, #4887).
        if (standing !== null && standing === context && t && (n.l & (CONFIG_HELD | CONFIG_OVERRIDE)) === CONFIG_HELD) link(n, context), 
    staleReader(context, txOf(n)), i = n.le; else i = t ? read(n) : peek(n, e, 1);
    if (serving !== null && serving === context && n.l & CONFIG_GUESS) i = guessed(n);
    return i;
}

/** `Reflect.ownKeys` of a plain raw, several times faster on a fast-mode
 * object (same order: names, then symbols). */ const ownOf = e => {
    const n = Object.getOwnPropertyNames(e), t = Object.getOwnPropertySymbols(e);
    return t.length ? n.concat(t) : n;
};

const NONE = Object.create(null);

/** A record's prototype in the reader's frame: a node once a reader of a
 * class member tracks it or a reconcile swaps it (A29, #3706). */ const protoNode = e => e.o ??= slot(e, protoOf(e.v), Object.is, "[[Prototype]]");

const protoNow = e => e.o ? peek(e.o, e) : protoOf(e.v);

/** The record's keys as the `ownKeys` trap answers them; a merge or omit
 * view calls it directly (types.ts `storeKeys`): the Proxy's invariant
 * checks cost twice the trap. */ function ownKeysOf(e) {
    if (e.c !== null) return CHAIN.ownKeys({
        [$S]: e
    });
    if (verdict !== null && affectsHooks !== null && getObserver() === null) affectsHooks.io(e, undefined);
    if (e.rr !== null) pullFamily(e);
    track(e);
    return keysOf(e);
}

installStoreKeys(ownKeysOf);

const BASE = {
    get(e, n, t) {
        const i = e[$S];
        // A marked view is witnessed where it is read, not at its source.
                if (verdict !== null && affectsHooks !== null && getObserver() === null) affectsHooks.io(i, typeof n === "symbol" ? undefined : n);
        if (i.c !== null) return CHAIN.get(e, n, t);
        // Brands are symbols: a string key skips their checks.
                const r = typeof n === "symbol";
        if (r) {
            if (n === $THIN) return i;
            if (n === $PROXY) return t;
            // Brands a store is not: no node (a merge/omit asks for its record).
                        if (n === $TARGET || n === $RECORD) return undefined;
            if (n === $REFRESH) return i.rr?.node ?? undefined;
        }
        if (i.rr !== null) pullFamily(i);
        if (r && n === $TRACK) return track(i), undefined;
        const l = tracking && context !== null && !inDraft(i);
        let o = i.n?.[n];
        if (i.l && !r) {
            const e = L.ix(n);
            if (e !== -2) return L.get(i, e, l);
        }
        if (o === undefined) {
            const e = hasOwn.call(i.v, n);
            // Pollution guard; `constructor` withheld from drafts only (#4670).
                        if (!e && polluting(i, n)) return undefined;
            // Accessors and prototype members run against the proxy.
                        let r = i.v;
            if (!e && !i.r && (i.o || protoOf(i.v) !== Object.prototype)) r = (l ? read(protoNode(i)) : protoNow(i)) ?? NONE;
            if (e ? !l && lookupGetter.call(i.v, n) !== undefined : n in r) {
                const e = Reflect.get(r, n, t);
                return typeof e === "function" ? e === arraySlice ? thinSlice : e : child(i, e);
            }
            if (!l) {
                if (!e) return undefined;
                const t = child(i, i.v[n]);
                if (signalHook !== null) noteParent(t, i, n);
                return t;
            }
            // An own accessor seeds its node as its descriptor, so the tracked
            // reader holds a node a data write replaces (#3949).
                        o = nodeOf(i, n, e && lookupGetter.call(i.v, n) !== undefined ? new Box(Object.getOwnPropertyDescriptor(i.v, n)) : seed(i, n));
        }
        if ((o.l & (CONFIG_HELD | CONFIG_GUESS)) === CONFIG_HELD && i.rr !== null) pairLate(i, o);
        const u = frameRead(i, o, l);
        if (u === null || typeof u !== "object") 
        // A removed own key reads what the prototype says (#4674 ruling).
        return u !== ABSENT ? u : polluting(i, n) ? undefined : Reflect.get(protoOf(i.v) ?? {}, n, t);
        if (o.pxv === u) return reach(i, o.px);
        if (u instanceof Box) return u.d.get ? u.d.get.call(t) : child(i, u.d.value);
        const f = child(i, u);
        if (signalHook !== null) noteParent(f, i, n);
        o.px = f;
        o.pxv = u;
        return f;
    },
    has(e, n) {
        const t = e[$S];
        if (t.c !== null) return CHAIN.has(e, n);
        if (verdict !== null && affectsHooks !== null && getObserver() === null) affectsHooks.io(t, n);
        if (n === $THIN || n === $PROXY || n === $TRACK) return true;
        if (t.rr !== null) pullFamily(t);
        if (t.l) {
            const e = L.ix(n);
            if (e !== -2) return L.has(t, e, !inDraft(t) && getObserver() !== null);
        }
        if (!inDraft(t) && getObserver() !== null) {
            const e = t.h ??= Object.create(null);
            if (e[n] === undefined) {
                // Presence without the value (an accessor is not run for `in`).
                const i = t.n?.[n];
                // A staged value: presence mirrors it, committed and staged in the
                // same flush or hold, so a pass reads one frame for both (#4887).
                                const r = i !== undefined && !(i.l & CONFIG_OVERRIDE) && i.ue !== NOT_PENDING;
                const l = r ? i.le !== ABSENT : i !== undefined ? peek(i, t, 2) !== ABSENT : hasOwn.call(t.v, n);
                const o = e[n] = slot(t, l, isEqual, n);
                if (r && i.ue !== ABSENT !== l) {
                    o.ue = !l;
                    const e = i.T?.Re;
                    if (e) list(o, e), o.l |= i.l & CONFIG_HELD; else queuePendingNode(o);
                }
                t.q = (t.q || 0) + 1;
                if (t.rr !== null) t.rr.live.add(t);
            }
            return read(e[n]);
        }
        if (t.n?.[n] === undefined) return n in t.v;
        const i = valueOf(t, n, 2);
        return i !== ABSENT || !hasOwn.call(t.v, n) && n in t.v;
    },
    ownKeys: e => ownKeysOf(e[$S]),
    getOwnPropertyDescriptor(e, n) {
        const t = e[$S];
        if (t.c !== null) return CHAIN.getOwnPropertyDescriptor(e, n);
        if (verdict !== null && affectsHooks !== null && getObserver() === null) affectsHooks.io(t, n);
        if (t.r && n === "length") return {
            value: valueOf(t, n),
            writable: true,
            enumerable: false,
            configurable: !Array.isArray(e)
        };
        // An enumerator already holds the key set (`k`) this pass: it reads the
        // frame, no presence node (#3664). A descriptor read alone tracks
        // presence (R13).
                const i = holdsKeys(t) || BASE.has(e, n) ? valueOf(t, n) : ABSENT;
        if (i === ABSENT) return undefined;
        if (i instanceof Box) return i.d.get || i.d.set ? {
            ...i.d,
            configurable: true
        } : {
            ...i.d,
            value: child(t, i.d.value),
            configurable: true
        };
        const r = Object.getOwnPropertyDescriptor(t.v, n);
        if (r && (r.get || r.set)) return r.configurable = true, r;
        return {
            value: child(t, i),
            writable: true,
            enumerable: r ? r.enumerable : true,
            configurable: true
        };
    },
    defineProperty(e, n, t) {
        const i = e[$S];
        if (!inDraft(i)) return true;
        if (n === "__proto__") return true;
        // A plain data property is a write; anything else is boxed whole into
        // the slot (staged with the frame like any value).
                if (!t.get && !t.set && t.enumerable !== false && t.writable !== false) writeSlot(i, n, held(i, t.value)); else write(i, n, new Box(t.get || t.set ? t : {
            ...t,
            value: unwrapThin(t.value)
        }));
        return true;
    },
    set(e, n, t) {
        const i = e[$S];
        if (!inDraft(i)) return true;
        if (n === "__proto__") return true;
        // #4808: a nested write through a store still loading its first answer
        // is dropped, as a write to that store is (A25); the chain stays.
                if (i.c !== null && i.c[$THIN].rr?.node?.m & STATUS_UNINITIALIZED) return true;
        if (i.s) return rawThin(t), writeSlot(i, n, t), true;
        // #4845: a derive's draft write of another store's proxy chains the
        // key to it, as the return form does (CS-R3/CS-R5).
        // The chain's own child put back at its key is the value the chain
        // shows there (#3672: a guess equal to the truth).
                const r = i.c !== null && isThin(t) && unwrapThin(t) === valueOf(i.c[$THIN], n) ? t[$THIN].v : held(i, t);
        // A derive's new child over a child carrying guesses: the truth lands
        // into it, so the guesses re-base over it (D-34, #4336).
                if (i.rr?.opt && !userWrite && guessed !== null && isWrappable(r)) {
            const e = valueOf(i, n);
            let t = isWrappable(e) ? i.rr.map.get(e) : undefined;
            const l = i.rr.key;
            const o = l ? l(r) : undefined;
            if (t === undefined || t.r !== Array.isArray(r) || !famGuessing(i.rr) || i.l && o !== undefined && keyAt(l, t) !== o) {
                // A keyed row: paired by key with the guessed row it answers
                // (#4329, store/optimistic.ts `pairRows`).
                t = undefined;
                if (o !== undefined) for (const e of i.rr.live) if (e !== i && e.r === Array.isArray(r) && hasGuess(e) && l(e.p) === o) {
                    t = e;
                    break;
                }
            }
            if (t !== undefined) {
                thinReconcile(t.p, r, i.rr.key ?? null, 0);
                if (e !== t.v) writeSlot(i, n, t.v);
                return true;
            }
            // A row another store's guess lent as it is (a chain to that store's
            // proxy, not a copy) keeps it when the landing returns its key (Q-D):
            // the lent row takes the server object as its truth, so a guess of
            // that store's still out on the row shows until its action ends
            // (F-11, #4902).
                        if (o !== undefined && i.l && carries(i.k)) for (const e of L.screen(i)) {
                const t = isWrappable(e) ? i.rr.map.get(e)?.c : null;
                if (t && l(t) === o) return thinReconcile(t, r, l, 0), writeSlot(i, n, chainSlot(i, t)), 
                true;
            }
        }
        writeSlot(i, n, r);
        return true;
    },
    deleteProperty(e, n) {
        const t = e[$S];
        if (inDraft(t)) write(t, n, ABSENT);
        return true;
    },
    getPrototypeOf: e => protoNow(e[$S]),
    setPrototypeOf: () => false
};

/** A chained target's traps: a key with no own value reads the chained
 * store's proxy (its identity, its nodes: inner writes flow with no
 * re-derive, #2941); a switch of chain notifies through `cv`. */
/** A read through the chain. A user's draft composes on what the user
 * sees: the chain's own guesses too (the writer's view, #3672 shadow). */ const inner = (e, n) => {
    if (!inDraft(e)) return n();
    const t = writerView;
    writerView ||= userWrite;
    try {
        return untrack(n);
    } finally {
        writerView = t;
    }
};

function chainTracked(e) {
    if (inDraft(e) || getObserver() === null) return false;
    read(e.cv ??= slot(e, 0, isEqual, $PROXY));
    return true;
}

function chainHas(e, n) {
    if (n === $THIN || n === $PROXY || n === $TRACK) return true;
    if (e.rr !== null) pullFamily(e);
    const t = chainTracked(e);
    if (e.l) {
        const i = L.ix(n);
        if (i !== -2) return L.has(e, i, t);
    }
    let i = e.n?.[n];
    if (i === undefined && t) i = nodeOf(e, n);
    const r = i === undefined ? DELEGATE : t ? read(i) : peek(i, e);
    return r === DELEGATE ? inner(e, () => n in e.c) : r !== ABSENT;
}

function chainGet(e, n, t) {
    if (n === $THIN) return e;
    if (n === $PROXY) return t;
    if (n === $REFRESH) return e.rr?.node ?? undefined;
    if (e.rr !== null) pullFamily(e);
    const i = chainTracked(e);
    if (n === $TRACK) return track(e), inner(e, () => e.c[$TRACK]);
    if (e.l) {
        const t = L.ix(n);
        if (t !== -2) return L.get(e, t, i);
    }
    let r = e.n?.[n];
    // A prototype member (an array method) is the chained store's.
        const l = e.c[$THIN];
    if (r === undefined && !hasOwn.call(l.v, n) && l.n?.[n] === undefined && n in l.v) return e.c[n];
    if (r === undefined && i) r = nodeOf(e, n);
    const o = r === undefined ? DELEGATE : i ? read(r) : peek(r, e);
    // A guess over the chain: its reader also hears the chain, so a guess
    // that ends silently (equal through the chain, A17) leaves it listening.
        if (i && o !== DELEGATE && r.l & CONFIG_GUESS) inner(e, () => e.c[n]);
    if (o === DELEGATE) {
        const t = inner(e, () => e.c[n]);
        return e.rr !== null && isThin(t) && t[$THIN].rr !== e.rr ? subChain(e, n, t) : t;
    }
    return o === ABSENT ? undefined : child(e, o);
}

const CHAIN = {
    get: (e, n, t) => chainGet(e[$S], n, t),
    has: (e, n) => chainHas(e[$S], n),
    ownKeys(e) {
        const n = e[$S];
        if (n.rr !== null) pullFamily(n);
        if (chainTracked(n)) track(n), Reflect.ownKeys(n.c);
        return keysOf(n);
    },
    getOwnPropertyDescriptor(e, n) {
        const t = e[$S];
        if (t.r && n === "length") return {
            value: valueOf(t, n),
            writable: true,
            enumerable: false,
            configurable: false
        };
        if (!chainHas(t, n)) return undefined;
        return {
            value: chainGet(t, n, t.p),
            writable: true,
            enumerable: true,
            configurable: true
        };
    }
};

/** A chained target's child read through the chain is this family's own
 * proxy, chained to the inner child: a write through it stays in this store
 * (#2932, each level its own proxies). */ const subChains = new WeakMap;

const rowChains = new WeakMap;

/** The raws a chain reads through: no data of their own (an echo compares
 * them by identity, thinOptimistic.ts). */ const chainRaws = new WeakSet;

const chainedRaw = e => e === DELEGATE || chainRaws.has(e);

function subChain(e, n, t) {
    let i = subChains.get(e);
    if (i === undefined) subChains.set(e, i = new Map);
    const r = t[$THIN].r;
    // A list's row is the source row's view wherever it sits: identity
    // follows the row (CS-R2), so a reorder moves it. A record's child is
    // the key's.
        let l;
    if (e.r && (l = rowChains.get(e)) === undefined) rowChains.set(e, l = new WeakMap);
    let o = l !== undefined ? l.get(t) : i.get(n);
    if (o === undefined || o.r !== r) {
        const n = r ? [] : {};
        chainRaws.add(n);
        thinWrap(n, e.rr, e);
        o = e.rr.map.get(n);
        if (l !== undefined) l.set(t, o);
    }
    if (i.get(n) !== o) i.set(n, o);
    // A list a user's write made a private copy stays one (`privatize`).
        if (o.c !== null || !o.w) chainTo(o, t);
    return o.p;
}

/** A derived store seeded with another store reads it through live. */ const thinChain = (e, n) => chainTo(e[$THIN], n);

function chainTo(e, n) {
    if (e.c === n) return;
    const t = e.c;
    e.c = n;
    giveWay(e, t === null);
}

/** Own values give way to the chain's (a guess or a pending write too). */ function giveWay(e, n) {
    if (e.n !== null) for (const n of Reflect.ownKeys(e.n)) put(e, e.n[n], () => DELEGATE);
    if (e.l ? e.k !== null : n && e.k !== null) put(e, e.k, e.l ? () => CHAINED : e => e + 1);
    if (e.cv !== null) put(e, e.cv, e => e + 1);
}

/** A user's writes on a derived store's view of another store, by target:
 * the chain a list left to take them (`privatize`), else null. */ const overlays = e => e.ov ??= new Map;

/** The derive answered with the store again: the answer replaces what a
 * user wrote on its view, under `e` (CS-R4). */ function answered(e) {
    const n = e.rr.ov;
    if (n === undefined || userWrite) return;
    for (const [t, i] of n) {
        let r = t;
        while (r !== null && r !== e) r = r.u;
        if (r === null) continue;
        n.delete(t);
        if (t.c === null) i !== null && chainTo(t, i); else giveWay(t, true);
    }
}

/** A user's write to a list read through a chain: the list is the view's
 * own from here (its rows still the source rows' views), so the source's
 * later inserts and removals leave no hole in it. */ function privatize(e) {
    const n = e.c[$THIN];
    overlays(e.rr).set(e, e.c);
    unchain(e, t => {
        const i = valueOf(n, t);
        return isWrappable(i) && !n.s && !isRawValue(i) ? unwrapThin(subChain(e, t, child(n, i))) : i;
    });
}

/** A family slot holding another store: a raw of this family's, chained
 * to it (#2864, #4845). */ function chainSlot(e, n, t = true) {
    // One raw per chained store in a family: two slots holding one store
    // are one row (an alias stays an alias).
    const i = e.rr.cm ??= new WeakMap;
    let r = i.get(n);
    if (r === undefined) {
        i.set(n, r = Array.isArray(n) ? [] : {});
        chainRaws.add(r);
        thinWrap(r, e.rr, e);
        chainTo(e.rr.map.get(r), n);
    } else if (t) {
        // Written again: the store's view anew (a private list re-chains).
        const t = e.rr.map.get(r);
        chainTo(t, n);
        answered(t);
    }
    return r;
}

/** Leave the chain: every key takes the value it showed as its own. */ function unchain(e, n = n => valueOf(e.c[$THIN], n)) {
    const t = e.c[$THIN];
    const fix = (e, t) => {
        if (e.le === DELEGATE) e.le = n(t);
        if (e.ue === DELEGATE) e.ue = n(t);
    };
    if (e.n !== null) for (const n of Reflect.ownKeys(e.n)) fix(e.n[n], n);
    // A list's rows are its arrangement's, not nodes.
        const row = n => e.l && L.ix(n) !== -2;
    for (const i of keysOf(t)) if (e.n?.[i] === undefined && !row(i)) nodeOf(e, i, n(i));
    // A seed key the chain lacks reads absent too.
        for (const n of ownOf(e.v)) if (e.n?.[n] === undefined && !row(n)) nodeOf(e, n, ABSENT);
    if (e.l) L.unchain(e, keysOf(t), n);
    e.c = null;
    e.w = e.gone = true;
 // its nodes hold the chain's values, not the raw's
        if (e.cv !== null) put(e, e.cv, e => e + 1);
}

function replace(e, n) {
    if (n === e.v && e.n === null && e.k === null) return;
    for (const t of keysOf(e)) if (!hasOwn.call(n, t)) write(e, t, ABSENT);
    for (const t of ownOf(n)) write(e, t, e.s ? n[t] : held(e, n[t]));
}

const ASYNC_SETTER = "[ASYNC_STORE_SETTER] Store setter callback returned a Promise. A store setter is a synchronous transaction: " + "the draft closes when the callback returns, so writes after an `await` are lost. " + "Move the await into an action() and call the setter from there.";

function devGuardStoreSetterResult(e) {
    if (e == null || typeof e !== "object" && typeof e !== "function") return;
    if (typeof e.then !== "function") return;
    emitDiagnostic({
        code: "ASYNC_STORE_SETTER",
        kind: "write",
        severity: "error",
        message: ASYNC_SETTER,
        ownerId: context?.id,
        ownerName: context?._name,
        data: {
            operation: "setStore"
        }
    });
    throw new Error(ASYNC_SETTER);
}

function thinSetter(e, n, t = true) {
    if (writeHook !== null) writeHook(e);
    const i = userWrite;
    userWrite = t;
    const r = L === null ? 0 : L.mark();
    const l = e[$THIN];
    scopes.push(scopeOf(l));
    writing++;
    const o = session, u = l.ws;
    l.ws = session = ++sessions;
    let f;
    try {
        f = n(e);
        // The sync writes stand (they notified); a thenable is the async-setter
        // mistake, thrown before any adoption (store.ts `storeSetter`).
                if (false && t) ;
        if (f !== undefined && f !== e && isWrappable(f)) {
            const n = e[$THIN];
            // A user's returned value is a shallow diff on every store: the
            // keyed diff is the derive's. On an optimistic store it is the guess,
            // one write per key or index that differs (D-33); rows the setter
            // carried over are the store's own.
                        replace(n, unwrapThin(f));
        }
    } finally {
        // The writes made stand, as a record's do when the setter throws.
        if (L !== null) L.close(r);
        if (! --writing && draftRead !== null) joinFuture(draftRead), draftRead = null;
        scopes.pop();
        session = o;
        l.ws = u;
        userWrite = i;
    }
    const s = heldHit;
    if (s !== null && writing === 0) {
        heldHit = null;
        if (!(s.R & REACTIVE_DIRTY)) {
            s.R = s.R & ~REACTIVE_CHECK | REACTIVE_DIRTY;
            insertIntoHeap(s, dirtyQueue);
            schedule();
        }
    }
}

let heldHit = null;

function createThinStore(e, n, t) {
    const i = unwrapThin(e);
    if (n) {
        if (Array.isArray(i)) for (const e of i) rawThin(e); else for (const e in i) rawThin(i[e]);
    }
    const r = wrap(i);
    // Dependency edges (store/edges.ts): the root is named like a plain signal.
        if (signalHook !== null) signalHook(r[$THIN]);
    if (n) r[$THIN].s = true;
    return [ r, e => thinSetter(r, e) ];
}

/** A shallow store's record is raw by contract (types.ts `markRawOne`); a
 * store placed in it stays a store. */ function rawThin(e) {
    if (!isWrappable(e) || isThin(e)) return;
    markRaw(e);
}

/** A list answering a derived store seeded with a record (a seedless
 * derive's `{}`): the root becomes a list, over a raw of its own. */ function thinListRoot(e) {
    const n = e[$THIN];
    if (!n.r && n.c === null) {
        n.rr.map.set(n.v = [], n);
        n.r = true;
        if (n.l = !!n.rr.opt) L.root(n);
    }
}

/** Keyed merge of `next` into the store (inside a setter). */ function thinReconcile(e, n, t, i = 1) {
    reconcileTarget(e[$THIN], n, t, i);
}

// Descend only where a proxy exists below: a subtree nobody read has no
// identity or readers to keep, so the new value just takes the slot.
let sentFor = null;

let sentSet = null;

/** `pv` is re-sent elsewhere in `next`, the parent's new value. */ function resent(e, n, t) {
    if (e.r) {
        // A Set costs more to build than a short list costs to scan.
        if (n.length < 9) return n.includes(t);
        if (sentFor !== n) sentFor = n, sentSet = new Set(n);
        return sentSet.has(t);
    }
    for (const e in n) if (n[e] === t) return true;
    return false;
}

/** The draft's value of a key: the raw's while no write moved it. */ const curOf = (e, n) => !e.w && e.c === null ? seed(e, n) : valueOf(e, n);

/** A row no write moved off its raw keys by the raw (no proxy read). */ function keyOf(e, n, t) {
    if (!isWrappable(t)) return undefined;
    const i = e.get(t);
    return i !== undefined && (i.w || i.c !== null) ? keyAt(n, i) : n(t);
}

/** A written row's key: a named key (`reconcile(v, "id")`, its keyFn
 * carries the name) is read off the draft, not through the proxy, unless
 * it is an object or the prototype may answer it. */ function keyAt(e, n) {
    const t = e.k;
    if (t !== undefined && n.c === null && n.o === null) {
        const e = valueOf(n, t);
        if (e === ABSENT ? !(t in n.v) : e === null || typeof e !== "object") return e === ABSENT ? undefined : e;
    }
    return e(n.p);
}

/** The source last merged into a plain store's row, re-sent and nothing
 * written since: the row stays, with nothing to diff. */ const kept = (e, n, t, i, r) => e.rr === null && t.get(i)?.sv === r && !t.has(r) && !resent(e, n, i);

function merge(e, n, t, i, r, l, o) {
    // The same raw re-sent over a row a write moved off it: back to the raw.
    if (r === l) {
        if (isWrappable(l)) {
            const n = t.get(r);
            if (n?.w) n.ws = e.ws, reconcileTarget(n, l, i, 0), n.w = false;
        }
        return l;
    }
    if (typeof l !== "object" || l === null) return l;
    // A row nothing ever wrapped has no identity or readers to keep.
        if (e.rr === null && t.get(r) === undefined && !isThin(l)) return l;
    if (kept(e, n, t, r, l)) return r;
    // A store inside a derive's value: the slot chains to it (#2864).
        if (e.rr !== null && isThin(l) && l[$THIN].rr !== e.rr) return chainSlot(e, l);
    if (isThin(l) && isThin(l = held(e, l))) return l;
    if (r === l || !isWrappable(r) || !isWrappable(l) || Array.isArray(r) !== Array.isArray(l)) return l;
    const u = t.get(r);
    // A raw already wrapped, or re-sent at another slot, is its own row:
    // identity travels with the raw (#4001).
    // (A row chained to a store is that store's alias, never a plain row's.)
        if (u === undefined || u.c !== null || t.has(l) || resent(e, n, r)) return l;
    // A keyed diff of a plain store does not walk a value nothing below ever
    // read through a node (a proxy alone, read untracked): the slot takes the
    // new raw whole and a capture may detach (#2902, the pruning contract).
    // A list row matched by key keeps its proxy and is merged one level; its
    // node-less children are still swapped whole (#5220). Positional and
    // derived diffs adopt.
        if (!u.d && i !== null && e.rr === null && !o) return l;
    // `paired`: the list pass already matched the two rows' keys.
        if (i !== null && !o) {
        const e = u.w || u.c !== null ? keyAt(i, u) : i(r);
        if (e !== undefined && e !== i(l)) return l;
    }
    // The same source re-sent over a row it was merged into, untouched since:
    // nothing to diff (the identity skip a written row lost its raw for).
        u.ws = e.ws;
    reconcileTarget(u, l, i, 0);
    if (e.rr === null) u.sv = l;
    return r;
}

function reconcileTarget(e, n, t, i) {
    const r = e.p;
    // A derive returned a store: chain to it (#2941); a plain value ends a chain.
        if (i === 1 && e.rr !== null) {
        if (isThin(n) && n[$THIN].rr !== e.rr) return chainTo(e, n), answered(e);
        if (e.c !== null) unchain(e);
    }
    n = unwrapThin(n);
    if (n === e.v && e.n === null && !(e.l && (e.k !== null || e.da !== null))) return;
    if (i && t !== null) {
        const l = t(r);
        if (l !== undefined && l !== t(n)) {
            if (i > 1) throw new Error("");
            return replace(e, n);
        }
    }
    if (e.s && e.rr === null) {
        if (e.r) {
            const t = valueOf(e, "length");
            for (let t = 0; t < n.length; t++) rawThin(n[t]), write(e, t, n[t]);
            for (let i = n.length; i < t; i++) write(e, i, ABSENT);
            write(e, "length", n.length);
        } else {
            for (const t of keysOf(e)) if (!hasOwn.call(n, t)) write(e, t, ABSENT);
            for (const t of ownOf(n)) rawThin(n[t]), write(e, t, n[t]);
        }
        return;
    }
    const l = e.rr?.map ?? targets;
    if (e.r) {
        const i = curOf(e, "length");
        const r = sentFor, o = sentSet;
        const u = bumpFor, f = bumped;
        if (e.rr === null) bumpFor = e, bumped = false;
        let s = null;
        let c = null;
        // The old rows' keys from the first mismatch on (`keyOf` once per row).
                let a = null;
        let d = null;
        for (let r = 0; r < n.length; r++) {
            const o = n[r];
            // An unwritten list's slot is its raw's (an index is no prototype's).
                        let u = r >= i ? ABSENT : d !== null ? d[r] : undefined;
            if (r < i && d === null) u = !e.w && e.c === null && (u = e.v[r]) !== undefined ? u : curOf(e, r);
            let f = r < i ? u : undefined;
            // The same raw at the same slot, its row unmoved by a write: the
            // write would be a no-op and there is nothing below to diff.
                        if (f === o && (typeof o !== "object" || o === null || !l.get(o)?.w)) continue;
            // The source last merged into the row at this slot, re-sent and
            // nothing written since: no pairing or diff (`merge`'s identity skip,
            // and the slot keeps its row, so the write is a no-op).
                        if (kept(e, n, l, f, o)) continue;
            const O = t !== null && isWrappable(o) ? t(o) : undefined;
            if (O !== undefined && (a !== null && r < i ? a[r] : keyOf(l, t, f)) !== O) {
                if (s === null) {
                    // Every slot before `i` kept its own row (paired by key at its
                    // slot), so only the rows from `i` on can answer a later key.
                    s = new Map;
                    a = [];
                    d = [];
                    for (let n = r; n < i; n++) {
                        const i = d[n] = n === r ? u : curOf(e, n);
                        const o = keyOf(l, t, i);
                        a[n] = o;
                        if (o !== undefined && !s.has(o)) s.set(o, i);
                    }
                    // The truth answering a guessed row (a push the user made) takes
                    // that row's identity: the row keeps its proxy and readers (D-34,
                    // store/optimistic.ts `pairRows`).
                                        if (e.l) c = L.made(e, s, e => keyOf(l, t, e));
                    // A returned answer pairs a row the list no longer holds with the
                    // guessed target of its key, as a draft's write does (#4907, the
                    // set trap's keyed pairing): the row keeps its guess.
                                        if (guessed !== null && e.rr?.opt && famGuessing(e.rr)) for (const n of e.rr.live) if (n !== e && hasGuess(n)) {
                        const e = keyOf(l, t, n.v);
                        if (e !== undefined && !s.has(e)) s.set(e, n.v);
                    }
                }
                f = s.get(O);
            }
            // The truth of a row the guess made is the guess's hold's until it
            // commits: the screen keeps the row as guessed (D-34).
                        const h = holdIn;
            if (c?.has(f)) holdIn = L.hold(e);
            const E = merge(e, n, l, t, f, o, O !== undefined);
            holdIn = h;
            if (e.rr !== null) write(e, r, E); else if (!Object.is(u, E)) write(e, r, E, u);
        }
        sentFor = r, sentSet = o;
        for (let t = n.length; t < i; t++) write(e, t, ABSENT);
        if (bumpFor === e) {
            const n = bumped;
            bumpFor = u, bumped = f;
            if (n && e.k !== null) put(e, e.k, e => e + 1);
        }
        write(e, "length", n.length);
        return;
    }
    // Keys `next` lacks go absent (`write` skips one already absent).
        if (e.c !== null) {
        for (const t of keysOf(e)) if (!hasOwn.call(n, t)) write(e, t, ABSENT);
    } else {
        for (const t of e.mk ??= ownOf(e.v)) if (!hasOwn.call(n, t)) write(e, t, ABSENT);
        const t = e.n;
        if (t !== null && e.x) for (const i of Reflect.ownKeys(t)) if (!hasOwn.call(e.v, i) && !hasOwn.call(n, i)) write(e, i, ABSENT);
    }
    const o = ownOf(n);
    // Only a record with a key `Object.keys` leaves out can hide one.
        const u = Object.keys(n).length !== o.length;
    for (const i of o) {
        const r = curOf(e, i);
        const o = n[i];
        // A key `next` hides keeps its attribute (A29, #3706).
                if (u && !propertyIsEnumerable.call(n, i)) {
            if (!(r instanceof Box && !r.d.enumerable && Object.is(r.d.value, o))) write(e, i, new Box({
                value: o,
                writable: true,
                enumerable: false,
                configurable: true
            }));
        } else if (typeof o !== "object" || o === null) {
            if (r !== o) write(e, i, o, e.rr === null ? r : write);
        } else if (r !== o || l.get(o)?.w) {
            const u = merge(e, n, l, t, r === ABSENT ? undefined : r, o);
            if (e.rr !== null) write(e, i, u); else if (!Object.is(r, u)) write(e, i, u, r);
        }
    }
    const f = protoOf(n);
    if (e.c === null && f !== protoNow(e)) put(e, protoNode(e), () => f), e.w = true
    /** A snapshot copy's property: a boxed or non-plain one keeps its attributes. */;
}

function setProp(e, n, t, i) {
    let r = i instanceof Box ? i.d : Object.getOwnPropertyDescriptor(n, t);
    if (r !== undefined && (r.get || r.set)) {
        if (i instanceof Box) return void Object.defineProperty(e, t, r);
        r = undefined;
 // a data write replaced the raw accessor (#3949)
        }
    if (i instanceof Box) i = i.d.value;
    if (r === undefined || r.enumerable && r.writable) e[t] = i; else if (typeof t === "symbol" && !r.enumerable) return; else Object.defineProperty(e, t, {
        ...r,
        value: i,
        configurable: true
    });
}

/** Plain copy of the reader's frame; untouched subtrees keep source identity. */ function thinSnapshot(e, n = new Map, t = (isThin(e) ? e[$THIN].rr : null)) {
    // A store held inside another's value is read as its own family's.
    if (isThin(e)) t = e[$THIN].rr;
    const i = unwrapThin(e);
    if (i === null || typeof i !== "object") return i;
    const r = (t?.map ?? targets).get(i);
    if (r === undefined) return i;
    if (n.has(i)) return n.get(i);
    if (r.c !== null) {
        const e = r.c[$THIN];
        const l = r.r ? [] : Object.create(Object.getPrototypeOf(i));
        n.set(i, l);
        if (r.r) l.length = valueOf(r, "length");
        for (const i of keysOf(r)) {
            if (r.r && i === "length") continue;
            if (r.l && L.ix(i) !== -2) {
                l[i] = thinSnapshot(valueOf(r, i), n, t);
                continue;
            }
            const o = r.n?.[i];
            const u = o !== undefined && peek(o, r) !== DELEGATE;
            const f = u ? undefined : valueOf(e, i);
            // A child read through the chain is this family's sub-chain: its
            // guesses are part of the frame (#2932).
                        const s = u ? undefined : r.r && isObj(f) ? rowChains.get(r)?.get((e.rr?.map ?? targets).get(f)?.p) : subChains.get(r)?.get(i);
            l[i] = u ? thinSnapshot(valueOf(r, i), n, t) : s !== undefined && unwrapThin(s.c) === f ? thinSnapshot(s.p, n, t) : thinSnapshot(f, n, e.rr);
        }
        return l;
    }
    n.set(i, i);
    let l = null;
    const o = keysOf(r);
    // A raw of plain data copies by assignment: no descriptor per key.
        if (r.pl ??= plainData(i, r.r)) {
        const e = r.w;
        if (e) l = copyOf(r, i, o, n, 0);
 // unwritten: every node holds the raw
                for (let u = 0; u < o.length; u++) {
            const f = o[u];
            if (r.r && f === "length") continue;
            const s = e ? valueOf(r, f) : i[f];
            if (s instanceof Box) {
                if (l === null) l = copyOf(r, i, o, n, u);
                setProp(l, i, f, s);
                continue;
            }
            const c = s !== null && typeof s === "object" ? thinSnapshot(s, n, t) : s;
            if (l === null && c !== s) l = copyOf(r, i, o, n, u);
            if (l !== null) l[f] = c;
        }
        return l ?? i;
    }
    const start = () => {
        if (l === null) {
            l = r.r ? [] : Object.create(protoNow(r));
            n.set(i, l);
            if (r.r) l.length = valueOf(r, "length");
            for (const e of o) if (e !== "length" || !r.r) setProp(l, i, e, valueOf(r, e));
        }
    };
    if (r.w) start();
 // unwritten: every node holds the raw
        for (const e of o) {
        if (r.r && e === "length") continue;
        const o = Object.getOwnPropertyDescriptor(l ?? i, e);
        if (o === undefined || o.get || o.set) continue;
        const u = o.value;
        const f = thinSnapshot(u, n, t);
        if (f !== u) start(), Object.defineProperty(l, e, {
            ...o,
            value: f
        });
    }
    return l ?? i;
}

/** Every own property of `o` is plain data (an array's `length` aside). */ function plainData(e, n) {
    for (const t of ownOf(e)) {
        if (n && t === "length") continue;
        const i = Object.getOwnPropertyDescriptor(e, t);
        if (i.get || i.set || !i.enumerable || !i.writable) return false;
    }
    return true;
}

/** A snapshot's copy of a plain-data target, its first `n` keys taken
 * from the raw (the ones the walk passed unchanged). */ function copyOf(e, n, t, i, r) {
    const l = e.r ? [] : Object.create(protoNow(e));
    i.set(n, l);
    if (e.r) l.length = valueOf(e, "length");
    for (let i = 0; i < r; i++) {
        const r = t[i];
        if (!(e.r && r === "length")) l[r] = n[r];
    }
    return l;
}

/** Tracking copy: subscribes to every reachable key set and value, and
 * returns snapshot()'s copy (its shape and identity). */ const isObj = e => e !== null && typeof e === "object";

function thinDeep(e) {
    const n = new Set;
    // The traps called directly: a Proxy's invariant checks cost as much again.
        const walk = e => {
        const t = isThin(e) ? e[$THIN] : undefined;
        if (t === undefined || n.has(t)) return;
        n.add(t);
        // A plain store's target is one node for it (bumped by every write to
        // it, its key set's too): values and keys are read, not tracked.
                if (t.rr === null && t.c === null && !inDraft(t) && getObserver() !== null) {
            read(t.dv ??= slot(t, 0, isEqual, $DEEP));
            for (const e of keysOf(t)) {
                // A leaf's node outside any lane, primitive staged and committed:
                // nothing below it to walk (the frame value is one of the two).
                const n = t.n?.[e];
                if (n !== undefined && n.T === null && !isObj(n.le) && (n.ue === NOT_PENDING || !isObj(n.ue))) continue;
                const i = valueOf(t, e);
                if (i !== null && typeof i === "object" && !(i instanceof Box)) walk(child(t, i));
            }
            return;
        }
        const i = {
            [$S]: t
        };
        for (const e of ownKeysOf(t)) walk(BASE.get(i, e, t.p));
    };
    walk(e);
    // One untracked frame for the copy, not one per value read.
        return untrack(() => thinSnapshot(e));
}

export { $THIN, ABSENT as ABSENT_THIN, CHAINED, DELEGATE, carries, chainedRaw, createThinStore, frameRead, inDraft, installThinGuesses, installThinList, installThinStands, isThin, keyNode, linkedTo, noteParent, placed, releaseSettled, stageRow, subChain, thinChain, child as thinChild, thinDeep, echo as thinEcho, guess as thinGuess, guessed as thinGuessed, inner as thinInner, keyOf as thinKeyOf, thinListRoot, nodeOf as thinNodeOf, peek as thinPeek, put as thinPut, thinReconcile, replace as thinReplace, thinRunDirect, thinSetter, thinSnapshot, under as thinUnder, userWrite as thinUserWrite, thinWrap, writing as thinWriting, unwrapThin };