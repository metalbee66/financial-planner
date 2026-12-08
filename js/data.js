/**
 * Budget data model, defaults, formatting helpers, and persistence.
 */

import { fbSave } from './firebase-sync.js';
import { state } from './state.js';
// Circular (years.js imports getYearStart from here): use these only inside functions.
import { FIRST_FINANCE_YEAR, budgetKey, actualsKey } from './modules/finance/years.js';

export const PAY_CYCLES = ['Weekly', 'Fortnightly', 'Monthly', 'Bi-Monthly', 'Quarterly', 'Bi-Annually', 'Annually'];
export const WEEKS_PER_YEAR = 52;
export const MONTHS_PER_YEAR = 12;
export const QUARTERS_PER_YEAR = 4;

export function getYearStart(year) {
    const jan1 = new Date(year, 0, 1);
    const day = jan1.getDay();
    const offset = day === 0 ? 1 : day === 1 ? 0 : 8 - day;
    return new Date(year, 0, 1 + offset);
}

export function getWeekDates(year) {
    const start = getYearStart(year);
    const dates = [];
    for (let i = 0; i < 52; i++) {
        const d = new Date(start);
        d.setDate(d.getDate() + i * 7);
        dates.push(d);
    }
    return dates;
}

export function getCurrentWeekIndex(year) {
    const dates = getWeekDates(year);
    const now = new Date();
    for (let i = dates.length - 1; i >= 0; i--) {
        if (now >= dates[i]) return i;
    }
    return 0;
}

// ── Conversion helpers ──
export function weeklyToMonthly(w) { return w * WEEKS_PER_YEAR / MONTHS_PER_YEAR; }
export function weeklyToQuarterly(w) { return w * WEEKS_PER_YEAR / QUARTERS_PER_YEAR; }
export function weeklyToAnnual(w) { return w * WEEKS_PER_YEAR; }
export function monthlyToWeekly(m) { return m * MONTHS_PER_YEAR / WEEKS_PER_YEAR; }
export function quarterlyToWeekly(q) { return q * QUARTERS_PER_YEAR / WEEKS_PER_YEAR; }
export function annualToWeekly(a) { return a / WEEKS_PER_YEAR; }

export function cycleToPeriodAmount(weekly, cycle) {
    switch (cycle) {
        case 'Weekly': return weekly;
        case 'Fortnightly': return weekly * 2;
        case 'Monthly': return weeklyToMonthly(weekly);
        case 'Bi-Monthly': return weeklyToMonthly(weekly) * 2;
        case 'Quarterly': return weeklyToQuarterly(weekly);
        case 'Bi-Annually': return weeklyToAnnual(weekly) / 2;
        case 'Annually': return weeklyToAnnual(weekly);
        default: return weekly;
    }
}

/** Given a cycle and an amount in that cycle's period, return weekly equivalent */
export function periodToWeekly(amount, cycle) {
    switch (cycle) {
        case 'Weekly': return amount;
        case 'Fortnightly': return amount / 2;
        case 'Monthly': return monthlyToWeekly(amount);
        case 'Bi-Monthly': return monthlyToWeekly(amount / 2);
        case 'Quarterly': return quarterlyToWeekly(amount);
        case 'Bi-Annually': return annualToWeekly(amount * 2);
        case 'Annually': return annualToWeekly(amount);
        default: return amount;
    }
}

// ── Currency formatting — accounting style: "$" pinned left, figure right ──
// fmt / fmtSigned return HTML (.acct in style.css), so set them via innerHTML.

