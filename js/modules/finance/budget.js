/**
 * Budget tab rendering — parameterised by year key prefix.
 */

import {
    PAY_CYCLES, fmt, fmtPlain, fmtSigned, fmtField, acct,
    weeklyToMonthly, weeklyToQuarterly, weeklyToAnnual,
    monthlyToWeekly, quarterlyToWeekly, annualToWeekly,
    getCurrentWeekly, migrateBudget, migrateItem, nextOutgoingCode,
    parseCurrency,
} from '../../data.js';
import { state } from '../../state.js';

export function renderBudgetTab(data, prefix) {
    migrateBudget(data);
    renderIncome(data, prefix);
    renderBonuses(data, prefix);
    renderOutgoings(data, prefix);
    renderSplit(data, prefix);
    renderResidual(data, prefix);
}

/** Archived budgets render read-only: disable every control except the year picker (CSS hides the add bars via .readonly-archive). */
export function setBudgetReadOnly(sectionId, on) {
    const section = document.getElementById(sectionId);
    section.classList.toggle('readonly-archive', on);
    section.querySelectorAll('input, select, textarea, button').forEach(c => {
        if (!c.classList.contains('year-picker')) c.disabled = on;
    });
}

// ── Income (with expandable revisions) ──

function renderIncome(data, pfx) {
    const tbody = document.getElementById(pfx + 'income-body');
    tbody.innerHTML = '';
    let totW = 0, totM = 0, totQ = 0, totA = 0;

    data.income.forEach((item, i) => {
        migrateItem(item);
        const w = getCurrentWeekly(item);
        const m = weeklyToMonthly(w);
        const q = weeklyToQuarterly(w);
        const a = weeklyToAnnual(w);
        totW += w; totM += m; totQ += q; totA += a;

        const hasDetail = (item.revisions && item.revisions.length > 0) || (item.comment && item.comment.trim());

        const tr = el('tr', tbody);
        tr.innerHTML = `
            <td>
                <span class="expand-toggle" data-pfx="${pfx}" data-index="${i}" data-section="income">${hasDetail ? '&#9660;' : '&#9654;'}</span>
                ${escHtml(item.name)}
                ${item.revisions && item.revisions.length > 0 ? '<span class="revision-badge">' + item.revisions.length + ' rev</span>' : ''}
                ${i >= 2 ? deleteButton(pfx, 'income', i, item.name) : '' /* rows 0-1 (Diana, Brad) feed renderResidual by position */}
            </td>
            <td>${currencyInput(w, pfx, 'income', i, 'weekly', 'positive')}</td>
            <td class="positive">${fmt(m)}</td>
            <td class="positive">${fmt(q)}</td>
            <td class="positive">${fmt(a)}</td>
        `;

        const detailTr = el('tr', tbody);
        detailTr.className = 'detail-row';
        detailTr.id = `${pfx}income-detail-${i}`;
        detailTr.style.display = 'none';
        detailTr.innerHTML = `<td colspan="5">${buildDetailPanel(item, pfx, i, 'income', 'Weekly')}</td>`;
    });

    setTotals(pfx + 'income-total', [totW, totM, totQ, totA], 'positive');
}

// ── Bonuses ──

function renderBonuses(data, pfx) {
    const tbody = document.getElementById(pfx + 'bonus-body');
    tbody.innerHTML = '';
    let tot = 0;

    data.bonuses.forEach((item, i) => {
        tot += item.annual;
        const tr = el('tr', tbody);
        tr.innerHTML = `
            <td>${escHtml(item.name)} ${deleteButton(pfx, 'bonuses', i, item.name)}</td>
            <td>${currencyInput(item.annual, pfx, 'bonuses', i, 'annual')}</td>
        `;
    });

    document.getElementById(pfx + 'bonus-total').innerHTML = fmt(tot);
}

/** The year's recorded Planner actuals behind a Budget tab: CY only (NY has none; archives are read-only). */
function recordedActualsFor(pfx) {
    return pfx === 'cy-' && state.archiveBudgetYear == null ? state.weekActuals : null;
}

/** A line with any real figure recorded against it this year can't be removed. */
function hasRecordedCharges(name, actuals) {
    return Object.values(actuals || {}).some(wa => {
        const e = wa?.items?.[name];
        return !!e && ((e.actual || 0) !== 0 || (e.charges || []).length > 0);
    });
}

