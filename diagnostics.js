// ── System health check — the analysis half ─────────────────────────────────
// PURE: no Firebase, no DOM. admin.html collects what is currently loaded (activities, leads, team,
// roles, requests…), asks firebase-data.js for the live connection tests, and passes everything here;
// this returns a flat list of findings:
//   { area, level: 'fail' | 'warn' | 'info' | 'ok', title, detail }
//   fail = something is broken right now · warn = likely to confuse people or hide data
//   info = context · ok = checked and fine
// Nothing in here changes data. See docs/FEATURES.md → Settings → System health check.

const f = (area, level, title, detail = '') => ({ area, level, title, detail });
const ms = t => (t == null ? null : typeof t === 'number' ? t : typeof t.toMillis === 'function' ? t.toMillis() : (t instanceof Date ? t.getTime() : null));
const isIsoDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').slice(0, 10)) && String(s).length >= 10;
const monthLabel = iso => { const [y, m] = String(iso).split('-').map(Number); return new Date(y, (m || 1) - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' }); };
const sample = (arr, n, fmt) => arr.slice(0, n).map(fmt).join('; ') + (arr.length > n ? ` … and ${arr.length - n} more` : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
const norm = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

export const AREAS = ['Connection & saving', 'Page code', 'Activities', 'Leads & assignment', 'Lead automation', 'Team & access', 'Entities', 'Requests', 'Social data'];

export function analyze(c) {
  const out = [];
  const now = c.now || Date.now();
  const initiatives = c.initiatives || [], leads = c.leads || [], team = c.teamMembers || [], roles = c.roles || [], entities = c.entities || [], requests = c.requests || [], presence = c.presence || [];
  const titleOf = i => (i.title ? `"${String(i.title).slice(0, 50)}"` : '(no title)') + ` [${i.type || 'no type'}${i.startDate ? ', ' + i.startDate : ''}]`;

  // ═══ Connection & saving ═══
  {
    const A = 'Connection & saving';
    if(c.online === false) out.push(f(A, 'fail', 'This browser reports it is offline', 'Nothing can be saved until the connection is back.'));
    const bad = Object.entries(c.access || {}).filter(([, v]) => v !== 'ok');
    const total = Object.keys(c.access || {}).length;
    if(bad.length) {
      const quota = bad.some(([, v]) => /resource-exhausted/i.test(v));
      out.push(f(A, 'fail', `${plural(bad.length, 'collection')} could not be read`,
        bad.map(([k, v]) => `${k}: ${v}`).join(' · ') +
        (quota ? ' — "resource-exhausted" means the Firebase project hit its quota (free plan: 50,000 reads / 20,000 writes a day). While that lasts, things people save appear for a moment and then vanish, and Save buttons seem to do nothing. Check Firebase Console → Usage, and consider the Blaze (pay-as-you-go) plan.' : '') +
        (bad.some(([, v]) => /permission-denied/i.test(v)) ? ' — "permission-denied" means the Firestore rules in the Console do not allow this login to read that collection (compare the Console rules with firestore.rules in the repo).' : '')));
    } else if(total) out.push(f(A, 'ok', `All ${total} collections the admin page relies on can be read`));
    if(c.pendingWrites === false) out.push(f(A, 'fail', 'Some saves from this browser never reached the server', 'Firestore shows a save immediately and sends it in the background; these have been waiting for over 8 seconds. This is exactly how "I added it and it disappeared" happens (rules refusing the write, the quota, or a dropped connection). Reload the page — anything still waiting is lost.'));
    else if(c.pendingWrites === true) out.push(f(A, 'ok', 'No saves are waiting to reach the server'));
    const w = c.writeTest;
    if(w) {
      if(w.skipped) out.push(f(A, 'info', 'Write test skipped', w.skipped));
      else if(w.ok) out.push(f(A, 'ok', `A real save made the round trip to the server and back (${w.ms} ms)`, 'Wrote a marker to config/lead_sync_state, read it back from the server, then cleared it.'));
      else if(w.timedOut) out.push(f(A, 'fail', 'Saves get no answer from the server — the Save button looks dead', w.detail));
      else out.push(f(A, 'fail', 'A real save did NOT make it to the server', (w.error ? `Error: ${w.error}. ` : '') + (w.detail || '') + ' If this says permission-denied, the Console rules differ from the repo; if resource-exhausted, the quota is used up.'));
    }
    // A document that keeps changing is being rewritten in a loop — what burned the whole daily write quota in Dec 2026.
    const churn = c.churn || {};
    const hot = Object.entries(churn).filter(([k, n]) => n > (k === 'lead_sync_state' ? 12 : 4));
    if(hot.length) out.push(f(A, 'fail', 'A settings document is being rewritten over and over', hot.map(([k, n]) => `config/${k} changed ${n} times in the last 10 minutes`).join(' · ') + ' — normal is a handful (lead_sync_state: about one change per sync check). A loop like this uses up the Firebase write quota within hours. Close other admin tabs and send this report.'));
    else if(Object.keys(churn).length) out.push(f(A, 'ok', 'Settings documents are not being rewritten in a loop', Object.entries(churn).map(([k, n]) => `config/${k}: ${n} change${n === 1 ? '' : 's'} in the last 10 minutes`).join(' · ')));
    // Firestore's own console messages, captured by the page. A used-up quota shows up ONLY here.
    const quota = (c.errors || []).filter(e => /resource-exhausted|quota exceeded/i.test(e.msg || ''));
    if(quota.length) out.push(f(A, 'fail', 'FIREBASE QUOTA EXCEEDED — Firestore is refusing work', 'The Firebase project has used its daily quota (free Spark plan: 50,000 reads and 20,000 writes per day, reset at midnight Pacific time = 11:00 in Riyadh in winter). While it lasts: saves never complete (the Save button seems to do nothing), items people add show on their screen and then vanish when the page reloads, lead assignments do not stick. Anything queued in a browser that is NOT reloaded is retried and will usually go through after the reset — which can create duplicates if someone clicked Save several times. Fix: Firebase Console → Usage to see which counter is full, and upgrade the project to the Blaze (pay-as-you-go) plan with a budget alert; at this app\'s size the cost is small.'));
    if(c.readMs != null) out.push(c.readMs > 4000 ? f(A, 'warn', `Reads are slow (${c.readMs} ms for one tiny document)`, 'Slow connections make Save feel unresponsive; people click again and create duplicates.') : f(A, 'ok', `Reading is quick (${c.readMs} ms)`));
    if(c.skewMs != null) {
      const m = Math.round(Math.abs(c.skewMs) / 60000);
      out.push(m >= 2 ? f(A, 'warn', `This computer's clock is about ${m} minutes ${c.skewMs > 0 ? 'ahead of' : 'behind'} the server's`, 'The lead sync lease and agent "online" detection use browser clocks; a wrong clock makes them misjudge who is online and when a sync is due.') : f(A, 'ok', 'This computer\'s clock agrees with the server'));
    }
  }

  // ═══ Page code ═══
  {
    const A = 'Page code';
    const h = c.handlers;
    if(h) out.push(h.missing.length
      ? f(A, 'fail', `${plural(h.missing.length, 'button/field')} call a function that does not exist`, `${h.missing.slice(0, 12).join(', ')}${h.missing.length > 12 ? ' …' : ''} — usually a sign that part of the page's script stopped loading (an error at start-up), so those controls do nothing.`)
      : f(A, 'ok', `All ${h.scanned} functions that buttons and fields call are present`));
    const errs = c.errors || [];
    if(errs.length) {
      const uniq = [...new Map(errs.map(e => [e.msg, e])).values()];
      out.push(f(A, 'warn', `${plural(errs.length, 'script error')} since this page loaded`, sample(uniq, 6, e => `${e.msg}${e.src ? ' (' + e.src + ')' : ''}`)));
    } else out.push(f(A, 'ok', 'No script errors since this page loaded'));
  }

  // ═══ Activities ═══
  {
    const A = 'Activities';
    const byType = {}; initiatives.forEach(i => { byType[i.type || '(none)'] = (byType[i.type || '(none)'] || 0) + 1; });
    out.push(f(A, 'info', `${initiatives.length} activities in total`, Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')));
    const ids = new Set(initiatives.map(i => i.id));

    const children = initiatives.filter(i => i.parentCampaignId);
    const orphans = children.filter(i => !ids.has(i.parentCampaignId));
    if(orphans.length) out.push(f(A, 'fail', `${plural(orphans.length, 'activity', 'activities')} belong to a campaign that no longer exists — invisible everywhere`, `The Activities list hides anything that belongs to a campaign, and the campaign's own panel is the only other place they show — which is gone. Open each and clear "Part of Campaign" (or search for it): ${sample(orphans, 8, titleOf)}`));
    if(children.length - orphans.length > 0) out.push(f(A, 'info', `${children.length - orphans.length} activities belong to a campaign`, 'These are deliberately NOT in the main Activities list — they appear only inside their campaign (open the campaign → View). If someone sets "Part of Campaign?" when adding an activity, it seems to vanish from the list.'));

    const noTitle = initiatives.filter(i => !String(i.title || '').trim());
    if(noTitle.length) out.push(f(A, 'warn', `${plural(noTitle.length, 'activity', 'activities')} without a title`, sample(noTitle, 5, i => `${i.type || 'no type'} ${i.startDate || ''}`)));
    const types = c.TYPES || [], statuses = c.STATUSES || [];
    const badType = initiatives.filter(i => types.length && !types.includes(i.type));
    if(badType.length) out.push(f(A, 'warn', `${plural(badType.length, 'activity', 'activities')} with a type the system does not know`, sample(badType, 5, i => `${titleOf(i)} type "${i.type}"`)));
    const badStatus = initiatives.filter(i => statuses.length && !statuses.includes(i.status));
    if(badStatus.length) out.push(f(A, 'warn', `${plural(badStatus.length, 'activity', 'activities')} with an unknown status`, sample(badStatus, 5, i => `${titleOf(i)} status "${i.status || ''}"`)));
    const noDate = initiatives.filter(i => !i.parentCampaignId && !isIsoDate(i.startDate));
    if(noDate.length) out.push(f(A, 'warn', `${plural(noDate.length, 'activity', 'activities')} with no valid start date`, `The Activities page shows one month at a time, so these show only under "Show All Time": ${sample(noDate, 6, titleOf)}`));
    const endBefore = initiatives.filter(i => isIsoDate(i.startDate) && isIsoDate(i.endDate) && String(i.endDate) < String(i.startDate));
    if(endBefore.length) out.push(f(A, 'warn', `${plural(endBefore.length, 'activity', 'activities')} end before they start`, sample(endBefore, 5, titleOf)));
    const farYear = initiatives.filter(i => isIsoDate(i.startDate) && Math.abs(Number(String(i.startDate).slice(0, 4)) - new Date(now).getFullYear()) > 1);
    if(farYear.length) out.push(f(A, 'warn', `${plural(farYear.length, 'activity', 'activities')} dated more than a year away`, `Often a typo in the year — they will not be in the month people are looking at: ${sample(farYear, 6, titleOf)}`));
    const noLink = initiatives.filter(i => i.type === 'SM Content' && i.status === 'Published' && !String(i.postLink || '').trim());
    if(noLink.length) out.push(f(A, 'warn', `${plural(noLink.length, 'Published social post')} without a post link`, sample(noLink, 5, titleOf)));

    const dupGroups = new Map();
    initiatives.forEach(i => { const k = [i.type, norm(i.title), i.startDate || ''].join('|'); if(!norm(i.title)) return; if(!dupGroups.has(k)) dupGroups.set(k, []); dupGroups.get(k).push(i); });
    const dups = [...dupGroups.values()].filter(g => g.length > 1);
    if(dups.length) out.push(f(A, 'warn', `${plural(dups.length, 'activity')} exist${dups.length === 1 ? 's' : ''} more than once (same type, title and date)`, `${sample(dups, 6, g => `${titleOf(g[0])} ×${g.length}`)}. A Save button that seems to do nothing gets clicked again — each click creates another copy.`));

    const entNames = new Set(entities.map(e => e.name));
    if(entities.length) {
      const bad = {}; initiatives.forEach(i => (i.entity || []).forEach(n => { if(!entNames.has(n)) bad[n] = (bad[n] || 0) + 1; }));
      const k = Object.keys(bad);
      if(k.length) out.push(f(A, 'warn', `Activities use ${plural(k.length, 'entity name')} that are not in the entity list`, k.slice(0, 8).map(n => `"${n}" ×${bad[n]}`).join(' · ') + ' — they will not show under any entity filter.'));
    }
    const depts = c.DEPARTMENTS || [];
    if(depts.length) {
      const bad = {}; initiatives.forEach(i => { if(i.department && !depts.includes(i.department)) bad[i.department] = (bad[i.department] || 0) + 1; });
      const k = Object.keys(bad);
      if(k.length) out.push(f(A, 'info', `${plural(k.length, 'department name')} on activities are not in the standard list`, k.slice(0, 8).map(n => `"${n}" ×${bad[n]}`).join(' · ') + ' (custom "Other" departments are allowed, but they are spelled separately in reports).'));
    }
    const members = new Set(team.map(m => m.name)), uids = new Set(team.map(m => m.authUid).filter(Boolean));
    if(team.length) {
      const bad = initiatives.filter(i => i.assignedTo && !members.has(i.assignedTo));
      if(bad.length) out.push(f(A, 'warn', `${plural(bad.length, 'activity', 'activities')} assigned to someone who is not in the team list`, [...new Set(bad.map(i => i.assignedTo))].slice(0, 8).join(', ') + ' — they will not appear under "Mine only" for anyone.'));
      const badUid = initiatives.filter(i => i.assignedToUid && !uids.has(i.assignedToUid));
      if(badUid.length) out.push(f(A, 'warn', `${plural(badUid.length, 'activity', 'activities')} assigned to a login that no longer exists`, 'The login behind them was deleted or re-created; "Mine only" will not match them.'));
    }

    // Where did the recently created ones go?
    const recent = initiatives.map(i => ({ i, t: ms(i.createdAt) })).filter(x => x.t && now - x.t <= 14 * 86400000).sort((a, b) => b.t - a.t);
    if(recent.length) {
      const by = {}; recent.forEach(x => { const n = x.i.createdByName || '(unknown)'; by[n] = (by[n] || 0) + 1; });
      out.push(f(A, 'info', `${recent.length} activities were created in the last 14 days`, Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')));
      const where = x => {
        const i = x.i, why = [];
        if(i.parentCampaignId) why.push(ids.has(i.parentCampaignId) ? `inside campaign "${(initiatives.find(k => k.id === i.parentCampaignId) || {}).title || ''}" only` : 'its campaign was deleted — hidden');
        else if(!isIsoDate(i.startDate)) why.push('no start date — only under Show All Time');
        else why.push(`under ${monthLabel(String(i.startDate).slice(0, 7))}`);
        if(i.assignedTo) why.push(`assigned to ${i.assignedTo}`);
        return `${new Date(x.t).toISOString().slice(0, 10)} ${titleOf(i)} by ${i.createdByName || '?'} → ${why.join(', ')}`;
      };
      out.push(f(A, 'info', 'Where the newest activities are to be found', recent.slice(0, 15).map(where).join('\n')));
    }
  }

  // ═══ Leads & assignment ═══
  {
    const A = 'Leads & assignment';
    out.push(f(A, 'info', `${leads.length} leads in total`));
    const noDate = leads.filter(l => !isIsoDate(l.dateCreated));
    if(noDate.length) out.push(f(A, 'warn', `${plural(noDate.length, 'lead')} with no valid Date Created`, 'They are not in any month — they appear only under "Show All Time" and are missing from the month download.'));
    const y2001 = leads.filter(l => String(l.dateCreated || '').startsWith('2001-'));
    if(y2001.length) out.push(f(A, 'warn', `${plural(y2001.length, 'lead')} dated 2001`, 'The old Excel date bug — use "Fix Corrupted Dates" in the Leads CRM toolbar.'));
    const noContact = leads.filter(l => !String(l.name || '').trim() || String(l.phone || '').replace(/\D/g, '').length < 7);
    if(noContact.length) out.push(f(A, 'warn', `${plural(noContact.length, 'lead')} without a usable name or phone`, sample(noContact, 5, l => `${l.name || '(no name)'} ${l.phone || '(no phone)'}`)));
    const dupRow = new Map(); leads.forEach(l => { if(l.sourceRowId) { const k = String(l.sourceRowId); if(!dupRow.has(k)) dupRow.set(k, []); dupRow.get(k).push(l); } });
    const dupRows = [...dupRow.values()].filter(g => g.length > 1);
    if(dupRows.length) out.push(f(A, 'warn', `${plural(dupRows.length, 'sheet row')} imported more than once`, sample(dupRows, 5, g => `${g[0].name || '?'} ×${g.length}`) + ' — the same Meta lead id on several leads.'));
    const entNames = new Set(entities.map(e => e.name));
    if(entities.length) {
      const bad = {}; leads.forEach(l => { if(l.entity && !entNames.has(l.entity)) bad[l.entity] = (bad[l.entity] || 0) + 1; });
      const k = Object.keys(bad);
      if(k.length) out.push(f(A, 'warn', `${plural(k.length, 'lead entity value')} do not match a system entity`, k.slice(0, 8).map(n => `"${n}" ×${bad[n]}`).join(' · ') + ' — use "Fix Entities" in the Leads CRM toolbar.'));
    }
    const pend = leads.filter(l => l.deptPending === true);
    if(pend.length) out.push(f(A, 'info', `${plural(pend.length, 'lead')} still marked ⏳ (department waiting for the AI)`, 'AI classification is paused, so these will not clear by themselves — set the department by hand.'));

    // assignment
    const roleBy = new Map(roles.map(r => [r.uid, r.role]));
    const agentRoles = roles.filter(r => r.role === 'agent');
    const teamByUid = new Map(team.filter(m => m.authUid).map(m => [m.authUid, m]));
    const assigned = leads.filter(l => l.assignedAgentUid);
    const unassigned = leads.length - assigned.length;
    out.push(f(A, 'info', `${assigned.length} leads are assigned, ${unassigned} are not`));
    if(roles.length) {
      const orphan = {}; assigned.forEach(l => { if(!roleBy.has(l.assignedAgentUid)) { const k = `${l.assignedAgentName || '?'} (${String(l.assignedAgentUid).slice(0, 6)}…)`; orphan[k] = (orphan[k] || 0) + 1; } });
      const k = Object.keys(orphan);
      if(k.length) out.push(f(A, 'fail', `${plural(k.reduce((n, x) => n + orphan[x], 0), 'lead')} assigned to a login that has no access any more`, k.map(n => `${n} ×${orphan[n]}`).join(' · ') + ' — the agent signs in with a different account than the one the lead was assigned to, so it never shows in their "My leads". Re-assign them to the agent\'s current login.'));
    }
    if(team.length) {
      const nameBad = assigned.filter(l => teamByUid.has(l.assignedAgentUid) && teamByUid.get(l.assignedAgentUid).name !== l.assignedAgentName);
      if(nameBad.length) out.push(f(A, 'warn', `${plural(nameBad.length, 'lead')} show an agent name that no longer matches the team list`, [...new Set(nameBad.map(l => `${l.assignedAgentName} → ${teamByUid.get(l.assignedAgentUid).name}`))].slice(0, 6).join(' · ')));
    }
    // per agent
    const cfg = c.leadAutomation || {}, excluded = new Set(cfg.excludedAgentUids || []);
    const fresh = p => now - (p.lastSeen || 0) <= (c.PRESENCE_FRESH_MS || 180000);
    const pres = new Map(presence.map(p => [p.uid, p]));
    if(!agentRoles.length && roles.length) out.push(f(A, 'warn', 'No login has the "agent" role', 'Leads can only be handed to agents.'));
    agentRoles.forEach(r => {
      const m = teamByUid.get(r.uid), p = pres.get(r.uid), mine = leads.filter(l => l.assignedAgentUid === r.uid), untouched = mine.filter(l => (l.contactStatus || 'Untouched') === 'Untouched').length;
      const probs = [];
      if(!m) probs.push('no team-member record is linked to this login, so the admin "Assign" list does not offer them');
      else {
        if(m.active === false) probs.push('marked inactive in the team list (not offered for assignment)');
        if(m.role !== 'agent') probs.push(`team record says role "${m.role || 'none'}", not agent (left out of the auto-assign directory)`);
        if(!m.hasLoginAccount) probs.push('team record is not flagged as having a login account');
      }
      if(excluded.has(r.uid)) probs.push('excluded from automatic assignment in Lead Automation');
      const line = `${m ? m.name : '(unlinked login ' + r.uid.slice(0, 6) + '…)'}: ${mine.length} leads (${untouched} untouched) · ${p ? (fresh(p) ? 'ONLINE now' : 'last seen ' + Math.round((now - (p.lastSeen || 0)) / 60000) + ' min ago') : 'never seen online'}`;
      out.push(f(A, probs.length ? 'warn' : 'info', `Agent ${line}`, probs.join('; ')));
    });
    const unlinked = team.filter(m => m.hasLoginAccount && m.authUid && !roleBy.has(m.authUid) && roles.length);
    if(unlinked.length) out.push(f(A, 'fail', `${plural(unlinked.length, 'team member')} have a login that has no role document`, `${sample(unlinked, 8, m => m.name || m.email)} — they cannot sign in to anything. Re-create their login from Settings → Team Members.`));
    const noUid = team.filter(m => m.hasLoginAccount && !m.authUid);
    if(noUid.length) out.push(f(A, 'warn', `${plural(noUid.length, 'team member')} flagged as having a login but with no linked account`, sample(noUid, 8, m => m.name || m.email) + ' — they cannot be assigned leads or activities.'));
    if(cfg.autoAssign !== false && c.leadAutomationEnabled) {
      const online = presence.filter(p => fresh(p) && !excluded.has(p.uid)).length;
      const waiting = leads.filter(l => l.autoImported && !l.assignedAgentUid && (l.contactStatus || 'Untouched') === 'Untouched');
      if(waiting.length && online) out.push(f(A, 'warn', `${plural(waiting.length, 'automatic lead')} are waiting unassigned although ${online} agent${online === 1 ? ' is' : 's are'} online`, 'They are handed out on the next sync check — if this stays, look at the Lead Automation status for an error.'));
      else if(waiting.length) out.push(f(A, 'info', `${plural(waiting.length, 'automatic lead')} are waiting for an agent to come online`));
    }
  }

  // ═══ Lead automation ═══
  {
    const A = 'Lead automation';
    const cfg = c.leadAutomation, st = c.leadSyncState || {};
    if(!cfg) out.push(f(A, 'info', 'Automatic sync is not set up'));
    else if(!cfg.enabled) out.push(f(A, 'info', 'Automatic sync is switched off'));
    else {
      const sheets = (cfg.sheets && cfg.sheets.length) ? cfg.sheets.filter(s => s && s.url).length : (cfg.sheetUrl ? 1 : 0);
      out.push(sheets ? f(A, 'ok', `Automatic sync is on, checking ${plural(sheets, 'sheet')}`) : f(A, 'fail', 'Automatic sync is on but no sheet link is set'));
      if(st.lastRunAt) {
        const min = Math.round((now - st.lastRunAt) / 60000);
        out.push(min > 30 ? f(A, 'warn', `The last sync check was ${min >= 120 ? Math.round(min / 60) + ' hours' : min + ' minutes'} ago`, 'Sync only runs while an admin or call-center page is open in someone\'s browser. A long gap just means no page was open (see the Stage 2 worker plan).') : f(A, 'ok', `The last sync check was ${min < 1 ? 'just now' : min + ' min ago'}`));
        const r = st.lastResult || {};
        if(r.error) out.push(f(A, 'fail', 'The last sync ended with an error', String(r.error).slice(0, 300)));
        else if(r.warning) out.push(f(A, 'warn', 'A sheet could not be read on the last check', String(r.warning).slice(0, 300)));
        if(Array.isArray(r.entityUnmapped) && r.entityUnmapped.length) out.push(f(A, 'warn', 'The sheet uses entity wording that is not mapped', r.entityUnmapped.join(', ')));
      } else out.push(f(A, 'warn', 'The sync has never completed a check'));
      if(st.leaseUntil && st.leaseUntil > now + 600000) out.push(f(A, 'warn', 'The sync lease is held far into the future', 'A browser with a wrong clock may be blocking others; it normally lasts 3 minutes.'));
    }
  }

  // ═══ Team & access ═══
  {
    const A = 'Team & access';
    if(roles.length) {
      const cnt = {}; roles.forEach(r => { cnt[r.role || '(none)'] = (cnt[r.role || '(none)'] || 0) + 1; });
      out.push(f(A, 'info', `${roles.length} logins with a role`, Object.entries(cnt).map(([k, n]) => `${k} ${n}`).join(' · ')));
      if(!cnt.admin) out.push(f(A, 'fail', 'No login has the admin role'));
      const teamUids = new Set(team.map(m => m.authUid).filter(Boolean));
      const notAcct = roles.filter(r => r.role !== 'coordinator' && !r.requestAccount && !teamUids.has(r.uid));
      if(notAcct.length) out.push(f(A, 'warn', `${plural(notAcct.length, 'admin/agent login')} are not linked to a team member`, 'They can sign in but never appear in assignment lists: ' + notAcct.slice(0, 6).map(r => `${r.role} ${r.uid.slice(0, 6)}…`).join(', ')));
    } else out.push(f(A, 'info', 'Roles were not loaded for this check'));
    const dupMail = {}; team.forEach(m => { const k = norm(m.email); if(k) (dupMail[k] = dupMail[k] || []).push(m); });
    const dm = Object.values(dupMail).filter(g => g.length > 1);
    if(dm.length) out.push(f(A, 'warn', `${plural(dm.length, 'email address', 'email addresses')} appear on more than one team member`, dm.slice(0, 5).map(g => g[0].email).join(', ')));
    const supers = team.filter(m => m.superAdmin).length;
    if(supers > 1) out.push(f(A, 'warn', `${supers} team members are flagged super admin`, 'The page is meant to allow exactly one.'));
    out.push(f(A, 'info', `${team.length} team members${team.length ? `, ${team.filter(m => m.hasLoginAccount).length} with a login` : ''}`));
  }

  // ═══ Entities ═══
  {
    const A = 'Entities';
    if(!entities.length) out.push(f(A, 'warn', 'The entity list is empty', 'Reload the page — it re-creates the five defaults once the server confirms the list is empty.'));
    else {
      const byKey = {}; entities.forEach(e => { const k = norm(e.name); (byKey[k] = byKey[k] || []).push(e); });
      const dups = Object.values(byKey).filter(g => g.length > 1);
      out.push(dups.length ? f(A, 'warn', `${plural(dups.length, 'entity', 'entities')} appear more than once`, dups.map(g => g[0].name + ' ×' + g.length).join(' · ') + ' — use "Merge duplicates" in Settings → Entities.') : f(A, 'ok', `${entities.length} entities, none duplicated`));
      const blank = entities.filter(e => !String(e.name || '').trim());
      if(blank.length) out.push(f(A, 'warn', `${plural(blank.length, 'entity', 'entities')} with a blank name`));
    }
  }

  // ═══ Requests ═══
  {
    const A = 'Requests';
    const known = c.REQUEST_STATUSES || [];
    const st = r => r.status || (r.done ? 'Accepted' : 'Pending');
    out.push(f(A, 'info', `${requests.length} requests`, Object.entries(requests.reduce((m, r) => (m[st(r)] = (m[st(r)] || 0) + 1, m), {})).map(([k, n]) => `${k} ${n}`).join(' · ')));
    const unk = requests.filter(r => known.length && !known.includes(st(r)));
    if(unk.length) out.push(f(A, 'warn', `${plural(unk.length, 'request')} with an unknown status`, sample(unk, 5, r => `"${r.title || '?'}" ${st(r)}`)));
    const ids = new Set(initiatives.map(i => i.id));
    const dead = requests.filter(r => ['Accepted', 'Completed'].includes(st(r)) && r.linkedInitiativeId && !ids.has(r.linkedInitiativeId));
    if(dead.length && initiatives.length) out.push(f(A, 'warn', `${plural(dead.length, 'accepted request')} point at an activity that was deleted`, sample(dead, 5, r => `"${r.title || '?'}"`) + ' — use Edit Link to re-link.'));
    const stale = requests.filter(r => st(r) === 'Pending' && ms(r.createdAt) && now - ms(r.createdAt) > 7 * 86400000);
    if(stale.length) out.push(f(A, 'info', `${plural(stale.length, 'request')} waiting for a decision for over a week`));
  }

  // ═══ Social data ═══
  {
    const A = 'Social data';
    if(c.metricoolReadError) out.push(f(A, 'fail', 'The saved Metricool settings could not be read', c.metricoolReadError));
    else if(!c.metricoolConnected) out.push(f(A, 'warn', 'Metricool is not connected (token or brand missing)', 'The public dashboard\'s social numbers cannot update until it is.'));
    else out.push(f(A, 'ok', 'Metricool token and brand are saved'));
    const u = ms(c.metricoolStats && c.metricoolStats.updatedAt);
    if(u) { const d = Math.round((now - u) / 86400000); out.push(d > 7 ? f(A, 'warn', `Social numbers were last synced ${d} days ago`, 'The public dashboard shows whatever the last "Sync Now" stored.') : f(A, 'ok', `Social numbers were synced ${d < 1 ? 'today' : d + ' day' + (d === 1 ? '' : 's') + ' ago'}`)); }
    else if(c.metricoolConnected) out.push(f(A, 'warn', 'The social numbers have never been synced'));
  }

  const order = { fail: 0, warn: 1, info: 2, ok: 3 };
  return out.map((x, i) => ({ ...x, _i: i })).sort((a, b) => AREAS.indexOf(a.area) - AREAS.indexOf(b.area) || order[a.level] - order[b.level] || a._i - b._i).map(({ _i, ...x }) => x);
}

// Plain-text report (for "Copy report")
export function formatReport(findings, meta = {}) {
  const icon = { fail: '❌', warn: '⚠️', info: 'ℹ️', ok: '✅' };
  const n = l => findings.filter(x => x.level === l).length;
  const lines = [`SYSTEM HEALTH CHECK — ${meta.when || new Date().toISOString()}${meta.who ? ' — ' + meta.who : ''}`, `${n('fail')} problems · ${n('warn')} warnings · ${n('ok')} checks passed`];
  let area = '';
  findings.forEach(x => { if(x.area !== area) { area = x.area; lines.push('', `[${area}]`); } lines.push(`${icon[x.level]} ${x.title}`); if(x.detail) x.detail.split('\n').forEach(d => lines.push('     ' + d)); });
  return lines.join('\n');
}
