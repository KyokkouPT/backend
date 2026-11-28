import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * D3a · 置顶、匿名发布、软删除与恢复。
 *
 * 覆盖：置顶排序优先级、匿名对外隐藏上传者但站务可见、删除需权限且通知发布者、
 * 删除后不出现在公开列表、恢复后重新可见、重复删除/恢复的状态冲突。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function approvedTorrentIds(limit = 10): Promise<number[]> {
  const rows = await ctx.db
    .selectFrom("torrents")
    .select("id")
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .orderBy("id", "asc")
    .limit(limit)
    .execute();
  return rows.map((row) => Number(row.id));
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("置顶", () => {
  it("置顶种子排在公开列表最前，二级优先于一级", async () => {
    const [first, second] = await approvedTorrentIds(2) as [number, number];
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();

    const levelOne = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(first)}`,
      headers: headers(admin),
      payload: { pin_level: 1, pin_note: "编辑推荐" },
    });
    expect(levelOne.statusCode).toBe(200);
    expect((levelOne.json() as { changed: string[] }).changed).toEqual(
      expect.arrayContaining(["pin_level", "pin_note"]),
    );

    const levelTwo = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(second)}`,
      headers: headers(admin),
      payload: { pin_level: 2, pin_note: "全站公告" },
    });
    expect(levelTwo.statusCode).toBe(200);

    const list = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=5` });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as {
      items: { id: number; pin_level: number; pin_note: string | null }[];
    }).items;

    // 二级在前、一级其次，其余为 0。
    expect(items[0]?.id).toBe(second);
    expect(items[0]?.pin_level).toBe(2);
    expect(items[0]?.pin_note).toBe("全站公告");
    expect(items[1]?.id).toBe(first);
    expect(items[1]?.pin_level).toBe(1);
    for (const item of items.slice(2)) {
      expect(item.pin_level).toBe(0);
    }

    // 取消置顶后恢复普通排序
    await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(second)}`,
      headers: headers(admin),
      payload: { pin_level: 0 },
    });
  });

  it("越界级别被拒绝", async () => {
    const id = (await approvedTorrentIds(1))[0]!;
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { pin_level: 3 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("没有 torrent.pin 权限时不能置顶", async () => {
    const limitedSlug = `qa-pin-only-${String(Date.now())}`;
    await ctx.db
      .insertInto("classes")
      .values({
        slug: limitedSlug,
        name: "QA 仅审核无反",
        rank: 60,
        badge: null,
        color: null,
        description: "测试用",
        // staff.available 是硬门控，缺了它所有 staff.* 都会被忽略。
        permissions_json: JSON.stringify(["staff.available", "staff.access", "staff.review"]),
        invite_quota: 0,
        auto_approve_quota: 0,
        promote_rule_json: null,
        demote_rule_json: null,
        promote_grace_days: 0,
        demote_grace_days: 0,
        lock_manual: 0,
        manual_grantable: 1,
        visible: 0,
        exempt_hr: 0,
        exempt_ratio_matrix: 0,
        created_at: Date.now(),
        updated_at: Date.now(),
      })
      .execute();
    const classRow = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", limitedSlug)
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({ class_id: Number(classRow.id), class_key: limitedSlug })
      .where("id", "=", user.userId)
      .execute();

    const limited = await login(ctx.app, "axue", TEST_PASSWORD);
    const id = (await approvedTorrentIds(1))[0]!;

    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(limited),
      payload: { pin_level: 1 },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("forbidden");

    // 内容类改动仍然允许（证明是权限粒度而不是整体拒绝）
    const content = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(limited),
      payload: { promo: "30" },
    });
    expect(content.statusCode).toBe(200);
  });
});

