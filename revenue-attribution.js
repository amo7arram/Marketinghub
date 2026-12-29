// ── Revenue analysis: the hospital visits export, phone matching, the report ──
// Pure logic (no Firebase writes, no DOM) so it can be tested on its own.
//
// What is kept: monthly totals (by department, payer, age, gender, …) and, for matched leads only,
// the lead's id with its amounts. No names, patient numbers, diagnoses or unmatched phone numbers.
//
// Rules (agreed Dec 2026):
//  • A visit is counted once. The export repeats the visit's total on every line of the visit.
//  • A visit counts for a lead with the same phone whose Date Created is on or before the visit and at
//    most `windowDays` earlier; with several such leads the latest one gets it. All leads count.
//  • Direct = visit in the lead's own month. Indirect = a later month.
//  • New = the export marks the patient new to IMC on a visit on/after the lead's date.
//  • Household = the phone belongs to two or more patients (counted, and shown separately).
//    A number shared by 10+ patients is a placeholder and is never matched.
//  • Moderation inquiries are matched the same way, for visits no lead accounts for.

import { normalizePhone, toWesternDigits } from './firebase-data.js';
import { findColByKeywords, parseExcelDate, detectDateOrder } from './lead-sync.js';

export const DEFAULT_WINDOW_DAYS = 90;
export const DOC_VERSION = 3; // 1 summed every line; 2 read department and new-patient from the wrong columns
export const isCurrent = doc => doc.version === DOC_VERSION;
const JUNK_PATIENTS = 10;

const clean = v => String(v ?? '').trim();
const round2 = n => Math.round(n * 100) / 100;