function deleteButton(pfx, section, i, name) {
    return `<button class="item-delete" type="button" title="Remove ${escHtml(name)}" data-pfx="${pfx}" data-section="${section}" data-index="${i}">&times;</button>`;
}

// ── Outgoings (with expandable revisions) ──

function renderOutgoings(data, pfx) {
    const tbody = document.getElementById(pfx + 'outgoing-body');
    tbody.innerHTML = '';
    let totW = 0, totM = 0, totQ = 0, totA = 0;
    const actuals = recordedActualsFor(pfx);

    data.outgoings.forEach((item, i) => {
        migrateItem(item);
        const w = getCurrentWeekly(item);
        const m = weeklyToMonthly(w);
        const q = weeklyToQuarterly(w);
        const a = weeklyToAnnual(w);
        totW += w; totM += m; totQ += q; totA += a;

        const hasDetail = (item.revisions.length > 0) || (item.comment && item.comment.trim());
        const cycleOpts = PAY_CYCLES.map(c =>
            `<option value="${c}" ${c === item.cycle ? 'selected' : ''}>${c}</option>`
        ).join('');
        const editCol = cycleEditColumn(item.cycle);

        const tr = el('tr', tbody);
        tr.className = 'outgoing-row';
        tr.innerHTML = `
            <td class="col-code"><input class="editable code-input" type="text" value="${escHtml(item.code || '')}" maxlength="6"
                data-pfx="${pfx}" data-field="outgoings" data-index="${i}" data-prop="code" aria-label="Code for ${escHtml(item.name)}"></td>
            <td>
                <span class="expand-toggle" data-pfx="${pfx}" data-index="${i}" data-section="outgoings">${hasDetail ? '&#9660;' : '&#9654;'}</span>
                ${escHtml(item.name)}
                ${item.revisions.length > 0 ? '<span class="revision-badge">' + item.revisions.length + ' rev</span>' : ''}
                ${hasRecordedCharges(item.name, actuals) ? '' : deleteButton(pfx, 'outgoings', i, item.name)}
            </td>
            <td class="negative">${editCol === 'weekly' ? currencyInput(w, pfx, 'outgoings', i, 'weekly', 'negative') : fmt(w)}</td>
            <td class="negative">${editCol === 'monthly' ? currencyInput(m, pfx, 'outgoings', i, 'monthly', 'negative') : fmt(m)}</td>
            <td class="negative">${editCol === 'quarterly' ? currencyInput(q, pfx, 'outgoings', i, 'quarterly', 'negative') : fmt(q)}</td>
            <td class="negative">${editCol === 'annual' ? currencyInput(a, pfx, 'outgoings', i, 'annual', 'negative') : fmt(a)}</td>
            <td><select class="editable" data-pfx="${pfx}" data-field="outgoings" data-index="${i}" data-prop="cycle">${cycleOpts}</select></td>
            <td><input class="editable date-input" type="date" value="${item.firstPayment}"
                data-pfx="${pfx}" data-field="outgoings" data-index="${i}" data-prop="firstPayment"></td>
        `;

        const detailTr = el('tr', tbody);
        detailTr.className = 'detail-row';
        detailTr.id = `${pfx}outgoings-detail-${i}`;
        detailTr.style.display = 'none';
        detailTr.innerHTML = `<td colspan="8">${buildDetailPanel(item, pfx, i, 'outgoings', item.cycle)}</td>`;
    });

    setTotals(pfx + 'outgoing-total', [totW, totM, totQ, totA], 'negative');
}

// ── Contribution Split (with expandable revisions) ──

