// ── Undo an import: which leads arrived together ───────────────────────────
// Pure logic (no Firebase, no DOM). A batch is one of:
//  • a file or sheet import (leads carry the same importId),
//  • one run of the automatic sheet sync (same autoImportedAt),
//  • for leads saved before importId existed: leads added within two minutes of each other.
// Leads a person added one at a time, landing-page submissions and converted inquiries are not imports.

const GAP_MS = 2 * 60 * 1000;
const savedAt = l => l.createdAt?.toMillis?.() || 0;

// An agent or admin has recorded a call result on it since it arrived.
export const isWorkedOn = l => !!l.updatedAt && ((l.contactStatus || 'Untouched') !== 'Untouched' || (l.outcome || 'Pending') !== 'Pending');

export function findImportBatches(leads) {
  const list = leads.filter(l => savedAt(l) && !l.inquiryId && !(l.source === 'Landing Page' && !l.importId && !l.autoImported))
    .sort((a, b) => savedAt(b) - savedAt(a));
  const groups = new Map();
  let lastLoose = 0, loose = 0;
  list.forEach(l => {
    let key;
    if (l.importId) key = 'i:' + l.importId;
    else if (l.autoImportedAt) key = 'a:' + l.autoImportedAt;
    else {
      if (!lastLoose || lastLoose - savedAt(l) > GAP_MS) loose++;
      lastLoose = savedAt(l);
      key = 't:' + loose;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  });
  return [...groups].filter(([key, items]) => !key.startsWith('t:') || items.length > 1) // a lone lead was added by hand
    .map(([key, items]) => {
      const dates = items.map(l => l.dateCreated).filter(Boolean).sort();
      const count = field => {
        const m = new Map();
        items.forEach(l => { if (l[field]) m.set(l[field], (m.get(l[field]) || 0) + 1); });
        return [...m].sort((a, b) => b[1] - a[1]).map(x => x[0]);
      };
      return {
        key, leads: items,
        auto: key.startsWith('a:'),
        kind: key.startsWith('a:') ? 'Automatic sheet sync' : items[0].importedFrom || 'Import',
        by: items[0].importedBy || '',
        at: Math.max(...items.map(savedAt)),
        from: dates[0] || '', to: dates[dates.length - 1] || '',
        campaigns: count('campaign'), sources: count('source'),
        worked: items.filter(isWorkedOn).length,
      };
    })
    .sort((a, b) => b.at - a.at);
}
