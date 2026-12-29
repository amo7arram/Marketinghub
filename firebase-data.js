// ── IMC Marketing Strategy 2026 — Shared Firebase Data Layer ──────────────
// Used by both admin.html and the public portal.
// This module centralizes Firebase init + Firestore read/write helpers
// so both pages always talk to the data the same way.

import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, getDoc, setDoc,
  getDocs, onSnapshot, query, where, Timestamp, runTransaction,
  limit, waitForPendingWrites, getDocFromServer, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, createUserWithEmailAndPassword,
  EmailAuthProvider, reauthenticateWithCredential, updatePassword
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDLktYF2OOJ4XSF666eMuh2QGjropF-zfQ",
  authDomain: "imc-marketing-strategy-2-6905e.firebaseapp.com",
  projectId: "imc-marketing-strategy-2-6905e",
  storageBucket: "imc-marketing-strategy-2-6905e.firebasestorage.app",
  messagingSenderId: "1098696173291",
  appId: "1:1098696173291:web:da704572f2339bb925c0ae"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// ── COLLECTIONS ─────────────────────────────────────────────────────────
const INITIATIVES = "initiatives";
const METRICS     = "metrics";
const RESOURCES   = "resources";
const REQUESTS    = "requests";
const EXPENSES    = "expenses";
const CONFIG      = "config";
const PROMOTIONS  = "promotions";
const BD_CARDS          = "bd_cards";
const WELLSPAN_PACKAGES = "wellspan_packages";
const LOYALTY_CARDS     = "loyalty_cards";
const ENTITIES_COLLECTION = "entities";
const HEALTH_DAYS = "health_days";
const TEAM_MEMBERS = "team_members";
const MARKETING_ACTIONS = "marketing_actions";

// ── AUTH HELPERS ────────────────────────────────────────────────────────
export function login(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}
export function logout() {
  return signOut(auth);
}
export function watchAuth(callback) {
  return onAuthStateChanged(auth, callback);
}
// Changes the signed-in person's own password, with no email involved. Firebase only allows it just after
// the current password has been proven, so it cannot recover a forgotten one.
export async function changePassword(currentPassword, newPassword) {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in');
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
  await updatePassword(user, newPassword);
}

// Looks up this user's role from the 'roles' collection (doc ID = user UID).
// Returns 'admin', 'coordinator', or null if no role has been assigned.
export async function getUserRole(uid) {
  const snap = await getDoc(doc(db, "roles", uid));
  return snap.exists() ? snap.data().role : null;
}

// ── INITIATIVES CRUD ────────────────────────────────────────────────────
export async function getInitiatives() {
  const snap = await getDocs(collection(db, INITIATIVES));
  const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  data.sort((a,b) => (b.startDate||'').localeCompare(a.startDate||''));
  return data;
}

export function watchInitiatives(callback) {
  return onSnapshot(collection(db, INITIATIVES), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (b.startDate||'').localeCompare(a.startDate||''));
    callback(data);
  });
}

export function addInitiative(data) {
  return addDoc(collection(db, INITIATIVES), {
    ...data,
    createdAt: Timestamp.now()
  });
}

export function updateInitiative(id, data) {
  return updateDoc(doc(db, INITIATIVES, id), {
    ...data,
    updatedAt: Timestamp.now()
  });
}

export function deleteInitiative(id) {
  return deleteDoc(doc(db, INITIATIVES, id));
}


// Canonical deterministic ID for a metric doc — the ONLY id new saves ever use.
function canonicalMetricId(name, period) {
  return `${name}_${period}`.replace(/\s+/g, "_");
}

// Collapses duplicate docs (same metricName + period) down to one.
// Prefers the doc at the canonical deterministic ID; if none match
// (shouldn't happen going forward), falls back to the most recently updated.
// This guards every read against stale leftover duplicates from the old
// updateDoc→addDoc bug, so a query can never silently return an old value.
function dedupeMetricDocs(docs) {
  const groups = {};
  docs.forEach(d => {
    const key = `${d.metricName}__${d.period}`;
    (groups[key] = groups[key] || []).push(d);
  });
  const result = [];
  Object.values(groups).forEach(group => {
    if (group.length === 1) { result.push(group[0]); return; }
    const canonicalId = canonicalMetricId(group[0].metricName, group[0].period);
    let winner = group.find(g => g.id === canonicalId);
    if (!winner) {
      winner = group.reduce((latest, cur) => {
        const lt = latest.updatedAt?.toMillis ? latest.updatedAt.toMillis() : 0;
        const ct = cur.updatedAt?.toMillis ? cur.updatedAt.toMillis() : 0;
        return ct > lt ? cur : latest;
      });
    }
    result.push(winner);
  });
  return result;
}

// One-click cleanup — permanently deletes stale duplicate metric docs left
// over from the old buggy save logic, keeping only the canonical doc per
// metric+period. Safe to run any time; a no-op if there are no duplicates.
export async function cleanupDuplicateMetrics() {
  const snap = await getDocs(collection(db, METRICS));
  const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  const groups = {};
  docs.forEach(d => {
    const key = `${d.metricName}__${d.period}`;
    (groups[key] = groups[key] || []).push(d);
  });
  const deletions = [];
  Object.values(groups).forEach(group => {
    if (group.length <= 1) return;
    const canonicalId = canonicalMetricId(group[0].metricName, group[0].period);
    let winner = group.find(g => g.id === canonicalId);
    if (!winner) {
      winner = group.reduce((latest, cur) => {
        const lt = latest.updatedAt?.toMillis ? latest.updatedAt.toMillis() : 0;
        const ct = cur.updatedAt?.toMillis ? cur.updatedAt.toMillis() : 0;
        return ct > lt ? cur : latest;
      });
    }
    group.forEach(g => { if (g.id !== winner.id) deletions.push(deleteDoc(doc(db, METRICS, g.id))); });
  });
  await Promise.all(deletions);
  return deletions.length;
}

// watchMetrics — real-time listener for dashboard (reads any format metric doc)
export function watchMetrics(callback) {
  return onSnapshot(collection(db, METRICS), snap => {
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    callback(dedupeMetricDocs(docs));
  });
}

// ── METRICS CRUD (period-based — one document per metric per month) ──────
// Document ID format: "metricName_YYYY-MM" e.g. "Instagram Reach_2026-06"
// This preserves full history so the portal can show any past month.

export const METRIC_NAMES = [
  "Instagram Reach",
  "Instagram Views",
  "Instagram Engagements",
  "Instagram Engagement Rate",
  "Instagram New Followers",
  "Instagram Conversations",
  "TikTok Views",
  "TikTok Engagements",
  "TikTok New Followers",
  "X Reach",
  "LinkedIn Reach",
  "SM Messages Received",
  "PR Mentions",
  "Website Visits",
];

export const METRIC_UNITS = {
  "Instagram Engagement Rate": "Percentage",
};

// Fetch all metrics for a specific period e.g. "2026-06"
export async function getMetricsForPeriod(period) {
  const snap = await getDocs(
    query(collection(db, METRICS), where("period", "==", period))
  );
  const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return dedupeMetricDocs(docs);
}

// Fetch all available periods (distinct months that have data)
export async function getMetricPeriods() {
  const snap = await getDocs(collection(db, METRICS));
  const periods = new Set();
  snap.docs.forEach(d => { if(d.data().period) periods.add(d.data().period); });
  return Array.from(periods).sort().reverse(); // newest first
}

// Fetch all metrics across all periods (for chart history)
export async function getAllMetrics() {
  const snap = await getDocs(collection(db, METRICS));
  const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  const data = dedupeMetricDocs(docs);
  data.sort((a,b) => (a.period||'').localeCompare(b.period||''));
  return data;
}

// Save (upsert) a full month's metrics in one batch
// data = { period: "2026-06", metrics: { "Instagram Reach": 45000, ... } }
export async function saveMonthMetrics(period, metricsObj) {
  // Use setDoc with a deterministic document ID: "MetricName_YYYY-MM"
  // setDoc creates the doc if it doesn't exist, or fully overwrites it if it does.
  // This is intentional — we always want a clean write at a known, predictable ID.
  // The old updateDoc → addDoc fallback was broken: addDoc created random IDs,
  // so repeat saves always failed the updateDoc and kept stacking new random-ID docs.
  const writes = Object.entries(metricsObj).map(([name, value]) => {
    const docId = `${name}_${period}`.replace(/\s+/g, "_");
    const unit  = METRIC_UNITS[name] || "Number";
    return setDoc(doc(db, METRICS, docId), {
      metricName: name, period, value: Number(value) || 0, unit,
      updatedAt:  Timestamp.now(),
    });
  });
  return Promise.all(writes);
}

export function deleteMetric(id) {
  return deleteDoc(doc(db, METRICS, id));
}

// ── RESOURCES CRUD (Brand Resources page) ───────────────────────────────
export async function getResources() {
  const snap = await getDocs(collection(db, RESOURCES));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export function watchResources(callback) {
  return onSnapshot(collection(db, RESOURCES), snap => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  });
}

export function addResource(data) {
  return addDoc(collection(db, RESOURCES), { ...data, createdAt: Timestamp.now() });
}

export function updateResource(id, data) {
  return updateDoc(doc(db, RESOURCES, id), data);
}

export function deleteResource(id) {
  return deleteDoc(doc(db, RESOURCES, id));
}

export const RESOURCE_TYPES = ["Social Media","Print","Stationery","Logo & Brand Mark","Presentation Template","Guideline Document","Other"];

// ── EXPENSE TYPES ────────────────────────────────────────────────────────
export const EXPENSE_TYPES = [
  "Paid Social","Paid Media","Print Production","Event","Tools & Subscriptions",
  "Agency / Freelance","Photography / Videography","Outdoor / OOH","Other"
];

// ── EXPENSES CRUD ────────────────────────────────────────────────────────
export function watchExpenses(callback) {
  return onSnapshot(collection(db, EXPENSES), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (b.date||'').localeCompare(a.date||''));
    callback(data);
  });
}
export function addExpense(data) {
  return addDoc(collection(db, EXPENSES), { ...data, createdAt: Timestamp.now() });
}
export function updateExpense(id, data) {
  return updateDoc(doc(db, EXPENSES, id), data);
}
export function deleteExpense(id) {
  return deleteDoc(doc(db, EXPENSES, id));
}