function renderSplit(data, pfx) {
    const tbody = document.getElementById(pfx + 'split-body');
    tbody.innerHTML = '';

    const totalOutW = data.outgoings.reduce((s, o) => s + getCurrentWeekly(o), 0);
    const items = data.contributionItems || [];
    const rentW = items.filter(c => c.name.startsWith('Rent')).reduce((s, c) => s + getCurrentWeekly(c), 0);
    const reqSplitW = (totalOutW - rentW) / 2;
    const contribSplitW = Math.ceil(reqSplitW);

    // Calculated info rows
    [
        { label: 'Rental Contribution', weekly: rentW },
        { label: 'Required Split (per person)', weekly: reqSplitW },
        { label: 'Contribution Split (rounded)', weekly: contribSplitW },
    ].forEach(r => {
        const w = r.weekly;
        const tr = el('tr', tbody);
        tr.innerHTML = `
            <td>${r.label}</td>
            <td>${fmt(w)}</td>
            <td>${fmt(weeklyToMonthly(w))}</td>
            <td>${fmt(weeklyToQuarterly(w))}</td>
            <td>${fmt(weeklyToAnnual(w))}</td>
        `;
    });

    // Contribution items with revisions (exclude rent — managed in income)
    const personalItems = items.filter(c => !c.name.startsWith('Rent'));
    personalItems.forEach((item) => {
        const i = items.indexOf(item); // keep original index for data binding
        migrateItem(item);
        const w = getCurrentWeekly(item);
        const hasDetail = (item.revisions.length > 0) || (item.comment && item.comment.trim());

        const tr = el('tr', tbody);
        tr.innerHTML = `
            <td>
                <span class="expand-toggle" data-pfx="${pfx}" data-index="${i}" data-section="contributionItems">${hasDetail ? '&#9660;' : '&#9654;'}</span>
                ${item.name}
                ${item.autoCalc ? '<span class="auto-badge" title="Auto-calculated from outgoings split">auto</span>' : ''}
                ${item.revisions.length > 0 ? '<span class="revision-badge">' + item.revisions.length + ' rev</span>' : ''}
            </td>
            <td>${item.autoCalc ? fmt(w) : currencyInput(w, pfx, 'contributionItems', i, 'weekly')}</td>
            <td>${fmt(weeklyToMonthly(w))}</td>
            <td>${fmt(weeklyToQuarterly(w))}</td>
            <td>${fmt(weeklyToAnnual(w))}</td>
        `;

        const detailTr = el('tr', tbody);
        detailTr.className = 'detail-row';
        detailTr.id = `${pfx}contributionItems-detail-${i}`;
        detailTr.style.display = 'none';
        detailTr.innerHTML = `<td colspan="5">${buildDetailPanel(item, pfx, i, 'contributionItems', 'Weekly')}</td>`;
    });
}

// ── Residual Income ──

function renderResidual(data, pfx) {
    const tbody = document.getElementById(pfx + 'residual-body');
    tbody.innerHTML = '';

    const dianaInc = getCurrentWeekly(data.income[0] || { weekly: 0 });
    const bradInc = getCurrentWeekly(data.income[1] || { weekly: 0 });
    const items = data.contributionItems || [];
    const bradOut = items.filter(c => c.name.startsWith('Brad')).reduce((s, c) => s + getCurrentWeekly(c), 0);
    const dianaOut = items.filter(c => c.name.startsWith('Diana')).reduce((s, c) => s + getCurrentWeekly(c), 0);

    [
        { label: 'Brad Residual', weekly: bradInc - bradOut },
        { label: 'Diana Residual', weekly: dianaInc - dianaOut },
    ].forEach(r => {
        const w = r.weekly;
        const cls = w >= 0 ? 'positive' : 'negative';
        const tr = el('tr', tbody);
        tr.innerHTML = `
            <td>${r.label}</td>
            <td class="${cls}">${fmtSigned(w)}</td>
            <td class="${cls}">${fmtSigned(weeklyToMonthly(w))}</td>
            <td class="${cls}">${fmtSigned(weeklyToQuarterly(w))}</td>
            <td class="${cls}">${fmtSigned(weeklyToAnnual(w))}</td>
        `;
    });
}

// ── Shared detail panel builder ──