// ── Columns ───────────────────────────────────────────────────────────────
// Order matters: each column can be claimed once, so the specific ones go first.
const KEYWORDS = {
  newFlag:    ['neworexistingpatientforimcgroup', 'new or existing patient for imc', 'newpatient', 'new patient'],
  dob:        ['dob', 'date of birth', 'birth', 'تاريخ الميلاد'],
  visit:      ['episodeno', 'episode', 'visit no', 'visit number', 'visit_no', 'encounter', 'رقم الزيارة'],
  patient:    ['urn', 'mrn', 'file no', 'file number', 'patient id', 'patient no', 'رقم الملف'],
  phone:      ['phone', 'mobile', 'جوال', 'هاتف', 'موبايل', 'contact', 'tel'],
  date:       ['arrivaldate', 'arrival date', 'visit date', 'date of visit', 'visit_date', 'تاريخ الزيارة', 'appointmentdate', 'appointment date', 'date', 'تاريخ'],
  date2:      ['appointmentdate', 'appointment date'],
  speciality: ['speciality', 'specialty', 'special', 'تخصص','department', 'القسم', 'clinic', 'العيادة', 'service'],
  amount:     ['revenue', 'ايراد', 'إيراد', 'الإيراد', 'الايراد', 'amount', 'مبلغ', 'net', 'value', 'total', 'القيمة', 'sar'],
  payer:      ['payordesc', 'payerdesc', 'payor', 'payer', 'insurance', 'sponsor', 'التأمين'],
  gender:     ['gender', 'sex', 'الجنس'],
  nationality:['nationality', 'الجنسية'],
  channel:    ['sourceofappointment', 'source of appointment', 'booking source', 'booking channel'],
  consult:    ['finalconsultationtype', 'consultation type'],
  lineType:   ['resourcetype', 'resource type'],
};
export const MAIN_COLUMNS = ['date', 'speciality', 'amount', 'phone'];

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
  for (const key of Object.keys(KEYWORDS)) {
    // short words such as "urn" or "net" must be the whole header, or they match inside other words.
    // Keyword order is the priority: the export has both "speciality" and "service" (the consultation type),
    // and both "newpatient" and the "new or existing for IMC" column.
    const exact = KEYWORDS[key].map(k => headers.find(h => !used.has(h) && h.toLowerCase() === k)).find(Boolean);
    const h = exact || findColByKeywords(headers, KEYWORDS[key].filter(k => !['urn', 'mrn', 'sex', 'dob'].includes(k)), used);
    if (h) used.add(h);
    out[key] = h ? headers.indexOf(h) : -1;
  }
  return out;
}
// Report exports often start with title rows, so the header row is looked for in the first 20.
// matrix = array of rows (arrays of cells) → { headerRow, headers, columns (indexes, -1 = not found), score }
export function detectRevenueLayout(matrix) {
  let best = { headerRow: 0, score: -1 };
  for (let i = 0; i < Math.min(matrix.length, 20); i++) {
    const cells = matrix[i] || [];
    if (cells.filter(c => clean(c)).length < 2) continue;
    if (cells.some(c => typeof c === 'number')) continue; // a data row, not a header row
    const columns = matchColumns(uniqueHeaders(cells));
    const score = MAIN_COLUMNS.filter(k => columns[k] >= 0).length;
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

// Excel day number (or a text date) → "YYYY-MM-DD"
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
function isoDate(value, order) {
  if (typeof value === 'number') return value > 20000 && value < 90000 ? new Date(EXCEL_EPOCH + Math.floor(value) * 86400000).toISOString().slice(0, 10) : '';
  return parseExcelDate(value, order);
}
const dayNumber = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
};

// ── Rows → visits ─────────────────────────────────────────────────────────
// Feed every data row to add(); finish() returns one entry per visit. Without a visit-number column
// every row is its own visit.
export function createVisitCollector(columns) {
  const get = (cells, key) => columns[key] >= 0 ? cells[columns[key]] ?? '' : '';
  const lines = [];
  const pool = new Map(); // repeated texts are stored once: hundreds of thousands of rows share a few values
  const keep = v => { if (typeof v !== 'string') return v; const s = v.trim(); const p = pool.get(s); if (p !== undefined) return p; pool.set(s, s); return s; };
  return {
    add(cells) {
      if (!cells.some(c => c !== '' && c != null)) return;
      lines.push(Object.keys(KEYWORDS).map(k => keep(get(cells, k))));
    },
    finish() {
      const at = Object.fromEntries(Object.keys(KEYWORDS).map((k, i) => [k, i]));
      const order = detectDateOrder(lines.map(l => l[at.date]).filter(v => typeof v === 'string'));
      const visits = new Map();
      const skipped = { noDate: 0, noDateAmount: 0 };
      lines.forEach((l, i) => {
        const date = isoDate(l[at.date], order) || isoDate(l[at.date2], order);
        const amount = parseAmount(l[at.amount]);
        if (!date) { skipped.noDate++; skipped.noDateAmount += amount || 0; return; }
        const id = clean(l[at.visit]) || `line ${i}`;
        let v = visits.get(id);
        if (!v) visits.set(id, v = { id: clean(l[at.visit]), date, amounts: [], isNew: false, tele: null, main: -1, line: l });
        if (date < v.date) v.date = date;
        if (amount) v.amounts.push(amount);
        if (/^new/i.test(clean(l[at.newFlag]))) v.isNew = true;
        // the consultation line (a care provider with a speciality) names the visit
        const rank = !clean(l[at.speciality]) ? 0 : /care provider/i.test(clean(l[at.lineType])) ? 2 : 1;
        if (rank > v.main) { v.main = rank; v.line = l; }
      });
      lines.length = 0;
      const list = [...visits.values()].map(v => {
        const l = v.line;
        const distinct = new Set(v.amounts);
        const phone = phoneKey(l[at.phone]);
        const born = isoDate(l[at.dob], order);
        return {
          id: v.id, date: v.date, phone,
          patient: clean(l[at.patient]) || phone,
          // one repeated total is counted once; different amounts are separate charges and add up
          amount: distinct.size === 1 ? v.amounts[0] : v.amounts.reduce((a, b) => a + b, 0),
          hasAmount: v.amounts.length > 0,
          speciality: clean(l[at.speciality]),
          payer: clean(l[at.payer]),
          age: born ? Math.floor((dayNumber(v.date) - dayNumber(born)) / 365.25) : null,
          gender: clean(l[at.gender]),
          nationality: clean(l[at.nationality]),
          channel: clean(l[at.channel]),
          consult: clean(l[at.consult]),
          isNew: v.isNew,
        };
      });
      skipped.noDateAmount = round2(skipped.noDateAmount);
      return { visits: list, skipped };
    },
  };
}

// ── Analysis ──────────────────────────────────────────────────────────────
const ageBand = a => a === null || a < 0 || a > 120 ? 'Not given' : a < 13 ? '0–12' : a < 18 ? '13–17' : a < 30 ? '18–29' : a < 40 ? '30–39' : a < 50 ? '40–49' : a < 60 ? '50–59' : '60 and over';
export const AGE_BANDS = ['0–12', '13–17', '18–29', '30–39', '40–49', '50–59', '60 and over', 'Not given'];

// name → value per dimension, and how many names to keep before folding the rest into "Other"
const DIMENSIONS = {
  speciality:  [v => v.speciality || 'No speciality', 60],
  payer:       [v => v.payer || 'Not given', 15],
  age:         [v => ageBand(v.age), 10],
  gender:      [v => v.gender || 'Not given', 4],
  nationality: [v => v.nationality || 'Not given', 12],
  channel:     [v => v.channel || 'Not given', 8],
  consult:     [v => v.consult || 'Not given', 4],
  patient:     [v => v.isNew ? 'New to IMC' : 'Existing patient', 2],
};

// Visit numbers are remembered as short fingerprints, so a visit that runs into the next month is not
// counted again when that month's file arrives.
function fingerprint(text) {
  let a = 0x811c9dc5, b = 0x1000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < 5; i++) out += abc[(a >>> (i * 6)) & 63];
  for (let i = 0; i < 3; i++) out += abc[(b >>> (i * 6)) & 63];
  return out;
}
const seenSet = doc => { const set = new Set(); const s = doc.seen || ''; for (let i = 0; i < s.length; i += 8) set.add(s.slice(i, i + 8)); return set; };

