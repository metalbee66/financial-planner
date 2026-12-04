/**
 * Tests for js/modules/finance/years.js — year maths + rollBudgetToYear.
 * Pure functions only. Run via /tests.html.
 */

import { FIRST_FINANCE_YEAR, FINANCE_YEAR_KEY, LEGACY_KEYS, budgetKey, actualsKey,
    plannerYearOf, weekIndexInYear, rollBudgetToYear } from './years.js';

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function eq(actual, expected, msg) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${msg || 'eq'}: expected ${e}, got ${a}`);
}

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
test('rollBudgetToYear: annual/quarterly/monthly keep month+day in new year', () => {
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
test('rollBudgetToYear: keeps only the revision in force at year start, dated year start', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'P', cycle:'Monthly',
        firstPayment:'2026-01-05', weekly:100, revisions:[
            { fromDate:'2026-03-01', weekly:120, reason:'a' }, { fromDate:'2026-09-01', weekly:150, reason:'b' }] }] };
    eq(rollBudgetToYear(b, 2027).outgoings[0].revisions, [{ fromDate:'2027-01-04', weekly:150, reason:'b' }]);
});
test('rollBudgetToYear: all-future revisions are left unchanged', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'P', cycle:'Monthly',
        firstPayment:'2026-01-05', weekly:100, revisions:[{ fromDate:'2027-06-01', weekly:120, reason:'a' }] }] };
    eq(rollBudgetToYear(b, 2027).outgoings[0].revisions, [{ fromDate:'2027-06-01', weekly:120, reason:'a' }]);
});
test('rollBudgetToYear: future-dated revisions survive the roll', () => {
    const b = { year: 2026, income: [], bonuses: [], contributionItems: [], outgoings: [{ name:'P', cycle:'Monthly',
        firstPayment:'2026-01-05', weekly:100, revisions:[
            { fromDate:'2026-09-01', weekly:150, reason:'a' }, { fromDate:'2027-06-01', weekly:200, reason:'b' }] }] };
    eq(rollBudgetToYear(b, 2027).outgoings[0].revisions,
        [{ fromDate:'2027-01-04', weekly:150, reason:'a' }, { fromDate:'2027-06-01', weekly:200, reason:'b' }]);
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
    eq(rollBudgetToYear(once, 2027), once);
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
