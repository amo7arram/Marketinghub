// ── Revenue dashboard: turns the report (revenue-attribution.js) into HTML ──
// No data access here. Charts are plain HTML so every figure is also readable as text.
// Colours: direct = blue, indirect = orange (checked for colour-blind separation).

const BLUE = '#257de0', ORANGE = '#f47230';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => Math.round(n || 0).toLocaleString('en-US');
const count = n => Math.round(n || 0).toLocaleString('en-US');
const short = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n || 0));
const pct = (part, whole) => whole > 0 ? (part / whole >= 0.1 ? Math.round(part / whole * 100) : Math.round(part / whole * 1000) / 10) + '%' : '—';
export const monthName = key => {
  const [y, m] = String(key || '').split('-').map(Number);
  return y && m ? new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : 'Not known';
};
const dayName = iso => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

const card = (label, value, sub = '', accent = '') => `<div class="budget-stat"${accent ? ` style="border-left:3px solid ${accent}"` : ''}>
  <div class="budget-stat-label">${esc(label)}</div><div class="budget-stat-val">${esc(value)}</div>${sub ? `<div class="budget-stat-sub">${esc(sub)}</div>` : ''}</div>`;
const panel = (title, body, note = '') => `<div style="background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);padding:14px 16px;box-shadow:var(--shadow);min-width:0">
  <div style="font-size:13px;font-weight:700;margin-bottom:${note ? 2 : 10}px">${esc(title)}</div>${note ? `<div style="font-size:11px;color:var(--text-3);margin-bottom:10px">${esc(note)}</div>` : ''}
  <div style="overflow:auto;max-height:420px">${body}</div></div>`;
const grid = (min, items) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,${min}px),1fr));gap:14px;margin-bottom:14px">${items.join('')}</div>`;

const cell = 'padding:5px 8px;border-bottom:1px solid var(--border);font-size:12px';
const table = (heads, rows) => `<table style="box-shadow:none;border-radius:0">
  <thead><tr>${heads.map((h, i) => `<th style="padding:5px 8px;${i ? 'text-align:right' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td style="${cell};${i ? 'text-align:right;white-space:nowrap' : ''}"${i ? '' : ' dir="auto"'}>${c}</td>`).join('')}</tr>`).join('')}</tbody>
</table>`;
const bar = (value, max, color = BLUE) => `<div style="width:90px;height:8px;background:var(--bg);border-radius:0 4px 4px 0;display:inline-block;vertical-align:middle;text-align:left"><div style="height:8px;width:${max > 0 ? Math.max(value > 0 ? 2 : 0, value / max * 100) : 0}%;background:${color};border-radius:0 4px 4px 0"></div></div>`;

// One row per month; segments = [{ value, color, label }] drawn side by side with a 2px gap.
const monthBars = (months, segmentsOf, totalOf) => {
  const max = Math.max(1, ...months.map(totalOf));
  return months.map(m => {
    const segments = segmentsOf(m).filter(s => s.value > 0);
    return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:12px">
      <div style="width:66px;color:var(--text-2);flex-shrink:0">${esc(monthName(m.month))}</div>
      <div style="flex:1;display:flex;gap:2px;height:14px">${segments.map((s, i) => `<div title="${esc(`${monthName(m.month)} — ${s.label}: SAR ${money(s.value)}`)}" style="width:${s.value / max * 100}%;background:${s.color};border-radius:${i === segments.length - 1 ? '0 4px 4px 0' : '0'}"></div>`).join('')}</div>
      <div style="width:62px;text-align:right;font-weight:600;flex-shrink:0">${short(totalOf(m))}</div>
    </div>`;
  }).join('');
};
const legend = items => `<div style="display:flex;gap:14px;font-size:11px;color:var(--text-2);margin-bottom:8px">${items.map(([label, color]) => `<span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${color};margin-right:5px"></span>${esc(label)}</span>`).join('')}</div>`;

function cohortTable(report) {
  const revMonths = report.months.map(m => m.month);
  const rows = report.cohort;
  if (!rows.length) return '<div class="empty">No lead revenue in these months</div>';
  const max = Math.max(1, ...rows.flatMap(r => Object.values(r.byMonth)));
  return `<table style="box-shadow:none;border-radius:0">
    <thead><tr><th style="padding:5px 8px">Lead month</th><th style="padding:5px 8px;text-align:right">Leads</th>${revMonths.map(m => `<th style="padding:5px 8px;text-align:right">${esc(monthName(m))}</th>`).join('')}<th style="padding:5px 8px;text-align:right">Total</th></tr></thead>
    <tbody>${rows.map(r => `<tr>
      <td style="${cell};font-weight:600;white-space:nowrap">${esc(monthName(r.leadMonth))}</td>
      <td style="${cell};text-align:right">${count(r.leads)}</td>
      ${revMonths.map(m => {
        const v = r.byMonth[m] || 0;
        return `<td style="${cell};text-align:right;white-space:nowrap;background:${v ? `rgba(37,125,224,${(0.08 + 0.37 * v / max).toFixed(2)})` : 'transparent'};${m === r.leadMonth ? 'font-weight:700' : ''}">${v ? money(v) : m < r.leadMonth ? '' : '–'}</td>`;
      }).join('')}
      <td style="${cell};text-align:right;font-weight:700">${money(Object.values(r.byMonth).reduce((a, b) => a + b, 0))}</td>
    </tr>`).join('')}</tbody></table>`;
}