function byPhone(list, dateOf, extra = () => ({})) {
  const map = new Map();
  list.forEach(x => {
    const key = phoneKey(x.phone), day = dayNumber(dateOf(x));
    if (!key || day === null) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ day, iso: dateOf(x), ...extra(x) });
  });
  return map;
}

// visits (from createVisitCollector) → one document per visit month.
// saved = the month documents already stored; visits counted in another month are left out.
export function analyzeVisits(visits, { leads = [], inquiries = [], windowDays = DEFAULT_WINDOW_DAYS, saved = [] } = {}) {
  const monthsInFile = new Set(visits.map(v => v.date.slice(0, 7)));
  const counted = new Set();
  saved.filter(d => isCurrent(d) && !monthsInFile.has(d.month)).forEach(d => seenSet(d).forEach(x => counted.add(x)));
  let alreadyCounted = 0;
  const fresh = visits.filter(v => {
    if (!v.id || !counted.has(fingerprint(v.id))) return true;
    alreadyCounted++;
    return false;
  });

  const patientsOf = new Map();
  const newOn = new Map(); // patient → latest date they were marked new
  fresh.forEach(v => {
    if (v.phone) { if (!patientsOf.has(v.phone)) patientsOf.set(v.phone, new Set()); patientsOf.get(v.phone).add(v.patient); }
    if (v.isNew && !(newOn.get(v.patient) >= v.date)) newOn.set(v.patient, v.date);
  });
  // leads that already brought a new patient in an earlier month stay "new" in the following ones
  const knownNew = new Set();
  saved.filter(d => isCurrent(d) && !monthsInFile.has(d.month)).forEach(d => Object.entries(d.matchInfo || {}).forEach(([id, i]) => { if (i[3]) knownNew.add(id); }));

  const leadIndex = byPhone(leads, l => l.dateCreated, l => ({ id: l.id, booked: l.outcome === 'Booked' ? 1 : 0, added: l.createdAt?.toMillis?.() || 0 }));
  // best candidate first: latest date, then a booked one, then the last one added
  leadIndex.forEach(list => list.sort((a, b) => b.day - a.day || b.booked - a.booked || b.added - a.added));
  const inquiryIndex = byPhone(inquiries.filter(q => !q.convertedLeadId), q => q.date);

  const months = new Map();
  fresh.forEach(v => {
    const key = v.date.slice(0, 7);
    let m = months.get(key);
    if (!m) months.set(key, m = {
      month: key, windowDays, visits: 0, revenue: 0, noAmount: 0, noPhone: 0, first: v.date, last: v.date,
      patients: new Set(), newPatients: new Set(), seen: [],
      dims: Object.fromEntries(Object.keys(DIMENSIONS).map(d => [d, new Map()])),
      matches: {}, matchInfo: {}, leadPatients: new Set(), leadRevenue: 0, leadVisits: 0,
      inquiryRevenue: 0, inquiryPatients: new Set(),
    });
    m.visits++; m.revenue += v.amount; m.patients.add(v.patient);
    if (v.date < m.first) m.first = v.date;
    if (v.date > m.last) m.last = v.date;
    if (!v.hasAmount) m.noAmount++;
    if (v.isNew) m.newPatients.add(v.patient);
    if (v.id) m.seen.push(fingerprint(v.id));

    const day = dayNumber(v.date);
    const usable = v.phone && patientsOf.get(v.phone).size < JUNK_PATIENTS;
    if (!v.phone) m.noPhone++;
    const lead = usable ? (leadIndex.get(v.phone) || []).find(l => l.day <= day && day - l.day <= windowDays) : null;
    if (lead) {
      const isNew = knownNew.has(lead.id) || (newOn.get(v.patient) || '') >= lead.iso;
      const info = m.matchInfo[lead.id] || (m.matchInfo[lead.id] = [lead.iso.slice(0, 7), 0, 0, 0]); // lead month, new, household, is new
      m.matches[lead.id] = (m.matches[lead.id] || 0) + v.amount;
      if (isNew) { info[1] += v.amount; info[3] = 1; }
      if (patientsOf.get(v.phone).size > 1) info[2] += v.amount;
      m.leadRevenue += v.amount; m.leadVisits++; m.leadPatients.add(v.patient);
    } else if (usable && (inquiryIndex.get(v.phone) || []).some(q => q.day <= day && day - q.day <= windowDays)) {
      m.inquiryRevenue += v.amount; m.inquiryPatients.add(v.patient);
    }

    Object.entries(DIMENSIONS).forEach(([dim, [nameOf]]) => {
      const name = nameOf(v);
      let g = m.dims[dim].get(name);
      if (!g) m.dims[dim].set(name, g = { name, revenue: 0, visits: 0, lead: 0, patients: new Set() });
      g.revenue += v.amount; g.visits++; g.patients.add(v.patient);
      if (lead) g.lead += v.amount;
    });
  });

  const docs = [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map(m => {
    Object.keys(m.matches).forEach(id => {
      m.matches[id] = round2(m.matches[id]);
      m.matchInfo[id][1] = round2(m.matchInfo[id][1]);
      m.matchInfo[id][2] = round2(m.matchInfo[id][2]);
    });
    const dims = {};
    Object.entries(m.dims).forEach(([dim, map]) => {
      const [, keep] = DIMENSIONS[dim];
      const all = [...map.values()].map(g => ({ name: g.name, revenue: round2(g.revenue), visits: g.visits, lead: round2(g.lead), patients: g.patients.size }))
        .sort((a, b) => b.revenue - a.revenue || b.visits - a.visits);
      const rest = all.slice(keep);
      dims[dim] = rest.length ? [...all.slice(0, keep), rest.reduce((s, g) => ({
        name: 'Other', revenue: round2(s.revenue + g.revenue), visits: s.visits + g.visits, lead: round2(s.lead + g.lead), patients: s.patients + g.patients,
      }), { revenue: 0, visits: 0, lead: 0, patients: 0 })] : all;
    });
    return {
      version: DOC_VERSION, month: m.month, windowDays, first: m.first, last: m.last,
      visits: m.visits, revenue: round2(m.revenue), patients: m.patients.size, newPatients: m.newPatients.size,
      noAmount: m.noAmount, noPhone: m.noPhone,
      leadRevenue: round2(m.leadRevenue), leadVisits: m.leadVisits, leadPatients: m.leadPatients.size,
      inquiryRevenue: round2(m.inquiryRevenue), inquiryPatients: m.inquiryPatients.size,
      dims, matches: m.matches, matchInfo: m.matchInfo, seen: m.seen.join(''),
    };
  });
  return { months: docs, alreadyCounted };
}

// ── What to write on the leads ────────────────────────────────────────────
export const isAttributed = lead => !!lead && Object.keys(lead.revenueByMonth || {}).length > 0;

// months = [{ month, matches }] being replaced (matches {} removes a month). Returns only the leads that change:
// [{ id, data: { revenueByMonth, revenueValue, revenueManual } }]. A hand-typed value is kept aside in
// revenueManual and comes back if the lead later has no attributed month left.
export function planLeadRevenue(leads, months) {
  const print = o => Object.keys(o).sort().map(k => `${k}:${o[k]}`).join('|');
  const writes = [];
  leads.forEach(l => {
    const old = l.revenueByMonth || {};
    const next = { ...old };
    months.forEach(m => {
      delete next[m.month];
      if (m.matches[l.id] !== undefined) next[m.month] = m.matches[l.id];
    });
    if (print(old) === print(next)) return;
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
// One source, however it was typed.
export function sourceName(source) {
  const s = clean(source);
  if (/^(ig|insta)/i.test(s)) return 'Instagram';
  if (/^(fb|facebook|meta)$/i.test(s)) return 'Facebook';
  if (/^internal ev/i.test(s)) return 'Internal Event';
  if (/^tik ?tok/i.test(s)) return 'TikTok';
  if (/^whats ?app/i.test(s)) return 'WhatsApp';
  return s || 'No source';
}

// docs = the month documents being looked at. Lead attributes (campaign, source, …) are read from the
// leads as they are now, so correcting a lead corrects the report.
export function buildRevenueReport(docs, leads, campaignTitle = () => '') {
  const list = docs.filter(isCurrent).sort((a, b) => a.month.localeCompare(b.month));
  const byId = new Map(leads.map(l => [l.id, l]));
  const personOf = id => phoneKey(byId.get(id)?.phone) || id;
  const totals = { visits: 0, revenue: 0, newPatients: 0, patients: 0, lead: 0, direct: 0, indirect: 0, newLead: 0, household: 0, inquiry: 0, noAmount: 0 };
  const cohort = new Map(); // lead month → { revenue month → amount }
  const perLead = new Map(); // id → { revenue, newRevenue, isNew }
  const dims = {};
  const months = list.map(d => {
    const m = { month: d.month, revenue: d.revenue, visits: d.visits, patients: d.patients, newPatients: d.newPatients, windowDays: d.windowDays,
      first: d.first, last: d.last, lead: d.leadRevenue, direct: 0, indirect: 0, newLead: 0, household: 0, inquiry: d.inquiryRevenue, leadPatients: d.leadPatients };
    Object.entries(d.matches || {}).forEach(([id, amount]) => {
      const [leadMonth, newAmount, household, isNew] = d.matchInfo?.[id] || ['', 0, 0, 0];
      if (leadMonth === d.month) m.direct += amount; else m.indirect += amount;
      m.newLead += newAmount; m.household += household;
      if (!cohort.has(leadMonth)) cohort.set(leadMonth, {});
      cohort.get(leadMonth)[d.month] = (cohort.get(leadMonth)[d.month] || 0) + amount;
      const p = perLead.get(id) || { revenue: 0, newRevenue: 0, isNew: false };
      p.revenue += amount; p.newRevenue += newAmount; p.isNew = p.isNew || !!isNew;
      perLead.set(id, p);
    });
    ['direct', 'indirect', 'newLead', 'household'].forEach(k => { m[k] = round2(m[k]); });
    ['visits', 'revenue', 'newPatients', 'patients', 'lead', 'direct', 'indirect', 'newLead', 'household', 'inquiry'].forEach(k => { totals[k] += m[k] || 0; });
    totals.noAmount += d.noAmount || 0;
    Object.entries(d.dims || {}).forEach(([dim, rows]) => {
      const map = dims[dim] || (dims[dim] = new Map());
      rows.forEach(r => {
        const g = map.get(r.name) || { name: r.name, revenue: 0, visits: 0, lead: 0, patients: 0 };
        g.revenue += r.revenue; g.visits += r.visits; g.lead += r.lead; g.patients += r.patients;
        map.set(r.name, g);
      });
    });
    return m;
  });
  Object.keys(totals).forEach(k => { totals[k] = round2(totals[k]); });
  totals.monthlyPatients = list.length ? Math.round(totals.patients / list.length) : 0;
  totals.leadPeople = new Set([...perLead.keys()].map(personOf)).size;
  totals.newPeople = new Set([...perLead].filter(([, p]) => p.isNew).map(([id]) => personOf(id))).size;

  // Lead tables: of the leads recorded up to the last visit date, how many came, and what they were billed.
  const from = list.length ? list[0].month : '', to = list.length ? list.map(d => d.last).sort().pop() : '';
  const inPeriod = leads.filter(l => (l.dateCreated || '') >= from && (l.dateCreated || '') <= to);
  const matchedPeople = new Set([...perLead.keys()].map(personOf));
  const groupBy = nameOf => {
    const map = new Map();
    const get = name => {
      let g = map.get(name);
      if (!g) map.set(name, g = { name, revenue: 0, newRevenue: 0, people: new Set(), visited: new Set() });
      return g;
    };
    inPeriod.forEach(l => {
      const key = phoneKey(l.phone);
      if (!key) return;
      const g = get(nameOf(l));
      g.people.add(key);
      if (matchedPeople.has(key)) g.visited.add(key);
    });
    perLead.forEach((p, id) => {
      const l = byId.get(id);
      const g = get(l ? nameOf(l) : 'Lead since deleted');
      g.revenue += p.revenue; g.newRevenue += p.newRevenue;
      const key = personOf(id);
      g.people.add(key); g.visited.add(key);
    });
    return [...map.values()].map(g => ({ name: g.name, revenue: round2(g.revenue), newRevenue: round2(g.newRevenue), leads: g.people.size, visited: g.visited.size }))
      .sort((a, b) => b.revenue - a.revenue || b.leads - a.leads);
  };

  const leadCounts = {};
  leads.forEach(l => { const k = (l.dateCreated || '').slice(0, 7); if (k) leadCounts[k] = (leadCounts[k] || 0) + 1; });

  return {
    months, totals,
    stale: docs.filter(d => !isCurrent(d)).map(d => d.month || d.id).sort(),
    cohort: [...cohort].sort((a, b) => a[0].localeCompare(b[0])).map(([leadMonth, byMonth]) => ({ leadMonth, leads: leadCounts[leadMonth] || 0, byMonth })),
    bySource: groupBy(l => sourceName(l.source)),
    byCampaign: groupBy(l => campaignTitle(l.campaignId) || l.campaign || 'No campaign'),
    byDepartment: groupBy(l => l.department || 'No department'),
    byEntity: groupBy(l => l.entity || 'No entity'),
    byOutcome: groupBy(l => l.outcome || 'Pending'),
    dims: Object.fromEntries(Object.entries(dims).map(([dim, map]) => {
      const rows = [...map.values()].map(g => ({ ...g, revenue: round2(g.revenue), lead: round2(g.lead) }));
      rows.sort(dim === 'age' ? (a, b) => AGE_BANDS.indexOf(a.name) - AGE_BANDS.indexOf(b.name) : (a, b) => (a.name === 'Other') - (b.name === 'Other') || b.revenue - a.revenue);
      return [dim, rows];
    })),
  };
}
