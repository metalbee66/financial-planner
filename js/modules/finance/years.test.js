/**
 * Tests for js/modules/finance/years.js — year maths + rollBudgetToYear.
 * Pure functions only. Run via /tests.html.
 */

import { FIRST_FINANCE_YEAR, FINANCE_YEAR_KEY, LEGACY_KEYS, budgetKey, actualsKey,
    plannerYearOf, weekIndexInYear, rollBudgetToYear, ensureFinanceYear, runCutover, makeMemStore } from './years.js';
import { makeDefaultBudget, getWeekDates, getCurrentWeekly, getEffectiveWeekly } from '../../data.js';
import { projectEndBalance, calcPaymentSchedule } from './planner.js';

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function eq(actual, expected, msg) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${msg || 'eq'}: expected ${e}, got ${a}`);
}

function truthy(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }
function falsy(v, msg) { if (v) throw new Error(msg || 'expected falsy'); }

test('constants and key builders', () => {
    eq(FIRST_FINANCE_YEAR, 2026);
    eq(FINANCE_YEAR_KEY, 'finance_year');
    eq(LEGACY_KEYS, { budgetCY: 'budget_cy26', budgetNY: 'budget_ny27', actuals: 'week_actuals_cy26' });
    eq(budgetKey(2027), 'budget_2027');
    eq(actualsKey(2027), 'week_actuals_2027');
});
test('plannerYearOf: 3 Jan 2027 is planner year 2026', () => eq(plannerYearOf(new Date(2027,0,3)), 2026));
test('plannerYearOf: 4 Jan 2027 is planner year 2027', () => eq(plannerYearOf(new Date(2027,0,4)), 2027));
test('plannerYearOf: 5 Jan 2026 is 2026, 4 Jan 2026 is 2025', () => {
    eq(plannerYearOf(new Date(2026,0,5)), 2026); eq(plannerYearOf(new Date(2026,0,4)), 2025);
});
test('weekIndexInYear: 2 Jan 2027 is 2026 week 51', () => eq(weekIndexInYear(new Date(2027,0,2), 2026), 51));
test('weekIndexInYear: 5 Jan 2026 is week 0, 12 Jan is week 1', () => {
    eq(weekIndexInYear(new Date(2026,0,5), 2026), 0); eq(weekIndexInYear(new Date(2026,0,12), 2026), 1);
});
test('weekIndexInYear: 53rd week folds into 51 (2029 runs to 6 Jan 2030)', () =>
    eq(weekIndexInYear(new Date(2029,11,31), 2029), 51));
test('rollBudgetToYear: annual keeps month+day; quarterly/monthly anchored early keep month+day', () => {
    const b = { year: 2026, outgoings: [
        { name:'Xmas', cycle:'Annually', firstPayment:'2026-11-30', weekly:1, revisions:[] },
        { name:'Rates', cycle:'Quarterly', firstPayment:'2026-02-23', weekly:1, revisions:[] },
        { name:'Mort', cycle:'Monthly', firstPayment:'2026-01-18', weekly:1, revisions:[] }],
        contributionItems: [], income: [], bonuses: [] };
    const r = rollBudgetToYear(b, 2027);
    eq(r.year, 2027);
    eq(r.outgoings.map(o => o.firstPayment), ['2027-11-30','2027-02-23','2027-01-18']);
    eq(b.outgoings[0].firstPayment, '2026-11-30', 'input not mutated');
});
test('rollBudgetToYear: fortnightly keeps rhythm across 2026→2027', () => {
    // 2026-01-12 + 26 fortnights = 2027-01-11; first such date >= getYearStart(2027)=2027-01-04
    const b = { year: 2026, outgoings: [], income: [], bonuses: [], contributionItems: [
        { name:'Brad Regular', cycle:'Fortnightly', firstPayment:'2026-01-12', weekly:1, revisions:[] }] };
    eq(rollBudgetToYear(b, 2027).contributionItems[0].firstPayment, '2027-01-11');
});
test('rollBudgetToYear: weekly moves to first same-weekday date on/after year start', () => {
    const b = { year: 2026, outgoings: [{ name:'Kids', cycle:'Weekly', firstPayment:'2026-02-05', weekly:1, revisions:[] }],
        income: [], bonuses: [], contributionItems: [] };
    eq(rollBudgetToYear(b, 2027).outgoings[0].firstPayment, '2027-01-07'); // Thursday, first on/after Mon 4 Jan
});
test('rollBudgetToYear: 29 Feb clamps to 28 Feb', () => {
    const b = { year: 2028, outgoings: [{ name:'X', cycle:'Annually', firstPayment:'2028-02-29', weekly:1, revisions:[] }],
        income: [], bonuses: [], contributionItems: [] };
    eq(rollBudgetToYear(b, 2029).outgoings[0].firstPayment, '2029-02-28');
});
test('rollBudgetToYear: items already in target year untouched; running twice is a no-op', () => {
    const b = { year: 2026, outgoings: [{ name:'A', cycle:'Monthly', firstPayment:'2027-03-01', weekly:1, revisions:[] }],
        income: [], bonuses: [], contributionItems: [] };
    const once = rollBudgetToYear(b, 2027);
    eq(once.outgoings[0].firstPayment, '2027-03-01');
    eq(rollBudgetToYear(once, 2027), once);
});
test('rollBudgetToYear: the revision in force at year start becomes the base; older ones dropped', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'P', cycle:'Monthly',
        firstPayment:'2026-01-05', weekly:100, revisions:[
            { fromDate:'2026-03-01', weekly:120, reason:'a' }, { fromDate:'2026-09-01', weekly:150, reason:'b' }] }] };
    const o = rollBudgetToYear(b, 2027).outgoings[0];
    eq(o.weekly, 150);
    eq(o.revisions, []);
    eq(b.outgoings[0].weekly, 100, 'input not mutated');
});
test('rollBudgetToYear: all-future revisions are left unchanged', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'P', cycle:'Monthly',
        firstPayment:'2026-01-05', weekly:100, revisions:[{ fromDate:'2027-06-01', weekly:120, reason:'a' }] }] };
    const o = rollBudgetToYear(b, 2027).outgoings[0];
    eq(o.weekly, 100);
    eq(o.revisions, [{ fromDate:'2027-06-01', weekly:120, reason:'a' }]);
});
test('rollBudgetToYear: future-dated revisions survive the roll', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'P', cycle:'Monthly',
        firstPayment:'2026-01-05', weekly:100, revisions:[
            { fromDate:'2026-09-01', weekly:150, reason:'a' }, { fromDate:'2027-06-01', weekly:200, reason:'b' }] }] };
    const o = rollBudgetToYear(b, 2027).outgoings[0];
    eq(o.weekly, 150);
    eq(o.revisions, [{ fromDate:'2027-06-01', weekly:200, reason:'b' }]);
});
test('rollBudgetToYear: NY priced at today (before cutover) shows the in-force rate, not the old base', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'Mort', cycle:'Monthly',
        firstPayment:'2026-01-18', weekly:655.60, revisions:[{ fromDate:'2026-11-01', weekly:700, reason:'rate' }] }] };
    const o = rollBudgetToYear(b, 2027).outgoings[0];
    eq(getEffectiveWeekly(o, new Date(2026,11,5)), 700, 'priced on 5 Dec 2026');
    eq(getCurrentWeekly(o), 700, 'priced at the real today');
    eq(o.weekly, 700);
    eq(o.revisions, []);
});
test('rollBudgetToYear: rolling a mixed budget twice equals rolling once', () => {
    const b = { year: 2026, income: [], bonuses: [], outgoings: [
        { name:'Kids', cycle:'Weekly', firstPayment:'2026-02-05', weekly:1, revisions:[] },
        { name:'Xmas', cycle:'Annually', firstPayment:'2026-11-30', weekly:1, revisions:[] },
        { name:'P', cycle:'Monthly', firstPayment:'2026-01-05', weekly:100, revisions:[
            { fromDate:'2026-03-01', weekly:120, reason:'a' }, { fromDate:'2026-09-01', weekly:150, reason:'b' },
            { fromDate:'2027-06-01', weekly:200, reason:'c' }] }],
        contributionItems: [{ name:'Pay', cycle:'Fortnightly', firstPayment:'2026-01-12', weekly:1, revisions:[] }] };
    const once = rollBudgetToYear(b, 2027);
    eq(once.outgoings[0].firstPayment, '2027-01-07');
    eq(once.outgoings[2].weekly, 150);
    eq(once.outgoings[2].revisions, [{ fromDate:'2027-06-01', weekly:200, reason:'c' }]);
    eq(rollBudgetToYear(once, 2027), once);
});
test('rollBudgetToYear: mid-year date-cycle anchors move to the earliest occurrence in the new year', () => {
    const item = (cycle, firstPayment) => ({ name: cycle + firstPayment, cycle, firstPayment, weekly:1, revisions:[] });
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [
        item('Monthly', '2026-09-15'), item('Quarterly', '2026-08-23'), item('Bi-Annually', '2026-09-01'),
        item('Bi-Monthly', '2026-04-10'), item('Monthly', '2026-01-31'), item('Annually', '2026-08-23')] };
    const once = rollBudgetToYear(b, 2027);
    eq(once.outgoings.map(o => o.firstPayment),
        ['2027-01-15', '2027-02-23', '2027-03-01', '2027-02-10', '2027-01-31', '2027-08-23']);
    eq(rollBudgetToYear(once, 2027), once, 'idempotent');
});
test('rollBudgetToYear: the day clamps to the target month length', () => {
    const item = (cycle, firstPayment) => ({ name: cycle + firstPayment, cycle, firstPayment, weekly:1, revisions:[] });
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [
        item('Quarterly', '2026-05-31'), item('Bi-Monthly', '2026-12-31'), item('Quarterly', '2027-11-30')] };
    // Quarterly May 31 → Feb (28 days in 2027); Bi-Monthly Dec 31 → Feb; Feb 2028 has 29 days.
    eq(rollBudgetToYear(b, 2027).outgoings.slice(0, 2).map(o => o.firstPayment), ['2027-02-28', '2027-02-28']);
    eq(rollBudgetToYear(b, 2028).outgoings[2].firstPayment, '2028-02-29');
});

const B = (y, bal = 0) => ({ ...rollBudgetToYear(makeDefaultBudget(2026), y), primaryAccountBalance: bal });
test('ensureFinanceYear: migrates legacy keys, marker 2026, legacy untouched', async () => {
    const s = makeMemStore({ budget_cy26: B(2026, 5), budget_ny27: B(2027), week_actuals_cy26: { 3: { items: {} } } });
    eq(await ensureFinanceYear(s, new Date(2026,11,10)), { year: 2026, fresh: false });
    eq((await s.get('budget_2026')).primaryAccountBalance, 5);
    eq(await s.get('week_actuals_2026'), { 3: { items: {} } });
    eq((await s.get('budget_2027')).year, 2027);
    falsy(s.writes.some(k => k.endsWith('cy26') || k.endsWith('ny27')), 'legacy never written');
});
test('ensureFinanceYear: missing legacy NY is rolled from CY', async () => {
    const s = makeMemStore({ budget_cy26: B(2026) });
    await ensureFinanceYear(s, new Date(2026,11,10));
    eq((await s.get('budget_2027')).year, 2027);
});
test('ensureFinanceYear: existing marker wins, nothing written', async () => {
    const s = makeMemStore({ finance_year: { current: 2027 } });
    eq(await ensureFinanceYear(s, new Date()), { year: 2027, fresh: false }); eq(s.writes, []);
});
test('ensureFinanceYear: fresh install → marker = planner year of today, fresh', async () => {
    const s = makeMemStore({});
    eq(await ensureFinanceYear(s, new Date(2027,0,2)), { year: 2026, fresh: true });
});
test('ensureFinanceYear: store.get throwing rejects and writes nothing', async () => {
    const s = makeMemStore({}); s.get = async () => { throw new Error('net'); };
    let threw = false; try { await ensureFinanceYear(s, new Date()); } catch { threw = true; }
    truthy(threw); eq(s.writes, []);
});
test('runCutover: before 4 Jan 2027 does nothing', async () => {
    const s = makeMemStore({ finance_year: { current: 2026 }, budget_2026: B(2026), budget_2027: B(2027) });
    eq(await runCutover(s, 2026, new Date(2027,0,3,23,59)), 2026); eq(s.writes, []);
});
test('runCutover: on 4 Jan 2027 → marker 2027, balance carried, 2028 rolled, 2026 untouched', async () => {
    const s = makeMemStore({ finance_year: { current: 2026 }, budget_2026: B(2026, 900), budget_2027: B(2027, 1),
        week_actuals_2026: { 0: {} } });
    eq(await runCutover(s, 2026, new Date(2027,0,4)), 2027);
    eq((await s.get('finance_year')).current, 2027);
    eq((await s.get('budget_2027')).primaryAccountBalance, 900);
    eq((await s.get('budget_2028')).year, 2028);
    falsy(s.writes.includes('budget_2026') || s.writes.includes('week_actuals_2026'));
});
test('runCutover: two browsers racing → one advance, same end state', async () => {
    const s = makeMemStore({ finance_year: { current: 2026 }, budget_2026: B(2026, 900), budget_2027: B(2027, 1) });
    const [a, b] = await Promise.all([runCutover(s, 2026, new Date(2027,0,4)), runCutover(s, 2026, new Date(2027,0,4))]);
    eq([a, b], [2027, 2027]);
    eq((await s.get('finance_year')).current, 2027);
    eq((await s.get('budget_2027')).primaryAccountBalance, 900);
    eq(s.writes.filter(k => k === 'finance_year').length, 1, 'marker advanced once');
});
test('runCutover: catches up two missed years', async () => {
    const s = makeMemStore({ finance_year: { current: 2026 }, budget_2026: B(2026, 7), budget_2027: B(2027) });
    eq(await runCutover(s, 2026, new Date(2028,2,10)), 2028);
    eq((await s.get('budget_2029')).year, 2029);
    eq((await s.get('budget_2028')).primaryAccountBalance, 7);
});
test('runCutover: delayed racer cannot overwrite post-cutover NY edits', async () => {
    const s = makeMemStore({ finance_year: { current: 2026 }, budget_2026: B(2026, 900), budget_2027: B(2027, 1), budget_2028: B(2028) });
    const tick = n => new Promise(r => setTimeout(r, n));
    const slowB = { get: k => s.get(k), casMarker: (e, n) => s.casMarker(e, n),
        createIfAbsent: async (k, v) => { await tick(50); return s.createIfAbsent(k, v); },
        setField: async (k, f, v) => { await tick(50); return s.setField(k, f, v); } };
    const pa = (async () => { await tick(5); await runCutover(s, 2026, new Date(2027,0,4)); await s.setField('budget_2027', 'EDITED', true); })();
    const pb = runCutover(slowB, 2026, new Date(2027,0,4));
    const [, b] = await Promise.all([pa, pb]);
    eq(b, 2027);
    eq((await s.get('budget_2027')).EDITED, true, 'edit survives');
});
test('runCutover: missing budget_<cy> is created from defaults, not a TypeError', async () => {
    const s = makeMemStore({ finance_year: { current: 2026 } });
    eq(await runCutover(s, 2026, new Date(2027,0,4)), 2027);
    eq((await s.get('budget_2026')).year, 2026);
    eq((await s.get('budget_2027')).year, 2027);
});
test('runCutover: CY budget without primaryAccountBalance carries 0 instead of failing', async () => {
    const cy = B(2026); delete cy.primaryAccountBalance;
    const s = makeMemStore({ finance_year: { current: 2026 }, budget_2026: cy, budget_2027: B(2027, 1) });
    eq(await runCutover(s, 2026, new Date(2027,0,4)), 2027);
    eq((await s.get('budget_2027')).primaryAccountBalance, 0);
});
test('ensureFinanceYear: fresh install before 2026 clamps to 2026', async () => {
    const s = makeMemStore({});
    eq(await ensureFinanceYear(s, new Date(2025,5,1)), { year: 2026, fresh: true });
});

// ── Planner projections ──
const projBudget = () => ({ year: 2026, primaryAccountBalance: 1000, primaryCount: 1, income: [], bonuses: [],
    outgoings: [{ name: 'Out', cycle: 'Weekly', firstPayment: '2026-01-05', weekly: 40, revisions: [] }],
    contributionItems: [{ name: 'In', cycle: 'Weekly', firstPayment: '2026-01-05', weekly: 100, revisions: [] }] });
test('projectEndBalance: start balance + net of remaining weeks', () =>
    eq(projectEndBalance(projBudget(), {}, 2026, 50), 1120));
test('projectEndBalance: saved actuals override schedule', () =>
    eq(projectEndBalance(projBudget(), { 51: { items: { Out: { actual: 90 } }, contributions: {} } }, 2026, 50), 1070));
// Annual outgoing due week 8; Monthly contribution due 7th of each month (week 49 in Dec 2026)
const offBudget = () => ({ year: 2026, primaryAccountBalance: 1000, primaryCount: 1, income: [], bonuses: [],
    outgoings: [{ name: 'Ann', cycle: 'Annually', firstPayment: '2026-03-01', weekly: 10, revisions: [] }],
    contributionItems: [{ name: 'Mon', cycle: 'Monthly', firstPayment: '2026-01-07', weekly: 100, revisions: [] }] });
test('projectEndBalance: an actual saved in an off-schedule week still counts (liability)', () =>
    eq(projectEndBalance(offBudget(), { 50: { items: { Ann: { actual: 500 } }, contributions: {} } }, 2026, 50), 500));
test('projectEndBalance: an actual saved in an off-schedule week still counts (contribution)', () =>
    eq(projectEndBalance(offBudget(), { 51: { items: {}, contributions: { Mon: { actual: 250 } } } }, 2026, 50), 1250));
test('calcPaymentSchedule: 31 Dec 2029 annual payment lands in 2029 week 51', () => {
    const p = calcPaymentSchedule({ name: 'X', cycle: 'Annually', firstPayment: '2029-12-31', weekly: 1, revisions: [] }, getWeekDates(2029));
    eq(p[51] > 0, true);
});

// ── Runner ──

export async function runYearsTests() {
    const results = [];
    let pass = 0, fail = 0;
    for (const t of tests) {
        try {
            await t.fn();
            results.push({ name: t.name, ok: true });
            pass++;
        } catch (e) {
            results.push({ name: t.name, ok: false, error: e.message });
            fail++;
        }
    }
    return { pass, fail, results };
}