const leadTable = (label, rows, total) => table([label, 'Leads', 'Visited', 'Revenue', 'From new patients', 'Share'],
  rows.map(g => [esc(g.name), count(g.leads), `${count(g.visited)} <span style="color:var(--text-3)">(${pct(g.visited, g.leads)})</span>`, money(g.revenue), money(g.newRevenue), pct(g.revenue, total)]));

const dimTable = (label, rows, total, color = BLUE) => {
  const max = Math.max(1, ...rows.map(r => r.revenue));
  return table([label, '', 'Revenue', 'Share', 'Visits', 'From leads'],
    rows.map(r => [esc(r.name), bar(r.revenue, max, color), money(r.revenue), pct(r.revenue, total), count(r.visits), r.lead ? money(r.lead) : '–']));
};

export function renderRevenueDashboard(report, { singleMonth = false } = {}) {
  const { months, totals: t, dims } = report;
  if (!months.length) return '';
  const last = months[months.length - 1];
  const windows = [...new Set(months.map(m => m.windowDays))].join(' / ');
  const heading = text => `<div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-3);margin:18px 0 8px">${esc(text)}</div>`;

  return [
    heading(`All patients · ${singleMonth ? monthName(last.month) : `${monthName(months[0].month)} – ${monthName(last.month)}`}${last.last ? ` (visits up to ${dayName(last.last)})` : ''}`),
    `<div class="budget-stats" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-bottom:10px">
      ${card('Billed revenue', `SAR ${short(t.revenue)}`, 'including VAT')}
      ${card('Visits', count(t.visits), `${count(t.noAmount)} with no amount`)}
      ${card(singleMonth ? 'Patients' : 'Patients a month', count(singleMonth ? last.patients : t.monthlyPatients))}
      ${card('New to IMC', count(t.newPatients), 'patients')}
      ${card('Average per visit', `SAR ${money(t.visits ? t.revenue / t.visits : 0)}`)}
    </div>`,
    heading('From leads'),
    `<div class="budget-stats" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-bottom:8px">
      ${card('Revenue from leads', `SAR ${money(t.lead)}`, `${pct(t.lead, t.revenue)} of all billed`, 'var(--green)')}
      ${card('Direct', `SAR ${money(t.direct)}`, 'visit in the lead’s own month', BLUE)}
      ${card('Indirect', `SAR ${money(t.indirect)}`, 'visit in a later month', ORANGE)}
      ${card('From new patients', `SAR ${money(t.newLead)}`, `${count(t.newPeople)} new · ${pct(t.newLead, t.lead)} of lead revenue`)}
      ${card('Leads who visited', count(t.leadPeople), `household numbers: SAR ${money(t.household)}`)}
    </div>`,
    `<div style="font-size:11px;color:var(--text-3);margin-bottom:14px;line-height:1.6">A visit counts for a lead when the phone number matches and it falls within ${esc(windows)} days after the lead. This shows who came, not why: an existing patient who also sent a lead is included (see “From new patients”). It is a minimum — a patient registered under another number, or at a facility not in the file, is not found. “Household” numbers are shared by two or more patients.${t.inquiry ? ` Moderation inquiries account for a further SAR ${money(t.inquiry)}.` : ''}</div>`,
    grid(440, [
      panel('All billed revenue by month', monthBars(months, m => [{ value: m.revenue, color: BLUE, label: 'Billed' }], m => m.revenue)),
      panel('Lead revenue by month', legend([['Direct', BLUE], ['Indirect', ORANGE]]) + monthBars(months, m => [{ value: m.direct, color: BLUE, label: 'Direct' }, { value: m.indirect, color: ORANGE, label: 'Indirect' }], m => m.direct + m.indirect)),
    ]),
    grid(900, [panel('When leads pay: lead month against revenue month', cohortTable(report), 'Read across a row to see how one month’s leads kept visiting. Bold = same month (direct). Recent months are still filling up.')]),
    grid(520, [
      panel('By source', leadTable('Source', report.bySource, t.lead), 'Leads = distinct phone numbers recorded in this period'),
      panel('By campaign', leadTable('Campaign', report.byCampaign, t.lead)),
      panel('By lead department', leadTable('Department', report.byDepartment, t.lead)),
      panel('By lead outcome', leadTable('Outcome', report.byOutcome, t.lead), '“Booked” leads that show no visit are worth checking: the hospital may hold another number'),
      panel('By entity', leadTable('Entity', report.byEntity, t.lead)),
    ]),
    heading('Departments'),
    grid(900, [panel('Revenue by speciality', dimTable('Speciality', dims.speciality || [], t.revenue))]),
    heading('Patients and payers'),
    grid(440, [
      panel('Payer', dimTable('Payer', dims.payer || [], t.revenue)),
      panel('Nationality', dimTable('Nationality', dims.nationality || [], t.revenue)),
      panel('Age', dimTable('Age', dims.age || [], t.revenue)),
      panel('Gender', dimTable('Gender', dims.gender || [], t.revenue)),
      panel('How the appointment was booked', dimTable('Channel', dims.channel || [], t.revenue)),
      panel('New and existing patients', dimTable('Patient', dims.patient || [], t.revenue)),
      panel('Consultation type', dimTable('Type', dims.consult || [], t.revenue)),
    ]),
  ].join('');
}
