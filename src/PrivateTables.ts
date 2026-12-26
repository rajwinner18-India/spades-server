// PrivateTables v6 (latest): declaration text version 2 (adds the Top 50 point); old versions stay provable. Before: v5: + saveDeclaration (BEFORE YOU PLAY acceptance kept in Firestore, collection aiDeclarations). Before: PrivateTables v4 (PHASE 1: every join is checked - real Firebase login + Google's "real game from Google Play" proof (App Check), switch CHECK_MODE = off / watch / enforce, join-flood guard). v3 (new file) - SOLD PRIVATE TABLES: login check, long random table number, saved list, password, one-time join tickets.
// The list of sold tables is saved in the online game's Firebase (Firestore collection "ownedTables"); nothing is kept only in memory,
// so a server restart never loses a table you sold. Needs two secret settings on Colyseus Cloud: FIREBASE_SERVICE_ACCOUNT and ADMIN_KEY.
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getAppCheck } from "firebase-admin/app-check";

export interface TableRec {
  no: string;          // XXXX-XXXX-XXXX (12 random letters/numbers, about 60 bits - cannot be guessed)
  ownerUid: string;    // Firebase login id of the buyer
  ownerName: string;
  plan: string;        // "week" | "month" | "year" | "5year" | "gift"
  createdAt: number;   // ms
  expiresAt: number;   // ms
  custom?: boolean;    // v2: true = the owner chose this number himself
  pw: string;          // table password friends need (4-12 letters/numbers), changed by the owner
}

// the room that is currently open for each sold table (table number -> Colyseus room id)
export const OWNED_ROOMS = new Map<string, string>();

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0 O 1 I L - nothing to mix up
const COLL = "ownedTables";
let db: any = null, authSvc: any = null, initTried = false, initOk = false;

export function ready(): boolean {
  if (initTried) return initOk;
  initTried = true;
  try {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT || "";
    if (!raw) { console.log("[PrivateTables] FIREBASE_SERVICE_ACCOUNT is not set - sold tables are switched off"); return false; }
    const cred = readCred(raw);
    if (!cred) { console.log("[PrivateTables] FIREBASE_SERVICE_ACCOUNT could not be read - sold tables are switched off"); return false; }
    const app = getApps().length ? getApps()[0] : initializeApp({ credential: cert(cred) });
    db = getFirestore(app); authSvc = getAuth(app); initOk = true;
    console.log("[PrivateTables] v3 ready - project " + cred.project_id);
  } catch (e) { console.log("[PrivateTables] could not start: " + e); initOk = false; }
  return initOk;
}

// reads the service key even if the host dropped the outer { } or turned the \\n marks into real new lines
export function readCred(raw0: string): any {
  let raw = String(raw0 || "").trim();
  if ((raw.startsWith('"{') && raw.endsWith('}"')) || (raw.startsWith("'{") && raw.endsWith("}'"))) raw = raw.slice(1, -1); // the host may wrap the whole value in quotes
  try { const c = JSON.parse(raw); if (c && c.private_key && c.client_email) { c.private_key = String(c.private_key).replace(/\\n/g, "\n"); return c; } } catch (e) {}
  const pick = (k: string): string => { const m = raw.match(new RegExp('"' + k + '"\\s*:\\s*"([\\s\\S]*?)(?<!\\\\)"')); return m ? m[1] : ""; };
  const c: any = { project_id: pick("project_id"), client_email: pick("client_email"), private_key: pick("private_key").replace(/\\n/g, "\n") };
  return c.project_id && c.client_email && c.private_key.includes("BEGIN PRIVATE KEY") ? c : null;
}

// ---- login check: the phone sends its Firebase login proof, the server asks Google if it is real ----
export async function verifyToken(idToken: any): Promise<{ uid: string; anon: boolean; name: string } | null> {
  try {
    const t = String(idToken || "");
    if (t.length < 100 || t.length > 4000 || !ready()) return null;
    const d: any = await authSvc.verifyIdToken(t);
    if (!d || !d.uid) return null;
    return { uid: String(d.uid), anon: !!(d.firebase && d.firebase.sign_in_provider === "anonymous"), name: String(d.name || "") };
  } catch (e) { return null; }
}

// Firestore says "already exists" as code 6 or in the message
function isDup(e: any): boolean { return !!e && (e.code === 6 || /ALREADY_EXISTS|already exists/i.test(String(e.message || e.code))); }

