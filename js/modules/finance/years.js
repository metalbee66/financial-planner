/**
 * Finance year maths + rolling a budget's dates into a new year.
 * Pure functions. data.js imports are used only inside functions (data.js will
 * import from this module, so a top-level use would hit the circular import).
 */

import { getYearStart } from '../../data.js';

export const FIRST_FINANCE_YEAR = 2026;
export const FINANCE_YEAR_KEY = 'finance_year';
export const LEGACY_KEYS = { budgetCY: 'budget_cy26', budgetNY: 'budget_ny27', actuals: 'week_actuals_cy26' };

export function budgetKey(year) { return `budget_${year}`; }
export function actualsKey(year) { return `week_actuals_${year}`; }

const DAY_MS = 86400000;
const pad = n => String(n).padStart(2, '0');
function toIso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseIso(s) { return new Date(s + 'T00:00:00'); }
/** Whole days from a to b, DST-safe (both local-midnight dates). */
function daysBetween(a, b) {
    return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) -
        Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY_MS);
}

/** The planner year Y where getYearStart(Y) <= date < getYearStart(Y+1). */
export function plannerYearOf(date) {
    const y = date.getFullYear();
    if (date >= getYearStart(y + 1)) return y + 1;
    if (date < getYearStart(y)) return y - 1;
    return y;
}

/** Week index (0-51) of date within planner year `year`; a 53rd week folds into 51. */
export function weekIndexInYear(date, year) {
    return Math.min(51, Math.floor(daysBetween(getYearStart(year), date) / 7));
}

const WEEK_CYCLE_DAYS = { Weekly: 7, Fortnightly: 14 };
const MONTH_CYCLE_STEP = { Monthly: 1, 'Bi-Monthly': 2, Quarterly: 3, 'Bi-Annually': 6, Annually: 12 };