// ── PROMOTIONS CRUD — ⚠️ legacy, retired ──────────────────────────────────
// Superseded by the Excel-driven OFFERS CATALOG below. No UI writes or reads
// this anymore (admin.html's Promotions tab was removed, index.html's
// Promotions Calendar and Well-span integration were removed) — existing
// `promotions` documents are left in place untouched, exports kept only so
// this history isn't silently lost, same convention as the old `metrics`
// collection elsewhere in this file.
export function watchPromotions(callback) {
  return onSnapshot(collection(db, PROMOTIONS), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // Sort in JS — avoids Firestore composite index requirement
    data.sort((a,b) => (b.startDate||'').localeCompare(a.startDate||''));
    callback(data);
  });
}
export function addPromotion(data) {
  return addDoc(collection(db, PROMOTIONS), { ...data, createdAt: Timestamp.now() });
}
export function updatePromotion(id, data) {
  return updateDoc(doc(db, PROMOTIONS, id), data);
}
export function deletePromotion(id) {
  return deleteDoc(doc(db, PROMOTIONS, id));
}

// Helper: derive promotion status from dates (no manual status needed)
export function promoStatus(startDate, endDate) {
  if(!startDate) return 'Upcoming';
  const today = new Date(); today.setHours(0,0,0,0);
  const start = new Date(startDate);
  const end   = endDate ? new Date(endDate) : null;
  if(today < start) return 'Upcoming';
  if(end && today > end) return 'Expired';
  return 'Active';
}

// ── OFFERS CATALOG (Excel-driven, replaces the retired Promotions above) ──
// Sharded one document per branch (not one collection-wide document) — a
// deliberate scaling precaution: Firestore documents cap at 1 MiB, and the
// real ongoing catalog is very likely larger than the 287-row National Day
// campaign subset this was modeled on. Doc ID = a slugified branch key
// (e.g. "imc_jeddah"), matching whatever branches the uploaded sheet
// actually contains — never hardcoded to a fixed list of branches.
const OFFERS_CATALOG = "offers_catalog";

export function watchOffersCatalogMeta(callback) {
  return onSnapshot(doc(db, CONFIG, "offers_catalog_meta"),
    snap => callback(snap.exists() ? snap.data() : null),
    err => { console.error('watchOffersCatalogMeta:', err.code); callback(null); }
  );
}

// One-time fetch — used by the admin import UI to show what's currently live
// before overwriting it, and by call-center.html's read-only Offers tab.
export async function getOffersCatalogBranch(branchId) {
  const snap = await getDoc(doc(db, OFFERS_CATALOG, branchId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

// Wholesale-replaces the entire catalog from a fresh Excel upload: one
// setDoc per branch, reconciling away any branch document that existed in
// the previous publish but isn't present in this one (e.g. a closed
// location), then a meta document listing which branches now exist so
// consumers (the public offers.html, call-center.html) know what to fetch
// without needing to list the whole collection.
export async function publishOffersCatalog(branches) {
  const metaSnap = await getDoc(doc(db, CONFIG, "offers_catalog_meta"));
  const oldBranchIds = metaSnap.exists() ? (metaSnap.data().branches || []).map(b => b.id) : [];
  const newBranchIds = branches.map(b => b.id);
  const staleIds = oldBranchIds.filter(id => !newBranchIds.includes(id));

  await Promise.all([
    ...branches.map(b => setDoc(doc(db, OFFERS_CATALOG, b.id), {
      branchLabelEN: b.branchLabelEN, branchLabelAR: b.branchLabelAR || '',
      offers: b.offers, updatedAt: Timestamp.now(),
    })),
    ...staleIds.map(id => deleteDoc(doc(db, OFFERS_CATALOG, id))),
  ]);
  // Per-branch label + count, not just bare IDs — lets both the admin status
  // view and the public page's tab bar render immediately from this one
  // small read, before fetching any branch's full offer list.
  await setDoc(doc(db, CONFIG, "offers_catalog_meta"), {
    branches: branches.map(b => ({ id: b.id, labelEN: b.branchLabelEN, labelAR: b.branchLabelAR || '', count: b.offers.length })),
    rowCount: branches.reduce((s,b) => s + b.offers.length, 0),
    updatedAt: Timestamp.now(),
  });
}

// ── BRAND VOICE CONFIG ───────────────────────────────────────────────────
// Stored as config/brand_voice — editable from admin, feeds every AI caption
// generation call so the voice stays consistent and tunable without code changes.
const DEFAULT_BRAND_VOICE = {
  hashtagCloser: "#غايتنا_عافيتكم",
  formality: "Warm and conversational, still professional",
  emojiUsage: "Light use — 1-2 relevant emojis max",
  toneNotes: "Respectful, family-oriented, non-alarmist. Confident without being clinical or cold. Preventive care and long-term patient relationships are core themes. Aware of Islamic occasions (Ramadan, Eid) and Saudi National Day as natural moments to speak to — never forced.",
  avoidWords: "guaranteed, cure, miracle, best in Jeddah, #1",
  ctaStyleEN: "For booking & inquiries call 920027778 or download the MY IMC app",
  ctaStyleAR: "للحجز والاستفسار 920027778 أو حمل تطبيق MY IMC",
};
export async function getBrandVoice() {
  const snap = await getDoc(doc(db, CONFIG, "brand_voice"));
  return snap.exists() ? { ...DEFAULT_BRAND_VOICE, ...snap.data() } : DEFAULT_BRAND_VOICE;
}
export function setBrandVoice(data) {
  return setDoc(doc(db, CONFIG, "brand_voice"), data, { merge: true });
}
export function watchBrandVoice(callback) {
  return onSnapshot(doc(db, CONFIG, "brand_voice"),
    snap => callback(snap.exists() ? { ...DEFAULT_BRAND_VOICE, ...snap.data() } : DEFAULT_BRAND_VOICE),
    err => { console.error('watchBrandVoice:', err.code); callback(DEFAULT_BRAND_VOICE); }
  );
}


// Stored as config/bd_targets — single doc with all 2026 KPI targets
// ── AI / ANTHROPIC API KEY ───────────────────────────────────────────────
// Stored as config/ai_settings — required for the caption generator to work
// once deployed outside claude.ai (see admin.html for the security note
// shown alongside the input field).
export async function getAnthropicKey() {
  const snap = await getDoc(doc(db, CONFIG, "ai_settings"));
  return snap.exists() ? (snap.data().apiKey || '') : '';
}
export function setAnthropicKey(apiKey) {
  return setDoc(doc(db, CONFIG, "ai_settings"), { apiKey }, { merge: true });
}
export function watchAnthropicKey(callback) {
  return onSnapshot(doc(db, CONFIG, "ai_settings"),
    snap => callback(snap.exists() ? (snap.data().apiKey || '') : ''),
    err  => { console.error('watchAnthropicKey:', err.code); callback(''); }
  );
}


// ── SHARED PASSWORD HASHING (Web Crypto — no library needed) ────────────
// Used by the public access gate below. Passwords are never stored or
// compared in plain text.
export async function hashPassword(pw) {
  const enc = new TextEncoder().encode(pw);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ── TEAM MEMBERS ──────────────────────────────────────────────────────────
// A lightweight team directory used to populate "Assigned To" dropdowns.
// Optionally, a team member can also get a real Firebase Auth login account
// (admin or coordinator role) — created via a SECONDARY app instance so it
// never disturbs the currently logged-in admin's own session.
export function watchTeamMembers(callback) {
  return onSnapshot(collection(db, TEAM_MEMBERS), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (a.name||'').localeCompare(b.name||''));
    callback(data);
  }, err => { console.error('watchTeamMembers:', err.code); callback([]); });
}

// Directory-only entry — no login access, just shows up in "Assigned To".
export function addTeamMember(data) {
  return addDoc(collection(db, TEAM_MEMBERS), {
    ...data, hasLoginAccount: false, authUid: null, active: true, createdAt: Timestamp.now(),
  });
}

export function updateTeamMember(id, data) {
  return updateDoc(doc(db, TEAM_MEMBERS, id), data);
}

// Deletes the directory entry. If this person has a login account, also
// deletes their roles/{uid} document — which immediately revokes their
// admin panel access (the existing login flow blocks anyone with no role
// doc). Note: this does NOT delete the underlying Firebase Auth account
// itself — client-side code can only delete the currently signed-in user's
// own account, not someone else's. The orphaned account is harmless (no
// role = no access) but for full removal, delete it manually in Firebase
// Console → Authentication → Users.
export async function deleteTeamMember(id, authUid) {
  if (authUid) {
    await deleteDoc(doc(db, "roles", authUid)).catch(() => {});
  }
  return deleteDoc(doc(db, TEAM_MEMBERS, id));
}

// Creates a REAL Firebase Auth login account for a team member, using a
// secondary app instance so the admin's own current session is untouched.
// Then writes their role and saves the team member record together.
export async function createTeamMemberWithLogin({ name, email, department, password, role, superAdmin = false }) {
  const secondaryApp = initializeApp(firebaseConfig, `secondary-${Date.now()}`);
  const secondaryAuth = getAuth(secondaryApp);
  let newUid;
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    newUid = cred.user.uid;
    await signOut(secondaryAuth);
  } finally {
    await deleteApp(secondaryApp);
  }

  // Write the role doc (requires the current signed-in admin's Firestore
  // rules to permit this — see the updated `roles` rule).
  await setDoc(doc(db, "roles", newUid), { role });

  // Save the team member directory entry, linked to their new auth account.
  const docRef = await addDoc(collection(db, TEAM_MEMBERS), {
    name, email, department: department || '', role, superAdmin: !!superAdmin,
    hasLoginAccount: true, authUid: newUid, active: true, createdAt: Timestamp.now(),
  });
  return { id: docRef.id, authUid: newUid };
}

// The admin "Magic Word" passcode login (config/admin_passcode +
// getAdminPasscode/setAdminPasscode) was removed once every admin had an
// individual email/password account — see docs/ARCHITECTURE.md §4.4. The
// abandoned config/admin_passcode document may still exist in Firestore; it
// is no longer read or written by any code and its rule has been dropped.

// ── PUBLIC ACCESS GATE ───────────────────────────────────────────────────
// Stored as config/access_gate → { enabled: bool, passwordHash: string }
// This is a client-side "soft gate" — it deters casual/unauthenticated
// browsing and search indexing, but is not real security since index.html
// is a static public file with no backend to enforce anything server-side.
export async function getAccessGate() {
  const snap = await getDoc(doc(db, CONFIG, "access_gate"));
  return snap.exists() ? snap.data() : { enabled: false, passwordHash: '' };
}
export function setAccessGate(data) {
  return setDoc(doc(db, CONFIG, "access_gate"), data, { merge: true });
}

// ── SOCIAL COMMENT SENTIMENT ───────────────────────────────────────────
// Durable per-item store of comments/reviews pulled from Metricool's Inbox
// API (GET /v2/inbox/post-comments, GET /v2/inbox/reviews — Metricool's own
// documented endpoints, confirmed against their real swagger.json; not
// scraping), sentiment-classified by Claude in admin.html. Authenticated-
// only by product decision, not a technical PII rule: the comments were
// posted publicly, but some are patient-adjacent complaints, so this stays
// admin-only and is never read by any public page.
const SOCIAL_COMMENTS = "social_comments";

export function saveSocialComment(id, data) {
  return setDoc(doc(db, SOCIAL_COMMENTS, id), data, { merge: true });
}
export async function getSocialComment(id) {
  const snap = await getDoc(doc(db, SOCIAL_COMMENTS, id));
  return snap.exists() ? snap.data() : null;
}

// Small rollup doc — the only thing admin.html's dashboard actually reads,
// so display stays cheap no matter how large social_comments grows over
// time. Stored as config/sentiment_stats: { totals, topThemes,
// recentComments (capped), lastSyncedAt }.
export async function getSentimentStats() {
  const snap = await getDoc(doc(db, CONFIG, "sentiment_stats"));
  return snap.exists() ? snap.data() : null;
}
export function setSentimentStats(data) {
  return setDoc(doc(db, CONFIG, "sentiment_stats"), data);
}

// ── ADVISOR BRIEF ───────────────────────────────────────────────────────
// Stored as config/advisor_brief → { json, generatedAt, generatedByName,
// coverageNote }. The AI-written briefing shown on admin.html's Advisor tab.
// Authenticated-only (never public-read) — it's derived from leads and
// internal performance data. One org-wide document today; when multi-tenant
// lands this becomes /orgs/{id}/config/advisor_brief.
export function watchAdvisorBrief(callback) {
  return onSnapshot(doc(db, CONFIG, "advisor_brief"),
    snap => callback(snap.exists() ? snap.data() : null),
    err => { console.error('watchAdvisorBrief:', err.code); callback(null); });
}
export function saveAdvisorBrief(data) {
  return setDoc(doc(db, CONFIG, "advisor_brief"), data);
}


// ── ENTITIES (admin-manageable, replaces the old hardcoded list) ─────────
// Auto-seeds the original 5 entities on first load if the collection is
// empty, so nothing breaks for existing deployments.
export function watchEntities(callback) {
  return onSnapshot(collection(db, ENTITIES_COLLECTION), async snap => {
    if (snap.empty) {
      // Seed only from a server-confirmed empty list, and with FIXED document ids: if two pages (or two
      // empty snapshots on one page) seed at the same moment they write the same 5 documents instead of
      // ten random-id ones. (The old random-id version is how every entity ended up twice.)
      if (snap.metadata.fromCache) return;
      const seedNames = ["IMC","Makkah","TFC","JP","RSM"];
      await Promise.all(seedNames.map(name =>
        setDoc(doc(db, ENTITIES_COLLECTION, 'seed-' + name.toLowerCase()), { name, createdAt: Timestamp.now() })
          .catch(() => {}) // a signed-out visitor can't write (admin only) — that is fine, an admin page will seed
      ));
      return; // onSnapshot fires again automatically once the seed writes land
    }
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (a.name||'').localeCompare(b.name||''));
    callback(data);
  }, err => { console.error('watchEntities:', err.code); callback([]); });
}

