// LobbyRoom v3 (Phase 1: the join also needs Google's real-game proof when CHECK_MODE = enforce). v2 (new file) - WHO IS ONLINE + TABLE INVITES. Every logged-in phone joins this room once.
// Only the owner of a sold table can see the list of free players and send an invite. A player can switch invites off.
// An invite lives 30 seconds. YES = the server hands the player a one-time ticket for that table; NO / no answer = nothing happens.
import { Room, Client, matchMaker } from "colyseus";
import { randomBytes } from "node:crypto";
import { verifyToken, checkJoin, getOwned, isActive, issueTicket, OWNED_ROOMS, TableRec } from "../PrivateTables.js";

interface Who { uid: string; name: string; country: string; busy: boolean; invitesOn: boolean; ownerUntil: number; ownerOk: boolean; sent: number[]; }
interface Pending { id: string; from: string; to: string; no: string; timer: any; }

// finds the open room of a sold table or opens it (settings are used only when the room is made)
const making = new Map<string, Promise<string>>();
export async function ensureOwnedRoom(rec: TableRec, opt: any = {}, mayCreate = true): Promise<string> {
  const known = OWNED_ROOMS.get(rec.no);
  if (known) { const r = await matchMaker.query({ roomId: known }); if (r && r.length) return known; OWNED_ROOMS.delete(rec.no); }
  if (!mayCreate) return "";
  let p = making.get(rec.no);
  if (!p) {
    p = (async () => {
      const room = await matchMaker.createRoom("my_room", {
        ownedNo: rec.no, ownerUid: rec.ownerUid,
        mode: opt.mode === "beat_and_laugh" ? "beat_and_laugh" : "classic_pro",
        format: opt.format === "partners" ? "partners" : "solo",
        targetScore: Number(opt.targetScore) || 200, stakeCoins: Number(opt.stakeCoins) || 500, tableIdx: Number(opt.tableIdx),
      });
      OWNED_ROOMS.set(rec.no, room.roomId);
      return room.roomId;
    })();
    making.set(rec.no, p);
    p.then(() => making.delete(rec.no), () => making.delete(rec.no));
  }
  return p;
}
// the table's own settings (Solo / Partners, points, entry coins) - sent with every ticket so the phone opens the right table
export async function roomInfo(roomId: string): Promise<any> {
  const r = await matchMaker.query({ roomId });
  const m: any = (r && r.length && r[0].metadata) || {};
  return { tableMode: m.tableMode || "classic_pro", format: m.format === "partners" ? "partners" : "solo", targetScore: Number(m.targetScore) || 200, stakeCoins: Number(m.stakeCoins) || 500 };
}
export async function roomIsFull(roomId: string): Promise<boolean> {
  const r = await matchMaker.query({ roomId });
  return !r || !r.length || r[0].clients >= r[0].maxClients;
}

const INVITE_MS = 30000;
export class LobbyRoom extends Room {
  maxClients = 5000;
  autoDispose = false;
  who = new Map<string, Who>();
  pending = new Map<string, Pending>();

  async onAuth(client: Client, options: any, context?: any) {
    const ip = String((context && (context.ip || (context.headers && (context.headers["x-forwarded-for"] || context.headers["x-real-ip"])))) || "").split(",")[0].trim();
    await checkJoin(options, ip, "lobby"); // v3 (Phase 1): real-game proof too (refuses only in enforce mode)
    const v = await verifyToken(options && options.idToken);
    if (!v) throw new Error("LOGIN REQUIRED");
    return { uid: v.uid };
  }

