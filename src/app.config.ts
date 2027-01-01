// app.config v8 (latest): + /api/friends/list and /api/friends/edit (Friends.ts - player directory). Before: // app.config v7 (latest): + POST /api/wallet/report and /api/wallet/statement (Wallet.ts - the server keeps every coin move of a player as a bank-style record). Before:
// // app.config v6 (latest): + POST /api/declaration (saves the BEFORE YOU PLAY acceptance). Before: app.config v5 (replaces src/app.config.ts) - same as before + SOLD PRIVATE TABLES: "lobby_room" (online list + invites) and the /table/... doors.
import {
  defineServer,
  defineRoom,
  monitor,
  playground,
  createRouter,
  createEndpoint,
  matchMaker,
} from "colyseus";
import express from "express";

/**
 * Import your Room files
 */
import { MyRoom, TABLE_CODES } from "./rooms/MyRoom.js";
import { LobbyRoom, ensureOwnedRoom, roomIsFull, roomInfo } from "./rooms/LobbyRoom.js";
import { walletReport, walletStatement } from "./Wallet.js";
import { friendsList, friendsEdit } from "./Friends.js";
import {
  ready, verifyToken, getOwned, getByNo, isActive, normNo, setPassword, okPassword, newPassword, grantTable, findUserByEmail, okCustomNo, numberFree, changeNumber,
  checkPassword, lockedLeftMs, lockKeys, issueTicket, saveDeclaration, DECLARATION_VERSION,
} from "./PrivateTables.js";

const ADMIN_FAILS = new Map<string, { n: number; until: number }>(); // wrong ADMIN_KEY tries per address
const json = express.json({ limit: "4kb" });
const jsonBig = express.json({ limit: "64kb" }); // v7: coin events (up to 50 at once)
const bad = (res: any, err: string, extra: any = {}) => res.json({ ok: false, err, ...extra });
const ipOf = (req: any) => String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();

