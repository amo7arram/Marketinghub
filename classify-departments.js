// ── Classify the leads still under General / Brand ─────────────────────────
// Pure logic (no Firebase writes, no DOM). The evidence, strongest first: the offer (the lead's ad name,
// or the offer the source sheet lists for that phone number), then the comment, notes and campaign.
// Leads are returned in groups so an admin can approve or change each group's department.

import { guessDepartment } from './lead-sync.js';
import { phoneKey } from './revenue-attribution.js';

export const isUnsorted = lead => !lead.department || lead.department === 'General / Brand';

const clean = v => String(v ?? '').trim();
const guess = parts => {
  const dept = guessDepartment(parts)?.dept;
  return dept && dept !== 'General / Brand' ? dept : '';
};

// matrix = rows of a sheet (arrays of cells), first row = headings → phone → offer name (last row wins)
export function offersByPhone(matrix) {
  const head = (matrix[0] || []).map(h => clean(h).toLowerCase());
  const phone = head.findIndex(h => /phone|mobile|جوال|هاتف/.test(h));
  const offers = head.map((h, i) => [h, i]).filter(([h]) => /offer|ad ?name|العرض/.test(h))
    .sort((a, b) => a[0].includes('unified') - b[0].includes('unified'));
  const map = new Map();
  if (phone < 0 || !offers.length) return map;
  matrix.slice(1).forEach(row => {
    const key = phoneKey(row[phone]);
    const offer = offers.map(([, i]) => clean(row[i])).find(Boolean);
    if (key && offer) map.set(key, offer);
  });
  return map;
}

// → [{ offer, dept ('' = no suggestion), ids }], biggest first. offer '' = no offer name known.
export function suggestDepartments(leads, offers = new Map()) {
  const groups = new Map();
  leads.filter(isUnsorted).forEach(l => {
    const offer = clean(l.adName) || offers.get(phoneKey(l.phone)) || '';
    const dept = (offer && guess([{ text: offer, weight: 3 }]))
      || guess([{ text: l.comment, weight: 2 }, { text: l.notes, weight: 2 }, { text: l.campaign, weight: 2 }]);
    const key = `${offer}\u0001${dept}`;
    if (!groups.has(key)) groups.set(key, { offer, dept, ids: [] });
    groups.get(key).ids.push(l.id);
  });
  return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length);
}
