import type { Db } from "../db/db.js";
import { badRequest, notFound } from "./problem.js";

/**
 * 上传/下载速度档。
 *
 * 只做「申报 + 展示」，**不做限速** —— Tracker 没有限速能力，
 * NexusPHP 的同类表也只有名称一列（见迁移 061 的注释）。
 * 它的实际用途是：给站务一份带宽分布，用来识别 SeedBox / 判断做种质量。
 */

export type SpeedKind = "upload" | "download";

export type SpeedTier = {
  id: number;
  kind: SpeedKind;
  name: string;
  sort_order: number;
  enabled: boolean;
};

function parseKind(raw: unknown): SpeedKind {
  if (raw === "upload" || raw === "download") return raw;
  throw badRequest("invalid_kind", "类型只能是 upload 或 download");
}

export async function listSpeedTiers(
  db: Db,
  options: { includeDisabled?: boolean } = {},
): Promise<SpeedTier[]> {
  let query = db
    .selectFrom("speed_tiers")
    .selectAll()
    .orderBy("kind", "asc")
    .orderBy("sort_order", "asc")
    .orderBy("id", "asc");

  if (!options.includeDisabled) query = query.where("enabled", "=", 1);

  const rows = await query.execute();
  return rows.map((row) => ({
    id: Number(row.id),
    kind: row.kind === "download" ? "download" : "upload",
    name: row.name,
    sort_order: Number(row.sort_order),
    enabled: Number(row.enabled) === 1,
  }));
}

export async function createSpeedTier(
  db: Db,
  input: { kind: unknown; name: string; sortOrder: number; enabled: boolean; now?: number },
): Promise<number> {
  const kind = parseKind(input.kind);
  const name = input.name.trim();
  if (name.length === 0) throw badRequest("name_required", "档位名称不能为空");

  const inserted = await db
    .insertInto("speed_tiers")
    .values({
      kind,
      name: name.slice(0, 64),
      sort_order: input.sortOrder,
      enabled: input.enabled ? 1 : 0,
      created_at: input.now ?? Date.now(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  return Number(inserted.id);
}

export async function updateSpeedTier(
  db: Db,
  input: {
    id: number;
    patch: { kind?: unknown; name?: string; sortOrder?: number; enabled?: boolean };
  },
): Promise<void> {
  const row = await db
    .selectFrom("speed_tiers")
    .select("id")
    .where("id", "=", input.id)
    .executeTakeFirst();
  if (!row) throw notFound("tier_not_found", "档位不存在");

  const values: Record<string, unknown> = {};
  if (input.patch.kind !== undefined) values.kind = parseKind(input.patch.kind);
  if (input.patch.name !== undefined) {
    const name = input.patch.name.trim();
    if (name.length === 0) throw badRequest("name_required", "档位名称不能为空");
    values.name = name.slice(0, 64);
  }
  if (input.patch.sortOrder !== undefined) values.sort_order = input.patch.sortOrder;
  if (input.patch.enabled !== undefined) values.enabled = input.patch.enabled ? 1 : 0;

  if (Object.keys(values).length === 0) return;
  await db.updateTable("speed_tiers").set(values).where("id", "=", input.id).execute();
}

/**
 * 删除档位。
 *
 * 先把这个档位的引用清空（用户字段置 null）：不建外键，就必须自己维护一致性，
 * 否则用户资料里会指向一个已经不存在的档位。
 */
export async function deleteSpeedTier(db: Db, id: number): Promise<void> {
  const row = await db
    .selectFrom("speed_tiers")
    .select(["id", "kind"])
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) throw notFound("tier_not_found", "档位不存在");

  await db.transaction().execute(async (trx) => {
    if (row.kind === "download") {
      await trx.updateTable("users").set({ download_speed_id: null }).where("download_speed_id", "=", id).execute();
    } else {
      await trx.updateTable("users").set({ upload_speed_id: null }).where("upload_speed_id", "=", id).execute();
    }
    await trx.deleteFrom("speed_tiers").where("id", "=", id).execute();
  });
}

/** 用户自报档位；`null` 表示清除（未申报）。 */
export async function setUserSpeed(
  db: Db,
  input: { userId: number; uploadSpeedId: number | null; downloadSpeedId: number | null },
): Promise<void> {
  for (const [id, expectedKind] of [
    [input.uploadSpeedId, "upload"],
    [input.downloadSpeedId, "download"],
  ] as const) {
    if (id === null) continue;
    const row = await db
      .selectFrom("speed_tiers")
      .select(["id", "kind"])
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row) throw badRequest("tier_not_found", "档位不存在");
    if (row.kind !== expectedKind) {
      throw badRequest("tier_kind_mismatch", "上传/下载档位不能混用");
    }
  }

  await db
    .updateTable("users")
    .set({
      upload_speed_id: input.uploadSpeedId,
      download_speed_id: input.downloadSpeedId,
    })
    .where("id", "=", input.userId)
    .execute();
}

/** 读取用户当前的档位选择（含名称，供展示）。 */
export async function getUserSpeed(
  db: Db,
  userId: number,
): Promise<{
  upload: SpeedTier | null;
  download: SpeedTier | null;
}> {
  const user = await db
    .selectFrom("users")
    .select(["upload_speed_id", "download_speed_id"])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!user) throw notFound("user_not_found", "用户不存在");

  const ids = [user.upload_speed_id, user.download_speed_id].filter(
    (value): value is number => value !== null,
  );
  const tiers =
    ids.length === 0
      ? []
      : await db.selectFrom("speed_tiers").selectAll().where("id", "in", ids).execute();

  const byId = new Map(
    tiers.map((row) => [
      Number(row.id),
      {
        id: Number(row.id),
        kind: (row.kind === "download" ? "download" : "upload") as SpeedKind,
        name: row.name,
        sort_order: Number(row.sort_order),
        enabled: Number(row.enabled) === 1,
      },
    ]),
  );

  return {
    upload: user.upload_speed_id === null ? null : (byId.get(Number(user.upload_speed_id)) ?? null),
    download:
      user.download_speed_id === null ? null : (byId.get(Number(user.download_speed_id)) ?? null),
  };
}
