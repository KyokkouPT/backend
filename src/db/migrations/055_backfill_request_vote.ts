import type { Migration } from "./types.js";

/**
 * 055_backfill_request_vote · 把新权限点补进已有等级。
 *
 * 背景：`BASE_PERMISSIONS` 只影响**新建**的等级行。已有站点里 `classes.permissions`
 * 是当年写下的 JSON 快照，新增权限点（如 `request.vote`）不会自动出现 ——
 * 结果是新功能对所有老用户失效，而且不报错（前端只是不渲染按钮）。
 *
 * 这里按"能发求种的人就能投票"回填，可重入：已有该权限的等级直接跳过。
 */
export const migration055: Migration = {
  version: 55,
  name: "backfill_request_vote",
  async up({ db }) {
    const classes = await db
      .selectFrom("classes")
      .select(["id", "permissions_json"])
      .execute();

    for (const row of classes) {
      let permissions: unknown;
      try {
        permissions = JSON.parse(row.permissions_json);
      } catch {
        // 权限 JSON 损坏时不动它：应该由等级编辑页重新保存，而不是在这里猜。
        continue;
      }
      if (!Array.isArray(permissions)) continue;

      const list = permissions.filter((item): item is string => typeof item === "string");
      if (list.includes("request.vote")) continue;
      if (!list.includes("request.create")) continue;

      await db
        .updateTable("classes")
        .set({ permissions_json: JSON.stringify([...list, "request.vote"]) })
        .where("id", "=", row.id)
        .execute();
    }
  },
};
