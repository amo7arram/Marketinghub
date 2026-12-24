// ── Moderation inquiries: parsing, duplicate check and comment topics ──────
// Pure logic (no Firebase, no DOM) so it can be tested on its own.
// Inquiries are recorded like leads but are never assigned to an agent.
//
// Duplicate rule: one phone on one day = one inquiry. The document id is
// `{phone}_{YYYY-MM-DD}`, and every sheet row that lands in it is kept as an
// "entry" (time + type + comment). A row whose entry is already there adds
// nothing, so importing the same sheet again changes nothing.

import { normalizePhone, toWesternDigits } from './firebase-data.js';
import { findColByKeywords, sniffColumnByContent, parseExcelDate, detectDateOrder, mapEntity, matchDepartment, normText } from './lead-sync.js';

const clean = v => String(v ?? '').trim();
const phoneDigits = v => toWesternDigits(v).replace(/\D/g, '');
const usablePhone = v => { const n = phoneDigits(v).length; return n >= 8 && n <= 15; };

// The cell as typed → { phone, extra }. Some people enter two numbers in one cell
// ("05… whatsapp 05… calls"): the first one is used and the whole cell is kept in `extra`,
// which also holds anything that is not a usable number at all.
function readPhone(cell) {
  if (usablePhone(cell)) return { phone: normalizePhone(cell), extra: '' };
  const first = (toWesternDigits(cell).match(/\+?\d{8,15}/g) || [])[0];
  return { phone: first ? normalizePhone(first) : '', extra: cell };
}

// ── Columns ───────────────────────────────────────────────────────────────
// Matched on the header wording (Google Form questions), claimed in this order
// so one column is never used twice.
export function detectInquiryColumns(headers, rows) {
  const used = new Set();
  const claim = col => { if (col) used.add(col); return col || null; };
  const find = keywords => claim(findColByKeywords(headers, keywords, used));
  const contactTypeCol = find(['نوع الاتصال', 'نوع التواصل', 'contact type', 'inquiry type', 'enquiry type']);
  const clientTypeCol  = find(['نوع العميل', 'client type', 'customer type', 'patient type']);
  const sourceCol      = find(['كيف عرفت', 'كيف سمعت', 'how did you', 'source', 'platform', 'المصدر', 'القناة']);
  const nameCol        = find(['اسم العميل', 'name', 'اسم']);
  const phoneCol       = claim(findColByKeywords(headers, ['جوال', 'هاتف', 'موبايل', 'phone', 'mobile', 'number'], used)
                           || sniffColumnByContent(headers, rows, used, v => usablePhone(v) && !/[\/:]/.test(v)));
  const dateCol        = find(['timestamp', 'date', 'تاريخ', 'طابع']);
  const commentCol     = find(['comment', 'تعليق', 'ملاحظ', 'message', 'رسالة', 'رسالتك', 'notes', 'note']);
  // Not on the form today — picked up automatically if the questions are added.
  const departmentCol  = find(['department', 'speciality', 'specialty', 'القسم', 'التخصص', 'العيادة']);
  const entityCol      = find(['entity', 'branch', 'الفرع', 'فرع']);
  const campaignCol    = find(['campaign', 'الحملة', 'حملة']);
  return { dateCol, nameCol, phoneCol, contactTypeCol, clientTypeCol, sourceCol, commentCol, departmentCol, entityCol, campaignCol };
}