function buildDetailPanel(item, pfx, idx, section, cycle) {
    let html = '<div class="detail-panel">';

    if (section === 'contributionItems') {
        html += `<div class="detail-section">
            <label class="detail-label autocalc-toggle-label">
                <input type="checkbox" class="contrib-autocalc-toggle"
                    data-pfx="${pfx}" data-index="${idx}" data-section="${section}"
                    ${item.autoCalc ? 'checked' : ''}>
                Auto-calculate from contribution split
            </label>
        </div>`;
    }

    // Comment
    html += `<div class="detail-section">
        <label class="detail-label">Notes</label>
        <textarea class="detail-comment" rows="2" placeholder="Add notes..."
            data-pfx="${pfx}" data-index="${idx}" data-section="${section}">${escHtml(item.comment || '')}</textarea>
    </div>`;

    // Revisions
    html += '<div class="detail-section">';
    html += '<label class="detail-label">Rate Revisions</label>';

    if (item.revisions && item.revisions.length > 0) {
        html += '<table class="revision-table"><thead><tr><th>From Date</th><th>Weekly Rate</th><th>Reason</th><th></th></tr></thead><tbody>';
        html += `<tr class="revision-base">
            <td>1 Jan (base)</td>
            <td>${fmt(item.weekly)}</td>
            <td class="dim">Original budget</td>
            <td></td>
        </tr>`;
        item.revisions.forEach((rev, ri) => {
            html += `<tr>
                <td><input class="editable date-input" type="date" value="${rev.fromDate}"
                    data-pfx="${pfx}" data-field="revision-date" data-index="${idx}" data-rev="${ri}" data-section="${section}"></td>
                <td>${acct(`<input class="currency-input" type="text" value="${fmtField(rev.weekly)}"
                    data-pfx="${pfx}" data-field="revision-weekly" data-index="${idx}" data-rev="${ri}" data-section="${section}"
                    data-raw="${rev.weekly}">`)}</td>
                <td><input class="revision-reason" type="text" value="${escHtml(rev.reason || '')}" placeholder="Reason..."
                    data-pfx="${pfx}" data-field="revision-reason" data-index="${idx}" data-rev="${ri}" data-section="${section}"></td>
                <td><button class="revision-delete" data-pfx="${pfx}" data-index="${idx}" data-rev="${ri}" data-section="${section}">&times;</button></td>
            </tr>`;
        });
        html += '</tbody></table>';
    } else {
        html += `<div class="dim" style="font-size:0.78rem;margin-bottom:8px;">No revisions. Base rate: ${fmtPlain(item.weekly)}/week.</div>`;
    }

    html += `<button class="add-revision-btn" data-pfx="${pfx}" data-index="${idx}" data-section="${section}">+ Add Revision</button>`;
    html += '</div></div>';
    return html;
}

// ── Helpers ──

function cycleEditColumn(cycle) {
    switch (cycle) {
        case 'Weekly': case 'Fortnightly': return 'weekly';
        case 'Monthly': case 'Bi-Monthly': return 'monthly';
        case 'Quarterly': return 'quarterly';
        case 'Bi-Annually': case 'Annually': return 'annual';
        default: return 'weekly';
    }
}

function el(tag, parent) {
    const e = document.createElement(tag);
    if (parent) parent.appendChild(e);
    return e;
}

function currencyInput(value, pfx, field, index, prop, colorClass) {
    const cls = colorClass ? `currency-input ${colorClass}` : 'currency-input';
    const idxAttr = index !== null && index !== undefined ? `data-index="${index}"` : '';
    return acct(`<input class="${cls}" type="text" value="${fmtField(value)}"
        data-pfx="${pfx}" data-field="${field}" ${idxAttr} data-prop="${prop}"
        data-raw="${value}">`);
}

function setTotals(idPrefix, values, colorClass) {
    const suffixes = ['-weekly', '-monthly', '-quarterly', '-annual'];
    values.forEach((v, i) => {
        const td = document.getElementById(idPrefix + suffixes[i]);
        if (td) {
            td.innerHTML = fmt(v);
            td.className = colorClass || '';
        }
    });
}

// ── Editing wiring (moved from app.js during module-shell refactor) ──

/** Resolve the data array from a section name */
function getSection(data, sectionName) {
    return data[sectionName]; // 'income', 'outgoings', 'contributionItems'
}

