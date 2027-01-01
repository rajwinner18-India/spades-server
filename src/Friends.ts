// Friends v1 - PLAYER DIRECTORY. When a game starts with real players, each player's directory gets the other real players (name, flag, last played, times played together).
// Max 30 names per player: the oldest un-pinned name goes out first. AI chairs are never saved. Stored in Firestore: friends/<uid>/list/<other uid>.
import { getFirestore } from "firebase-admin/firestore";
import { ready, verifyToken } from "./PrivateTables.js";

const MAX_FRIENDS = 30;
const LIMITS = new Map<string, { n: number; until: number }>();
function tooMany(uid: string): boolean {
  const now = Date.now(); const l = LIMITS.get(uid);
  if (!l || l.until < now) { LIMITS.set(uid, { n: 1, until: now + 60000 }); return false; }
  l.n++; return l.n > 40;
}
function cleanName(v: any): string { return String(v || "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, 24) || "Player"; }
function cleanCountry(v: any): string { const s = String(v || "").toUpperCase().replace(/[^A-Z]/g, ""); return s.length === 2 ? s : ""; }
const okId = (v: any) => /^[A-Za-z0-9_-]{6,128}$/.test(String(v || ""));

// called by the table when the first hand is dealt. players = the real (not AI) chairs.
export async function recordPlayedTogether(players: { uid: string; name: string; country?: string }[]): Promise<void> {
  try {
    if (!ready()) return;
    const real = players.filter((p) => p && okId(p.uid) && !String(p.uid).startsWith("dev_"));
    if (real.length < 2) return;
    const db = getFirestore(); const now = Date.now();
    for (const me of real) {
      const col = db.collection("friends").doc(me.uid).collection("list");
      for (const other of real) {
        if (other.uid === me.uid) continue;
        const ref = col.doc(other.uid); const cur = await ref.get();
        const times = cur.exists ? Number((cur.data() || {}).times || 0) + 1 : 1;
        await ref.set({ name: cleanName(other.name), country: cleanCountry(other.country), lastAt: now, times, ...(cur.exists ? {} : { pinned: false, firstAt: now }) }, { merge: true });
      }
      const all = await col.get();
      if (all.size > MAX_FRIENDS) {
        const rows = all.docs.map((d: any) => ({ id: d.id, pinned: !!(d.data() || {}).pinned, lastAt: Number((d.data() || {}).lastAt || 0) })).filter((r: any) => !r.pinned).sort((a: any, b: any) => a.lastAt - b.lastAt);
        for (let i = 0; i < all.size - MAX_FRIENDS && i < rows.length; i++) await col.doc(rows[i].id).delete();
      }
    }
  } catch (e) { console.log("[Friends] record failed: " + e); }
}

export async function friendsList(idToken: any): Promise<any> {
  if (!ready()) return { ok: false, err: "OFF" };
  const who = await verifyToken(idToken); if (!who) return { ok: false, err: "LOGIN" };
  if (tooMany(who.uid)) return { ok: false, err: "SLOW" };
  const q = await getFirestore().collection("friends").doc(who.uid).collection("list").get();
  const list = q.docs.map((d: any) => { const x = d.data() || {}; return { id: d.id, name: String(x.name || "Player"), country: String(x.country || ""), lastAt: Number(x.lastAt || 0), times: Number(x.times || 1), pinned: !!x.pinned }; });
  list.sort((a: any, b: any) => (a.pinned === b.pinned ? b.lastAt - a.lastAt : a.pinned ? -1 : 1));
  return { ok: true, list: list.slice(0, MAX_FRIENDS) };
}

export async function friendsEdit(idToken: any, id: any, action: any): Promise<any> {
  if (!ready()) return { ok: false, err: "OFF" };
  const who = await verifyToken(idToken); if (!who) return { ok: false, err: "LOGIN" };
  if (tooMany(who.uid)) return { ok: false, err: "SLOW" };
  if (!okId(id)) return { ok: false, err: "BAD" };
  const ref = getFirestore().collection("friends").doc(who.uid).collection("list").doc(String(id));
  const cur = await ref.get(); if (!cur.exists) return { ok: true };
  if (action === "remove") await ref.delete();
  else if (action === "pin") await ref.set({ pinned: true }, { merge: true });
  else if (action === "unpin") await ref.set({ pinned: false }, { merge: true });
  else return { ok: false, err: "BAD" };
  return { ok: true };
}
