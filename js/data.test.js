/**
 * Tests for top-level data.js helpers + bank-inbox parsers from
 * js/modules/finance/import.js.
 *
 * Pure functions only — DOM/Firebase paths are tested via manual smoke test.
 * Run via /tests.html in the dev server.
 *
 * Each `test(name, fn)` registers a case; `runDataTests()` executes them
 * and returns a `{ pass, fail, results }` summary — same shape as the
 * projects-data-tests runner that tests.html already drives.
 */

import {
    DEFAULT_BANK_INBOX,
    BALANCE_CATEGORIES,
    sanitiseBankInbox,
    isValidBalanceRecord,
} from './data.js';

import { parseHsbcCsv, parseAmpCsv, classifyAutoCategory, normalizeDetails, groupByYearLineAndWeek, applyToPlanner, archivedYearsToLoad, importToastMessage, autoSuggest } from './modules/finance/import.js';

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function eq(actual, expected, msg) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${msg || 'eq'}: expected ${e}, got ${a}`);
}
function truthy(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }
function falsy(v, msg) { if (v) throw new Error(msg || 'expected falsy, got ' + JSON.stringify(v)); }

const NBSP = String.fromCharCode(0x00A0); // HSBC's word separator in details

// ── sanitiseBankInbox ──

test('sanitiseBankInbox(null) returns empty default shape', () => {
    eq(sanitiseBankInbox(null), { transactions: {}, balances: {} });
});

test('sanitiseBankInbox(undefined) returns empty default shape', () => {
    eq(sanitiseBankInbox(undefined), { transactions: {}, balances: {} });
});

test('sanitiseBankInbox(array) returns empty default shape', () => {
    eq(sanitiseBankInbox([1, 2, 3]), { transactions: {}, balances: {} });
});

test('sanitiseBankInbox({}) returns empty default shape', () => {
    eq(sanitiseBankInbox({}), { transactions: {}, balances: {} });
});

test('sanitiseBankInbox preserves existing transactions when balances missing', () => {
    const tx = { 'HSBC|hsbc-everyday|2026-05-25|45|coffee': { amount: 45 } };
    const result = sanitiseBankInbox({ transactions: tx });
    eq(result, { transactions: tx, balances: {} });
});

test('sanitiseBankInbox preserves existing balances when transactions missing', () => {
    const bal = { 'amp-super': { accountSlug: 'amp-super', balance: 123 } };
    const result = sanitiseBankInbox({ balances: bal });
    eq(result, { transactions: {}, balances: bal });
});

test('sanitiseBankInbox preserves both siblings when both present', () => {
    const tx = { 'HSBC|x|2026-05-25|45|y': { amount: 45 } };
    const bal = { 'amp-super': { balance: 123 } };
    eq(sanitiseBankInbox({ transactions: tx, balances: bal }), { transactions: tx, balances: bal });
});

test('DEFAULT_BANK_INBOX is frozen and has both empty siblings', () => {
    eq(DEFAULT_BANK_INBOX, { transactions: {}, balances: {} });
    truthy(Object.isFrozen(DEFAULT_BANK_INBOX), 'DEFAULT_BANK_INBOX should be frozen');
});

// ── isValidBalanceRecord ──

const validRecord = {
    accountSlug: 'selfwealth-account-1',
    balance: 12345.67,
    asOf: '2026-05-28T07:23:00+10:00',
    institution: 'Selfwealth',
    category: 'investment',
};

test('isValidBalanceRecord accepts a well-formed record', () => {
    truthy(isValidBalanceRecord(validRecord));
});

test('isValidBalanceRecord rejects null / undefined / non-object', () => {
    falsy(isValidBalanceRecord(null));
    falsy(isValidBalanceRecord(undefined));
    falsy(isValidBalanceRecord('string'));
    falsy(isValidBalanceRecord(42));
});

test('isValidBalanceRecord rejects missing or empty accountSlug', () => {
    falsy(isValidBalanceRecord({ ...validRecord, accountSlug: '' }));
    falsy(isValidBalanceRecord({ ...validRecord, accountSlug: undefined }));
});

test('isValidBalanceRecord rejects non-finite balance', () => {
    falsy(isValidBalanceRecord({ ...validRecord, balance: 'twelve' }));
    falsy(isValidBalanceRecord({ ...validRecord, balance: NaN }));
    falsy(isValidBalanceRecord({ ...validRecord, balance: Infinity }));
});

test('isValidBalanceRecord rejects unparseable asOf', () => {
    falsy(isValidBalanceRecord({ ...validRecord, asOf: '' }));
    falsy(isValidBalanceRecord({ ...validRecord, asOf: 'not-a-date' }));
    falsy(isValidBalanceRecord({ ...validRecord, asOf: undefined }));
});

test('isValidBalanceRecord rejects empty institution', () => {
    falsy(isValidBalanceRecord({ ...validRecord, institution: '' }));
});

test('isValidBalanceRecord accepts each BALANCE_CATEGORIES value', () => {
    for (const cat of BALANCE_CATEGORIES) {
        truthy(isValidBalanceRecord({ ...validRecord, category: cat }), `category ${cat}`);
    }
});

test('isValidBalanceRecord rejects unknown category', () => {
    falsy(isValidBalanceRecord({ ...validRecord, category: 'crypto' }));
    falsy(isValidBalanceRecord({ ...validRecord, category: '' }));
});

// ── parseHsbcCsv ──
// Synthetic samples matching the real HSBC CSV format observed in
// C:\Vault\fp-samples\hsbc-TransHist-2026-05-28.csv (4 quoted columns,
// leading whitespace on every value, comma thousands separator on amount
// and balance, trailing comma → empty 5th column, `D MMM YYYY` date).

const HSBC_HEADER = ' Transaction Date,Description,Amount,Balance,';

test('parseHsbcCsv("") returns []', () => {
    eq(parseHsbcCsv(''), []);
});

test('parseHsbcCsv with header only returns []', () => {
    eq(parseHsbcCsv(HSBC_HEADER), []);
});

test('parseHsbcCsv parses a single debit row', () => {
    const csv = HSBC_HEADER + '\n 25 May 2026,COFFEE SHOP ROAD,"-12.50"," -317,945.00"';
    const rows = parseHsbcCsv(csv, 'hsbc-everyday');
    eq(rows.length, 1);
    const r = rows[0];
    eq(r.amount, 12.50);
    eq(r.isRefund, false);
    eq(r.source, 'HSBC');
    eq(r.account, 'hsbc-everyday');
    eq(r.details, 'COFFEE SHOP ROAD');
    eq(r.merchant, 'COFFEE SHOP ROAD');
    eq(r.category, '');
    eq(r.txType, '');
    eq(r.glLine, '');
    eq(r.isDuplicate, false);
    eq(r.dateStr, '25 May 2026');
    truthy(r.date instanceof Date, 'date should be a Date');
});

test('parseHsbcCsv parses a credit row as isRefund=true with positive amount', () => {
    const csv = HSBC_HEADER + '\n 25 May 2026,TRANSFER FROM 250-289048-090,"4,522.00"," -316,751.18"';
    const rows = parseHsbcCsv(csv, 'hsbc-primary-home-loan');
    eq(rows.length, 1);
    eq(rows[0].amount, 4522.00);
    eq(rows[0].isRefund, true);
    eq(rows[0].account, 'hsbc-primary-home-loan');
});

test('parseHsbcCsv handles quoted amounts with comma thousands separator', () => {
    const csv = HSBC_HEADER + '\n 14 May 2026,INTEREST DEBIT,"-1,489.86"," -318,665.75"';
    const rows = parseHsbcCsv(csv);
    eq(rows.length, 1);
    eq(rows[0].amount, 1489.86);
    eq(rows[0].isRefund, false);
});

test('parseHsbcCsv sorts multiple rows ascending by date', () => {
    const csv = HSBC_HEADER
        + '\n 25 May 2026,LATER ROW,"-10.00"," -100.00"'
        + '\n 15 May 2026,EARLIER ROW,"-20.00"," -90.00"'
        + '\n 20 May 2026,MIDDLE ROW,"-30.00"," -70.00"';
    const rows = parseHsbcCsv(csv);
    eq(rows.length, 3);
    eq(rows[0].details, 'EARLIER ROW');
    eq(rows[1].details, 'MIDDLE ROW');
    eq(rows[2].details, 'LATER ROW');
});

test('parseHsbcCsv skips rows with malformed dates without crashing', () => {
    const csv = HSBC_HEADER
        + '\n NOT-A-DATE,bad row,"-5.00"," -100.00"'
        + '\n 25 May 2026,good row,"-10.00"," -110.00"';
    const rows = parseHsbcCsv(csv);
    eq(rows.length, 1);
    eq(rows[0].details, 'good row');
});

test('parseHsbcCsv defaults accountSlug to hsbc-unknown when not supplied', () => {
    const csv = HSBC_HEADER + '\n 25 May 2026,X,"-1.00"," -1.00"';
    const rows = parseHsbcCsv(csv);
    eq(rows[0].account, 'hsbc-unknown');
});

test('parseHsbcCsv truncates merchant to first 30 chars', () => {
    const longDetails = 'A'.repeat(50);
    const csv = HSBC_HEADER + `\n 25 May 2026,${longDetails},"-1.00"," -1.00"`;
    const rows = parseHsbcCsv(csv);
    eq(rows[0].merchant.length, 30);
    eq(rows[0].details, longDetails);  // full string preserved in details
});

// ── parseAmpCsv ──
// AMP's real export layout is confirmed during the headed amp.mjs scrape
// (T2.6); these cases lock in the PROVISIONAL `Date, Description, Amount`
// shape + the tolerant multi-format date parser. Update the synthetic samples
// once a real AMP export is captured.

const AMP_HEADER = 'Date,Description,Amount,Balance';

test('parseAmpCsv("") returns []', () => {
    eq(parseAmpCsv(''), []);
});

test('parseAmpCsv with header only returns []', () => {
    eq(parseAmpCsv(AMP_HEADER), []);
});

test('parseAmpCsv parses a contribution row (D MMM YYYY date)', () => {
    const csv = AMP_HEADER + '\n01 May 2026,EMPLOYER CONTRIBUTION,"1,250.00","85,400.00"';
    const rows = parseAmpCsv(csv);
    eq(rows.length, 1);
    const r = rows[0];
    eq(r.amount, 1250.00);
    eq(r.isRefund, true);   // positive amount = credit/contribution
    eq(r.source, 'AMP');
    eq(r.account, 'amp-super');
    eq(r.details, 'EMPLOYER CONTRIBUTION');
    eq(r.merchant, 'EMPLOYER CONTRIBUTION');
    eq(r.dateStr, '01 May 2026');
    truthy(r.date instanceof Date, 'date should be a Date');
});

test('parseAmpCsv parses a fee row as a debit (ISO date)', () => {
    const csv = AMP_HEADER + '\n2026-05-15,ADMIN FEE,"-12.50","85,387.50"';
    const rows = parseAmpCsv(csv);
    eq(rows.length, 1);
    eq(rows[0].amount, 12.50);
    eq(rows[0].isRefund, false);
});

test('parseAmpCsv accepts DD/MM/YYYY Australian dates', () => {
    const csv = AMP_HEADER + '\n20/05/2026,INVESTMENT EARNINGS,"340.10","85,727.60"';
    const rows = parseAmpCsv(csv);
    eq(rows.length, 1);
    eq(rows[0].amount, 340.10);
    truthy(rows[0].date instanceof Date, 'DD/MM/YYYY should parse');
});

test('parseAmpCsv defaults accountSlug to amp-super and respects an override', () => {
    const csv = AMP_HEADER + '\n01 May 2026,X,"-1.00","1.00"';
    eq(parseAmpCsv(csv)[0].account, 'amp-super');
    eq(parseAmpCsv(csv, 'amp-brad')[0].account, 'amp-brad');
});

test('parseAmpCsv skips malformed-date rows and sorts ascending', () => {
    const csv = AMP_HEADER
        + '\nNOT-A-DATE,bad,"-5.00","1.00"'
        + '\n20 May 2026,later,"-10.00","2.00"'
        + '\n15 May 2026,earlier,"-20.00","3.00"';
    const rows = parseAmpCsv(csv);
    eq(rows.length, 2);
    eq(rows[0].details, 'earlier');
    eq(rows[1].details, 'later');
});

// ── classifyAutoCategory (transfers + interest auto-detection) ──
// Cases derived from REAL HSBC + NAB exports (C:\Vault\fp-samples). Transfers
// net to zero across accounts; interest is already absorbed in the mortgage
// payment — both are kept out of the budget (glLine '-- Ignore --').

// Transfers — HSBC (no category column; must detect from the details prefix)
test('classifyAutoCategory: HSBC "TRANSFER TO ..." → transfer', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER TO 005-356399-258 P9 balance IB0884619 INTERNET BANKING', category: '', txType: '' }), 'transfer');
});
test('classifyAutoCategory: HSBC "TRANSFER FROM ..." → transfer', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER FROM 250-289048-090 AUD transfer IB0329225 INTERNET BANKING', category: '', txType: '' }), 'transfer');
});
test('classifyAutoCategory: HSBC "TRANSFER LP ..." → transfer', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER LP SDB60BUBC s1-24 may wk3 NAB account 152607063', category: '', txType: '' }), 'transfer');
});
// Real HSBC data uses a non-breaking space (U+00A0) as the word separator, not
// a regular space — raw details are "TRANSFER<NBSP>TO ...". Detection must work
// whether details are still NBSP-separated OR already normalised to spaces.
test('classifyAutoCategory: HSBC "TRANSFER<NBSP>TO ..." (raw NBSP) → transfer', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER' + NBSP + 'TO 005-356399-259' + NBSP + 'transfer', category: '', txType: '' }), 'transfer');
});
test('classifyAutoCategory: HSBC "TRANSFER Cranbourne Rent ..." → transfer', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER' + NBSP + 'Cranbourne Rent' + NBSP + 'BRADLEY SMYRK', category: '', txType: '' }), 'transfer');
});
test('classifyAutoCategory: HSBC "TRANSFER RTP ..." → transfer', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER RTP NOTPROVIDED NATAAU33XXX', category: '', txType: '' }), 'transfer');
});

// Transfers — NAB. Category is reliable when present, but the LIVE scraper
// leaves it empty — so "INTERNET PAYMENT ..." (credit-card rebalancing) must be
// caught from the text alone, with OR without the category.
test('classifyAutoCategory: NAB category "Internal transfers" → transfer', () => {
    eq(classifyAutoCategory({ details: 'INTERNET PAYMENT credit rebalance', category: 'Internal transfers', txType: 'CREDIT CARD PAYMENT' }), 'transfer');
});
test('classifyAutoCategory: NAB "INTERNET PAYMENT credit rebalance" with EMPTY category → transfer', () => {
    eq(classifyAutoCategory({ details: 'INTERNET PAYMENT credit rebalance', category: '', txType: '' }), 'transfer');
});
test('classifyAutoCategory: NAB "INTERNET PAYMENT Linked Acc Trns" → transfer', () => {
    eq(classifyAutoCategory({ details: 'INTERNET PAYMENT Linked Acc Trns', category: '', txType: '' }), 'transfer');
});

// Interest — HSBC loan interest + NAB interest-charged
test('classifyAutoCategory: HSBC "INTEREST DEBIT ..." (space) → interest', () => {
    eq(classifyAutoCategory({ details: 'INTEREST DEBIT INTEREST ZDD400020 SYSTEM GENERATED', category: '', txType: '' }), 'interest');
});
test('classifyAutoCategory: HSBC "INTEREST<NBSP>DEBIT ..." (raw NBSP) → interest', () => {
    eq(classifyAutoCategory({ details: 'INTEREST' + NBSP + 'DEBIT INTEREST' + NBSP + 'ZDD400041', category: '', txType: '' }), 'interest');
});
test('classifyAutoCategory: NAB txType "INTEREST CHARGED" → interest', () => {
    eq(classifyAutoCategory({ details: 'INTEREST ON CASH ADV(S)', category: 'Loans', txType: 'INTEREST CHARGED' }), 'interest');
});

// FALSE-POSITIVE GUARDS — real BPAY bill payments must stay assignable (null),
// even with EMPTY category (the live scraper leaves category empty, so the text
// rule must distinguish "INTERNET PAYMENT" (transfer) from "INTERNET BPAY <biller>"
// (bill) on the word alone — PAYMENT vs BPAY).
test('classifyAutoCategory: NAB "INTERNET BPAY GLOBIRD ENERGY" empty cat → null', () => {
    eq(classifyAutoCategory({ details: 'INTERNET BPAY GLOBIRD ENERGY', category: '', txType: '' }), null);
});
test('classifyAutoCategory: NAB "INTERNET BPAY FRANKSTON COUNCIL" empty cat → null', () => {
    eq(classifyAutoCategory({ details: 'INTERNET BPAY FRANKSTON COUNCIL', category: '', txType: '' }), null);
});
test('classifyAutoCategory: NAB "INTERNET BPAY SOUTH EAST WATER" empty cat → null', () => {
    eq(classifyAutoCategory({ details: 'INTERNET BPAY SOUTH EAST WATER', category: '', txType: '' }), null);
});
test('classifyAutoCategory: ordinary purchase (Amazon) → null', () => {
    eq(classifyAutoCategory({ details: 'AMAZON MARKETPLACE AU SYDNEY', category: '', txType: '' }), null);
});
// A merchant whose name merely contains "transfer"/"interest" mid-string must
// not trip the anchored prefix rules.
test('classifyAutoCategory: merchant containing "transfer" mid-details → null', () => {
    eq(classifyAutoCategory({ details: 'QUICK TRANSFER LOGISTICS PTY', category: '', txType: '' }), null);
});
test('classifyAutoCategory: tolerates missing fields', () => {
    eq(classifyAutoCategory({ details: 'TRANSFER TO 123' }), 'transfer');
    eq(classifyAutoCategory({}), null);
});

// ── normalizeDetails (HSBC NBSP separator cleanup) ──
// HSBC details arrive with a non-breaking space (U+00A0) between words. Left
// raw, it renders oddly, breaks plain-space search, and makes the same tx hash
// differently across the CSV vs scraped paths. normalizeDetails canonicalises it.

test('normalizeDetails: collapses NBSP to a regular space', () => {
    const out = normalizeDetails('TRANSFER' + NBSP + 'TO 005-356399');
    eq(out, 'TRANSFER TO 005-356399');
    eq(out.charCodeAt(8), 0x20); // regular space, not NBSP
});
test('normalizeDetails: collapses runs of mixed whitespace + trims', () => {
    eq(normalizeDetails('  A' + NBSP + NBSP + ' B\tC  '), 'A B C');
});
test('normalizeDetails: null/undefined → empty string', () => {
    eq(normalizeDetails(null), '');
    eq(normalizeDetails(undefined), '');
});
test('normalizeDetails: leaves already-clean text untouched', () => {
    eq(normalizeDetails('AMAZON MARKETPLACE AU'), 'AMAZON MARKETPLACE AU');
});

// parseHsbcCsv must strip NBSP from the details it produces (regression: real
// HSBC exports use NBSP separators — "TRANSFER<NBSP>TO ...").
test('parseHsbcCsv normalises NBSP separators in details', () => {
    const csv = HSBC_HEADER + '\n15 May 2026,TRANSFER' + NBSP + 'TO 005-356399' + NBSP + 'IB0884619,"-100.48"," -1.00"';
    const rows = parseHsbcCsv(csv);
    eq(rows.length, 1);
    eq(rows[0].details, 'TRANSFER TO 005-356399 IB0884619');
    truthy(rows[0].details.indexOf(NBSP) === -1, 'details should contain no NBSP');
    // and the normalised details still classify as a transfer
    eq(classifyAutoCategory(rows[0]), 'transfer');
});

// ── import by planner year ──

function ptx(y, m, d, over = {}) {
    const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return { glLine: 'Power', amount: 50, date: new Date(y, m - 1, d), dateStr, merchant: 'X', details: 'X', account: 'a', ...over };
}

test('groupByYearLineAndWeek: 2027-01-02 goes to 2026 week 51', () => {
    const g = groupByYearLineAndWeek([ptx(2027, 1, 2)]);
    eq(Object.keys(g), ['2026']);
    eq(g[2026].Power[51].total, 50);
});

test('groupByYearLineAndWeek: 2027-01-04 goes to 2027 week 0', () => {
    const g = groupByYearLineAndWeek([ptx(2027, 1, 4)]);
    eq(Object.keys(g), ['2027']);
    eq(g[2027].Power[0].total, 50);
});

test('applyToPlanner: future-year tx skipped and counted', () => {
    const r = applyToPlanner([ptx(2027, 1, 5)], { 2026: {} }, 2026);
    eq(r.skipped, 1); eq(r.applied, 0); eq(r.appliedTxs.length, 0);
    falsy(2027 in r.actualsByYear, 'no 2027 actuals');
});

test('applyToPlanner: pre-2026 tx skipped', () => {
    const r = applyToPlanner([ptx(2025, 6, 10)], { 2026: {} }, 2026);
    eq(r.skipped, 1); eq(r.applied, 0); eq(r.appliedTxs.length, 0);
    falsy(2025 in r.actualsByYear, 'no 2025 actuals');
});

test('applyToPlanner: files tx into archived and current year actuals', () => {
    const a = ptx(2027, 1, 2), b = ptx(2027, 1, 4);
    const r = applyToPlanner([a, b], { 2026: {}, 2027: {} }, 2027);
    eq(r.applied, 2); eq(r.skipped, 0); eq(r.appliedTxs.length, 2);
    eq(r.actualsByYear[2026][51].items.Power.actual, 50);
    eq(r.actualsByYear[2027][0].items.Power.actual, 50);
});

test('applyToPlanner: year missing from actualsByYear (load failed) is skipped, not hashed', () => {
    const r = applyToPlanner([ptx(2027, 1, 2), ptx(2027, 1, 4)], { 2027: {} }, 2027);
    eq(r.applied, 1); eq(r.skipped, 1); eq(r.appliedTxs.length, 1);
    falsy(2026 in r.actualsByYear, 'no 2026 actuals');
});

test('applyToPlanner: a second import into the same week and line adds to it, not overwrites', () => {
    const wa = { 0: { items: { Power: { actual: 40, imported: 40, status: 'adjusted', comment: 'first batch', charges: [] } }, contributions: {} } };
    const r = applyToPlanner([ptx(2026, 1, 6, { amount: 60 })], { 2026: wa }, 2026);
    const e = r.actualsByYear[2026][0].items.Power;
    eq(e.actual, 100); eq(e.imported, 100);
    truthy(e.comment.startsWith('first batch\n'), 'keeps the earlier comment');
    truthy(e.comment.includes('$60.00'), 'appends the new charge');
});

test('applyToPlanner: two separate imports into an empty week add up', () => {
    const r1 = applyToPlanner([ptx(2026, 1, 5, { amount: 40 })], { 2026: {} }, 2026);
    const r2 = applyToPlanner([ptx(2026, 1, 7, { amount: 60 })], r1.actualsByYear, 2026);
    eq(r2.actualsByYear[2026][0].items.Power.actual, 100);
});

test('applyToPlanner: a ticked placeholder (scheduled amount, no import yet) is replaced, not added to', () => {
    const wa = { 0: { items: { Power: { actual: 400, status: 'confirmed', comment: '', charges: [] } }, contributions: {} } };
    const r = applyToPlanner([ptx(2026, 1, 5, { amount: 380 })], { 2026: wa }, 2026);
    eq(r.actualsByYear[2026][0].items.Power.actual, 380);
});

test('autoSuggest: a remembered match to a removed line falls back to the category auto-match', () => {
    const tx = ptx(2026, 3, 3, { glLine: '', merchant: 'WOOLIES', category: 'Groceries' });
    autoSuggest([tx], { WOOLIES: 'Old Removed Line' }, ['Groceries', '-- Ignore --', '-- Other --'], new Set());
    eq(tx.glLine, 'Groceries');
});

test('autoSuggest: a remembered match to a removed line with no category match is left unassigned', () => {
    const tx = ptx(2026, 3, 3, { glLine: '', merchant: 'ACME', category: '' });
    autoSuggest([tx], { ACME: 'Old Removed Line' }, ['Groceries', '-- Ignore --'], new Set());
    eq(tx.glLine, '');
});

test('autoSuggest: a remembered match to a live line still wins', () => {
    const tx = ptx(2026, 3, 3, { glLine: '', merchant: 'WOOLIES', category: 'Groceries' });
    autoSuggest([tx], { WOOLIES: 'Lifestyle Spending' }, ['Groceries', 'Lifestyle Spending'], new Set());
    eq(tx.glLine, 'Lifestyle Spending');
});

test('archivedYearsToLoad: an Other-only archived year is loaded; applyToPlanner puts it in appliedTxs, not applied', () => {
    const o = ptx(2026, 3, 3, { glLine: '-- Other --' });
    eq(archivedYearsToLoad([o], 2027), [2026]);
    const r = applyToPlanner([o], { 2026: {}, 2027: {} }, 2027);
    eq(r.appliedTxs.length, 1); eq(r.applied, 0); eq(r.skipped, 0);
});

test('archivedYearsToLoad: excludes cy, out-of-range, ignore, duplicate, unassigned', () => {
    const txs = [ptx(2027, 1, 5), ptx(2028, 1, 5), ptx(2025, 6, 1), ptx(2026, 3, 3, { glLine: '-- Ignore --' }),
        ptx(2026, 3, 3, { isDuplicate: true }), ptx(2026, 3, 3, { glLine: '' })];
    eq(archivedYearsToLoad(txs, 2027), []);
});

test('applyToPlanner: merges into an existing item (actual replaced, status adjusted)', () => {
    const wa = { 0: { items: { Power: { actual: 999, status: 'planned', comment: 'old' } }, contributions: {} } };
    const r = applyToPlanner([ptx(2026, 1, 5)], { 2026: wa }, 2026);
    const it = r.actualsByYear[2026][0].items.Power;
    eq(it.actual, 50); eq(it.status, 'adjusted');
});

test('applyToPlanner: refund subtracts', () => {
    const r = applyToPlanner([ptx(2026, 1, 5), ptx(2026, 1, 6, { amount: 20, isRefund: true })], { 2026: {} }, 2026);
    eq(r.actualsByYear[2026][0].items.Power.actual, 30);
});

test('applyToPlanner: ignore / duplicate / unassigned are neither applied nor skipped', () => {
    const txs = [ptx(2026, 1, 5, { glLine: '-- Ignore --' }), ptx(2026, 1, 5, { isDuplicate: true }), ptx(2026, 1, 5, { glLine: '' }),
        ptx(2027, 1, 5, { glLine: '-- Ignore --' })];
    const r = applyToPlanner(txs, { 2026: {} }, 2026);
    eq(r.applied, 0); eq(r.skipped, 0); eq(r.appliedTxs.length, 0); eq(r.skippedByYear, {});
});

test('applyToPlanner: skippedByYear breaks skips down per year', () => {
    const r = applyToPlanner([ptx(2027, 1, 5), ptx(2027, 2, 5), ptx(2025, 6, 1)], { 2026: {} }, 2026);
    eq(r.skippedByYear, { 2027: 2, 2025: 1 });
});

test('importToastMessage: copy', () => {
    eq(importToastMessage({ cy: 2026 }), 'Applied to planner');
    eq(importToastMessage({ cy: 2026, skippedByYear: { 2027: 2, 2025: 1 } }),
        'Applied to planner — 3 transactions outside 2026–2026 not applied');
    eq(importToastMessage({ cy: 2027, skippedByYear: { 2026: 4 }, failedLoadYears: [2026] }),
        "Applied to planner — couldn't load 2026, its transactions were not applied");
    eq(importToastMessage({ cy: 2027, failedSaveYears: [2026, 2027] }),
        "Applied to planner — 2026 couldn't be saved, its transactions were not applied — 2027 couldn't be saved, its transactions were not applied");
});

// ── Runner ──

export async function runDataTests() {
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
