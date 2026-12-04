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
const DATE_CYCLES = ['Monthly', 'Bi-Monthly', 'Quarterly', 'Bi-Annually', 'Annually'];

function rollFirstPayment(item, year, yearStart) {
    const d = parseIso(item.firstPayment);
    const step = WEEK_CYCLE_DAYS[item.cycle];
    if (step) {
        const diff = daysBetween(d, yearStart);
        if (diff <= 0) return item.firstPayment; // already on/after year start
        const n = Math.ceil(diff / step) * step;
        return toIso(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
    }
    if (DATE_CYCLES.includes(item.cycle)) {
        if (d.getFullYear() === year) return item.firstPayment;
        const day = (d.getMonth() === 1 && d.getDate() === 29) ? 28 : d.getDate();
        return toIso(new Date(year, d.getMonth(), day));
    }
    return item.firstPayment;
}

function rollRevisions(item, yearStart, startIso) {
    const revs = item.revisions;
    if (!Array.isArray(revs) || revs.length === 0) return revs;
    let inForce = null;
    for (const r of revs) if (parseIso(r.fromDate) <= yearStart) inForce = r;
    if (!inForce) return revs;
    const future = revs.filter(r => parseIso(r.fromDate) > yearStart);
    return [{ ...inForce, fromDate: startIso }, ...future];
}

/** Deep copy of `budget` with year = `year` and item dates/revisions moved into it. Never mutates input. */
export function rollBudgetToYear(budget, year) {
    const out = JSON.parse(JSON.stringify(budget));
    out.year = year;
    const yearStart = getYearStart(year);
    const startIso = toIso(yearStart);
    for (const key of ['outgoings', 'contributionItems', 'income', 'bonuses']) {
        if (!Array.isArray(out[key])) continue;
        for (const item of out[key]) {
            if (item.firstPayment) item.firstPayment = rollFirstPayment(item, year, yearStart);
            if (item.revisions) item.revisions = rollRevisions(item, yearStart, startIso);
        }
    }
    return out;
}