export async function addEntity(name) {
  const clean = (name||'').trim();
  if (!clean) throw new Error('Entity name cannot be empty');
  const snap = await getDocs(collection(db, ENTITIES_COLLECTION));
  const exists = snap.docs.some(d => (d.data().name||'').toLowerCase() === clean.toLowerCase());
  if (exists) throw new Error(`"${clean}" already exists`);
  return addDoc(collection(db, ENTITIES_COLLECTION), { name: clean, createdAt: Timestamp.now() });
}

// Counts how many initiatives, BD cards, and promotions reference this
// entity — used to block deletion when the entity is still in use anywhere.
export async function checkEntityUsage(entityName) {
  const [initSnap, bdSnap, promoSnap] = await Promise.all([
    getDocs(query(collection(db, INITIATIVES), where("entity", "array-contains", entityName))),
    getDocs(query(collection(db, BD_CARDS), where("entity", "==", entityName))),
    getDocs(query(collection(db, PROMOTIONS), where("entity", "array-contains", entityName))),
  ]);
  return {
    initiatives: initSnap.size,
    bdCards: bdSnap.size,
    promotions: promoSnap.size,
    total: initSnap.size + bdSnap.size + promoSnap.size,
  };
}

// ── Duplicate entities ───────────────────────────────────────────────────
// Everything that mentions an entity (activities, leads, requests, BD cards …) stores its NAME,
// never the entity document's id. So two entity documents with exactly the same name are
// interchangeable, and merging them is just deleting the extra copies — nothing that refers to
// the name can break. (deleteEntity() refuses, because the name is "in use" — by both copies.)
// Names that differ only in spelling/case/spacing ("Makkah" / "makkah ") are NOT merged here: that
// would mean rewriting every record that uses the other spelling. They are reported instead.
const entityKey = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
// list = [{ id, name, createdAt }]. The kept copy of each group is the oldest (ties: smaller id).
export function planEntityMerge(list) {
  const byKey = new Map();
  (list || []).forEach(e => { const k = entityKey(e.name); if (!k) return; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(e); });
  const ms = e => (e.createdAt && e.createdAt.toMillis ? e.createdAt.toMillis() : Number.MAX_SAFE_INTEGER);
  const groups = [];
  byKey.forEach(items => {
    if (items.length < 2) return;
    const sorted = items.slice().sort((a, b) => ms(a) - ms(b) || String(a.id).localeCompare(String(b.id)));
    const keep = sorted[0];
    groups.push({ name: keep.name, keepId: keep.id, removeIds: sorted.slice(1).map(e => e.id), exact: sorted.every(e => e.name === keep.name), names: [...new Set(sorted.map(e => e.name))] });
  });
  return { groups, extraCopies: groups.filter(g => g.exact).reduce((n, g) => n + g.removeIds.length, 0) };
}
async function readEntityDocs() {
  const snap = await getDocs(collection(db, ENTITIES_COLLECTION));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function previewEntityDuplicates() { return planEntityMerge(await readEntityDocs()); }
// Re-reads the collection first (never trusts a list that may be stale), then deletes the extra
// copies of every exact-name group. → { merged: groups, removed: documents, skipped: [[names…]] }
export async function mergeDuplicateEntities() {
  const plan = planEntityMerge(await readEntityDocs());
  const exact = plan.groups.filter(g => g.exact);
  const ids = exact.flatMap(g => g.removeIds);
  await Promise.all(ids.map(id => deleteDoc(doc(db, ENTITIES_COLLECTION, id))));
  return { merged: exact.length, removed: ids.length, skipped: plan.groups.filter(g => !g.exact).map(g => g.names) };
}

export async function deleteEntity(id, name) {
  const usage = await checkEntityUsage(name);
  if (usage.total > 0) {
    const parts = [];
    if (usage.initiatives) parts.push(`${usage.initiatives} initiative(s)`);
    if (usage.bdCards) parts.push(`${usage.bdCards} BD card(s)`);
    if (usage.promotions) parts.push(`${usage.promotions} promotion(s)`);
    throw new Error(`Cannot delete "${name}" — still used by ${parts.join(', ')}. Remove or reassign these first.`);
  }
  return deleteDoc(doc(db, ENTITIES_COLLECTION, id));
}


// ── HEALTH DAYS — standalone collection (independent of initiatives) ─────
export function watchHealthDays(callback) {
  return onSnapshot(collection(db, HEALTH_DAYS), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (a.date||'').localeCompare(b.date||''));
    callback(data);
  }, err => { console.error('watchHealthDays:', err.code); callback([]); });
}
export function addHealthDay(data) {
  return addDoc(collection(db, HEALTH_DAYS), { ...data, createdAt: Timestamp.now() });
}
export function updateHealthDay(id, data) {
  return updateDoc(doc(db, HEALTH_DAYS, id), data);
}
export function deleteHealthDay(id) {
  return deleteDoc(doc(db, HEALTH_DAYS, id));
}

// One-time migration: moves any legacy type="Health Day" initiatives into the
// new standalone health_days collection, then removes them from initiatives.
// Safe to run more than once — it only ever acts on remaining Health Day
// initiatives, so a second run simply finds nothing left to migrate.
export async function migrateHealthDaysFromInitiatives() {
  const snap = await getDocs(query(collection(db, INITIATIVES), where("type", "==", "Health Day")));
  const legacy = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  if (!legacy.length) return { migrated: 0 };

  await Promise.all(legacy.map(item =>
    addDoc(collection(db, HEALTH_DAYS), {
      name: item.title || '',
      nameAr: item.nameAr || '',
      date: item.startDate || '',
      category: item.hdCategory || 'MOH Health Day',
      department: item.department || '',
      createdAt: Timestamp.now(),
    })
  ));
  await Promise.all(legacy.map(item => deleteDoc(doc(db, INITIATIVES, item.id))));
  return { migrated: legacy.length };
}

// ── BD TARGETS ───────────────────────────────────────────────────────────
export function watchBdTargets(callback) {
  return onSnapshot(doc(db, CONFIG, "bd_targets"),
    snap => { callback(snap.exists() ? snap.data() : {}); },
    err  => { console.error('watchBdTargets:', err.code); callback({}); }
  );
}
export function setBdTargets(data) {
  return setDoc(doc(db, CONFIG, "bd_targets"), data, { merge: true });
}