// ── Values ────────────────────────────────────────────────────────────────
export function contactTypeOf(raw) {
  const t = normText(raw);
  if (/حجز|book|appointment|موعد/.test(t)) return 'Booking';
  if (/استفسار|inquir|enquir|question/.test(t)) return 'Inquiry';
  return clean(raw);
}
export function clientTypeOf(raw) {
  const t = normText(raw);
  if (/جديد|new/.test(t)) return 'New';
  if (/اخري|اخرى|other/.test(t)) return 'Other';
  return clean(raw);
}
const SOURCES = [
  ['Instagram', /انستقرام|انستغرام|انستجرام|instagram|^ig$/],
  ['Facebook',  /فيسبوك|فيس بوك|facebook|^fb$/],
  ['WhatsApp',  /واتساب|واتس|whats ?app/],
  ['TikTok',    /تيك ?توك|tik ?tok/],
  ['Snapchat',  /سناب|snap/],
  ['Google',    /قوقل|جوجل|google/],
];
export function sourceOf(raw) {
  const t = normText(raw);
  const hit = SOURCES.find(([, re]) => re.test(t));
  return hit ? hit[0] : clean(raw);
}

// "HH:MM:SS" from a text timestamp or an Excel serial number; '' when there is no time.
export function timeOf(raw) {
  const pad = n => String(n).padStart(2, '0');
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const secs = Math.round((raw - Math.floor(raw)) * 86400) % 86400;
    return secs ? `${pad(Math.floor(secs / 3600))}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}` : '';
  }
  const m = toWesternDigits(raw).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm|ص|م)?/i);
  if (!m) return '';
  let h = +m[1];
  const half = (m[4] || '').toLowerCase();
  if ((half === 'pm' || half === 'م') && h < 12) h += 12;
  if ((half === 'am' || half === 'ص') && h === 12) h = 0;
  return `${pad(h)}:${m[2]}:${m[3] || '00'}`;
}

// ── Rows → parsed entries ────────────────────────────────────────────────
// rows: [{header: value}]. rawRows (Excel only): the same rows with real cell values,
// used for the date so a year-less or US display format can't change it.
export function parseInquiryRows(rows, rawRows) {
  if (!rows.length) return { parsed: [], columns: null, error: 'No rows found' };
  const headers = Object.keys(rows[0]);
  const c = detectInquiryColumns(headers, rows);
  if (!c.phoneCol || !c.dateCol) return { parsed: [], columns: c, error: 'Could not find the phone and date columns in this sheet' };
  const raw = rawRows || rows;
  const order = detectDateOrder(raw.map(r => r[c.dateCol]));
  const get = (r, col) => col ? clean(r[col]) : '';
  const parsed = rows.map((r, i) => {
    const rawDate = raw[i][c.dateCol];
    const phoneRaw = clean(raw[i][c.phoneCol]) || get(r, c.phoneCol);
    const { phone, extra } = readPhone(phoneRaw);
    const dept = get(r, c.departmentCol);
    return {
      name: get(r, c.nameCol),
      phone,
      phoneRaw: extra,
      date: parseExcelDate(rawDate, order),
      time: timeOf(rawDate),
      contactType: contactTypeOf(get(r, c.contactTypeCol)),
      clientType: clientTypeOf(get(r, c.clientTypeCol)),
      source: sourceOf(get(r, c.sourceCol)),
      comment: get(r, c.commentCol),
      department: matchDepartment(dept) || dept,
      entity: mapEntity(get(r, c.entityCol)),
      campaign: get(r, c.campaignCol),
    };
  }).filter(p => p.name || p.phone || p.phoneRaw || p.comment);
  return { parsed, columns: c, error: '' };
}

// ── Duplicate check and merge ────────────────────────────────────────────
function shortHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
export function inquiryId(p) {
  const day = p.date || 'nodate';
  return p.phone ? `${p.phone}_${day}` : `nophone_${day}_${shortHash([p.name, p.time, p.comment, p.phoneRaw].join('|'))}`;
}
const entryKey = e => `${e.time || ''}|${normText(e.comment)}|${e.contactType || ''}`;

function summarise(entries) {
  const comments = [], seen = new Set();
  entries.forEach(e => { const k = normText(e.comment); if (k && !seen.has(k)) { seen.add(k); comments.push(e.comment); } });
  const types = entries.map(e => e.contactType).filter(Boolean);
  return {
    comment: comments.join(' • ').slice(0, 4000),
    contactType: types.includes('Booking') ? 'Booking' : (types[0] || ''), // a booking request is the one to act on
  };
}