// ---- table number ----
export function normNo(s: any): string {
  const c = String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (/^[0-9]{6,8}$/.test(c)) return c; // v2: a number the owner chose (6 to 8 digits)
  return c.length === 12 ? c.slice(0, 4) + "-" + c.slice(4, 8) + "-" + c.slice(8) : "";
}
// v2: the owner's own favourite number: digits only, 6 to 8 long (too short for a mobile number)
export function okCustomNo(s: any): boolean { return /^[0-9]{6,8}$/.test(String(s || "").replace(/[\s-]/g, "")); }
export async function numberFree(no: string): Promise<boolean> {
  const n = normNo(no); if (!n || !ready()) return false;
  return !(await db.collection(COLL).doc(n).get()).exists;
}
function randChars(n: number): string {
  let out = "";
  while (out.length < n) {
    const b = randomBytes(n * 2);
    for (const x of b) { if (x < 248 && out.length < n) out += ALPHABET[x % 31]; } // 248 = 8 x 31: every letter equally likely
  }
  return out;
}
export function newNo(): string { const c = randChars(12); return c.slice(0, 4) + "-" + c.slice(4, 8) + "-" + c.slice(8); }
export function newPassword(): string { return randChars(6); }
export function okPassword(p: any): boolean { return /^[A-Za-z0-9]{4,12}$/.test(String(p || "")); }

export function isActive(r: TableRec | null): boolean { return !!r && r.expiresAt > Date.now(); }

// ---- saved list ----
export async function getByNo(no: string): Promise<TableRec | null> {
  const n = normNo(no); if (!n || !ready()) return null;
  const s = await db.collection(COLL).doc(n).get();
  return s.exists ? (s.data() as TableRec) : null;
}
export async function getOwned(uid: string): Promise<TableRec | null> {
  if (!uid || !ready()) return null;
  const q = await db.collection(COLL).where("ownerUid", "==", uid).get();
  let best: TableRec | null = null;
  q.forEach((d: any) => { const r = d.data() as TableRec; if (!best || r.expiresAt > best.expiresAt) best = r; });
  return best;
}
// a buyer's first purchase makes a new table; a later purchase (or a renew) ADDS time to the same table
export async function grantTable(ownerUid: string, ownerName: string, days: number, plan: string, wantNo?: string): Promise<{ rec: TableRec; created: boolean } | "TAKEN" | null> {
  if (!ownerUid || !(days > 0) || days > 3700 || !ready()) return null;
  const ms = Math.round(days * 86400000), now = Date.now();
  const cur = await getOwned(ownerUid);
  if (cur) {
    const from = Math.max(now, cur.expiresAt);
    await db.collection(COLL).doc(cur.no).update({ expiresAt: from + ms, plan });
    return { rec: { ...cur, expiresAt: from + ms, plan }, created: false };
  }
  if (wantNo && okCustomNo(wantNo)) { // v2: the buyer chose his own number
    const rec: TableRec = { no: normNo(wantNo), ownerUid, ownerName: String(ownerName || "Player").slice(0, 24), plan, createdAt: now, expiresAt: now + ms, pw: newPassword(), custom: true };
    try { await db.collection(COLL).doc(rec.no).create(rec); return { rec, created: true }; }
    catch (e: any) { if (isDup(e)) return "TAKEN"; throw e; }
  }
  for (let i = 0; i < 12; i++) {
    const rec: TableRec = { no: newNo(), ownerUid, ownerName: String(ownerName || "Player").slice(0, 24), plan, createdAt: now, expiresAt: now + ms, pw: newPassword() };
    try { await db.collection(COLL).doc(rec.no).create(rec); return { rec, created: true }; } // create() fails if the number exists - then we try another
    catch (e: any) { if (!isDup(e)) throw e; }
  }
  return null;
}
// v2: owner swaps his random number for a favourite one - once only, and only while his table is not open
export async function changeNumber(rec: TableRec, wantNo: string): Promise<"OK" | "TAKEN" | "BAD" | "USED" | "OPEN"> {
  if (!okCustomNo(wantNo) || !ready()) return "BAD";
  if (rec.custom) return "USED";
  if (OWNED_ROOMS.has(rec.no)) return "OPEN";
  const n = normNo(wantNo), nr: TableRec = { ...rec, no: n, custom: true };
  try { await db.collection(COLL).doc(n).create(nr); }
  catch (e: any) { if (isDup(e)) return "TAKEN"; throw e; }
  await db.collection(COLL).doc(rec.no).delete();
  return "OK";
}
export async function setPassword(no: string, pw: string): Promise<boolean> {
  if (!okPassword(pw) || !ready()) return false;
  await db.collection(COLL).doc(normNo(no)).update({ pw: String(pw) });
  return true;
}
export async function findUserByEmail(email: string): Promise<{ uid: string; name: string } | null> {
  try { if (!ready()) return null; const u = await authSvc.getUserByEmail(String(email || "").trim()); return { uid: u.uid, name: u.displayName || "Player" }; } catch (e) { return null; }
}