// Stored as a single document: config/budget → { annualBudget: number, year: number }
export async function getAnnualBudget() {
  const snap = await getDoc(doc(db, CONFIG, "budget"));
  return snap.exists() ? snap.data() : { annualBudget: 0, year: new Date().getFullYear() };
}
export function setAnnualBudget(annualBudget, year) {
  return setDoc(doc(db, CONFIG, "budget"), { annualBudget, year }, { merge: true });
}



// ── REQUESTS CRUD (Coordinator Request Form → log visible in admin) ────
export function watchRequests(callback) {
  return onSnapshot(collection(db, REQUESTS), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => {
      const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
      const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
      return tb - ta;
    });
    callback(data);
  });
}

export function addRequest(data) {
  return addDoc(collection(db, REQUESTS), { ...data, createdAt: Timestamp.now() });
}

export function deleteRequest(id) {
  return deleteDoc(doc(db, REQUESTS, id));
}

export function updateRequest(id, data) {
  return updateDoc(doc(db, REQUESTS, id), data);
}

// Accept/Reject writes go through here instead of updateRequest() so
// reviewedAt is always stamped automatically — mirrors updateMarketingAction's
// auto-stamped updatedAt, keeps admin.html from having to import Timestamp.
export function reviewRequest(id, data) {
  return updateDoc(doc(db, REQUESTS, id), { ...data, reviewedAt: Timestamp.now() });
}

// Marking a request done / undoing it. Deliberately NOT reviewRequest(): that stamps
// reviewedAt, which is the "decision time" used for time-to-decide — completing a
// request weeks later must not rewrite when it was accepted.
export function completeRequest(id, by) {
  return updateDoc(doc(db, REQUESTS, id), { status: "Completed", completedAt: Timestamp.now(), completedBy: by || "" });
}
export function reopenRequest(id) {
  return updateDoc(doc(db, REQUESTS, id), { status: "Accepted", completedAt: null, completedBy: null });
}

export const DAILY_REQUEST_LIMIT = 5;

// Rolling 24-hour window (not "since midnight"): a request stops counting
// exactly 24h after it was submitted, so there is no midnight cliff where a
// user could burn 5 at 23:59 and 5 more at 00:01. Counts every request still
// on file regardless of status, so withdrawing one doesn't hand the slot
// back (an admin deleting one does — an accepted gap, see DATA_MODEL.md).
// `nextSlotAt` (ms) is only set when the limit is reached: when the oldest
// counted request ages out.
export function computeRequestQuota(createdAtMillis, now = Date.now()) {
  const windowMs = 24 * 60 * 60 * 1000;
  const recent = createdAtMillis.filter(t => t && t > now - windowMs).sort((a, b) => a - b);
  const used = recent.length;
  return {
    used,
    limit: DAILY_REQUEST_LIMIT,
    remaining: Math.max(0, DAILY_REQUEST_LIMIT - used),
    nextSlotAt: used >= DAILY_REQUEST_LIMIT ? recent[used - DAILY_REQUEST_LIMIT] + windowMs : null,
  };
}

// Single-field query (submittedBy only) filtered client-side — the old
// submittedBy + createdAt range query needed a composite index.
export async function getRequestQuota(email) {
  const snap = await getDocs(query(collection(db, REQUESTS), where("submittedBy", "==", email)));
  return computeRequestQuota(snap.docs.map(d => d.data().createdAt?.toMillis?.() || 0));
}

export const REQUEST_TYPES = [
  "New Doctor Announcement","Specialty Awareness Campaign","Event / Seminar / Webinar Promotion",
  "Print Flyer / Poster","Brochure / Booklet","Sticker / Signage","Countertop Display",
  "Social Media Post (single)","Video / Reel Production",
  "Seasonal / Occasion Campaign","Patient Education Content","Internal Communication","Other"
];
export const PRIORITIES = ["Normal","High","Urgent"];

// Pending → (Needs Info ⇄ Pending) → Accepted → Completed | Rejected; Withdrawn is the
// requester pulling it back. "In production"/"Published" are still NOT stored — they're read
// live from the linked initiative's own status; Completed is the admin's own "this request is
// done" (markRequestComplete in admin.html), which can be undone back to Accepted.
export const REQUEST_STATUSES = ["Pending", "Needs Info", "Accepted", "Completed", "Rejected", "Withdrawn"];
export const REQUEST_REJECTION_REASONS = [
  "Insufficient Detail / Needs Clarification", "Outside Marketing Scope", "Duplicate Request",
  "Budget Not Available", "Lower Priority Than Current Workload",
  "Already Covered by Existing Campaign", "Other"
];

// Live view scoped to the submitting coordinator only — used by request.html's
// "My Requests" panel so a coordinator can see what happened to what they
// submitted. Client-side sort, no orderBy() (CLAUDE.md rule 5).
export function watchMyRequests(email, callback) {
  const q = query(collection(db, REQUESTS), where("submittedBy", "==", email));
  return onSnapshot(q, snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (b.createdAt?.toMillis?.()||0) - (a.createdAt?.toMillis?.()||0));
    callback(data);
  });
}

// The only two writes a coordinator is allowed to make to a request after
// creating it — firestore.rules permits exactly these field sets and nothing
// else, so keep the written keys in sync with the rule.
export function withdrawRequest(id) {
  return updateDoc(doc(db, REQUESTS, id), { status: "Withdrawn", withdrawnAt: Timestamp.now() });
}
export function replyToInfoRequest(id, text) {
  return updateDoc(doc(db, REQUESTS, id), { status: "Pending", infoReply: text, infoRepliedAt: Timestamp.now() });
}

// ── REQUEST ACCOUNTS (shared department logins for request.html) ─────────
// Generic coordinator logins with random credentials, deliberately not named
// after departments — any of them can file a request for any department.
// Each is a normal Firebase Auth account + roles/{uid} {role:'coordinator'}.
// The credentials are ALSO stored (plain text, request_accounts/{uid}) so an
// admin can look them up and re-export the sheet later; that collection is
// admin-only in firestore.rules, and it is deliberately NOT in team_members,
// which every signed-in user could otherwise read.
const REQUEST_ACCOUNTS = "request_accounts";
export const REQUEST_ACCOUNT_DOMAIN = "requests.imc.med.sa";
const CRED_USER_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";                          // no 0/o/1/l/i
const CRED_PASS_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";   // no 0/O/1/l/I

// Rejection sampling so every character is equally likely (no modulo bias).
function randomString(chars, len) {
  const limit = Math.floor(256 / chars.length) * chars.length;
  const out = [];
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      if (b < limit && out.length < len) out.push(chars[b % chars.length]);
    }
  }
  return out.join('');
}

export function generateRequestCredentials() {
  return {
    username: `rq-${randomString(CRED_USER_CHARS, 6)}@${REQUEST_ACCOUNT_DOMAIN}`,
    password: randomString(CRED_PASS_CHARS, 10),
  };
}

export function watchRequestAccounts(callback) {
  return onSnapshot(collection(db, REQUEST_ACCOUNTS), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a, b) => (a.number || 0) - (b.number || 0));
    callback(data);
  }, err => { console.error('watchRequestAccounts:', err.code); callback([]); });
}

// Creates `count` accounts one after another (sequential on purpose — gentler
// on Firebase Auth's signup rate limiting than firing 20 at once), using a
// secondary app instance each time so the admin's own session is untouched.
// Never throws for a single failed account — returns a per-account result
// list so a partial batch is reported honestly instead of lost.
export async function createRequestAccounts({ count, startNumber, createdBy, onProgress }) {
  const results = [];
  for (let i = 0; i < count; i++) {
    const number = startNumber + i;
    let created = null, lastErr = null;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const { username, password } = generateRequestCredentials();
      const secondaryApp = initializeApp(firebaseConfig, `reqacct-${Date.now()}-${i}-${attempt}`);
      try {
        const secondaryAuth = getAuth(secondaryApp);
        const cred = await createUserWithEmailAndPassword(secondaryAuth, username, password);
        created = { uid: cred.user.uid, username, password };
        await signOut(secondaryAuth);
      } catch (e) {
        lastErr = e;
        if (e.code !== 'auth/email-already-in-use') break; // only a username collision is worth retrying
      } finally {
        await deleteApp(secondaryApp);
      }
    }
    if (!created) {
      results.push({ ok: false, number, error: lastErr?.message || 'Could not create account' });
    } else {
      try {
        await setDoc(doc(db, "roles", created.uid), { role: "coordinator", requestAccount: true });
        await setDoc(doc(db, REQUEST_ACCOUNTS, created.uid), {
          number, label: `Request User ${String(number).padStart(2, '0')}`,
          username: created.username, password: created.password,
          createdBy: createdBy || '', createdAt: Timestamp.now(),
        });
        results.push({ ok: true, number, label: `Request User ${String(number).padStart(2, '0')}`, username: created.username, password: created.password });
      } catch (e) {
        results.push({ ok: false, number, error: `Auth account ${created.username} was created but saving it failed: ${e.message}` });
      }
    }
    if (onProgress) onProgress(i + 1, count);
  }
  return results;
}

// Revokes access immediately (the login flow blocks anyone with no roles doc)
// and removes the stored credentials. The raw Firebase Auth user stays —
// client code can only delete the currently signed-in user — so for full
// removal also delete it in Firebase Console → Authentication.
export async function deleteRequestAccount(uid) {
  await deleteDoc(doc(db, "roles", uid));
  await deleteDoc(doc(db, REQUEST_ACCOUNTS, uid));
}

// One-time migration for requests created before the accept/reject workflow
// existed: they only ever had a boolean `done`. A fulfilled legacy request is
// assumed to have been accepted and executed; mirrors migrateLegacyLeadStatuses().
export async function migrateLegacyRequestStatuses() {
  const snap = await getDocs(collection(db, REQUESTS));
  const targets = snap.docs.filter(d => d.data().status === undefined);
  await Promise.all(targets.map(d =>
    updateDoc(doc(db, REQUESTS, d.id), { status: d.data().done ? "Accepted" : "Pending" })
  ));
  return { migrated: targets.length };
}