export function fmtNum(n) {
    if (n === 0) return '-';
    return Math.abs(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Wrap a figure (an .acct-num span or an input) in the accounting layout. */
export function acct(figureHtml, sign = '') {
    return `<span class="acct"><span class="acct-cur">${sign}$</span>${figureHtml}</span>`;
}

export function fmt(n, sign = '') {
    return acct(`<span class="acct-num">${fmtNum(n)}</span>`, sign);
}

export function fmtSigned(n) {
    return fmt(n, n < 0 ? '-' : '');
}

/** Value for an input wrapped in acct() — the "$" sits outside the input. */
export function fmtField(n) {
    return n < 0 ? '-' + fmtNum(n) : fmtNum(n);
}

/** For input values — no padding, just clean display */
export function fmtPlain(n) {
    if (n === 0) return '$-';
    return '$' + fmtNum(n);
}

/** Parse "$1,234.56" or "1234.56" or "$ -" back to number */
export function parseCurrency(str) {
    if (typeof str === 'number') return str;
    const cleaned = String(str).replace(/[^0-9.\-]/g, '');
    return cleaned === '' ? 0 : parseFloat(cleaned) || 0;
}

/**
 * Get the effective weekly rate for an outgoing item at a given date.
 * Checks revisions array (sorted by fromDate) and returns the latest
 * revision that is on or before the date. Falls back to item.weekly.
 *
 * Each revision: { fromDate: 'YYYY-MM-DD', weekly: number, reason: string }
 */
export function getEffectiveWeekly(item, date) {
    if (!item.revisions || item.revisions.length === 0) return item.weekly;
    let effective = item.weekly;
    for (const rev of item.revisions) {
        if (new Date(rev.fromDate + 'T00:00:00') <= date) {
            effective = rev.weekly;
        }
    }
    return effective;
}

/** Get the current effective weekly (latest revision or base) */
export function getCurrentWeekly(item) {
    return getEffectiveWeekly(item, new Date());
}

/** Ensure items have comment and revisions fields */
export function migrateItem(item) {
    if (!item.comment && item.comment !== '') item.comment = '';
    if (!item.revisions) item.revisions = [];
    return item;
}
export const migrateOutgoing = migrateItem;

/**
 * Charges — expandable per-row entries inside a planner weekActuals item.
 * Each charge is a single transaction (e.g. a power bill payment) that
 * contributes to the row's Actual. When a row has any charges, its
 * Actual = sumCharges(charges) and the Actual input is read-only.
 */
export function sumCharges(charges) {
    if (!Array.isArray(charges)) return 0;
    return charges.reduce((s, c) => s + (typeof c.amount === 'number' ? c.amount : 0), 0);
}

export function makeCharge({ date, amount, payee = '', comment = '' } = {}) {
    return {
        id: 'ch_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        date: date || new Date().toISOString().slice(0, 10),
        amount: Number(amount) || 0,
        payee: String(payee || ''),
        comment: String(comment || ''),
    };
}

/** Backfill .charges = [] on any weekActuals item / contribution entry. */
export function migrateWeekActuals(weekActuals) {
    if (!weekActuals || typeof weekActuals !== 'object') return weekActuals;
    Object.values(weekActuals).forEach(wa => {
        if (!wa || typeof wa !== 'object') return;
        ['items', 'contributions'].forEach(bucket => {
            if (!wa[bucket]) return;
            Object.values(wa[bucket]).forEach(entry => {
                if (!entry || typeof entry !== 'object') return;
                if (!Array.isArray(entry.charges)) entry.charges = [];
            });
        });
    });
    return weekActuals;
}

/**
 * Per-person rounded contribution split, derived from outgoings minus rent
 * contributions (the existing renderSplit formula). The "auto" contribution
 * items (Brad Regular / Diana Regular by default) target this value.
 */
export function computeAutoCalcContribution(data) {
    const totalOutW = (data.outgoings || []).reduce((s, o) => s + getCurrentWeekly(o), 0);
    const items = data.contributionItems || [];
    const rentW = items
        .filter(c => c.name.startsWith('Rent'))
        .reduce((s, c) => s + getCurrentWeekly(c), 0);
    return Math.ceil((totalOutW - rentW) / 2);
}

/**
 * Recompute weekly for every contributionItem flagged autoCalc. Mutates in
 * place; safe to call on every save (idempotent). Called from saveBudgetCY /
 * saveBudgetNY so any outgoings edit propagates without each call-site
 * having to remember.
 */
export function recomputeAutoCalcContributions(data) {
    const target = computeAutoCalcContribution(data);
    (data.contributionItems || []).forEach(item => {
        if (item.autoCalc) item.weekly = target;
    });
    return data;
}

/** Migrate old flat contributions object to new array format */
/**
 * Liability codes: P1, P2… for primary outgoings, S1, S2… for secondary. Stored on the
 * item so a code never changes when lines are removed or reordered; the next code is one
 * past the highest used, so a removed line's code is not reused.
 */
export function nextOutgoingCode(outgoings, prefix) {
    const nums = outgoings
        .map(o => (typeof o.code === 'string' && o.code.startsWith(prefix)) ? parseInt(o.code.slice(prefix.length), 10) : 0)
        .filter(n => n > 0);
    return prefix + (nums.length ? Math.max(...nums) + 1 : 1);
}

export function migrateBudget(data) {
    data.outgoings.forEach(migrateItem);
    const primaryCount = data.primaryCount ?? 18;
    data.outgoings.forEach((o, i) => {
        if (!o.code) o.code = nextOutgoingCode(data.outgoings, i < primaryCount ? 'P' : 'S');
    });
    data.income.forEach(migrateItem);

    // Convert old contributions object to contributionItems array
    if (data.contributions && !data.contributionItems) {
        const c = data.contributions;
        const y = String(data.year || 2026);
        data.contributionItems = [
            { name: 'Brad Regular', weekly: c.bradRegular || 0, cycle: c.bradRegularCycle || 'Fortnightly', firstPayment: c.bradRegularFirstPayment || y+'-01-12', autoCalc: true, comment: '', revisions: [] },
            { name: 'Brad Additional', weekly: c.bradAdditional || 0, cycle: c.bradAdditionalCycle || 'Fortnightly', firstPayment: c.bradAdditionalFirstPayment || y+'-01-12', autoCalc: false, comment: '', revisions: [] },
            { name: 'Diana Regular', weekly: c.dianaRegular || 0, cycle: c.dianaRegularCycle || 'Monthly', firstPayment: c.dianaRegularFirstPayment || y+'-01-05', autoCalc: true, comment: '', revisions: [] },
            { name: 'Diana Additional', weekly: c.dianaAdditional || 0, cycle: c.dianaAdditionalCycle || 'Monthly', firstPayment: c.dianaAdditionalFirstPayment || y+'-01-05', autoCalc: false, comment: '', revisions: [] },
            { name: 'Rent - Cranbourne', weekly: c.rentCranbourne || 0, cycle: c.rentCranbourneCycle || 'Weekly', firstPayment: c.rentCranbourneFirstPayment || y+'-01-06', autoCalc: false, comment: '', revisions: [] },
            { name: 'Rent - Mentone', weekly: c.rentMentone || 0, cycle: c.rentMentoneCycle || 'Monthly', firstPayment: c.rentMentoneFirstPayment || y+'-01-07', autoCalc: false, comment: '', revisions: [] },
        ];
        delete data.contributions;
    }
    if (data.contributionItems) data.contributionItems.forEach(migrateItem);
    return data;
}

// ── Default budget data ──

export function makeDefaultBudget(year) {
    const y = String(year);
    const jan = y + '-01-', feb = y + '-02-', mar = y + '-03-', apr = y + '-04-';
    const jun = y + '-06-', jul = y + '-07-', aug = y + '-08-', nov = y + '-11-', dec = y + '-12-';

    return {
        year: year,
        income: [
            { name: 'Diana', weekly: 1746 },
            { name: 'Brad', weekly: 2021 },
            { name: 'Rent - Cranbourne', weekly: 669.23 },
            { name: 'Rent - Mentone', weekly: 611.54 },
        ],
        bonuses: [
            { name: 'Bonus - Brad', annual: 9000 },
            { name: 'Bonus - Diana', annual: 0 },
            { name: 'Tax Return - Brad', annual: 10000 },
            { name: 'Tax Return - Diana', annual: 13000 },
            { name: 'Tax Return - Trust', annual: 0 },
        ],
        outgoings: [
            { name: 'Savings - Brad', weekly: 0, cycle: 'Weekly', firstPayment: jan + '05' },
            { name: 'Savings - Investment', weekly: 153.85, cycle: 'Quarterly', firstPayment: jan + '24' },
            { name: 'Holiday Fund', weekly: 192.31, cycle: 'Annually', firstPayment: aug + '31' },
            { name: 'Mortgage - Home', weekly: 655.60, cycle: 'Monthly', firstPayment: jan + '18' },
            { name: 'Mortgage - Cranbourne', weekly: 696.91, cycle: 'Monthly', firstPayment: jan + '18' },
            { name: 'Mortgage - Mentone', weekly: 581.66, cycle: 'Monthly', firstPayment: jan + '18' },
            { name: 'Mortgage - Cranbourne 2', weekly: 81.25, cycle: 'Monthly', firstPayment: jan + '18' },
            { name: 'Mortgage - Stock Assets', weekly: 201.13, cycle: 'Monthly', firstPayment: jan + '18' },
            { name: 'Body Corporate - Mentone', weekly: 102.88, cycle: 'Quarterly', firstPayment: jan + '06' },
            { name: 'Rates - Home', weekly: 52.15, cycle: 'Quarterly', firstPayment: feb + '23' },
            { name: 'Rates - Cranbourne', weekly: 38.46, cycle: 'Quarterly', firstPayment: feb + '23' },
            { name: 'Rates - Mentone', weekly: 22.55, cycle: 'Quarterly', firstPayment: feb + '23' },
            { name: 'Water Rates - Cranbourne', weekly: 13.46, cycle: 'Quarterly', firstPayment: mar + '25' },
            { name: 'Water Rates - Mentone', weekly: 13.46, cycle: 'Quarterly', firstPayment: mar + '25' },
            { name: 'Home & Contents Insurance', weekly: 24.04, cycle: 'Annually', firstPayment: apr + '26' },
            { name: 'Landlord Insurance - Cranbourne', weekly: 23.08, cycle: 'Annually', firstPayment: apr + '26' },
            { name: 'Health Insurance', weekly: 100.62, cycle: 'Monthly', firstPayment: jan + '10' },
            { name: 'Land Tax', weekly: 47.12, cycle: 'Annually', firstPayment: jul + '26' },
            { name: 'Groceries', weekly: 380, cycle: 'Weekly', firstPayment: jan + '05' },
            { name: 'Fuel', weekly: 80, cycle: 'Weekly', firstPayment: jan + '05' },
            { name: 'Lifestyle Spending', weekly: 200, cycle: 'Weekly', firstPayment: jan + '05' },
            { name: 'Kids', weekly: 100, cycle: 'Weekly', firstPayment: feb + '05' },
            { name: 'Power', weekly: 34.62, cycle: 'Monthly', firstPayment: jan + '10' },
            { name: 'Water', weekly: 46.15, cycle: 'Quarterly', firstPayment: mar + '21' },
            { name: 'Gas', weekly: 33.65, cycle: 'Monthly', firstPayment: jan + '15' },
            { name: 'Internet', weekly: 14.93, cycle: 'Monthly', firstPayment: jan + '14' },
            { name: 'Streaming', weekly: 9.23, cycle: 'Monthly', firstPayment: jan + '07' },
            { name: 'Compliance Check', weekly: 23.08, cycle: 'Annually', firstPayment: mar + '01' },
            { name: 'Pest Control', weekly: 7.69, cycle: 'Annually', firstPayment: feb + '01' },
            { name: 'Car Insurance - Toyota', weekly: 28.51, cycle: 'Annually', firstPayment: feb + '28' },
            { name: 'Car Roadside Assist - Toyota', weekly: 2.88, cycle: 'Annually', firstPayment: apr + '01' },
            { name: 'Registration - Toyota', weekly: 17.31, cycle: 'Quarterly', firstPayment: dec + '31' },
            { name: 'Servicing - Toyota', weekly: 14.42, cycle: 'Bi-Annually', firstPayment: jun + '01' },
            { name: 'Cleaner', weekly: 34.62, cycle: 'Monthly', firstPayment: jan + '09' },
            { name: 'School', weekly: 9.62, cycle: 'Annually', firstPayment: feb + '28' },
            { name: 'Swimming', weekly: 46.15, cycle: 'Quarterly', firstPayment: jan + '20' },
            { name: 'Sport', weekly: 76.92, cycle: 'Quarterly', firstPayment: jan + '10' },
            { name: 'School Holidays', weekly: 23.08, cycle: 'Quarterly', firstPayment: jan + '06' },
            { name: 'Music Lessons', weekly: 21.15, cycle: 'Quarterly', firstPayment: jan + '06' },
            { name: 'Birthday Fund', weekly: 26.92, cycle: 'Bi-Annually', firstPayment: mar + '01' },
            { name: 'Xmas Fund', weekly: 67.31, cycle: 'Annually', firstPayment: nov + '30' },
            { name: 'Adhoc Spending', weekly: 115.38, cycle: 'Monthly', firstPayment: jan + '05' },
        ],
        contributionItems: [
            { name: 'Brad Regular', weekly: 1567, cycle: 'Fortnightly', firstPayment: jan + '12', autoCalc: true, comment: '', revisions: [] },
            { name: 'Brad Additional', weekly: 0, cycle: 'Fortnightly', firstPayment: jan + '12', autoCalc: false, comment: '', revisions: [] },
            { name: 'Diana Regular', weekly: 1567, cycle: 'Monthly', firstPayment: jan + '05', autoCalc: true, comment: '', revisions: [] },
            { name: 'Diana Additional', weekly: 0, cycle: 'Monthly', firstPayment: jan + '05', autoCalc: false, comment: '', revisions: [] },
            { name: 'Rent - Cranbourne', weekly: 669.23, cycle: 'Weekly', firstPayment: jan + '06', autoCalc: false, comment: '', revisions: [] },
            { name: 'Rent - Mentone', weekly: 611.54, cycle: 'Monthly', firstPayment: jan + '07', autoCalc: false, comment: '', revisions: [] },
        ],
        primaryCount: 18,
        primaryAccountBalance: 161606.99,
    };
}

// ── Persistence ──
//
// Save functions always write to localStorage AND conditionally push to
// Firebase via fbSave (which checks `useFirebase && currentUser` itself).
// This replaces the old patchSaveFunctions reassignment trick — ES module
// bindings are read-only, so we can't swap the function impl after sign-in.

export function loadData(key) {
    const saved = localStorage.getItem(key);
    if (saved) {
        try { return JSON.parse(saved); } catch (e) { console.error('Parse error', e); }
    }
    return null;
}

/** Budget for `year` from localStorage (migrated), or null when absent. */
export function loadBudget(year) {
    const data = loadData(budgetKey(year));
    return data ? migrateBudget(data) : null;
}
/** Week actuals for `year` from localStorage (migrated), `{}` when absent. */
export function loadWeekActualsFor(year) {
    return migrateWeekActuals(loadData(actualsKey(year)) || {});
}

export function loadBudgetCY() {
    const y = state.financeYear;
    return loadBudget(y) || migrateBudget(makeDefaultBudget(y));
}
export function loadBudgetNY() {
    const y = state.financeYear + 1;
    return loadBudget(y) || migrateBudget(makeDefaultBudget(y));
}
export function loadWeekActuals() {
    return loadWeekActualsFor(state.financeYear);
}

/** Save a budget. Only CY and NY are writable; archived years are read-only. */
export function saveBudget(year, data) {
    const cy = state.financeYear;
    if (state.financeSaveBlocked) {
        console.error(`saveBudget: refused year ${year} (finance didn't load from the server this session)`);
        return false;
    }
    if (year !== cy && year !== cy + 1) {
        console.error(`saveBudget: refused year ${year} (CY is ${cy})`);
        return false;
    }
    recomputeAutoCalcContributions(data);
    fbSave(budgetKey(year), data);
    showToast('Saved');
    return true;
}
/** Save week actuals. NY has no actuals; years before FIRST_FINANCE_YEAR don't exist. */
export function saveWeekActualsFor(year, data) {
    if (state.financeSaveBlocked) {
        console.error(`saveWeekActualsFor: refused year ${year} (finance didn't load from the server this session)`);
        return false;
    }
    if (!(year >= FIRST_FINANCE_YEAR && year <= state.financeYear)) {
        console.error(`saveWeekActualsFor: refused year ${year} (CY is ${state.financeYear})`);
        return false;
    }
    fbSave(actualsKey(year), data);
    return true;
}

export function saveBudgetCY(data) { saveBudget(state.financeYear, data); }
export function saveBudgetNY(data) { saveBudget(state.financeYear + 1, data); }
export function saveWeekActuals(data) { saveWeekActualsFor(state.financeYear, data); }

/** A message that stays on screen (unlike showToast) until the page reloads. */
export function showPersistentNotice(msg) {
    let el = document.getElementById('persistent-notice');
    if (!el) {
        el = document.createElement('div');
        el.id = 'persistent-notice';
        el.className = 'persistent-notice';
        el.setAttribute('role', 'alert');
        document.getElementById('module-host').before(el);
    }
    el.textContent = msg;
}

export function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 1500);
}