function rollFirstPayment(item, year, yearStart) {
    const d = parseIso(item.firstPayment);
    const step = WEEK_CYCLE_DAYS[item.cycle];
    if (step) {
        const diff = daysBetween(d, yearStart);
        if (diff <= 0) return item.firstPayment; // already on/after year start
        const n = Math.ceil(diff / step) * step;
        return toIso(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
    }
    const months = MONTH_CYCLE_STEP[item.cycle];
    if (months) {
        if (d.getFullYear() === year) return item.firstPayment;
        // The cycle's earliest month in `year` (Annually keeps its month): calcPaymentSchedule skips anything
        // before firstPayment, so a mid-year anchor would drop that year's earlier payments.
        const month = d.getMonth() % months;
        const day = Math.min(d.getDate(), new Date(year, month + 1, 0).getDate()); // clamp to month length
        return toIso(new Date(year, month, day));
    }
    return item.firstPayment;
}

/**
 * Fold the revision in force at year start into the base rate and drop it (and older ones); later revisions stay.
 * Budget views price at today, so a revision re-dated to year start would not apply before cutover.
 * Mutates `item` (the caller's deep copy).
 */
function rollRevisions(item, yearStart) {
    const revs = item.revisions;
    if (!Array.isArray(revs) || revs.length === 0) return;
    let inForce = null;
    for (const r of revs) if (parseIso(r.fromDate) <= yearStart) inForce = r;
    if (!inForce) return;
    item.weekly = inForce.weekly;
    item.revisions = revs.filter(r => parseIso(r.fromDate) > yearStart);
}

/** Deep copy of `budget` with year = `year` and item dates/revisions moved into it. Never mutates input. */
export function rollBudgetToYear(budget, year) {
    const out = JSON.parse(JSON.stringify(budget));
    out.year = year;
    const yearStart = getYearStart(year);
    for (const key of ['outgoings', 'contributionItems', 'income', 'bonuses']) {
        if (!Array.isArray(out[key])) continue;
        for (const item of out[key]) {
            if (item.firstPayment) item.firstPayment = rollFirstPayment(item, year, yearStart);
            if (item.revisions) rollRevisions(item, yearStart);
        }
    }
    return out;
}

/**
 * Store interface used by the migration and cutover (Firebase / localStorage adapters come later).
 * @typedef {Object} FinanceStore
 * @property {(key: string) => Promise<object|null>} get  Server-authoritative (never a stale cache). Must THROW
 *   when it cannot read, never return null for an error.
 * @property {(key: string, value: object) => Promise<boolean>} createIfAbsent  Atomic: writes only if the key is
 *   absent; resolves whether it wrote (Firebase: a transaction where cur === null).
 * @property {(key: string, field: string, value: any) => Promise<void>} setField  Writes one child field only.
 * @property {(expected: number|null, next: number) => Promise<boolean>} casMarker
 *   Atomically set `finance_year` to `{ current: next }` only if its current `.current === expected` (null = absent).
 */

async function readMarker(store) {
    const m = await store.get(FINANCE_YEAR_KEY);
    return m ? m.current : null;
}

/**
 * One-off migration from the legacy cy26/ny27 keys (or fresh-install setup). Never writes legacy keys.
 * @param {FinanceStore} store
 * @param {Date} today
 * @returns {Promise<{year: number, fresh: boolean}>}
 */
export async function ensureFinanceYear(store, today) {
    const existing = await readMarker(store);
    if (existing !== null) return { year: existing, fresh: false };

    const legacyCY = await store.get(LEGACY_KEYS.budgetCY);
    if (legacyCY) {
        const legacyNY = await store.get(LEGACY_KEYS.budgetNY);
        const legacyActuals = await store.get(LEGACY_KEYS.actuals);
        const y = FIRST_FINANCE_YEAR;
        await store.createIfAbsent( budgetKey(y), legacyCY);
        await store.createIfAbsent( actualsKey(y), legacyActuals ?? {});
        await store.createIfAbsent( budgetKey(y + 1), rollBudgetToYear(legacyNY ?? legacyCY, y + 1));
        await store.casMarker(null, y);
        return { year: await readMarker(store), fresh: false };
    }

    await store.casMarker(null, Math.max(FIRST_FINANCE_YEAR, plannerYearOf(today)));
    return { year: await readMarker(store), fresh: true };
}

/**
 * Advance the finance year marker once per planner-year boundary passed. Never deletes, never overwrites
 * budget_<cy> (creates it from defaults only if absent) and never writes week_actuals_<cy>. Safe for two browsers
 * to run at once (marker advances via compare-and-set).
 * @param {FinanceStore} store
 * @param {number} cy current finance year
 * @param {Date} today
 * @returns {Promise<number>} the new current year
 */
export async function runCutover(store, cy, today) {
    while (today >= getYearStart(cy + 1)) {
        let cyBudget = await store.get(budgetKey(cy));
        if (cyBudget === null) {
            const { makeDefaultBudget } = await import('../../data.js');
            await store.createIfAbsent(budgetKey(cy), rollBudgetToYear(makeDefaultBudget(cy), cy));
            cyBudget = await store.get(budgetKey(cy));
        }
        let ny = await store.get(budgetKey(cy + 1));
        if (ny === null) {
            await store.createIfAbsent(budgetKey(cy + 1), rollBudgetToYear(cyBudget, cy + 1));
            ny = await store.get(budgetKey(cy + 1));
        }
        await store.createIfAbsent(budgetKey(cy + 2), rollBudgetToYear(ny, cy + 2));
        if ((await readMarker(store)) === cy) {
            await store.setField(budgetKey(cy + 1), 'primaryAccountBalance', cyBudget.primaryAccountBalance ?? 0);
        }
        await store.casMarker(cy, cy + 1);
        cy = await readMarker(store);
    }
    return cy;
}

/**
 * In-memory store for tests. get/set yield a microtask so concurrent runs interleave; casMarker is atomic.
 * `writes` lists every key written, in order.
 */
export function makeMemStore(initial = {}) {
    const data = JSON.parse(JSON.stringify(initial));
    const writes = [];
    return {
        writes,
        async get(key) { await null; return key in data ? JSON.parse(JSON.stringify(data[key])) : null; },
        async createIfAbsent(key, value) {
            await null;
            if (key in data) return false;
            data[key] = JSON.parse(JSON.stringify(value)); writes.push(key);
            return true;
        },
        async setField(key, field, value) {
            await null;
            data[key] = { ...data[key], [field]: JSON.parse(JSON.stringify(value)) }; writes.push(key + '/' + field);
        },
        async casMarker(expected, next) {
            await null;
            const cur = data[FINANCE_YEAR_KEY] ? data[FINANCE_YEAR_KEY].current : null;
            if (cur !== expected) return false;
            data[FINANCE_YEAR_KEY] = { current: next };
            writes.push(FINANCE_YEAR_KEY);
            return true;
        },
    };
}