const server = defineServer({

  /**
   * v5: SAFE MATCHING
   * - SOLO players only meet SOLO players, PARTNERS only meet PARTNERS
   * - CLASSIC PRO only meets CLASSIC PRO
   * - the same entry stake and target score only (nobody is seated at a table with a different stake)
   * - tables made with a 4-digit code are PRIVATE (see MyRoom.ts), so Quick Match never joins them
   */
  rooms: {
    my_room: defineRoom(MyRoom).filterBy(["mode", "format", "stakeCoins", "targetScore"]),
    lobby_room: defineRoom(LobbyRoom), // v2: who is online + table invites
  },

  routes: createRouter({
    api_hello: createEndpoint("/api/hello", { method: "GET" }, async (ctx) => {
      return { message: "Hello World" };
    }),
  }),

  express: (app) => {

    app.get("/hi", (req, res) => {
      res.send("It's time to kick ass and chew bubblegum!");
    });

    // JOIN TABLE by 4-digit code: Unity asks "/find/1458" and gets the live table back
    app.get("/find/:code", async (req, res) => {
      try {
        const code = String(req.params.code);
        let rooms: any[] = await matchMaker.query({ name: "my_room" });
        let r = rooms.find((x: any) => x.metadata && x.metadata.tableCode === code);
        if (!r) {
          // private tables are found through the code list
          const roomId = TABLE_CODES.get(code);
          if (roomId) {
            rooms = await matchMaker.query({ roomId });
            r = rooms[0];
          }
        }
        if (!r) return res.json({ found: false });
        res.json({ found: true, roomId: r.roomId, full: r.clients >= r.maxClients, ...r.metadata });
      } catch (e) {
        console.log("[/find] error: " + e);
        res.json({ found: false });
      }
    });

    // ================= v6: BEFORE YOU PLAY declaration =================
    app.post("/api/declaration", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const b = req.body || {};
        const v = await verifyToken(b.idToken); if (!v) return bad(res, "LOGIN");
        if (String(b.version) !== DECLARATION_VERSION) return bad(res, "VERSION");
        const ok = await saveDeclaration(v.uid, v.name, v.anon, { version: b.version, hash: b.hash, app: b.app, device: b.device, os: b.os, lang: b.lang, ip: ipOf(req), ua: String(req.headers["user-agent"] || "") });
        if (!ok) return bad(res, "ERROR");
        console.log("[DECLARATION] accepted by " + v.uid + " v" + DECLARATION_VERSION);
        res.json({ ok: true });
      } catch (e) { console.log("[/api/declaration] " + e); bad(res, "ERROR"); }
    });

    // ================= v7: COIN RECORD (Phase 2, step A) =================
    app.post("/api/wallet/report", jsonBig, async (req, res) => {
      try { const r = await walletReport(req.body && req.body.idToken, req.body && req.body.events); res.json(r); }
      catch (e) { console.log("[/api/wallet/report] " + e); bad(res, "ERROR"); }
    });
    app.post("/api/wallet/statement", json, async (req, res) => {
      try { const r = await walletStatement(req.body && req.body.idToken, req.body && req.body.limit); res.json(r); }
      catch (e) { console.log("[/api/wallet/statement] " + e); bad(res, "ERROR"); }
    });

    // ================= v8: PLAYER DIRECTORY (people you played with) =================
    app.post("/api/friends/list", json, async (req, res) => {
      try { res.json(await friendsList(req.body && req.body.idToken)); }
      catch (e) { console.log("[/api/friends/list] " + e); bad(res, "ERROR"); }
    });
    app.post("/api/friends/edit", json, async (req, res) => {
      try { res.json(await friendsEdit(req.body && req.body.idToken, req.body && req.body.id, req.body && req.body.action)); }
      catch (e) { console.log("[/api/friends/edit] " + e); bad(res, "ERROR"); }
    });

    // ================= v2: SOLD PRIVATE TABLES =================
    // MY TABLE screen: does this login own a table, what is its number, how long is left
    app.post("/table/info", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const v = await verifyToken(req.body && req.body.idToken); if (!v) return bad(res, "LOGIN");
        const rec = await getOwned(v.uid);
        if (!rec) return res.json({ ok: true, anon: v.anon, has: false });
        const open = !!(await ensureOwnedRoom(rec, {}, false));
        res.json({ ok: true, anon: v.anon, has: true, active: isActive(rec), no: rec.no, pw: rec.pw, expiresAt: rec.expiresAt, plan: rec.plan, open, custom: !!rec.custom });
      } catch (e) { console.log("[/table/info] " + e); bad(res, "ERROR"); }
    });

    // ENTER MY TABLE: only the owner. Opens the table if it is not open and gives a one-time ticket.
    app.post("/table/open", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const v = await verifyToken(req.body && req.body.idToken); if (!v) return bad(res, "LOGIN");
        const rec = await getOwned(v.uid);
        if (!rec) return bad(res, "NO_TABLE");
        if (!isActive(rec)) return bad(res, "EXPIRED");
        const roomId = await ensureOwnedRoom(rec, (req.body && req.body.options) || {}, true);
        res.json({ ok: true, roomId, ticket: issueTicket(v.uid, roomId), no: rec.no, ...(await roomInfo(roomId)) });
      } catch (e) { console.log("[/table/open] " + e); bad(res, "ERROR"); }
    });

    // JOIN WITH NUMBER: any logged-in player (guests too) with the right number + password
    app.post("/table/join", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const v = await verifyToken(req.body && req.body.idToken); if (!v) return bad(res, "LOGIN");
        const no = normNo(req.body && req.body.no);
        if (!no) return bad(res, "WRONG");
        const ip = ipOf(req);
        const left = lockedLeftMs(lockKeys(v.uid, no, ip));
        if (left > 0) return bad(res, "LOCKED", { seconds: Math.ceil(left / 1000) });
        const rec = await getByNo(no);
        // same answer for "no such table" and "wrong password" so numbers cannot be tested one by one
        if (!rec || !checkPassword(rec, req.body && req.body.password, v.uid, ip)) {
          if (!rec) checkPassword({ no, ownerUid: "", ownerName: "", plan: "", createdAt: 0, expiresAt: 0, pw: newPassword() + "x" }, req.body && req.body.password, v.uid, ip);
          return bad(res, "WRONG");
        }
        if (!isActive(rec)) return bad(res, "EXPIRED");
        const roomId = await ensureOwnedRoom(rec, {}, false);
        if (!roomId) return bad(res, "NOT_OPEN"); // the owner must enter his table first
        if (await roomIsFull(roomId)) return bad(res, "FULL");
        res.json({ ok: true, roomId, ticket: issueTicket(v.uid, roomId), ...(await roomInfo(roomId)) });
      } catch (e) { console.log("[/table/join] " + e); bad(res, "ERROR"); }
    });

    // owner sets his own password, or asks for a new random one
    app.post("/table/password", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const v = await verifyToken(req.body && req.body.idToken); if (!v) return bad(res, "LOGIN");
        const rec = await getOwned(v.uid);
        if (!rec) return bad(res, "NO_TABLE");
        const pw = req.body && req.body.random ? newPassword() : String((req.body && req.body.password) || "").trim();
        if (!okPassword(pw)) return bad(res, "BAD_PASSWORD");
        await setPassword(rec.no, pw);
        res.json({ ok: true, pw });
      } catch (e) { console.log("[/table/password] " + e); bad(res, "ERROR"); }
    });

    // v2: is this favourite number free? (Buy screen and My Table screen)
    app.post("/table/check", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const v = await verifyToken(req.body && req.body.idToken); if (!v) return bad(res, "LOGIN");
        const no = req.body && req.body.no;
        if (!okCustomNo(no)) return bad(res, "BAD_NUMBER");
        res.json({ ok: true, free: await numberFree(no) });
      } catch (e) { console.log("[/table/check] " + e); bad(res, "ERROR"); }
    });

    // v2: owner picks a favourite number (once, only while his table is closed)
    app.post("/table/number", json, async (req, res) => {
      try {
        if (!ready()) return bad(res, "OFF");
        const v = await verifyToken(req.body && req.body.idToken); if (!v) return bad(res, "LOGIN");
        const rec = await getOwned(v.uid);
        if (!rec) return bad(res, "NO_TABLE");
        if (!isActive(rec)) return bad(res, "EXPIRED");
        const r = await changeNumber(rec, req.body && req.body.no);
        if (r !== "OK") return bad(res, r === "BAD" ? "BAD_NUMBER" : r);
        res.json({ ok: true, no: normNo(req.body.no) });
      } catch (e) { console.log("[/table/number] " + e); bad(res, "ERROR"); }
    });

    // YOU (the seller): make or extend a table by hand - gifts, friends, tests. Needs the secret ADMIN_KEY.
    // body: { email | uid, days, plan, no (optional favourite number, 6-8 digits) }
    app.post("/admin/table/grant", json, async (req, res) => {
      try {
        const key = process.env.ADMIN_KEY || "";
        const ipA = ipOf(req), nowA = Date.now(), fa = ADMIN_FAILS.get(ipA);
        if (fa && fa.until > nowA) return bad(res, "LOCKED", { seconds: Math.ceil((fa.until - nowA) / 1000) }); // too many wrong tries
        if (!key || String(req.headers["x-admin-key"] || "") !== key) {
          const n = (fa ? (fa.until > 0 && fa.until <= nowA ? 0 : fa.n) : 0) + 1;
          ADMIN_FAILS.set(ipA, { n, until: n >= 5 ? nowA + 15 * 60000 : 0 });
          return bad(res, "DENIED");
        }
        ADMIN_FAILS.delete(ipA);
        if (!ready()) return bad(res, "OFF");
        let uid = String((req.body && req.body.uid) || ""), name = "Player";
        if (!uid && req.body && req.body.email) { const u = await findUserByEmail(req.body.email); if (!u) return bad(res, "NO_SUCH_USER"); uid = u.uid; name = u.name; }
        const g = await grantTable(uid, name, Number(req.body && req.body.days), String((req.body && req.body.plan) || "gift"), req.body && req.body.no);
        if (g === "TAKEN") return bad(res, "TAKEN");
        if (!g) return bad(res, "FAILED");
        res.json({ ok: true, created: g.created, no: g.rec.no, pw: g.rec.pw, expiresAt: g.rec.expiresAt });
      } catch (e) { console.log("[/admin/table/grant] " + e); bad(res, "ERROR"); }
    });

    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
    }

    if (process.env.NODE_ENV !== "production") {
      app.use("/", playground());
    }
  }
});

export default server;