// parsed rows + the inquiries already stored → what to write.
//   writes: [{ id, data, isNew }] — new documents, and existing ones that gained an entry
export function planInquiryImport(parsed, existing) {
  const have = new Map((existing || []).map(d => [d.id, d]));
  const groups = new Map();
  parsed.forEach(p => {
    const id = inquiryId(p);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(p);
  });
  const writes = [];
  const stats = { rows: parsed.length, inquiries: groups.size, added: 0, updated: 0, unchanged: 0, mergedRows: 0, noPhone: 0, noDate: 0 };
  groups.forEach((list, id) => {
    list.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const old = have.get(id);
    const entries = [...((old && old.entries) || [])];
    const keys = new Set(entries.map(entryKey));
    let gained = 0;
    list.forEach(p => {
      const e = { time: p.time, comment: p.comment, contactType: p.contactType };
      if (!keys.has(entryKey(e))) { keys.add(entryKey(e)); entries.push(e); gained++; }
    });
    stats.mergedRows += list.length - 1;
    const first = list[0];
    if (!first.phone) stats.noPhone++;
    if (!first.date) stats.noDate++;
    if (old && !gained) { stats.unchanged++; return; }
    entries.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const pick = f => (old && old[f]) || (list.find(p => p[f]) || {})[f] || '';
    const data = {
      name: pick('name'), phone: first.phone, phoneRaw: pick('phoneRaw'),
      date: first.date, time: entries[0].time || '',
      clientType: pick('clientType'), source: pick('source'),
      department: pick('department'), entity: pick('entity'), campaign: pick('campaign'),
      ...summarise(entries), entries,
    };
    writes.push({ id, data, isNew: !old });
    if (old) stats.updated++; else stats.added++;
  });
  return { writes, stats };
}

// ── Comment topics (keywords; computed on screen, never stored) ──────────
const TOPIC_KEYWORDS = [
  ['Price',        ['سعر*', 'اسعار*', 'تكلفه', 'التكلفه', 'بكم', 'price*', 'cost*', 'how much']],
  ['Appointment',  ['موعد*', 'مواعيد*', 'حجز', 'احجز', 'appointment*', 'book*']],
  ['Insurance',    ['تامين*', 'بوبا', 'التعاونيه', 'ميدغلف', 'insurance', 'bupa', 'tawuniya']],
  ['Offers',       ['عرض', 'عروض', 'خصم', 'باقه', 'باقات', 'offer*', 'discount*', 'package*']],
  ['Doctor',       ['دكتور*', 'طبيب*', 'طبيبه', 'استشاري*', 'doctor*', 'dr']],
  ['Location / hours', ['وين', 'فين', 'موقع*', 'عنوان*', 'دوام', 'اوقات', 'location', 'address', 'hours']],
  ['Results / reports', ['نتيجه', 'نتايج', 'تحاليل', 'تحليل', 'تقرير', 'تقارير', 'result*', 'report*']],
  ['Complaint',    ['شكوي', 'مشكله', 'سيء', 'تاخير', 'ما احد يرد', 'complaint*', 'bad service']],
  ['Jobs / training', ['وظيفه', 'وظايف', 'توظيف', 'تدريب', 'job*', 'vacanc*', 'training']],
];
const TOPIC_RULES = TOPIC_KEYWORDS.map(([topic, words]) => ({
  topic,
  res: words.map(w => {
    const open = w.endsWith('*');
    const stem = normText(open ? w.slice(0, -1) : w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^| )(?:و|ف)?(?:ب|ل|ك)?(?:ال|ل)?${stem}${open ? '' : '(?= |$)'}`);
  }),
}));
export const TOPICS = TOPIC_KEYWORDS.map(([t]) => t);
export function inquiryTopics(comment) {
  const t = normText(comment);
  if (!t) return [];
  return TOPIC_RULES.filter(r => r.res.some(re => re.test(t))).map(r => r.topic);
}