describe("匿名发布", () => {
  it("匿名种子在公开列表隐藏上传者，站务列表仍可见", async () => {
    const id = (await approvedTorrentIds(1))[0]!;

    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { anonymous: true },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { changed: string[] }).changed).toContain("anonymous");

    // 公开详情：uploader 为 null，anonymous 为 true
    const detail = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents/${String(id)}` });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json() as {
      uploader: { name: string } | null;
      anonymous: boolean;
    };
    expect(detailBody.anonymous).toBe(true);
    expect(detailBody.uploader).toBeNull();

    // 站务详情：仍能看到真实发布者，便于运营定位
    const staffDetail = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
    });
    expect(staffDetail.statusCode).toBe(200);
    const staffBody = staffDetail.json() as {
      uploader: { name: string } | null;
      anonymous: boolean;
    };
    expect(staffBody.anonymous).toBe(true);
    expect(staffBody.uploader?.name).toBeTruthy();

    // 恢复为非匿名后展示上传者
    await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { anonymous: false },
    });
    const restored = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents/${String(id)}` });
    expect((restored.json() as { anonymous: boolean }).anonymous).toBe(false);
  });

  it("公开列表里匿名种子的 uploader 为 null", async () => {
    const id = (await approvedTorrentIds(1))[0]!;
    await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { anonymous: true },
    });

    const list = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=50` });
    const items = (list.json() as {
      items: { id: number; uploader: { name: string } | null; anonymous: boolean }[];
    }).items;
    const target = items.find((item) => item.id === id);
    expect(target?.anonymous).toBe(true);
    expect(target?.uploader).toBeNull();

    await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { anonymous: false },
    });
  });
});

describe("软删除与恢复", () => {
  it("删除后从公开列表消失并通知发布者", async () => {
    const id = (await approvedTorrentIds(1))[0]!;
    const row = await ctx.db
      .selectFrom("torrents")
      .select(["name", "uploader_id"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

    const res = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "资源失效，请重新发布" },
    });
    expect(res.statusCode).toBe(200);

    const after = await ctx.db
      .selectFrom("torrents")
      .select(["deleted_at", "delete_reason"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(after.deleted_at).not.toBeNull();
    expect(after.delete_reason).toBe("资源失效，请重新发布");

    // 公开列表与详情都不可见
    const list = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=50` });
    const ids = (list.json() as { items: { id: number }[] }).items.map((item) => item.id);
    expect(ids).not.toContain(id);

    const detail = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents/${String(id)}` });
    expect(detail.statusCode).toBe(404);

    // 发布者收到通知
    const notice = await ctx.db
      .selectFrom("notifications")
      .select(["title", "body"])
      .where("user_id", "=", row.uploader_id)
      .where("kind", "=", "torrent")
      .orderBy("id", "desc")
      .executeTakeFirst();
    expect(notice?.title).toBe("种子已被删除");
    expect(notice?.body).toContain("资源失效");

    // 审计
    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "=", "torrent.delete")
      .where("target_id", "=", String(id))
      .executeTakeFirst();
    expect(audit).toBeTruthy();

    // 站务列表按 status=deleted 能查到
    const staffList = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?status=deleted`,
      headers: headers(admin),
    });
    expect(staffList.statusCode).toBe(200);
    const staffIds = (staffList.json() as { items: { id: number }[] }).items.map((item) => item.id);
    expect(staffIds).toContain(id);

    // 恢复
    const restore = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/restore`,
      headers: headers(admin),
      payload: { reason: "误删" },
    });
    expect(restore.statusCode).toBe(200);

    const restoredRow = await ctx.db
      .selectFrom("torrents")
      .select(["deleted_at", "delete_reason"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(restoredRow.deleted_at).toBeNull();
    expect(restoredRow.delete_reason).toBeNull();

    // 重新可见
    const visible = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=50` });
    expect((visible.json() as { items: { id: number }[] }).items.map((item) => item.id)).toContain(id);
  });

  it("重复删除与重复恢复返回 409", async () => {
    const id = (await approvedTorrentIds(1))[0]!;

    const first = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "第一次删除" },
    });
    expect(first.statusCode).toBe(200);

    const again = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "再删一次" },
    });
    expect(again.statusCode).toBe(409);
    expect((again.json() as { code: string }).code).toBe("already_deleted");

    const restore = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/restore`,
      headers: headers(admin),
      payload: {},
    });
    expect(restore.statusCode).toBe(200);

    const restoreAgain = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/restore`,
      headers: headers(admin),
      payload: {},
    });
    expect(restoreAgain.statusCode).toBe(409);
    expect((restoreAgain.json() as { code: string }).code).toBe("not_deleted");
  });

  it("删除需要 torrent.delete 权限、理由必填、缺 CSRF 被拒", async () => {
    const id = (await approvedTorrentIds(1))[0]!;

    const forbidden = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(user),
      payload: { reason: "越权删除" },
    });
    expect(forbidden.statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: { cookie: admin.cookieHeader },
      payload: { reason: "缺 csrf" },
    });
    expect(noCsrf.statusCode).toBe(403);

    const noReason = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "" },
    });
    expect(noReason.statusCode).toBe(400);

    // 确认没有真的删掉
    const row = await ctx.db
      .selectFrom("torrents")
      .select("deleted_at")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.deleted_at).toBeNull();
  });
});

describe("隐藏种子的可见性", () => {
  it("已删除种子不出现在 RSS 与首页", async () => {
    const id = (await approvedTorrentIds(1))[0]!;
    const passkey = (
      await ctx.db.selectFrom("users").select("passkey").where("username", "=", "lightbringer").executeTakeFirstOrThrow()
    ).passkey;

    await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "RSS 可见性验证" },
    });

    try {
      const rss = await ctx.app.inject({ method: "GET", url: `/rss?passkey=${passkey}&limit=100` });
      expect(rss.statusCode).toBe(200);
      expect(rss.body).not.toContain(`kyokkou:t${String(id)}<`);

      const boot = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/bootstrap` });
      expect(boot.statusCode).toBe(200);
      const latest = (boot.json() as { latest: { id: number }[] }).latest ?? [];
      expect(latest.map((item) => item.id)).not.toContain(id);
    } finally {
      await ctx.app.inject({
        method: "POST",
        url: `${API_PREFIX}/staff/torrents/${String(id)}/restore`,
        headers: headers(admin),
        payload: {},
      });
    }
  });
});

describe("已删除种子的站务可访问性", () => {
  it("删除后站务详情仍可打开，但编辑被拒绝，恢复后可编辑", async () => {
    const id = (await approvedTorrentIds(1))[0]!;

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "验证删除后仍可打开" },
    });
    expect(del.statusCode).toBe(200);

    // 站务详情必须能打开，否则前端无法渲染恢复入口
    const detail = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json() as { deleted_at: number | null; delete_reason: string | null };
    expect(body.deleted_at).not.toBeNull();
    expect(body.delete_reason).toBe("验证删除后仍可打开");

    // 编辑被明确拒绝（而不是 404，否则用户不知道发生了什么）
    const edit = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { promo: "free" },
    });
    expect(edit.statusCode).toBe(409);
    expect((edit.json() as { code: string }).code).toBe("torrent_deleted");

    // 恢复后可以编辑
    const restore = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/restore`,
      headers: headers(admin),
      payload: {},
    });
    expect(restore.statusCode).toBe(200);

    const editAfter = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { promo: "free" },
    });
    expect(editAfter.statusCode).toBe(200);
  });
});
