// Wallet v1 - SERVER COIN RECORD (Phase 2, step A = "mirror"). Every coin move a phone makes (bet, win, refund, penalty, daily reward, welcome gift ...) is sent here
// with the player's login proof and saved on OUR server (Firestore: wallets/<uid>/ledger/<event id>). The phone still keeps the balance in this step; the server keeps the bank-style record
// and can show a statement. A repeated send of the same event never doubles it. Step B (later, only on Ravi's yes): the server holds the balance itself.
import { getFirestore } from "firebase-admin/firestore";
import { ready, verifyToken } from "./PrivateTables.js";

const LIMITS = new Map<string, { n: number; until: number }>(); // per login: 40 calls a minute
function tooMany(uid: string): boolean {
  const now = Date.now(); const l = LIMITS.get(uid);
  if (!l || l.until < now) { LIMITS.set(uid, { n: 1, until: now + 60000 }); return false; }
  l.n++; return l.n > 40;
}
function isDup(e: any): boolean { return !!e && (e.code === 6 || /ALREADY_EXISTS|already exists/i.test(String(e.message || e.code))); }
function whole(v: any): number | null { const n = Number(v); return Number.isFinite(n) && Math.abs(n) <= 2000000000 ? Math.round(n) : null; }

function clean(e: any): any | null {
  if (!e || typeof e !== "object") return null;
  const id = String(e.id || ""); if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null;
  const ts = Number(e.ts); if (!Number.isFinite(ts) || ts < 1500000000000 || ts > 4000000000000) return null;
  const amount = whole(e.amount), before = whole(e.before), after = whole(e.after);
  if (amount === null || before === null || after === null) return null;
  const kind = String(e.kind || "").replace(/[^A-Za-z0-9 +&().,:'\/_-]/g, " ").trim().slice(0, 60);
  if (!kind) return null;
  return { id, ts: Math.round(ts), kind, amount, before, after };
}

export async function walletReport(idToken: any, events: any): Promise<{ ok: boolean; err?: string; saved?: number }> {
  if (!ready()) return { ok: false, err: "OFF" };
  const who = await verifyToken(idToken); if (!who) return { ok: false, err: "LOGIN" };
  if (tooMany(who.uid)) return { ok: false, err: "SLOW" };
  if (!Array.isArray(events) || events.length === 0 || events.length > 50) return { ok: false, err: "BAD" };
  const list = events.map(clean).filter((x: any) => x).sort((a: any, b: any) => a.ts - b.ts);
  if (list.length === 0) return { ok: false, err: "BAD" };
  const db = getFirestore(); const wref = db.collection("wallets").doc(who.uid);
  let saved = 0;
  for (const e of list) {
    try { await wref.collection("ledger").doc(e.id).create({ ...e, source: "phone", receivedAt: Date.now() }); saved++; }
    catch (err) { if (!isDup(err)) throw err; }
  }
  const last = list[list.length - 1];
  const cur = await wref.get(); const lastAt = cur.exists ? Number((cur.data() || {}).lastAt || 0) : 0;
  if (!cur.exists) await wref.set({ createdAt: Date.now(), anon: who.anon, name: who.name }, { merge: true });
  if (last.ts >= lastAt) await wref.set({ lastReported: last.after, lastKind: last.kind, lastAt: last.ts, updatedAt: Date.now(), source: "phone-mirror" }, { merge: true });
  return { ok: true, saved };
}

export async function walletStatement(idToken: any, limit: any): Promise<any> {
  if (!ready()) return { ok: false, err: "OFF" };
  const who = await verifyToken(idToken); if (!who) return { ok: false, err: "LOGIN" };
  if (tooMany(who.uid)) return { ok: false, err: "SLOW" };
  const n = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 50)));
  const db = getFirestore(); const wref = db.collection("wallets").doc(who.uid);
  const q = await wref.collection("ledger").orderBy("ts", "desc").limit(n).get();
  const entries = q.docs.map((d: any) => { const x = d.data(); return { ts: x.ts, kind: x.kind, amount: x.amount, before: x.before, after: x.after }; });
  const w = await wref.get(); const balance = w.exists && (w.data() || {}).lastReported !== undefined ? Number((w.data() || {}).lastReported) : -1;
  return { ok: true, balance, entries };
}