// ── MARKETING ACTIONS (executive/marketing action-item tracker) ──────────
// Action items agreed between executive leadership and marketing in meetings.
// Optionally linked to a real `initiatives` document once the action becomes
// actual campaign work — see admin.html's "auto-create linked initiative"
// checkbox and linkedInitiativeId/linkedInitiativeTitle in docs/DATA_MODEL.md.
export const ACTION_STATUSES = ["Not Started", "In Progress", "Blocked", "Completed"];

export function watchMarketingActions(callback) {
  return onSnapshot(collection(db, MARKETING_ACTIONS), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (a.deadline||'').localeCompare(b.deadline||''));
    callback(data);
  }, err => { console.error('watchMarketingActions:', err.code, '— add Firestore rules for marketing_actions'); callback([]); });
}
export function addMarketingAction(data) {
  return addDoc(collection(db, MARKETING_ACTIONS), { ...data, createdAt: Timestamp.now() });
}
export function updateMarketingAction(id, data) {
  return updateDoc(doc(db, MARKETING_ACTIONS, id), { ...data, updatedAt: Timestamp.now() });
}
export function deleteMarketingAction(id) {
  return deleteDoc(doc(db, MARKETING_ACTIONS, id));
}

// ── SHARED CONSTANTS (used by both admin + portal for consistency) ──────
export const DEPARTMENTS = [
  // Existing — unchanged
  "Women's Health","Cardiology","Children's Health","Diabetes & Chronic",
  "Dermatology & Plastics","Orthopedics","Oncology","General Surgery","General / Brand",
  // Added
  "Internal Medicine","ENT (Otolaryngology)","Ophthalmology","Urology","Neurology",
  "Nephrology","Gastroenterology","Pulmonology","Physiotherapy & Rehabilitation","Dental",
  "Family Medicine","Psychiatry & Mental Health","Nutrition & Dietetics","Home Healthcare",
  "Fertility & IVF","Radiology & Imaging","Emergency Medicine (ER)"
];
export const ENTITIES = ["IMC","Makkah","TFC","JP","RSM"];
export const CHANNELS = ["Instagram","TikTok","Facebook","X","LinkedIn","Snapchat","Print","Multi-channel"];
export const STATUSES = ["Planned","In Production","Ready","Published","Cancelled"];
export const TYPES = ["Campaign","Event","SM Content","Paid Media","Print","Website Update","Physician Video"];
export const PAID_MEDIA_PLATFORMS = ["Social","Search","Programmatic","App"];
export const WEBSITE_UPDATE_TYPES = ["News Article","Department Page Update","Doctor Profile Added","Doctor Profile Removed","Other"];
export const CONTENT_TYPES = ["Post","Reel","Video","Story","Carousel"];
export const PRINT_TYPES = ["Brochure","Sticker","Flyer","Booklet","Signage","Countertop","Backdrop/Rollup"];
export const HEALTH_DAY_CATEGORIES = ["MOH Health Day","Saudi Occasion","Islamic Occasion","IMC Campaign"];

// Explicit colors for the original 9 departments — preserved exactly as before
// so nothing already on screen changes color.
export const DEPT_COLORS = {
  "Women's Health":"#8C1F47","Cardiology":"#992020","Children's Health":"#0E7A55",
  "Diabetes & Chronic":"#4535B0","Dermatology & Plastics":"#9B6000",
  "Orthopedics":"#0F4D99","Oncology":"#8C3200","General Surgery":"#06607A","General / Brand":"#2E3BAA"
};
export const DEPT_BG = {
  "Women's Health":"#FFE8F0","Cardiology":"#FFE8E8","Children's Health":"#E4F8F0",
  "Diabetes & Chronic":"#EEEAFF","Dermatology & Plastics":"#FFF6E0",
  "Orthopedics":"#E4F0FF","Oncology":"#FFF0E4","General Surgery":"#E4F8FF","General / Brand":"#EEF0FF"
};

// Fallback palette for any department NOT in the explicit maps above (all newly
// added departments, and any future ones). A department name is hashed to a
// stable index into this palette, so the same department always gets the same
// color — no manual color entry needed as the list grows.
const DEPT_PALETTE = [
  {t:"#A3266B", bg:"#FCE8F3"}, {t:"#0F7B6C", bg:"#E1F5F0"}, {t:"#B45309", bg:"#FEF3E2"},
  {t:"#5B3FA8", bg:"#F0EBFB"}, {t:"#1D6FA5", bg:"#E5F2FB"}, {t:"#B0234A", bg:"#FCE7EE"},
  {t:"#4D7C0F", bg:"#EEF7E0"}, {t:"#A34B0F", bg:"#FDECE0"}, {t:"#0E6E8C", bg:"#E2F3F8"},
  {t:"#7C3F9E", bg:"#F3E9FA"}, {t:"#9E3F3F", bg:"#FAEAEA"}, {t:"#2A6E4E", bg:"#E4F5EC"},
  {t:"#9E7A0F", bg:"#FBF3DC"}, {t:"#3F5C9E", bg:"#E7EDFB"}, {t:"#8C3F73", bg:"#F7E7F1"},
  {t:"#5C7A2A", bg:"#EEF4E2"}, {t:"#7A3F2A", bg:"#F5E9E2"}
];
function hashDeptName(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) { hash = (hash * 31 + name.charCodeAt(i)) >>> 0; }
  return hash;
}
// Returns {t, bg} for ANY department — explicit map first, hash-based fallback after.
export function getDeptColor(dept) {
  if (!dept) return { t: "#2E3BAA", bg: "#EEF0FF" };
  if (DEPT_COLORS[dept]) return { t: DEPT_COLORS[dept], bg: DEPT_BG[dept] };
  const idx = hashDeptName(dept) % DEPT_PALETTE.length;
  return { t: DEPT_PALETTE[idx].t, bg: DEPT_PALETTE[idx].bg };
}

// ── BUSINESS DEVELOPMENT CARDS ───────────────────────────────────────────
export function watchBdCards(callback) {
  return onSnapshot(collection(db, BD_CARDS),
    snap => { const data=snap.docs.map(d=>({id:d.id,...d.data()})); data.sort((a,b)=>(b.date||'').localeCompare(a.date||'')); callback(data); },
    err  => { console.error('watchBdCards:', err.code, '— add Firestore rules for bd_cards'); callback([]); }
  );
}
export function addBdCard(data) {
  return addDoc(collection(db, BD_CARDS), {...data, createdAt:Timestamp.now()});
}
export function updateBdCard(id, data) {
  return updateDoc(doc(db, BD_CARDS, id), data);
}
export function deleteBdCard(id) {
  return deleteDoc(doc(db, BD_CARDS, id));
}

// ── WELLSPAN PACKAGES ─────────────────────────────────────────────────────
export function watchWellspanPackages(callback) {
  return onSnapshot(collection(db, WELLSPAN_PACKAGES),
    snap => { const data=snap.docs.map(d=>({id:d.id,...d.data()})); data.sort((a,b)=>(a.name||'').localeCompare(b.name||'')); callback(data); },
    err  => { console.error('watchWellspanPackages:', err.code, '— add Firestore rules for wellspan_packages'); callback([]); }
  );
}
export function addWellspanPackage(data) {
  return addDoc(collection(db, WELLSPAN_PACKAGES), {...data, createdAt:Timestamp.now()});
}
export function updateWellspanPackage(id, data) {
  return updateDoc(doc(db, WELLSPAN_PACKAGES, id), data);
}
export function deleteWellspanPackage(id) {
  return deleteDoc(doc(db, WELLSPAN_PACKAGES, id));
}
export const WELLSPAN_ITEM_TYPES = ["Test","Consultation","Service","Vaccine","Imaging","Other"];

// ── LOYALTY CARDS ─────────────────────────────────────────────────────────
export function watchLoyaltyCards(callback) {
  return onSnapshot(collection(db, LOYALTY_CARDS),
    snap => { const data=snap.docs.map(d=>({id:d.id,...d.data()})); data.sort((a,b)=>(a.tierOrder||0)-(b.tierOrder||0)); callback(data); },
    err  => { console.error('watchLoyaltyCards:', err.code, '— add Firestore rules for loyalty_cards'); callback([]); }
  );
}
export function addLoyaltyCard(data) {
  return addDoc(collection(db, LOYALTY_CARDS), {...data, createdAt:Timestamp.now()});
}
export function updateLoyaltyCard(id, data) {
  return updateDoc(doc(db, LOYALTY_CARDS, id), data);
}
export function deleteLoyaltyCard(id) {
  return deleteDoc(doc(db, LOYALTY_CARDS, id));
}

// Sample loyalty cards — used to seed admin on first setup
export const SAMPLE_LOYALTY_CARDS = [
  {
    name:"Sehat Card", tier:"Silver", tierOrder:1,
    price:299, priceLabel:"SAR / year",
    description:"Our entry-level wellness card — the perfect start for proactive health management.",
    color:"#8890A8", bgColor:"#F0F2F7",
    benefits:[
      {text:"Annual checkup — 10 tests (CBC, lipid profile, blood sugar, kidney & liver function)"},
      {text:"10% discount on all outpatient specialist consultations"},
      {text:"Free annual flu vaccination"},
      {text:"Priority appointment booking via dedicated hotline"},
      {text:"Digital health record access via IMC app"},
    ]
  },
  {
    name:"Sehat Plus Card", tier:"Gold", tierOrder:2,
    price:699, priceLabel:"SAR / year",
    description:"Our most popular card — comprehensive coverage for you and your family.",
    color:"#9B6000", bgColor:"#FFF6E0",
    benefits:[
      {text:"Comprehensive annual checkup — 20+ tests including thyroid and vitamin D"},
      {text:"15% discount on all outpatient specialist consultations"},
      {text:"10% discount on procedures and minor surgeries"},
      {text:"1 annual professional dental cleaning"},
      {text:"Free flu + pneumonia vaccinations annually"},
      {text:"VIP waiting area access for all visits"},
      {text:"Priority appointment + same-day slots"},
      {text:"Digital health record access via IMC app"},
    ]
  },
  {
    name:"Sehat Premium Card", tier:"Platinum", tierOrder:3,
    price:1499, priceLabel:"SAR / year",
    description:"Our elite platinum card — executive-level care with the highest level of attention.",
    color:"#00539B", bgColor:"#E4EDFF",
    benefits:[
      {text:"Executive annual checkup — 30+ tests including full cardiac profile and tumor markers"},
      {text:"20% discount on all outpatient services and consultations"},
      {text:"15% discount on all procedures and elective surgeries"},
      {text:"3 specialist consultations fully covered per year"},
      {text:"Annual dermatology assessment + skin care session"},
      {text:"VIP lounge access with concierge service"},
      {text:"Dedicated patient coordinator for all bookings"},
      {text:"Free flu, pneumonia, and shingles vaccines annually"},
      {text:"Free home lab collection for annual checkup"},
      {text:"Family member 10% discount (up to 3 members)"},
    ]
  }
];