// ── Bank inbox (v2.4 — automated scraping pipeline) ──
// Pure data helpers for the bank_inbox Firebase key (transactions + balances
// siblings). Bank-specific CSV parsers (parseHsbcCsv etc.) live alongside
// parseNabCsv in js/modules/finance/import.js for cohesion.

export const DEFAULT_BANK_INBOX = Object.freeze({
    transactions: {},
    balances: {},
});

export const BALANCE_CATEGORIES = Object.freeze(['banking', 'super', 'investment']);

/**
 * Backfill a bank_inbox snapshot loaded from Firebase / localStorage.
 * Tolerates null / undefined / wrong-shape input — returns the empty default
 * rather than crashing the realtime listener.
 */
export function sanitiseBankInbox(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { transactions: {}, balances: {} };
    }
    const transactions = (obj.transactions && typeof obj.transactions === 'object' && !Array.isArray(obj.transactions))
        ? obj.transactions
        : {};
    const balances = (obj.balances && typeof obj.balances === 'object' && !Array.isArray(obj.balances))
        ? obj.balances
        : {};
    return { transactions, balances };
}

/**
 * Validate a balance record before it's written to bank_inbox/balances/{slug}
 * or rendered in the accounts view. Required shape:
 *   { accountSlug: non-empty string,
 *     balance: finite number,
 *     asOf: ISO 8601 string parseable by Date.parse,
 *     institution: non-empty string,
 *     category: 'banking' | 'super' | 'investment' }
 */
export function isValidBalanceRecord(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (typeof obj.accountSlug !== 'string' || obj.accountSlug.length === 0) return false;
    if (typeof obj.balance !== 'number' || !Number.isFinite(obj.balance)) return false;
    if (typeof obj.asOf !== 'string' || obj.asOf.length === 0) return false;
    if (Number.isNaN(Date.parse(obj.asOf))) return false;
    if (typeof obj.institution !== 'string' || obj.institution.length === 0) return false;
    if (!BALANCE_CATEGORIES.includes(obj.category)) return false;
    return true;
}
