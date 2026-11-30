import { createHash } from "node:crypto";
import type { Db } from "../db/db.js";
import { HttpProblem, badRequest, forbidden, notFound } from "./problem.js";

/**
 * 统一上传。
 *
 * 安全边界全在这三条：
 * 1. **按 magic bytes 判类型**，不信扩展名也不信 `Content-Type`
 *    （否则把 `.html` 改名成 `.png` 就能传上来，再诱导别人直接打开）；
 * 2. **不收 SVG**：SVG 是 XML，可以带 `<script>`，作为图片直出就是 XSS；
 * 3. 响应带 `nosniff` + 固定的 `Content-Type` + `inline` disposition，
 *    避免浏览器把它当别的东西解释。
 *
 * 关闭开关只挡**新上传**：`GET /uploads/:id` 不看开关，
 * 否则一关开关历史文章里的图全裂。
 */

export type ImageKind = { mime: string; ext: string };

/**
 * 通过文件头判断图片类型。返回 null 表示不是受支持的图片。
 *
 * 只支持浏览器能稳定渲染、且**不含可执行内容**的位图格式。
 */
export function detectImageType(bytes: Buffer): ImageKind | null {
  if (bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }

  // GIF: "GIF87a" / "GIF89a"
  if (bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a") {
    return { mime: "image/gif", ext: "gif" };
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }

  return null;
}

/** 文件名只取最后一段并清洗，纯展示用，不参与 URL。 */
export function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, "").trim();
  return (cleaned.length > 0 ? cleaned : "image").slice(0, 190);
}

/** 24 小时滚动窗口的起点。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 读取某个用户的上传用量。
 *
 * 用**滚动 24 小时**而不是"自然日 + 时区"：站点可能跨时区，
 * 自然日会带来"几点算明天"的歧义，滚动窗口对用户也更公平。
 */
export async function loadUploadQuota(
  db: Db,
  userId: number,
  limits: { dailyCount: number; totalBytes: number },
  now = Date.now(),
): Promise<{
  usedToday: number;
  dailyLimit: number;
  usedBytes: number;
  totalLimit: number;
}> {
  const [recent, total] = await Promise.all([
    db
      .selectFrom("uploads")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("user_id", "=", userId)
      .where("kind", "=", "image")
      .where("created_at", ">", now - DAY_MS)
      .executeTakeFirst(),
    db
      .selectFrom("uploads")
      .select((eb) => eb.fn.sum<number>("size").as("bytes"))
      .where("user_id", "=", userId)
      .where("kind", "=", "image")
      .executeTakeFirst(),
  ]);

  return {
    usedToday: Number(recent?.count ?? 0),
    dailyLimit: limits.dailyCount,
    usedBytes: Number(total?.bytes ?? 0),
    totalLimit: limits.totalBytes,
  };
}

export async function saveImage(
  db: Db,
  input: {
    userId: number;
    bytes: Buffer;
    filename: string;
    maxBytes: number;
    /** 配额；0 表示不限制。 */
    dailyCount: number;
    totalBytes: number;
    now?: number;
  },
): Promise<{ id: number; mime: string; size: number; url: string }> {
  const now = input.now ?? Date.now();

  if (input.bytes.length === 0) throw badRequest("file_required", "请选择图片文件");
  if (input.bytes.length > input.maxBytes) {
    throw badRequest(
      "file_too_large",
      `图片不能超过 ${(input.maxBytes / 1024 / 1024).toFixed(2)} MB`,
    );
  }

  // 配额在类型校验之后、写入之前检查：先确认是合法图片，再谈额度。
  const kind = detectImageType(input.bytes);
  if (!kind) {
    throw badRequest(
      "unsupported_image",
      "只支持 PNG / JPEG / GIF / WebP；不支持 SVG（可携带脚本）",
    );
  }

  const quota = await loadUploadQuota(db, input.userId, {
    dailyCount: input.dailyCount,
    totalBytes: input.totalBytes,
  }, now);

  if (input.dailyCount > 0 && quota.usedToday >= input.dailyCount) {
    throw new HttpProblem(
      429,
      "upload_daily_limit",
      `24 小时内最多上传 ${String(input.dailyCount)} 张图片，请稍后再试`,
    );
  }
  if (input.totalBytes > 0 && quota.usedBytes + input.bytes.length > input.totalBytes) {
    throw new HttpProblem(
      403,
      "upload_storage_limit",
      `个人图床空间已满（上限 ${(input.totalBytes / 1024 / 1024).toFixed(0)} MB）`,
    );
  }

  const inserted = await db
    .insertInto("uploads")
    .values({
      user_id: input.userId,
      kind: "image",
      mime: kind.mime,
      ext: kind.ext,
      filename: cleanFilename(input.filename),
      size: input.bytes.length,
      sha256: createHash("sha256").update(input.bytes).digest("hex"),
      blob: input.bytes,
      created_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const id = Number(inserted.id);
  return {
    id,
    mime: kind.mime,
    size: input.bytes.length,
    // URL 只带 id，不带用户文件名：不泄露原始名字，也不会出现编码/穿越问题。
    url: `/api/v1/uploads/${String(id)}`,
  };
}

/**
 * 读取图片用于直出。
 *
 * 这里**不检查上传开关**：关掉上传只是不许再传，已经引用的图必须还能显示。
 */
export async function getImage(
  db: Db,
  id: number,
): Promise<{ mime: string; bytes: Buffer; sha256: string; filename: string }> {
  const row = await db
    .selectFrom("uploads")
    .select(["mime", "blob", "sha256", "filename"])
    .where("id", "=", id)
    .where("kind", "=", "image")
    .executeTakeFirst();
  if (!row) throw notFound("upload_not_found", "图片不存在");

  const blob = row.blob;
  const bytes = Buffer.isBuffer(blob) ? blob : Buffer.from(blob as ArrayBuffer);
  return { mime: row.mime, bytes, sha256: row.sha256, filename: row.filename };
}

/** 站务/本人删除上传（图片被引用时也只是不再可访问，Markdown 里会显示破图）。 */
export async function deleteImage(
  db: Db,
  input: { id: number; actorId: number; canManage: boolean },
): Promise<void> {
  const row = await db
    .selectFrom("uploads")
    .select(["id", "user_id"])
    .where("id", "=", input.id)
    .executeTakeFirst();
  if (!row) throw notFound("upload_not_found", "图片不存在");
  if (!input.canManage && Number(row.user_id) !== input.actorId) {
    throw forbidden("upload_not_owner", "只能删除自己上传的图片");
  }
  await db.deleteFrom("uploads").where("id", "=", input.id).execute();
}