// ── LEADS CRM ─────────────────────────────────────────────────────────────
const LEADS = "leads";

// Two-dimension status model:
// contactStatus — mutually exclusive, always sums to 100% of leads.
// outcome — only meaningful once contactStatus is "Reached".
export const CONTACT_STATUSES = ["Untouched", "Reached", "Unreached", "Missed"];
export const OUTCOMES = ["Pending", "Open File", "Follow-up Scheduled", "Booked", "Wrong Number", "Already a Patient", "Closed - Unsuccessful"];

// Reasons captured only when outcome is "Closed - Unsuccessful" — separates
// *why* a lead didn't convert from the fact that it didn't, since the old
// single catch-all outcome value threw that information away.
export const CLOSURE_REASONS = ["Not Interested", "Price/Insurance Objection", "Went Elsewhere", "Wrong Department/Specialty", "Unable to Reach After Multiple Attempts", "Other"];

export const CONTACT_STATUS_COLORS = {
  "Untouched": {bg:"#F0F2F7", t:"#8890A8"},
  "Reached":   {bg:"#D4F0E2", t:"#0D6E44"},
  "Unreached": {bg:"#FFF0D4", t:"#9B5800"},
  "Missed":    {bg:"#FDE4E4", t:"#B0234A"},
};
export const OUTCOME_COLORS = {
  "Pending":                {bg:"#F0F2F7", t:"#8890A8"},
  "Open File":              {bg:"#FFF0D4", t:"#9B5800"},
  "Follow-up Scheduled":    {bg:"#E4EDFF", t:"#1649A3"},
  "Booked":                 {bg:"#D4F0E2", t:"#0D6E44"},
  "Wrong Number":           {bg:"#F5F0E8", t:"#8C6D3F"},
  "Already a Patient":      {bg:"#F3E9FA", t:"#7C3F9E"},
  "Closed - Unsuccessful":  {bg:"#FDE4E4", t:"#B0234A"},
};

export function watchLeads(callback) {
  return onSnapshot(collection(db, LEADS),
    snap => {
      const data = snap.docs.map(d=>({id:d.id,...d.data()}));
      data.sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
      callback(data);
    },
    err => { console.error('watchLeads:', err.code, '— add Firestore rules for leads'); callback([]); }
  );
}
export function addLead(data) {
  return addDoc(collection(db, LEADS), {...data, createdAt:Timestamp.now()});
}
export function updateLead(id, data) {
  return updateDoc(doc(db, LEADS, id), {...data, updatedAt:Timestamp.now()});
}
export function deleteLead(id) {
  return deleteDoc(doc(db, LEADS, id));
}
export async function deleteLeads(ids) {
  for (let i = 0; i < ids.length; i += 400) {
    const batch = writeBatch(db);
    ids.slice(i, i + 400).forEach(id => batch.delete(doc(db, LEADS, id)));
    await batch.commit();
  }
}
// changes = [{ id, data }]. No updatedAt stamp: a bulk re-filing is not someone working on the lead.
export async function updateLeadsInBatches(changes, onProgress) {
  for (let i = 0; i < changes.length; i += 400) {
    const batch = writeBatch(db);
    changes.slice(i, i + 400).forEach(c => batch.update(doc(db, LEADS, c.id), c.data));
    await batch.commit();
    if (onProgress) onProgress(Math.min(i + 400, changes.length), changes.length);
  }
}
export async function bulkAddLeads(leadsArray, onProgress) {
  let done = 0;
  for(const lead of leadsArray) {
    await addDoc(collection(db, LEADS), {...lead, createdAt:Timestamp.now()});
    done++;
    if(onProgress) onProgress(done, leadsArray.length);
  }
  return done;
}

// ── MODERATION INQUIRIES ──────────────────────────────────────────────────
// Recorded like leads but never assigned to an agent. The document id is
// deterministic (phone + day, see inquiry-import.js), so importing the same
// sheet again writes to the same documents instead of creating new ones.
const INQUIRIES = "inquiries";
export function watchInquiries(callback, onError) {
  return onSnapshot(collection(db, INQUIRIES),
    snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    err => { console.error('watchInquiries:', err.code, '— add Firestore rules for inquiries'); if(onError) onError(err); });
}
// writes = [{ id, data, isNew }] — only documents that actually changed.
export async function saveInquiries(writes, onProgress) {
  for (let i = 0; i < writes.length; i += 400) {
    const batch = writeBatch(db);
    writes.slice(i, i + 400).forEach(w => batch.set(doc(db, INQUIRIES, w.id),
      { ...w.data, updatedAt: Timestamp.now(), ...(w.isNew ? { createdAt: Timestamp.now() } : {}) }, { merge: true }));
    await batch.commit();
    if (onProgress) onProgress(Math.min(i + 400, writes.length), writes.length);
  }
  return writes.length;
}
export function deleteInquiry(id) {
  return deleteDoc(doc(db, INQUIRIES, id));
}
// Creates the lead and marks the inquiry as moved, together or not at all. The lead id is derived from
// the inquiry id, so a double click (or two admins) can't make two leads.
export function convertInquiryToLead(inquiryId, lead) {
  const leadId = `inq_${inquiryId}`;
  const batch = writeBatch(db);
  batch.set(doc(db, LEADS, leadId), { ...lead, inquiryId, createdAt: Timestamp.now() });
  batch.set(doc(db, INQUIRIES, inquiryId), { convertedLeadId: leadId, convertedAt: Timestamp.now() }, { merge: true });
  return batch.commit().then(() => leadId);
}
// ── REVENUE ATTRIBUTION ───────────────────────────────────────────────────
// One document per visit month (id = "YYYY-MM"), so uploading a month again replaces it.
// The matched leads carry the amounts too (revenueByMonth / revenueValue), see revenue-attribution.js.
const REVENUE = "revenue_attribution";
export function watchRevenueAttribution(callback, onError) {
  return onSnapshot(collection(db, REVENUE),
    snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    err => { console.error('watchRevenueAttribution:', err.code, '— add Firestore rules for revenue_attribution'); if(onError) onError(err); });
}
async function writeLeadRevenue(leadWrites) {
  for (let i = 0; i < leadWrites.length; i += 400) {
    const batch = writeBatch(db);
    leadWrites.slice(i, i + 400).forEach(w => batch.update(doc(db, LEADS, w.id), { ...w.data, updatedAt: Timestamp.now() }));
    await batch.commit();
  }
}
// The month documents are written first: that is the write that fails if the rules are not published yet,
// and it fails before any lead is touched. Repeating an upload is safe either way.
export async function saveRevenueAttribution(months, leadWrites) {
  const batch = writeBatch(db);
  months.forEach(m => batch.set(doc(db, REVENUE, m.month), { ...m, updatedAt: Timestamp.now() }));
  await batch.commit();
  await writeLeadRevenue(leadWrites);
}
export async function deleteRevenueMonth(month, leadWrites) {
  await writeLeadRevenue(leadWrites);
  await deleteDoc(doc(db, REVENUE, month));
}

// Public-readable counts only (no names, phones or comments) for index.html.
export function setInquiryStats(data) {
  return setDoc(doc(db, "config", "inquiry_stats"), { ...data, updatedAt: Timestamp.now() });
}
export async function getInquiryStats() {
  const snap = await getDoc(doc(db, "config", "inquiry_stats"));
  return snap.exists() ? snap.data() : null;
}

// One-time migration: converts legacy flat `status` (Lead/Open File/Booked/
// Closed) into the new two-field model. Safe to run more than once — only
// acts on leads that still have an old-style status and no contactStatus yet.
const LEGACY_STATUS_MAP = {
  "Lead":      { contactStatus: "Untouched", outcome: "Pending" },
  "Open File": { contactStatus: "Reached",   outcome: "Open File" },
  "Booked":    { contactStatus: "Reached",   outcome: "Booked" },
  "Closed":    { contactStatus: "Reached",   outcome: "Closed - Unsuccessful" },
};
export async function migrateLegacyLeadStatuses() {
  const snap = await getDocs(collection(db, LEADS));
  const legacy = snap.docs.filter(d => d.data().status && !d.data().contactStatus);
  if (!legacy.length) return { migrated: 0 };
  await Promise.all(legacy.map(d => {
    const mapped = LEGACY_STATUS_MAP[d.data().status] || { contactStatus: "Untouched", outcome: "Pending" };
    return updateDoc(doc(db, LEADS, d.id), mapped);
  }));
  return { migrated: legacy.length };
}

// ── PHONE NORMALIZATION ────────────────────────────────────────────────────
// Unifies phone numbers to bare-digits international format (e.g.
// "966539958558", no +, no spaces/dashes) — the format wa.me and tel: links
// need, and the format the Contact History lookup (which matches leads by
// exact phone string) has always silently depended on. Shared by every
// phone-write site: admin.html's manual add/edit form, Excel import, Google
// Sheet import, and call-center.html's edit modal.
// ⚠️ Duplicated in landing.html (not imported) — that page deliberately
// avoids the Firebase SDK entirely for load-time reasons (see its own
// comment block). Mirror any logic change here into that copy too.
// Phones and dates typed on an Arabic keyboard use ٠-٩ (or ۰-۹). `\D` treats those as
// "not a digit", so they must be converted first or the whole number is stripped away.
export function toWesternDigits(raw) {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, c => String(c.charCodeAt(0) - 0x06F0));
}

export function normalizePhone(raw) {
  if (!raw) return '';
  let digits = toWesternDigits(raw).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = '966' + digits.slice(1); // local 0-prefixed (05XXXXXXXX)
  else if (digits.length === 9 && digits.startsWith('5')) digits = '966' + digits; // local, no leading 0
  return digits; // already-international numbers (966..., other country codes) pass through unchanged
}

