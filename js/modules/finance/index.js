/**
 * Finance module — wraps the existing Budget CY / Budget NY / Planner /
 * Accounts / Import features as sub-tabs.
 *
 * Mount lifecycle:
 *   - mount(host)  — called once by the shell. Inserts the module's DOM
 *                    template, wires sub-nav, attaches edit handlers, does
 *                    the initial render.
 *   - The module element is then toggled visible/hidden by the shell as
 *     the user switches between top-level modules.
 */

import { state } from '../../state.js';
import { saveBudgetCY, saveBudgetNY, getCurrentWeekIndex, showToast } from '../../data.js';
import { loadYear } from '../../firebase-sync.js';
import { FIRST_FINANCE_YEAR } from './years.js';

import { renderBudgetTab, setupBudgetEditing, setBudgetReadOnly } from './budget.js';
import { initPlanner, setupPlannerEditing, projectEndBalance } from './planner.js';
import { renderAccountsTab, setupAccountsEditing } from './accounts.js';
import { renderMappings, setupImport, renderBankInboxCard } from './import.js';

// Planner view for the current year. budget/actuals are live getters, so the view always reads the current
// state.budgetCY / state.weekActuals: a realtime reassignment of the budget (other device's edit) or the bank
// import replacing state.weekActuals is never hidden behind, or overwritten from, a stale reference.
function cyPlannerView() {
    return { mode: 'cy', year: state.financeYear,
        get budget() { return state.budgetCY; },
        get actuals() { return state.weekActuals; },
        startBalance: state.budgetCY.primaryAccountBalance || 0 };
}

// NY look-ahead: budgetNY with no actuals, starting from CY's projected end balance. Built fresh on every
// activation so it picks up CY edits made since.
function nyPlannerView() {
    const cy = state.financeYear;
    return { mode: 'ny', year: cy + 1,
        get budget() { return state.budgetNY; },
        actuals: {},
        startBalance: projectEndBalance(state.budgetCY, state.weekActuals, cy, getCurrentWeekIndex(cy)) };
}

const FINANCE_TAB_KEY = 'ui_finance_tab';

