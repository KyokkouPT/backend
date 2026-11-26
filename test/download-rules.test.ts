import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { encodeBencode } from "../src/lib/bencode.js";
import { signDownHash } from "../src/lib/downhash.js";
import { createTestContext, login, setCookieValues, type TestContext, type LoggedIn } from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;
let torrentId: number;
let rssUrl: string;
let signedUrl: string;
beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue");
  const torrent = await ctx.db.selectFrom("torrents").select("id").where("status", "=", "approved").executeTakeFirstOrThrow();
  torrentId = Number(torrent.id);
  await ctx.db.updateTable("torrents").set({ torrent_blob: encodeBencode({ announce: "http://old.test/announce",
    info: { name: "download-rule-test", length: 1024, "piece length": 16384, pieces: Buffer.alloc(20, 7) } }) }).where("id", "=", torrentId).execute();
  const row = await ctx.db.selectFrom("users").select("passkey").where("id", "=", user.userId).executeTakeFirstOrThrow();
  rssUrl = `/rss?passkey=${row.passkey}`;
  signedUrl = `/t/${String(torrentId)}/download?downhash=${encodeURIComponent(signDownHash("test-session-secret-at-least-32-bytes-long", row.passkey, user.userId, torrentId))}`;
});
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });
const headers = (auth: LoggedIn) => ({ cookie: auth.cookieHeader, "x-csrf-token": auth.csrfToken });
const save = (revision: number, markdown: string) => ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/staff/download-rules`, headers: headers(admin), payload: { revision, markdown } });
const publish = (revision: number) => ctx.app.inject({ method: "POST", url: `${API_PREFIX}/staff/download-rules/publish`, headers: headers(admin), payload: { revision } });
const accept = (version: number) => ctx.app.inject({ method: "POST", url: `${API_PREFIX}/download-rules/accept`, headers: headers(user), payload: { version } });
const download = () => ctx.app.inject({ method: "GET", url: `/t/${String(torrentId)}/download`, headers: { cookie: user.cookieHeader } });

describe("versioned download rule confirmation", () => {
  it("defaults off and draft edits do not block existing downloads", async () => {
    expect((await download()).statusCode).toBe(200);
    expect((await save(0, "# Download rules\nKeep seeding according to H&R policy.")).statusCode).toBe(200);
    expect((await download()).statusCode).toBe(200);
    const anonymous = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/download-rules` });
    expect(anonymous.json()).toMatchObject({ version: 0, enabled: false, required: false });
  });
  it("requires staff permission and CSRF for publication and detects stale drafts", async () => {
    const forbidden = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/staff/download-rules/publish`, headers: headers(user), payload: { revision: 1 } });
    expect(forbidden.statusCode).toBe(403);
    const noCsrf = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/staff/download-rules/publish`, headers: { cookie: admin.cookieHeader }, payload: { revision: 1 } });
    expect(noCsrf.statusCode).toBe(403);
    expect((await publish(0)).statusCode).toBe(409);
    expect((await publish(1)).json()).toMatchObject({ version: 1 });
  });
  it("blocks cookie downloads, old downhashes and both RSS paths until the account confirms", async () => {
    for (const response of [await download(), await ctx.app.inject({ method: "GET", url: signedUrl }),
      await ctx.app.inject({ method: "GET", url: rssUrl }), await ctx.app.inject({ method: "GET", url: rssUrl.replace("/rss?", "/rss.xml?") })]) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "download_rules_confirmation_required" });
      expect(response.headers["content-type"]).toContain("application/problem+json");
      expect(response.headers["cache-control"]).toContain("no-store");
    }
    expect((await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/bootstrap`, headers: { cookie: user.cookieHeader } })).json().download_rules.required).toBe(true);
  });
  it("confirmation is account-specific, CSRF protected, idempotent and unblocks old signed links", async () => {
    const denied = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/download-rules/accept`, headers: { cookie: user.cookieHeader }, payload: { version: 1 } });
    expect(denied.statusCode).toBe(403);
    expect((await accept(1)).json()).toMatchObject({ accepted: true, required: false });
    expect((await accept(1)).statusCode).toBe(200);
    expect((await download()).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "GET", url: signedUrl })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "GET", url: rssUrl })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/download-rules`, headers: { cookie: admin.cookieHeader } })).json().required).toBe(true);
  });
  it("only explicit new publication requires re-confirmation and concurrent publication cannot duplicate", async () => {
    expect((await save(2, "# Updated rules\nRead the updated requirements.")).statusCode).toBe(200);
    expect((await download()).statusCode).toBe(200);
    const results = await Promise.all([publish(3), publish(3)]);
    expect(results.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect((await download()).statusCode).toBe(403);
    expect((await accept(1)).statusCode).toBe(409);
    expect((await accept(2)).statusCode).toBe(200);
    const row = await ctx.db.selectFrom("users").select("passkey").where("id", "=", user.userId).executeTakeFirstOrThrow();
    const scrape = await ctx.app.inject({ method: "GET", url: `/scrape?passkey=${row.passkey}` });
    expect(scrape.statusCode).toBe(200);
    expect(scrape.body).not.toContain("download_rules_confirmation_required");
  });
  it("preserves an otherwise empty account with rule acceptance history", async () => {
    const csrf = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/auth/csrf` });
    const token = setCookieValues(csrf.headers).get("kp_csrf") ?? "";
    const signup = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/signup`,
      headers: { cookie: `kp_csrf=${token}`, "x-csrf-token": token },
      payload: { username: "rule-history-user", email: "rule-history@example.test", password: "rule-history-password",
        password_confirm: "rule-history-password", rules_accepted: true } });
    expect(signup.statusCode).toBe(201);
    const account = await login(ctx.app, "rule-history-user", "rule-history-password");
    const accepted = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/download-rules/accept`, headers: headers(account), payload: { version: 2 } });
    expect(accepted.statusCode).toBe(200);
    const deleted = await ctx.app.inject({ method: "DELETE", url: `${API_PREFIX}/staff/users/${String(account.userId)}`, headers: headers(admin) });
    expect(deleted.statusCode).toBe(409);
    expect(deleted.json()).toMatchObject({ code: "user_has_data" });
  });
});