  onCreate() {
    this.onMessage("profile", (c, m) => {
      const w = this.who.get(c.sessionId); if (!w || !m) return;
      w.name = String(m.name || w.name || "Player").slice(0, 24);
      w.country = String(m.country || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
      if (typeof m.invites === "boolean") w.invitesOn = m.invites;
    });
    this.onMessage("status", (c, m) => { const w = this.who.get(c.sessionId); if (w && m) w.busy = !!m.busy; });

    // owner asks: who can I invite? (up to 40 free players, search by name)
    this.onMessage("list", async (c, m) => {
      const w = this.who.get(c.sessionId); if (!w) return;
      if (!(await this.isOwner(w))) { c.send("players", { ok: false, err: "NO_TABLE" }); return; }
      const q = String((m && m.q) || "").trim().toLowerCase().slice(0, 24);
      const out: any[] = [];
      for (const [sid, x] of this.who) {
        if (sid === c.sessionId) continue;
        if (q && !x.name.toLowerCase().includes(q)) continue;
        out.push({ pid: sid, name: x.name, country: x.country, free: !x.busy && x.invitesOn });
      }
      out.sort((a, b) => (a.free === b.free ? a.name.localeCompare(b.name) : a.free ? -1 : 1));
      c.send("players", { ok: true, total: this.who.size - 1, json: JSON.stringify({ items: out.slice(0, 40) }) }); // sent as text: easiest for the phone to read
    });

    // owner invites one player
    this.onMessage("invite", async (c, m) => {
      const w = this.who.get(c.sessionId); if (!w || !m) return;
      const reply = (state: string, id = "") => { try { c.send("invite_state", { id, state }); } catch (e) {} };
      if (!(await this.isOwner(w))) return reply("no_table");
      const rec = await getOwned(w.uid); if (!isActive(rec)) return reply("no_table");
      const tSid = String(m.pid || ""), t = this.who.get(tSid), tc = this.clients.find((x) => x.sessionId === tSid);
      if (!t || !tc || tSid === c.sessionId) return reply("gone");
      if (t.busy) return reply("busy");
      if (!t.invitesOn) return reply("off");
      const now = Date.now(); w.sent = w.sent.filter((x) => now - x < 60000);
      if (w.sent.length >= 10) return reply("slow_down");
      for (const p of this.pending.values()) if (p.from === c.sessionId && p.to === tSid) return reply("already");
      let roomId = "";
      try { roomId = await ensureOwnedRoom(rec!, {}, false); } catch (e) {}
      if (!roomId) return reply("open_table_first"); // the owner must enter his table once; then friends can be invited
      if (await roomIsFull(roomId)) return reply("full");
      w.sent.push(now);
      const id = randomBytes(8).toString("hex");
      const timer = setTimeout(() => this.finish(id, "expired"), INVITE_MS);
      this.pending.set(id, { id, from: c.sessionId, to: tSid, no: rec!.no, timer });
      try { tc.send("invite", { id, from: w.name, ms: INVITE_MS }); } catch (e) {}
      reply("sent", id);
    });

    // the invited player taps YES or NO
    this.onMessage("invite_answer", async (c, m) => {
      const p = m ? this.pending.get(String(m.id || "")) : undefined;
      if (!p || p.to !== c.sessionId) return;
      if (!m.yes) { this.finish(p.id, "declined"); return; }
      const w = this.who.get(c.sessionId); if (!w) return;
      try {
        const rec = await getOwned(this.who.get(p.from)?.uid || "");
        const roomId = rec && isActive(rec) ? await ensureOwnedRoom(rec, {}, false) : "";
        if (!roomId) { this.finish(p.id, "closed"); return; }
        if (await roomIsFull(roomId)) { this.finish(p.id, "full"); return; }
        const ticket = issueTicket(w.uid, roomId);
        try { c.send("invite_go", { roomId, ticket, ...(await roomInfo(roomId)) }); } catch (e) {}
        this.finish(p.id, "accepted");
      } catch (e) { this.finish(p.id, "closed"); }
    });
  }

  async isOwner(w: Who): Promise<boolean> {
    const now = Date.now();
    if (w.ownerUntil > now) return w.ownerOk;
    const rec = await getOwned(w.uid);
    w.ownerOk = isActive(rec); w.ownerUntil = now + 60000;
    return w.ownerOk;
  }

  finish(id: string, state: string) {
    const p = this.pending.get(id); if (!p) return;
    clearTimeout(p.timer); this.pending.delete(id);
    const f = this.clients.find((x) => x.sessionId === p.from), t = this.clients.find((x) => x.sessionId === p.to);
    try { if (f) f.send("invite_state", { id, state }); } catch (e) {}
    if (state === "expired" || state === "closed" || state === "full") { try { if (t) t.send("invite_end", { id, state }); } catch (e) {} }
  }

  onJoin(client: Client, options: any) {
    const a: any = (client as any).auth || {};
    this.who.set(client.sessionId, {
      uid: String(a.uid || ""), name: String((options && options.name) || "Player").slice(0, 24),
      country: String((options && options.country) || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2),
      busy: false, invitesOn: !options || options.invites !== false, ownerUntil: 0, ownerOk: false, sent: [],
    });
  }

  onLeave(client: Client) {
    this.who.delete(client.sessionId);
    for (const p of [...this.pending.values()]) if (p.from === client.sessionId || p.to === client.sessionId) this.finish(p.id, "gone");
  }
}
