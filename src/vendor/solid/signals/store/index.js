// @ts-nocheck (vendored by scripts/vendor-solid.mjs)
import { $THIN } from "./types.js";

export { $PROXY, $RECORD, $TARGET, $TRACK, isWrappable, markRaw } from "./types.js";

import { createThinStore, isThin, thinDeep, thinReconcile, thinSnapshot } from "./thin.js";

import { createThinProjection, createThinStoreDerived } from "./thinProjection.js";

import { createThinOptimisticStore } from "./thinOptimistic.js";

import "../core/verdict.js";

import "../core/core.js";

import "../core/scheduler.js";

import "../core/effect.js";

import "../core/guesses.js";

/** True when `proxy` is a SHALLOW store (children served verbatim, slots
 * replaced by reference — #2932). */ function storeIsShallow(e) {
    return isThin(e) && e[$THIN].s === true;
}

/** True when `proxy` belongs to a projection family (S3). */ function storeHasFamily(e) {
    return isThin(e) && e[$THIN].rr != null;
}

/** True when `proxy` belongs to an OPTIMISTIC family (S4). */ function storeHasOptimisticFamily(e) {
    return isThin(e) && !!e[$THIN].rr?.opt;
}

function createOptimisticStore(e, t, r) {
    return createThinOptimisticStore(e, t, r);
}

function createProjection(e, t, r) {
    return createThinProjection(e, t, r);
}

function createStore(e, t, r) {
    if (typeof e === "function") {
        return createThinStoreDerived(e, t, r);
    }
    return createThinStore(e, t?.shallow);
}

// One key function per name: the optimizer's code for the merge depends on
// its shape, which a collection reclaims once no function of it is alive.
const keyFns = new Map;

const named = e => {
    let t = keyFns.get(e);
    if (t === undefined) keyFns.set(e, t = Object.assign(t => t?.[e], {
        k: e
    }));
    return t;
};

/**
 * A setter transform that reconciles `value` into the store by key
 * (`"id"` by default; `null` positional), preserving store identity for
 * surviving rows.
 */ function reconcile(e, t = "id") {
    return r => {
        if (isThin(r)) {
            const i = t;
            thinReconcile(r, e, i === null ? null : typeof i === "string" ? named(i) : i, 2);
            return undefined;
        }
        if (r == null) throw new Error("");
        throw new Error("");
    };
}

/** Non-tracking snapshot of a store's current value (source identity for
 * unmodified subtrees). */ function snapshot(e) {
    return isThin(e) ? thinSnapshot(e) : e;
}

/** Tracking snapshot: subscribes to every reachable record. */ function deep(e) {
    return isThin(e) ? thinDeep(e) : e;
}

export { createOptimisticStore, createProjection, createStore, deep, reconcile, snapshot, storeHasFamily, storeHasOptimisticFamily, storeIsShallow };