// One-time migration: normalizes every existing lead's phone number. Safe to
// run more than once — only touches documents whose stored phone differs
// from its normalized form.
export async function normalizeAllLeadPhones() {
  const snap = await getDocs(collection(db, LEADS));
  const updates = snap.docs
    .map(d => ({ id: d.id, phone: d.data().phone }))
    .filter(l => l.phone && normalizePhone(l.phone) !== l.phone);
  await Promise.all(updates.map(l => updateDoc(doc(db, LEADS, l.id), { phone: normalizePhone(l.phone) })));
  return { migrated: updates.length };
}

// One-time correction of lead entities (e.g. a sheet's "جده" → "IMC"). The caller works out
// what each lead's entity should be (lead-sync.js mapEntity) and passes [{ id, entity }];
// only the entity field is written, in chunks.
export async function updateLeadEntities(updates) {
  for(let i = 0; i < updates.length; i += 400) {
    await Promise.all(updates.slice(i, i + 400).map(u => updateDoc(doc(db, LEADS, u.id), { entity: u.entity })));
  }
  return { migrated: updates.length };
}

// One-time correction for a real incident: parseExcelDate() (admin.html)
// used to silently misread 2-digit-year dates (e.g. "8/19/01") as year 2001
// instead of 2026 — corrupting 241 leads' dateCreated on an Excel import.
// Fixed at the source (parseExcelDate now rejects ambiguous 2-digit years
// instead of guessing), but existing corrupted records still need fixing.
// Only ever shifts a "2001-" year prefix to "2026-", preserving month/day —
// safe to run more than once, a no-op once nothing matches.
export async function fixCorruptedLeadYears() {
  const snap = await getDocs(collection(db, LEADS));
  const updates = snap.docs
    .map(d => ({ id: d.id, dateCreated: d.data().dateCreated }))
    .filter(l => l.dateCreated && l.dateCreated.startsWith('2001-'));
  await Promise.all(updates.map(l =>
    updateDoc(doc(db, LEADS, l.id), { dateCreated: l.dateCreated.replace(/^2001-/, '2026-') })
  ));
  return { migrated: updates.length };
}

// ── LEADS ↔ GOOGLE SHEETS (live-read, on-demand sync) ─────────────────────
// Extracts the sheet ID from any normal Google Sheets share URL.
export function parseGoogleSheetId(url) {
  const m = String(url||'').match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : null;
}