const buildTemplate = (cy) => `
<nav class="sub-nav">
    <button class="sub-tab-btn active" data-sub-tab="budget-cy">Budget CY${cy % 100}</button>
    <button class="sub-tab-btn" data-sub-tab="budget-ny">Budget NY${(cy + 1) % 100}</button>
    <button class="sub-tab-btn" data-sub-tab="planner">Planner CY${cy % 100}</button>
    <button class="sub-tab-btn" data-sub-tab="planner" data-planner-mode="ny">Planner NY${(cy + 1) % 100}</button>
    <button class="sub-tab-btn" data-sub-tab="accounts">Accounts</button>
    <button class="sub-tab-btn" data-sub-tab="import">Import</button>
</nav>

<!-- ═══ BUDGET CY ═══ -->
<section id="budget-cy" class="tab-content active">
    <div class="year-bar"><select class="year-picker" aria-label="Budget year"></select></div>
    <div class="budget-container">
        <div class="section-card">
            <h2 class="section-header income-header">CY ${cy} - Income</h2>
            <table class="budget-table" data-money>
                <thead><tr><th>Source</th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th></tr></thead>
                <tbody id="cy-income-body"></tbody>
                <tfoot><tr class="total-row">
                    <td>Total Income</td>
                    <td id="cy-income-total-weekly"></td><td id="cy-income-total-monthly"></td>
                    <td id="cy-income-total-quarterly"></td><td id="cy-income-total-annual"></td>
                </tr></tfoot>
            </table>
            <div class="add-item-bar">
                <button class="add-item-btn" data-pfx="cy-" data-section="income">+ Add Income</button>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header bonus-header">Bonus / Tax Returns</h2>
            <table class="budget-table">
                <thead><tr><th>Source</th><th>Annual</th></tr></thead>
                <tbody id="cy-bonus-body"></tbody>
                <tfoot><tr class="total-row"><td>Total</td><td id="cy-bonus-total"></td></tr></tfoot>
            </table>
            <div class="add-item-bar">
                <button class="add-item-btn" data-pfx="cy-" data-section="bonuses">+ Add Bonus / Tax Return</button>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header outgoing-header">Outgoings</h2>
            <table class="budget-table with-code" data-money>
                <thead><tr><th>Code</th><th>Item</th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th><th>Pay Cycle</th><th>First Payment</th></tr></thead>
                <tbody id="cy-outgoing-body"></tbody>
                <tfoot><tr class="total-row">
                    <td colspan="2">Total Outgoings</td>
                    <td id="cy-outgoing-total-weekly"></td><td id="cy-outgoing-total-monthly"></td>
                    <td id="cy-outgoing-total-quarterly"></td><td id="cy-outgoing-total-annual"></td>
                    <td colspan="2"></td>
                </tr></tfoot>
            </table>
            <div class="add-item-bar">
                <button class="add-item-btn" data-pfx="cy-" data-section="outgoings">+ Add Outgoing</button>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header split-header">Contribution Split</h2>
            <table class="budget-table" data-money>
                <thead><tr><th></th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th></tr></thead>
                <tbody id="cy-split-body"></tbody>
            </table>
        </div>
        <div class="section-card">
            <h2 class="section-header residual-header">Residual Income</h2>
            <table class="budget-table" data-money>
                <thead><tr><th></th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th></tr></thead>
                <tbody id="cy-residual-body"></tbody>
            </table>
        </div>
    </div>
</section>

<!-- ═══ BUDGET NY ═══ -->
<section id="budget-ny" class="tab-content">
    <div class="budget-container">
        <div class="section-card">
            <h2 class="section-header income-header">NY ${cy + 1} - Income</h2>
            <table class="budget-table" data-money>
                <thead><tr><th>Source</th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th></tr></thead>
                <tbody id="ny-income-body"></tbody>
                <tfoot><tr class="total-row">
                    <td>Total Income</td>
                    <td id="ny-income-total-weekly"></td><td id="ny-income-total-monthly"></td>
                    <td id="ny-income-total-quarterly"></td><td id="ny-income-total-annual"></td>
                </tr></tfoot>
            </table>
            <div class="add-item-bar">
                <button class="add-item-btn" data-pfx="ny-" data-section="income">+ Add Income</button>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header bonus-header">Bonus / Tax Returns</h2>
            <table class="budget-table">
                <thead><tr><th>Source</th><th>Annual</th></tr></thead>
                <tbody id="ny-bonus-body"></tbody>
                <tfoot><tr class="total-row"><td>Total</td><td id="ny-bonus-total"></td></tr></tfoot>
            </table>
            <div class="add-item-bar">
                <button class="add-item-btn" data-pfx="ny-" data-section="bonuses">+ Add Bonus / Tax Return</button>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header outgoing-header">Outgoings</h2>
            <table class="budget-table with-code" data-money>
                <thead><tr><th>Code</th><th>Item</th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th><th>Pay Cycle</th><th>First Payment</th></tr></thead>
                <tbody id="ny-outgoing-body"></tbody>
                <tfoot><tr class="total-row">
                    <td colspan="2">Total Outgoings</td>
                    <td id="ny-outgoing-total-weekly"></td><td id="ny-outgoing-total-monthly"></td>
                    <td id="ny-outgoing-total-quarterly"></td><td id="ny-outgoing-total-annual"></td>
                    <td colspan="2"></td>
                </tr></tfoot>
            </table>
            <div class="add-item-bar">
                <button class="add-item-btn" data-pfx="ny-" data-section="outgoings">+ Add Outgoing</button>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header split-header">Contribution Split</h2>
            <table class="budget-table" data-money>
                <thead><tr><th></th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th></tr></thead>
                <tbody id="ny-split-body"></tbody>
            </table>
        </div>
        <div class="section-card">
            <h2 class="section-header residual-header">Residual Income</h2>
            <table class="budget-table" data-money>
                <thead><tr><th></th><th>Weekly</th><th>Monthly</th><th>Quarterly</th><th>Annual</th></tr></thead>
                <tbody id="ny-residual-body"></tbody>
            </table>
        </div>
    </div>
</section>

<!-- ═══ PLANNER ═══ -->
<section id="planner" class="tab-content">
    <div class="week-strip" id="week-strip"></div>
    <div class="week-nav">
        <button class="week-nav-btn" id="week-prev" title="Previous week">&larr;</button>
        <div class="week-nav-title"><select id="week-select"></select></div>
        <button class="week-nav-btn" id="week-next" title="Next week">&rarr;</button>
        <button class="week-nav-btn today-btn" id="week-today" title="Jump to current week">Today</button>
    </div>
    <div class="planner-summary" id="planner-summary"></div>
    <div id="planner-content"></div>
</section>

<!-- ═══ ACCOUNTS ═══ -->
<section id="accounts" class="tab-content">
    <div id="accounts-content"></div>
</section>

<!-- ═══ IMPORT ═══ -->
<section id="import" class="tab-content">
    <div class="budget-container">
        <div class="section-card">
            <h2 class="section-header">Import Transactions</h2>
            <div style="padding:20px;">
                <p style="color:var(--text-dim);font-size:0.85rem;margin-bottom:16px;">
                    Upload a CSV statement from NAB, HSBC, ANZ, Westpac, or Bankwest.
                    Transactions will be matched to budget lines automatically where possible.
                </p>
                <label class="import-upload-btn">
                    Choose CSV File
                    <input type="file" accept=".csv" id="csv-upload" style="display:none;">
                </label>
                <div id="import-preview" style="margin-top:16px;"></div>
            </div>
        </div>
        <div class="section-card">
            <h2 class="section-header">Merchant Mappings</h2>
            <div id="mappings-content" style="padding:16px;"></div>
        </div>
        <div class="section-card">
            <h2 class="section-header">Bank inbox</h2>
            <div style="padding:16px;">
                <p style="color:var(--text-dim);font-size:0.85rem;margin-bottom:12px;">
                    Transactions scraped from your bank logins land here automatically.
                    Load them into the review table above to assign budget lines and apply.
                </p>
                <div id="bank-inbox-summary"></div>
            </div>
        </div>
    </div>
</section>
`;

