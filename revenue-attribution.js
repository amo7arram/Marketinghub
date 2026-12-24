// ── Revenue attribution: file parsing, phone matching and the report ───────
// Pure logic (no Firebase, no DOM) so it can be tested on its own.
//
// Only four columns of the revenue file are ever read: date of visit, speciality,
// revenue and phone number. Unmatched phone numbers are never stored.
//
// Rules: a visit counts for a lead with the same phone whose Date Created is on or
// before the visit and at most `windowDays` earlier. With several such leads the
// latest one gets it, so no amount is counted twice. All leads count, booked or not.

import { normalizePhone, toWesternDigits } from './firebase-data.js';
import { findColByKeywords, parseExcelDate, detectDateOrder } from './lead-sync.js';

export const DEFAULT_WINDOW_DAYS = 90;

const clean = v => String(v ?? '').trim();
const round2 = n => Math.round(n * 100) / 100;

// ── Columns ───────────────────────────────────────────────────────────────
const KEYWORDS = {
  phone:      ['phone', 'mobile', 'جوال', 'هاتف', 'موبايل', 'contact', 'tel'],
  date:       ['visit date', 'date of visit', 'visit_date', 'تاريخ الزيارة', 'date', 'تاريخ', 'visit'],
  speciality: ['special', 'تخصص', 'department', 'القسم', 'clinic', 'العيادة', 'service'],
  amount:     ['revenue', 'ايراد', 'إيراد', 'الإيراد', 'الايراد', 'amount', 'مبلغ', 'net', 'value', 'total', 'القيمة', 'sar'],
};
function uniqueHeaders(cells) {
  const seen = new Map();
  return cells.map((c, i) => {
    const base = clean(c) || `Column ${i + 1}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  });
}
function matchColumns(headers) {
  const used = new Set();
  const out = {};
  for (const key of ['phone', 'date', 'speciality', 'amount']) {
    const h = findColByKeywords(headers, KEYWORDS[key], used);
    if (h) used.add(h);
    out[key] = h ? headers.indexOf(h) : -1;
  }
  return out;
}
// Report exports often start with title rows, so the header row is looked for in the first 20.
// matrix = array of rows (arrays of cells) → { headerRow, headers, columns: {phone,date,speciality,amount} (indexes, -1 = not found) }
export function detectRevenueLayout(matrix) {
  let best = { headerRow: 0, score: -1 };
  for (let i = 0; i < Math.min(matrix.length, 20); i++) {
    const cells = matrix[i] || [];
    if (cells.filter(c => clean(c)).length < 2) continue;
    if (cells.some(c => typeof c === 'number')) continue; // a data row, not a header row
    const score = Object.values(matchColumns(uniqueHeaders(cells))).filter(x => x >= 0).length;
    if (score > best.score) best = { headerRow: i, score };
  }
  const width = Math.max(0, ...matrix.slice(best.headerRow, best.headerRow + 50).map(r => (r || []).length));
  const cells = Array.from({ length: width }, (_, i) => (matrix[best.headerRow] || [])[i] ?? '');
  const headers = uniqueHeaders(cells);
  return { headerRow: best.headerRow, headers, columns: matchColumns(headers), score: best.score };
}

// ── Values ────────────────────────────────────────────────────────────────
// The same key for both sides of the match: 05…, 5…, 9665…, +966 5…, 00966… and 9660 5… are one number.
export function phoneKey(value) {
  const text = toWesternDigits(value);
  let d = text.replace(/\D/g, '');
  if (d.length > 15) d = ((text.match(/\+?\d{8,15}/) || [''])[0]).replace(/\D/g, ''); // two numbers in one cell: the first
  d = d.replace(/^00/, '').replace(/^9660/, '966');
  return d.length >= 8 && d.length <= 15 ? normalizePhone(d) : '';
}

// Number from a cell: 1250.5, "1,250.50", "SAR 1,200", "(300)", "300-", "١٢٠٠". null when there is none.
export function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = toWesternDigits(value).replace(/٫/g, '.').replace(/[,٬\s]/g, '');
  const m = s.match(/\d+(\.\d+)?/);
  if (!m) return null;
  const negative = /[-−]/.test(s) || /\(.*\d.*\)/.test(s);
  return negative ? -parseFloat(m[0]) : parseFloat(m[0]);
}

// ── Rows ──────────────────────────────────────────────────────────────────
export function parseRevenueRows(matrix, headerRow, columns) {
  const data = matrix.slice(headerRow + 1).filter(r => (r || []).some(c => clean(c)));
  const order = detectDateOrder(data.map(r => r[columns.date]).filter(v => typeof v !== 'number'));
  const rows = [];
  const skipped = { noDate: 0, noDateAmount: 0, noAmount: 0 };
  data.forEach(r => {
    const amount = parseAmount(r[columns.amount]);
    const date = parseExcelDate(r[columns.date], order);
    if (amount === null) { skipped.noAmount++; return; }
    if (!date) { skipped.noDate++; skipped.noDateAmount += amount; return; }
    rows.push({
      date, amount,
      phone: phoneKey(r[columns.phone]),
      speciality: columns.speciality >= 0 ? clean(r[columns.speciality]) : '',
    });
  });
  skipped.noDateAmount = round2(skipped.noDateAmount);
  return { rows, skipped };
}

// ── Matching ──────────────────────────────────────────────────────────────
const dayNumber = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
};
function leadsByPhone(leads) {
  const map = new Map();
  leads.forEach(l => {
    const key = phoneKey(l.phone), day = dayNumber(l.dateCreated);
    if (!key || day === null) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ id: l.id, day, booked: l.outcome === 'Booked' ? 1 : 0, added: l.createdAt?.toMillis?.() || 0 });
  });
  // best candidate first: latest date, then a booked one, then the last one added
  map.forEach(list => list.sort((a, b) => b.day - a.day || b.booked - a.booked || b.added - a.added));
  return map;
}

// rows → one result per visit month, ready to be saved as revenue_attribution/{month}
export function attributeRevenue(rows, leads, windowDays = DEFAULT_WINDOW_DAYS) {
  const index = leadsByPhone(leads);
  const months = new Map();
  rows.forEach(r => {
    const key = r.date.slice(0, 7);
    if (!months.has(key)) months.set(key, { month: key, windowDays, rows: 0, fileRevenue: 0, attributedRevenue: 0, attributedRows: 0, rowsNoPhone: 0, matches: {}, spec: new Map(), phones: new Set() });
    const m = months.get(key);
    const name = r.speciality || 'Not given';
    if (!m.spec.has(name)) m.spec.set(name, { name, file: 0, attributed: 0, visits: 0 });
    const sp = m.spec.get(name);
    m.rows++; m.fileRevenue += r.amount; sp.file += r.amount;
    if (!r.phone) { m.rowsNoPhone++; return; }
    const day = dayNumber(r.date);
    const lead = (index.get(r.phone) || []).find(l => l.day <= day && day - l.day <= windowDays);
    if (!lead) return;
    m.attributedRevenue += r.amount; m.attributedRows++; sp.attributed += r.amount; sp.visits++;
    m.matches[lead.id] = (m.matches[lead.id] || 0) + r.amount;
    m.phones.add(r.phone);
  });
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map(m => {
    Object.keys(m.matches).forEach(id => { m.matches[id] = round2(m.matches[id]); });
    return {
      month: m.month, windowDays, rows: m.rows, rowsNoPhone: m.rowsNoPhone,
      fileRevenue: round2(m.fileRevenue), attributedRevenue: round2(m.attributedRevenue),
      attributedRows: m.attributedRows, matchedPhones: m.phones.size,
      speciality: [...m.spec.values()].map(s => ({ name: s.name, file: round2(s.file), attributed: round2(s.attributed), visits: s.visits })),
      matches: m.matches,
    };
  });
}

// ── What to write on the leads ────────────────────────────────────────────
export const isAttributed = lead => !!lead && Object.keys(lead.revenueByMonth || {}).length > 0;

// months = [{ month, matches }] being replaced (matches {} removes a month). Returns only the leads that change:
// [{ id, data: { revenueByMonth, revenueValue, revenueManual } }]. A hand-typed value is kept aside in
// revenueManual and comes back if the lead later has no attributed month left.
export function planLeadRevenue(leads, months) {
  const fingerprint = o => Object.keys(o).sort().map(k => `${k}:${o[k]}`).join('|');
  const writes = [];
  leads.forEach(l => {
    const old = l.revenueByMonth || {};
    const next = { ...old };
    months.forEach(m => {
      delete next[m.month];
      if (m.matches[l.id] !== undefined) next[m.month] = m.matches[l.id];
    });
    if (fingerprint(old) === fingerprint(next)) return;
    const manual = isAttributed(l) ? (l.revenueManual ?? null) : (l.revenueValue ?? null);
    const has = Object.keys(next).length > 0;
    writes.push({
      id: l.id,
      data: {
        revenueByMonth: next,
        revenueValue: has ? round2(Object.values(next).reduce((a, b) => a + b, 0)) : manual,
        revenueManual: has ? manual : null,
      },
    });
  });
  return writes;
}

// ── Report ────────────────────────────────────────────────────────────────
// docs = the saved months being looked at. Lead attributes (campaign, source, …) are read from the
// leads as they are now, so correcting a lead corrects the report.
export function buildRevenueReport(docs, leads, campaignTitle = () => '') {
  const byId = new Map(leads.map(l => [l.id, l]));
  const perLead = new Map();
  const report = { fileRevenue: 0, attributedRevenue: 0, attributedRows: 0, rows: 0, bookedRevenue: 0, matchedPatients: 0 };
  const spec = new Map();
  docs.forEach(d => {
    report.fileRevenue += d.fileRevenue || 0;
    report.attributedRevenue += d.attributedRevenue || 0;
    report.attributedRows += d.attributedRows || 0;
    report.rows += d.rows || 0;
    (d.speciality || []).forEach(s => {
      const t = spec.get(s.name) || { name: s.name, file: 0, revenue: 0, visits: 0 };
      t.file += s.file || 0; t.revenue += s.attributed || 0; t.visits += s.visits || 0;
      spec.set(s.name, t);
    });
    Object.entries(d.matches || {}).forEach(([id, amount]) => perLead.set(id, (perLead.get(id) || 0) + amount));
  });

  const patients = new Set();
  const groups = { campaign: new Map(), source: new Map(), department: new Map(), entity: new Map(), booked: new Map() };
  const add = (map, name, amount, lead, id) => {
    const g = map.get(name) || { name, revenue: 0, leads: 0, phones: new Set() };
    g.revenue += amount; g.leads++; g.phones.add(lead?.phone || id);
    map.set(name, g);
  };
  perLead.forEach((amount, id) => {
    const l = byId.get(id);
    patients.add(l?.phone || id);
    if (l?.outcome === 'Booked') report.bookedRevenue += amount;
    const gone = 'Lead since deleted';
    add(groups.campaign, l ? (campaignTitle(l.campaignId) || l.campaign || 'No campaign') : gone, amount, l, id);
    add(groups.source, l ? (l.source || 'No source') : gone, amount, l, id);
    add(groups.department, l ? (l.department || 'No department') : gone, amount, l, id);
    add(groups.entity, l ? (l.entity || 'No entity') : gone, amount, l, id);
    add(groups.booked, l ? (l.outcome === 'Booked' ? 'Marked Booked' : 'Not marked Booked') : gone, amount, l, id);
  });
  report.matchedPatients = patients.size;
  ['fileRevenue', 'attributedRevenue', 'bookedRevenue'].forEach(k => { report[k] = round2(report[k]); });
  report.share = report.fileRevenue > 0 ? Math.round(report.attributedRevenue / report.fileRevenue * 1000) / 10 : null;
  Object.entries(groups).forEach(([key, map]) => {
    report[key] = [...map.values()].map(g => ({ name: g.name, revenue: round2(g.revenue), leads: g.leads, patients: g.phones.size }))
      .sort((a, b) => b.revenue - a.revenue);
  });
  report.speciality = [...spec.values()].map(s => ({ name: s.name, file: round2(s.file), revenue: round2(s.revenue), visits: s.visits }))
    .sort((a, b) => b.revenue - a.revenue || b.file - a.file);
  return report;
}