// Fetches a sheet's first tab as raw CSV text via Google's public CSV export
// endpoint. Works for any sheet with "Anyone with the link can view" sharing
// — no separate "Publish to web" step needed. This is a one-time fetch, not
// a live connection — call it again (e.g. via a Sync button) to get fresh data.
export async function fetchGoogleSheetCSV(sheetUrlOrId) {
  const sheetId = sheetUrlOrId.includes('/') ? parseGoogleSheetId(sheetUrlOrId) : sheetUrlOrId;
  if (!sheetId) throw new Error('Could not find a valid Google Sheet ID in that link');
  // A link copied from the browser ends in #gid=<tab id>: read THAT tab (without
  // it Google returns the first tab, which silently re-read the wrong data for a
  // link to a second tab). No gid in the link = first tab, as before.
  const gid = (String(sheetUrlOrId).match(/[#?&]gid=(\d+)/) || [])[1];
  const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv${gid ? `&gid=${gid}` : ''}`;
  const res = await fetch(exportUrl);
  if (!res.ok) throw new Error('Could not fetch the sheet — check that link-sharing is set to "Anyone with the link can view"');
  return res.text();
}

// ── LANDING PAGES (admin-built lead-capture pages, public URL via landing.html) ──
// Doc ID = slug — this IS the URL (landing.html?slug=<id>), a single getDoc
// by known ID, no query needed. Deterministic-ID write, per CLAUDE.md rule 6.
// `bodyText` holds raw admin-authored HTML, NOT plain text — it is sanitized
// via DOMPurify at render time (both admin.html's live preview and
// landing.html's public render), never at write time, so a future sanitizer
// upgrade doesn't require re-sanitizing already-stored content.
// `thankYouMessage`/`redirectUrl` (both optional) customize what a visitor
// sees immediately after a successful submission on landing.html.
const LANDING_PAGES = "landing_pages";
export const LANDING_PAGE_STATUSES = ["Draft", "Published"];

export function watchLandingPages(callback) {
  return onSnapshot(collection(db, LANDING_PAGES), snap => {
    const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    data.sort((a,b) => (a.title||'').localeCompare(b.title||''));
    callback(data);
  }, err => { console.error('watchLandingPages:', err.code, '— add Firestore rules for landing_pages'); callback([]); });
}
export function createLandingPage(slug, data) {
  return setDoc(doc(db, LANDING_PAGES, slug), { ...data, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
}
export function saveLandingPage(slug, data) {
  return setDoc(doc(db, LANDING_PAGES, slug), { ...data, updatedAt: Timestamp.now() }, { merge: true });
}
export function deleteLandingPage(slug) {
  return deleteDoc(doc(db, LANDING_PAGES, slug));
}
// One-time fetch, not a live listener — a landing page's content doesn't
// need a socket held open per ad-driven visitor. Used by landing.html only.
export async function getLandingPageBySlug(slug) {
  const snap = await getDoc(doc(db, LANDING_PAGES, slug));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}
export function slugify(title) {
  return String(title||'').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

// ── ANALYTICS SETTINGS (Google Analytics on landing.html) ────────────────
// Public-read (unlike ai_settings/metricool_settings above) — a GA4
// Measurement ID isn't a secret, it's meant to sit in every page's visible
// HTML by design. landing.html reads this while fully unauthenticated, and
// only ever loads the GA script after the visitor accepts the cookie-consent
// banner — see landing.html for that gate.
export async function getAnalyticsSettings() {
  const snap = await getDoc(doc(db, CONFIG, "analytics_settings"));
  return snap.exists() ? snap.data() : {};
}
export function setAnalyticsSettings(data) {
  return setDoc(doc(db, CONFIG, "analytics_settings"), data, { merge: true });
}
export function watchAnalyticsSettings(callback) {
  return onSnapshot(doc(db, CONFIG, "analytics_settings"),
    snap => callback(snap.exists() ? snap.data() : {}),
    err => { console.error('watchAnalyticsSettings:', err.code); callback({}); }
  );
}

// ── DEPARTMENT REVENUE ESTIMATES (ROI fallback) ───────────────────────────
// Stored as config/department_revenue_estimates → { "Cardiology": 1200, ... }
// Used as a fallback when a booked lead has no actual revenueValue entered,
// so campaign ROI always has a number rather than showing "no data."
export async function getDepartmentRevenueEstimates() {
  const snap = await getDoc(doc(db, CONFIG, "department_revenue_estimates"));
  return snap.exists() ? snap.data() : {};
}
export function setDepartmentRevenueEstimates(estimates) {
  return setDoc(doc(db, CONFIG, "department_revenue_estimates"), estimates);
}
export function watchDepartmentRevenueEstimates(callback) {
  return onSnapshot(doc(db, CONFIG, "department_revenue_estimates"),
    snap => callback(snap.exists() ? snap.data() : {}),
    err => { console.error('watchDepartmentRevenueEstimates:', err.code); callback({}); }
  );
}

// ── LEAD AUTOMATION (automatic Google-Sheet sync + assignment) ────────────
// Three small documents, all readable by admins AND agents (the call-center
// page can run the sync too), writable by admins only for the settings:
//   config/lead_automation → the settings an admin controls (sheet link, interval,
//                            default department, AI on/off, auto-assign, excluded agents…)
//   config/lead_sync_state → who is syncing right now (a lease), when the last run
//                            finished, its result, and the "newest row seen" watermark
//   agent_presence/{uid}   → a heartbeat each agent's call-center page writes, so the
//                            sync knows who is online to receive leads
export function watchLeadAutomation(callback) {
  return onSnapshot(doc(db, CONFIG, "lead_automation"),
    snap => callback(snap.exists() ? snap.data() : null),
    err => { console.error('watchLeadAutomation:', err.code); callback(null); });
}
export function saveLeadAutomation(patch, updatedBy) {
  return setDoc(doc(db, CONFIG, "lead_automation"), { ...patch, updatedBy: updatedBy || '', updatedAt: Timestamp.now() }, { merge: true });
}
export function watchLeadSyncState(callback) {
  return onSnapshot(doc(db, CONFIG, "lead_sync_state"),
    snap => callback(snap.exists() ? snap.data() : null),
    err => { console.error('watchLeadSyncState:', err.code); callback(null); });
}

// A lease, taken in a transaction so two browsers can never both think they
// hold it. Refuses if someone else's lease is still live, or (unless the caller
// is forcing) if a run finished less than minIntervalMs ago — checked HERE, not
// just in the page, because ten open tabs would otherwise each sync every minute.
export async function acquireLeadSyncLock({ runnerId, name, page, leaseMs, minIntervalMs }) {
  const ref = doc(db, CONFIG, "lead_sync_state");
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const d = snap.exists() ? snap.data() : {};
    const now = Date.now();
    if(d.leaseUntil && d.leaseUntil > now && d.holderRunnerId !== runnerId) return { acquired: false, reason: 'busy', holder: d.holderName || '' };
    if(minIntervalMs && d.lastRunAt && now - d.lastRunAt < minIntervalMs) return { acquired: false, reason: 'recent' };
    tx.set(ref, { holderRunnerId: runnerId, holderName: name || '', holderPage: page || '', leaseUntil: now + leaseMs, runStartedAt: now }, { merge: true });
    return { acquired: true, state: d };
  });
}
// Releases the lease and records the outcome. The watermark only moves when
// the run produced one (a failed run must not advance it).
// `watermarks` = { [sheetKey]: ms }, one per sheet; it is deep-merged, so a sheet that
// failed this time keeps its old value. watermarkMs/watermarkSheet are the legacy
// single-sheet pair (the FIRST sheet), still written so a not-yet-refreshed page keeps working.
export function finishLeadSyncRun({ runnerId, result, watermarkMs, watermarkSheet, watermarks }) {
  const patch = { holderRunnerId: null, leaseUntil: 0, lastRunAt: Date.now(), lastResult: result };
  if(Number.isFinite(watermarkMs)) { patch.watermarkMs = watermarkMs; patch.watermarkSheet = watermarkSheet || ''; }
  if(watermarks && Object.keys(watermarks).length) patch.watermarks = watermarks;
  return setDoc(doc(db, CONFIG, "lead_sync_state"), patch, { merge: true });
}

export function setAgentPresence(uid, data) {
  return setDoc(doc(db, "agent_presence", uid), { name: data.name || '', page: data.page || '', lastSeen: Date.now() });
}
export function watchAgentPresence(callback) {
  return onSnapshot(collection(db, "agent_presence"),
    snap => callback(snap.docs.map(d => ({ uid: d.id, ...d.data() }))),
    err => { console.error('watchAgentPresence:', err.code); callback([]); });
}

// ── DIAGNOSTICS (read-only helpers for admin.html's Settings → System health check) ──
// Which of these collections can THIS login read? One document each, so it costs a handful of reads.
// → { collection: 'ok' | <Firestore error code, e.g. 'permission-denied', 'resource-exhausted'> }
export async function diagProbeCollections(names) {
  const out = {};
  await Promise.all(names.map(async n => {
    try { await getDocs(query(collection(db, n), limit(1))); out[n] = 'ok'; }
    catch (e) { out[n] = e.code || e.message || 'error'; }
  }));
  return out;
}
// Firestore shows a save at once and sends it in the background. true = everything this browser saved has
// reached the server; false = something is still stuck after `ms` (refused by the rules, quota, or no connection).
export async function diagPendingWrites(ms) {
  try { return await Promise.race([waitForPendingWrites(db).then(() => true), new Promise(r => setTimeout(() => r(false), ms))]); }
  catch (e) { return false; }
}
// Every login's role (the admin may read them all).
export async function diagGetRoles() {
  const snap = await getDocs(collection(db, "roles"));
  return snap.docs.map(d => ({ uid: d.id, ...d.data() }));
}
// A REAL save, checked at the server: merge a marker field into config/lead_sync_state (admins and agents may write
// it; nothing reads this field), read it back FROM THE SERVER, then clear it. A local-only write would fail the read-back.
// A save that gets NO answer is reported too (timeoutMs): when Firestore's quota is used up it does not refuse
// writes, it silently retries them forever — which is exactly why Save buttons seem to do nothing.
export async function diagWriteRoundTrip(timeoutMs = 12000) {
  const ref = doc(db, CONFIG, "lead_sync_state"), t0 = performance.now(), mark = Date.now();
  const elapsed = () => Math.round(performance.now() - t0);
  const attempt = (async () => {
    try {
      await setDoc(ref, { diagPingAt: mark }, { merge: true });
      const back = await getDocFromServer(ref);
      const ok = back.exists() && back.data().diagPingAt === mark;
      await setDoc(ref, { diagPingAt: null }, { merge: true });
      return ok ? { ok: true, ms: elapsed() } : { ok: false, ms: elapsed(), detail: 'The save was accepted on this computer, but the server did not return it.' };
    } catch (e) {
      return { ok: false, ms: elapsed(), error: e.code || e.message || 'error' };
    }
  })();
  const timeout = new Promise(r => setTimeout(() => r({ ok: false, ms: elapsed(), timedOut: true, detail: `The server gave no answer to a save within ${Math.round(timeoutMs / 1000)} seconds. Firestore keeps retrying such a save in the background, so the Save button looks dead. The usual cause is an exhausted Firebase quota (see the console messages), otherwise a blocked or very poor connection.` }), timeoutMs));
  return Promise.race([attempt, timeout]);
}
// Time to read one tiny document from the server.
export async function diagReadLatency() {
  const t0 = performance.now();
  try { await getDocFromServer(doc(db, CONFIG, "access_gate")); } catch (e) { /* the timing is still meaningful */ }
  return Math.round(performance.now() - t0);
}

// ── ENTITY PROFILES (admin-only; the monthly planner's knowledge of each entity) ──
// Stored as ONE document, config/entity_profiles → { profiles: { "<entity name>": {...} } },
// keyed by entity NAME because that's how every other collection references an
// entity. A separate admin-only document rather than fields on `entities`,
// because `entities` is public-read (the portal lists them) and these briefs —
// competitors, constraints, partnerships — are internal strategy.
// Saved with a deep merge so editing one entity never overwrites another's.
export function watchEntityProfiles(callback) {
  return onSnapshot(doc(db, CONFIG, "entity_profiles"),
    snap => callback(snap.exists() ? (snap.data().profiles || {}) : {}),
    err => { console.error('watchEntityProfiles:', err.code); callback({}); }
  );
}
export function saveEntityProfile(entityName, profile, updatedBy) {
  return setDoc(doc(db, CONFIG, "entity_profiles"),
    { profiles: { [entityName]: { ...profile, updatedBy: updatedBy || '', updatedAt: Timestamp.now() } } },
    { merge: true });
}

// ── PUBLIC LEAD STATS (aggregated, no PII) ────────────────────────────────
// Written by the admin app whenever leads change (see admin.html). Stored
// separately from the leads collection itself so the public portal never
// needs read access to individual names/phone numbers — only this
// pre-computed, aggregate-only snapshot.
export async function getLeadStats() {
  const snap = await getDoc(doc(db, CONFIG, "lead_stats"));
  return snap.exists() ? snap.data() : null;
}
export function setLeadStats(stats) {
  return setDoc(doc(db, CONFIG, "lead_stats"), { ...stats, updatedAt: Timestamp.now() });
}
export function watchLeadStats(callback) {
  return onSnapshot(doc(db, CONFIG, "lead_stats"),
    snap => callback(snap.exists() ? snap.data() : null),
    err => { console.error('watchLeadStats:', err.code); callback(null); }
  );
}

// ── METRICOOL SETTINGS (admin-only) ───────────────────────────────────────
// Stored as config/metricool_settings → { apiToken, userId, blogId }
// Same sensitivity as config/ai_settings — the raw token is visible to
// anyone with admin login and dev tools open. Firestore rule for this
// document must be authenticated-read/write only (see ARCHITECTURE.md).
export async function getMetricoolSettings() {
  const snap = await getDoc(doc(db, CONFIG, "metricool_settings"));
  return snap.exists() ? snap.data() : { apiToken: '', userId: '', blogId: '' };
}
export function setMetricoolSettings(data) {
  return setDoc(doc(db, CONFIG, "metricool_settings"), data, { merge: true });
}
export function watchMetricoolSettings(callback) {
  return onSnapshot(doc(db, CONFIG, "metricool_settings"),
    snap => callback(snap.exists() ? snap.data() : { apiToken: '', userId: '', blogId: '' }),
    // A failed READ (permission-denied, resource-exhausted/quota, offline…) must not look like "never connected":
    // _readError tells the admin page which it is.
    err => { console.error('watchMetricoolSettings:', err.code); callback({ apiToken: '', userId: '', blogId: '', _readError: err.code || 'error' }); }
  );
}

// ── PUBLIC METRICOOL STATS (aggregated social performance, no PII) ───────
// Written by admin.html's "Sync Now" action. Stored separately from the
// raw Metricool token so the public portal never needs the credential —
// only this pre-computed snapshot. Shape:
//   { updatedAt, series: { <seriesKey>: [{date, value, source}] } }
// where seriesKey is e.g. "instagram_reach", "linkedin_followers", and
// source is "metricool" (auto-synced) or "manual" (admin override for
// that month — see docs/DATA_MODEL.md).
export async function getMetricoolStats() {
  const snap = await getDoc(doc(db, CONFIG, "metricool_stats"));
  return snap.exists() ? snap.data() : null;
}
export function setMetricoolStats(stats) {
  return setDoc(doc(db, CONFIG, "metricool_stats"), { ...stats, updatedAt: Timestamp.now() });
}
export function watchMetricoolStats(callback) {
  return onSnapshot(doc(db, CONFIG, "metricool_stats"),
    snap => callback(snap.exists() ? snap.data() : null),
    err => { console.error('watchMetricoolStats:', err.code); callback(null); }
  );
}

// Shared between admin.html (which syncs+edits these series) and index.html
// (which only ever reads them) so the aggregation rule for "what number do
// we show for this month" can never drift between the two pages.
export const METRICOOL_SERIES = {
  instagram_reach:           { label:'Instagram Reach',           network:'Instagram', agg:'sum' },
  instagram_engagement_rate: { label:'Instagram Engagement Rate', network:'Instagram', agg:'avg', isPercent:true },
  instagram_likes:           { label:'Instagram Likes',           network:'Instagram', agg:'sum' },
  instagram_comments:        { label:'Instagram Comments',        network:'Instagram', agg:'sum' },
  instagram_reel_views:      { label:'Instagram Reel Views',      network:'Instagram', agg:'sum' },
  instagram_followers:       { label:'Instagram Followers',       network:'Instagram', agg:'last' },
  tiktok_video_views:        { label:'TikTok Views',              network:'TikTok',    agg:'sum' },
  linkedin_impressions:      { label:'LinkedIn Impressions',      network:'LinkedIn',  agg:'sum' },
  linkedin_followers:        { label:'LinkedIn Followers',        network:'LinkedIn',  agg:'last' },
  twitter_followers:         { label:'X Followers',               network:'X',         agg:'last' },
};

// Derives one display number for a series+month from a metricool_stats doc:
// a manual override (if any) wins outright; otherwise sum/average/latest of
// Metricool-sourced points, per that series' aggregation rule. Returns null
// if there's no data at all for that month.
export function metricoolMonthlyValue(stats, seriesKey, period) {
  const def = METRICOOL_SERIES[seriesKey];
  const pts = ((stats?.series?.[seriesKey])||[]).filter(p => p.date.startsWith(period));
  const manual = pts.find(p => p.source === 'manual');
  if(manual) return manual.value;
  const auto = pts.filter(p => p.source !== 'manual');
  if(!auto.length) return null;
  if(def.agg === 'sum') return auto.reduce((s,p)=>s+p.value,0);
  if(def.agg === 'avg') return auto.reduce((s,p)=>s+p.value,0)/auto.length;
  if(def.agg === 'last') return auto[auto.length-1].value;
  return null;
}