export function setupBudgetEditing(sectionId, prefix, getData, saveFn) {
    const section = document.getElementById(sectionId);
    if (!section) return;

    // Helper to re-open a detail row after re-render
    function reopenDetail(sec, idx) {
        const row = document.getElementById(`${prefix}${sec}-detail-${idx}`);
        if (row) row.style.display = 'table-row';
    }

    // Currency input: format on blur, raw on focus
    section.addEventListener('focus', (e) => {
        if (e.target.classList.contains('currency-input') && !e.target.dataset.field?.startsWith('revision-')) {
            e.target.value = e.target.dataset.raw;
            e.target.select();
        }
    }, true);

    section.addEventListener('blur', (e) => {
        if (e.target.classList.contains('currency-input') && !e.target.dataset.field?.startsWith('revision-')) {
            const data = getData();
            const val = parseCurrency(e.target.value);
            e.target.dataset.raw = val;
            e.target.value = fmtField(val);
            applyBudgetChange(e.target, data, prefix);
            saveFn(data);
            renderBudgetTab(data, prefix);
        }
    }, true);

    // Select and date inputs (not inside detail rows)
    section.addEventListener('change', (e) => {
        const el = e.target;
        if (el.type === 'date') return; // committed on blur below
        if (el.classList.contains('editable') && !el.closest('.detail-row')) {
            const data = getData();
            applyBudgetChange(el, data, prefix);
            saveFn(data);
            renderBudgetTab(data, prefix);
        }
    });

    // Date boxes commit when you leave them, not on 'change': Chrome fires 'change'
    // after a single keystroke once the date is valid (typing "1" of "15" gives the
    // 1st), and the save + redraw then throws the box away mid-typing. A blank or
    // half-typed date on leaving restores the stored date instead of saving ''.
    section.addEventListener('blur', (e) => {
        const el = e.target;
        if (el.type !== 'date' || !el.classList.contains('editable')) return;
        const data = getData();
        const isRevision = el.dataset.field === 'revision-date';
        const idx = parseInt(el.dataset.index);
        const sec = el.dataset.section;
        const stored = isRevision
            ? getSection(data, sec)[idx]?.revisions[parseInt(el.dataset.rev)]?.fromDate
            : data.outgoings[idx]?.firstPayment;
        if (el.value === stored) return;
        if (el.value) {
            if (isRevision) {
                const item = getSection(data, sec)[idx];
                item.revisions[parseInt(el.dataset.rev)].fromDate = el.value;
                item.revisions.sort((a, b) => a.fromDate.localeCompare(b.fromDate));
            } else {
                applyBudgetChange(el, data, prefix);
            }
            saveFn(data);
        }
        renderBudgetTab(data, prefix);
        if (isRevision) reopenDetail(sec, idx);
    }, true);

    // Add new budget line item
    section.addEventListener('click', (e) => {
        const addBtn = e.target.closest('.add-item-btn');
        if (addBtn) {
            const data = getData();
            const sec = addBtn.dataset.section;
            const y = String(data.year || 2026);
            if (sec === 'outgoings') {
                const name = prompt('Enter item name:');
                if (!name || !name.trim()) return;
                data.outgoings.push({
                    code: nextOutgoingCode(data.outgoings, 'S'), // appended lines fall in Secondary
                    name: name.trim(),
                    weekly: 0,
                    cycle: 'Monthly',
                    firstPayment: y + '-01-01',
                    comment: '',
                    revisions: []
                });
                saveFn(data);
                renderBudgetTab(data, prefix);
            } else if (sec === 'income' || sec === 'bonuses') {
                const name = prompt('Enter item name:');
                if (!name || !name.trim()) return;
                data[sec].push(sec === 'income'
                    ? { name: name.trim(), weekly: 0, comment: '', revisions: [] }
                    : { name: name.trim(), annual: 0 });
                saveFn(data);
                renderBudgetTab(data, prefix);
            }
        }

        const delBtn = e.target.closest('.item-delete');
        if (delBtn) {
            const data = getData();
            const sec = delBtn.dataset.section;
            const idx = parseInt(delBtn.dataset.index);
            const item = data[sec][idx];
            if (!item) return;
            if (sec === 'outgoings' && hasRecordedCharges(item.name, recordedActualsFor(prefix))) {
                alert(`"${item.name}" has charges recorded this year, so it can't be removed.`);
                renderBudgetTab(data, prefix);
                return;
            }
            if (!confirm(`Remove "${item.name}"?`)) return;
            data[sec].splice(idx, 1);
            // Outgoings split into Primary/Secondary by position: keep later lines in their group.
            const primaryCount = data.primaryCount ?? 18;
            if (sec === 'outgoings' && idx < primaryCount) data.primaryCount = primaryCount - 1;
            saveFn(data);
            renderBudgetTab(data, prefix);
        }
    });

    // Expand/collapse toggle + revision add/delete
    section.addEventListener('click', (e) => {
        const toggle = e.target.closest('.expand-toggle');
        if (toggle) {
            const idx = toggle.dataset.index;
            const sec = toggle.dataset.section;
            const row = document.getElementById(`${toggle.dataset.pfx}${sec}-detail-${idx}`);
            if (row) {
                const visible = row.style.display !== 'none';
                row.style.display = visible ? 'none' : 'table-row';
                toggle.innerHTML = visible ? '&#9654;' : '&#9660;';
            }
        }

        const addBtn = e.target.closest('.add-revision-btn');
        if (addBtn) {
            const data = getData();
            const idx = parseInt(addBtn.dataset.index);
            const sec = addBtn.dataset.section;
            const arr = getSection(data, sec);
            const item = arr[idx];
            migrateItem(item);
            const today = new Date().toISOString().split('T')[0];
            item.revisions.push({ fromDate: today, weekly: getCurrentWeekly(item), reason: '' });
            item.revisions.sort((a, b) => a.fromDate.localeCompare(b.fromDate));
            saveFn(data);
            renderBudgetTab(data, prefix);
            reopenDetail(sec, idx);
        }

        const delBtn = e.target.closest('.revision-delete');
        if (delBtn) {
            const data = getData();
            const idx = parseInt(delBtn.dataset.index);
            const ri = parseInt(delBtn.dataset.rev);
            const sec = delBtn.dataset.section;
            getSection(data, sec)[idx].revisions.splice(ri, 1);
            saveFn(data);
            renderBudgetTab(data, prefix);
            reopenDetail(sec, idx);
        }
    });

    // Comment editing
    section.addEventListener('blur', (e) => {
        if (e.target.classList.contains('detail-comment')) {
            const data = getData();
            const idx = parseInt(e.target.dataset.index);
            const sec = e.target.dataset.section;
            getSection(data, sec)[idx].comment = e.target.value;
            saveFn(data);
        }
    }, true);

    // Auto-calc toggle on contribution items
    section.addEventListener('change', (e) => {
        const el = e.target;
        if (!el.classList.contains('contrib-autocalc-toggle')) return;
        const data = getData();
        const idx = parseInt(el.dataset.index);
        const sec = el.dataset.section;
        getSection(data, sec)[idx].autoCalc = el.checked;
        saveFn(data); // save triggers recomputeAutoCalcContributions
        renderBudgetTab(data, prefix);
        reopenDetail(sec, idx);
    });

    // Revision date / reason
    section.addEventListener('change', (e) => {
        const el = e.target;
        const field = el.dataset.field;
        if (!field || !field.startsWith('revision-') || field === 'revision-date') return;
        const data = getData();
        const idx = parseInt(el.dataset.index);
        const ri = parseInt(el.dataset.rev);
        const sec = el.dataset.section;
        const rev = getSection(data, sec)[idx].revisions[ri];
        if (!rev) return;

        if (field === 'revision-reason') {
            rev.reason = el.value;
        }
        saveFn(data);
        renderBudgetTab(data, prefix);
        reopenDetail(sec, idx);
    });

    // Revision weekly amount
    section.addEventListener('blur', (e) => {
        const el = e.target;
        if (el.dataset.field === 'revision-weekly' && el.classList.contains('currency-input')) {
            const data = getData();
            const val = parseCurrency(el.value);
            const idx = parseInt(el.dataset.index);
            const ri = parseInt(el.dataset.rev);
            const sec = el.dataset.section;
            const rev = getSection(data, sec)[idx].revisions[ri];
            if (rev) {
                rev.weekly = val;
                el.value = fmtField(val);
                el.dataset.raw = val;
                saveFn(data);
                renderBudgetTab(data, prefix);
                reopenDetail(sec, idx);
            }
        }
    }, true);
}

function applyBudgetChange(el, data, prefix) {
    const field = el.dataset.field;
    const prop = el.dataset.prop;
    const index = el.dataset.index;

    if (field === 'income') {
        data.income[index][prop] = parseCurrency(el.dataset.raw || el.value);
    } else if (field === 'bonuses') {
        data.bonuses[index][prop] = parseCurrency(el.dataset.raw || el.value);
    } else if (field === 'outgoings') {
        const amount = parseCurrency(el.dataset.raw || el.value);
        const item = data.outgoings[index];
        if (prop === 'weekly') {
            item.weekly = amount;
        } else if (prop === 'monthly') {
            item.weekly = monthlyToWeekly(amount);
        } else if (prop === 'quarterly') {
            item.weekly = quarterlyToWeekly(amount);
        } else if (prop === 'annual') {
            item.weekly = annualToWeekly(amount);
        } else if (prop === 'code') {
            item.code = el.value.trim().toUpperCase();
        } else {
            item[prop] = el.value;
        }
    } else if (field === 'contributionItems') {
        const amount = parseCurrency(el.dataset.raw || el.value);
        data.contributionItems[index].weekly = amount;
    }
}

function escHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