// ---- password check with a lock after wrong tries ----
const fails = new Map<string, { n: number; until: number; first: number }>();
function failKey(k: string) { let f = fails.get(k); if (!f) { f = { n: 0, until: 0, first: Date.now() }; fails.set(k, f); } return f; }
export function lockedLeftMs(keys: string[]): number {
  let m = 0; const now = Date.now();
  for (const k of keys) { const f = fails.get(k); if (f && f.until > now) m = Math.max(m, f.until - now); }
  return m;
}
export function checkPassword(rec: TableRec, pw: any, who: string, ip: string): boolean {
  const kUser = "u|" + who + "|" + rec.no, kIp = "i|" + ip, kTable = "t|" + rec.no;
  const a = createHash("sha256").update(String(pw || "").trim()).digest(), b = createHash("sha256").update(rec.pw).digest();
  const ok = timingSafeEqual(a, b);
  const now = Date.now();
  if (ok) { fails.delete(kUser); return true; }
  for (const [k, limit, lockMs] of [[kUser, 5, 5 * 60000], [kIp, 20, 10 * 60000], [kTable, 30, 10 * 60000]] as [string, number, number][]) {
    const f = failKey(k);
    if (now - f.first > 10 * 60000) { f.n = 0; f.first = now; }
    f.n++; if (f.n >= limit) { f.until = now + lockMs; f.n = 0; f.first = now; }
  }
  return false;
}
export function lockKeys(who: string, no: string, ip: string) { return ["u|" + who + "|" + no, "i|" + ip, "t|" + no]; }

// ---- one-time join tickets: the only way into a sold table (the server hands one out after login + password, an invite YES, or "enter my table") ----
const tickets = new Map<string, { uid: string; roomId: string; exp: number }>();
export function issueTicket(uid: string, roomId: string): string {
  const t = randomBytes(16).toString("hex");
  tickets.set(t, { uid, roomId, exp: Date.now() + 90000 });
  return t;
}
export function takeTicket(t: any): { uid: string; roomId: string } | null {
  const k = String(t || ""); const e = tickets.get(k);
  if (!e) return null;
  tickets.delete(k);
  return e.exp > Date.now() ? { uid: e.uid, roomId: e.roomId } : null;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, e] of tickets) if (e.exp < now) tickets.delete(k);
  for (const [k, f] of fails) if (f.until < now && now - f.first > 20 * 60000) fails.delete(k);
}, 60000).unref();


// =====================================================================================================
// v4  PHASE 1 - THE JOIN CHECK
// CHECK_MODE (Colyseus Cloud > Environment variables):  off = no check | watch (default) = check + write to the log, nobody is refused
//                                                      | enforce = a player without a real login AND a real-game proof is refused.
// =====================================================================================================
export type CheckMode = "off" | "watch" | "enforce";
export function checkMode(): CheckMode {
  const m = String(process.env.CHECK_MODE || "watch").trim().toLowerCase();
  return m === "enforce" ? "enforce" : m === "off" ? "off" : "watch";
}

// Google's "this is the real game from Google Play" proof (App Check). true = real. Never throws.
export async function verifyAppCheck(tok: any): Promise<boolean> {
  try {
    const t = String(tok || "");
    if (t.length < 100 || t.length > 5000 || !ready()) return false;
    const app = getApps()[0];
    const r: any = await getAppCheck(app).verifyToken(t);
    return !!(r && r.appId);
  } catch (e) { return false; }
}

// join-flood guard: more than 40 tries a minute from one address is refused (a normal player needs 1 to 3)
const JOIN_TRIES = new Map<string, number[]>();
function tooManyTries(ip: string): boolean {
  if (!ip) return false;
  const now = Date.now();
  const a = (JOIN_TRIES.get(ip) || []).filter((x) => now - x < 60000);
  a.push(now); JOIN_TRIES.set(ip, a);
  return a.length > 40;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of JOIN_TRIES) { if (!a.length || now - a[a.length - 1] > 120000) JOIN_TRIES.delete(k); } }, 60000);

// what the log counts (look for lines starting with [CHECK v4] in the Colyseus Cloud logs)
export const CHECK_STATS = { total: 0, loginOk: 0, loginNo: 0, appOk: 0, appNo: 0, wouldBlock: 0, blocked: 0 };