const yearOptions = (cy) => Array.from({ length: cy - FIRST_FINANCE_YEAR + 1 }, (_, i) => cy - i);

function setBanner(container, before, text) {
    container.querySelectorAll('.archive-banner').forEach(b => b.remove());
    if (!text) return;
    const b = document.createElement('span');
    b.className = 'archive-banner' + (before ? ' planner-banner' : '');
    b.textContent = text;
    if (before) before.parentNode.insertBefore(b, before);
    else container.querySelector('.year-bar').appendChild(b);
}

function makeYearPicker(cy) {
    const sel = document.createElement('select');
    sel.className = 'year-picker';
    sel.innerHTML = yearOptions(cy).map(y => `<option value="${y}">${y}</option>`).join('');
    return sel;
}

let mounted = false;

export function mount(host) {
    if (mounted) return;
    const cy = state.financeYear;
    host.innerHTML = buildTemplate(cy);
    mounted = true;

    // ── Year pickers (Budget CY + Planner CY). Archived years load via loadYear; a failed load keeps CY. ──
    const budgetSection = host.querySelector('#budget-cy');
    const budgetPicker = budgetSection.querySelector('.year-picker');
    budgetPicker.innerHTML = makeYearPicker(cy).innerHTML;
    let plannerPicker = null;
    let loadSeq = 0; // a newer pick supersedes a slower earlier load

    async function showBudgetYear(year) {
        const seq = ++loadSeq;
        if (year === cy) {
            state.archiveBudgetYear = null;
            renderBudgetTab(state.budgetCY, 'cy-');
            setBudgetReadOnly('budget-cy', false);
            setBanner(budgetSection, null, null);
            return;
        }
        try {
            const { budget } = await loadYear(year);
            if (seq !== loadSeq) return;
            state.archiveBudgetYear = year;
            renderBudgetTab(budget, 'cy-');
            setBudgetReadOnly('budget-cy', true);
            setBanner(budgetSection, null, `${year} — archived, read-only`);
        } catch (e) {
            if (seq !== loadSeq) return;
            console.error('loadYear failed:', e);
            showToast(`Couldn't load ${year} from the server`);
            budgetPicker.value = String(cy);
            showBudgetYear(cy);
        }
    }
    budgetPicker.onchange = () => showBudgetYear(parseInt(budgetPicker.value));

    async function showPlannerYear(year) {
        const planner = host.querySelector('#planner');
        const seq = ++loadSeq;
        if (year === cy) {
            initPlanner(cyPlannerView());
            setBanner(planner, planner.querySelector('#planner-summary'), null);
            return;
        }
        try {
            const { budget, actuals } = await loadYear(year);
            if (seq !== loadSeq) return;
            initPlanner({ mode: 'archive', year, budget, actuals, startBalance: budget.primaryAccountBalance || 0 });
            setBanner(planner, planner.querySelector('#planner-summary'), `${year} — archived budget; actuals still editable`);
        } catch (e) {
            if (seq !== loadSeq) return;
            console.error('loadYear failed:', e);
            showToast(`Couldn't load ${year} from the server`);
            if (plannerPicker) plannerPicker.value = String(cy);
            showPlannerYear(cy);
        }
    }

    // Planner picker exists only in CY mode; rebuilt (reset to CY) on every Planner activation.
    function activatePlanner(mode) {
        const nav = host.querySelector('#planner .week-nav');
        if (plannerPicker) plannerPicker.remove();
        plannerPicker = null;
        const planner = host.querySelector('#planner');
        setBanner(planner, planner.querySelector('#planner-summary'), null);
        if (mode === 'ny') {
            initPlanner(nyPlannerView());
            return;
        }
        plannerPicker = makeYearPicker(cy);
        plannerPicker.onchange = () => showPlannerYear(parseInt(plannerPicker.value));
        nav.appendChild(plannerPicker);
        initPlanner(cyPlannerView());
    }

    // Sub-tab switching within the Finance module. The open sub-tab is remembered
    // (per device) so a reload reopens it — "planner:ny" for Planner NY.
    const tabKey = btn => btn.dataset.subTab + (btn.dataset.plannerMode ? ':' + btn.dataset.plannerMode : '');
    host.querySelectorAll('.sub-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            localStorage.setItem(FINANCE_TAB_KEY, tabKey(btn));
            loadSeq++; // any tab activation (Planner NY included) supersedes a pending archive load
            host.querySelectorAll('.sub-tab-btn').forEach(b => b.classList.remove('active'));
            host.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            host.querySelector('#' + btn.dataset.subTab).classList.add('active');

            // The Budget CY picker resets to the current year whenever the sub-tab changes.
            if (budgetPicker.value !== String(cy)) { budgetPicker.value = String(cy); showBudgetYear(cy); }

            // Per-tab refresh on activation (some tabs need re-render to reflect external changes)
            switch (btn.dataset.subTab) {
                case 'planner':
                    activatePlanner(btn.dataset.plannerMode);
                    break;
                case 'accounts':
                    renderAccountsTab(state.accountsData);
                    break;
                case 'import':
                    renderMappings(state.glMappings, state.budgetCY);
                    renderBankInboxCard();
                    break;
            }
        });
    });

    // Wire editing handlers
    setupBudgetEditing('budget-cy', 'cy-', () => state.budgetCY, saveBudgetCY);
    setupBudgetEditing('budget-ny', 'ny-', () => state.budgetNY, saveBudgetNY);
    setupPlannerEditing();
    setupAccountsEditing();
    setupImport();

    // Initial render
    renderBudgetTab(state.budgetCY, 'cy-');
    renderBudgetTab(state.budgetNY, 'ny-');
    initPlanner(cyPlannerView());
    renderAccountsTab(state.accountsData);
    renderMappings(state.glMappings, state.budgetCY);
    renderBankInboxCard();

    const savedTab = localStorage.getItem(FINANCE_TAB_KEY);
    const savedBtn = [...host.querySelectorAll('.sub-tab-btn')].find(b => tabKey(b) === savedTab);
    if (savedBtn && !savedBtn.classList.contains('active')) savedBtn.click();
}