// Called for EVERY join. Returns the VERIFIED player id (taken from the login proof, never from the phone) or throws (enforce mode only).
export async function checkJoin(options: any, ip: string, where: string): Promise<{ uid: string; verified: boolean; login: boolean; app: boolean }> {
  const mode = checkMode();
  if (mode === "off") return { uid: "", verified: false, login: false, app: false };
  if (tooManyTries(ip)) { CHECK_STATS.blocked++; console.log(`[CHECK v4] ${where} TOO MANY TRIES from ${ip}`); throw new Error("TOO MANY TRIES"); }
  const v = await verifyToken(options && options.idToken);
  const hadApp = !!(options && options.appCheck && String(options.appCheck).length > 0);
  const app = hadApp ? await verifyAppCheck(options.appCheck) : false;
  CHECK_STATS.total++; v ? CHECK_STATS.loginOk++ : CHECK_STATS.loginNo++; app ? CHECK_STATS.appOk++ : CHECK_STATS.appNo++;
  const ok = !!v && app;
  console.log(`[CHECK v4] ${where} mode=${mode} login=${v ? "ok" : "NO"} realGame=${app ? "ok" : hadApp ? "INVALID" : "MISSING"} ip=${ip} | totals ${CHECK_STATS.total}: login ok ${CHECK_STATS.loginOk}/no ${CHECK_STATS.loginNo}, realGame ok ${CHECK_STATS.appOk}/no ${CHECK_STATS.appNo}`);
  if (!ok) {
    if (mode === "enforce") {
      CHECK_STATS.blocked++;
      throw new Error(!v ? "NOT ALLOWED" : hadApp ? "FAKE GAME" : "NEEDS CHECK");
    }
    CHECK_STATS.wouldBlock++;
    console.log(`[CHECK v4] ${where} WOULD BE REFUSED in enforce mode (${CHECK_STATS.wouldBlock} so far)`);
  }
  return { uid: v ? v.uid : "", verified: ok, login: !!v, app };
}

// ================= v5: BEFORE YOU PLAY declaration (legal record) =================
export const DECLARATION_VERSION = "2";
export const DECLARATION_TEXTS: { [v: string]: string } = {
  "1": "BEFORE YOU PLAY\n\n1. Computer players (AI) may sit at the table. They can play against you as opponents, and they can play as your partner.\n\n2. Computer players have names and pictures like real players.\n\n3. If you leave, close the app or lose your internet, your seat is kept and a computer player plays it so the game can finish. You can come back any time before the game ends.\n\n4. A computer player can lose a match on your behalf or as your partner.\n\n5. The result of the game stands, including hands played for you by a computer player.",
  "2": "BEFORE YOU PLAY\n\n1. Computer players (AI) may sit at the table. They can play against you as opponents, and they can play as your partner.\n\n2. Computer players have names and pictures like real players.\n\n3. If you leave, close the app or lose your internet, your seat is kept and a computer player plays it so the game can finish. You can come back any time before the game ends.\n\n4. A computer player can lose a match on your behalf or as your partner.\n\n5. The result of the game stands, including hands played for you by a computer player.\n\n6. Top 50 is ranked by matches won in the week, as set out in the Top 50 RULES. The game owner may remove a player from the lists for cheating or a fake account.",
};
// keeps who accepted what, when. aiDeclarations/{uid} = latest acceptance; aiDeclarations/{uid}/log/{auto} = every acceptance (never overwritten)
export async function saveDeclaration(uid: string, name: string, anon: boolean, info: { version: any; hash: any; app: any; device: any; os: any; lang: any; ip: string; ua: string }): Promise<boolean> {
  if (!ready() || !db) return false;
  const ver = String(info.version);
  const DECLARATION_TEXT = DECLARATION_TEXTS[ver];
  if (!DECLARATION_TEXT) return false;
  const crypto = await import("node:crypto");
  const serverHash = crypto.createHash("sha256").update(DECLARATION_TEXT, "utf8").digest("hex");
  const clip = (v: any, n: number) => String(v == null ? "" : v).slice(0, n);
  const rec = {
    uid, name: clip(name, 60), anon: !!anon,
    version: ver, clientVersion: clip(info.version, 10),
    text: DECLARATION_TEXT, textSha256: serverHash, clientSha256: clip(info.hash, 80), textMatches: clip(info.hash, 80) === serverHash,
    acceptedAtMs: Date.now(), acceptedAtIso: new Date().toISOString(),
    app: clip(info.app, 30), device: clip(info.device, 80), os: clip(info.os, 80), lang: clip(info.lang, 30),
    ip: clip(info.ip, 80), userAgent: clip(info.ua, 200),
  };
  const ref = db.collection("aiDeclarations").doc(uid);
  await ref.set(rec);
  await ref.collection("log").add(rec);
  return true;
}
