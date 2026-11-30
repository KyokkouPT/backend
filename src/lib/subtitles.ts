import {
  SUBTITLE_EXTS,
  SUBTITLE_LANGS,
  SUBTITLE_LANG_LABEL,
  type SubtitleItem,
  type SubtitlesResponse,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { badRequest, forbidden, notFound } from "./problem.js";

/**
 * 字幕。
 *
 * 规则：
 * - 单文件 ≤ 2MB（文本字幕足够；再大基本是图形字幕，本就不支持）；
 * - 扩展名白名单：srt / ass / ssa / vtt / sub / idx / sup；
 * - 语言白名单见 `SUBTITLE_LANGS`（不接受任意字符串，避免"语言"变成第二个标签系统）；
 * - 下载计数 `hits` 直接 +1：字幕的价值就看被用了多少次；
 * - 删除是软删：站务删要理由并写审计，作者可删自己的；
 * - 同一颗种子 + 同一语言 + 同一标题视为重复，提示而不是静默覆盖
 *   （字幕版本差异对用户有意义，不该被悄悄顶掉）。
 */

export const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

const LANG_SET = new Set<string>(SUBTITLE_LANGS);
const EXT_SET = new Set<string>(SUBTITLE_EXTS);

/** 从文件名切出安全的名字与扩展名，顺便挡掉路径穿越。 */
export function parseSubtitleFilename(raw: string): { filename: string; ext: string } {
  // 只取最后一段：`../../etc/passwd` 之类不应被当作文件名。
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, "").trim();
  if (cleaned.length === 0) throw badRequest("filename_required", "文件名不能为空");
  if (cleaned.length > 190) throw badRequest("filename_too_long", "文件名过长");

  const dot = cleaned.lastIndexOf(".");
  if (dot <= 0) throw badRequest("invalid_extension", "文件名缺少扩展名");
  const ext = cleaned.slice(dot + 1).toLowerCase();
  if (!EXT_SET.has(ext)) {
    throw badRequest("invalid_extension", `只支持 ${SUBTITLE_EXTS.join(" / ")} 格式`);
  }
  return { filename: cleaned, ext };
}

export function normalizeLang(raw: string): string {
  const lang = raw.trim().toLowerCase();
  if (!LANG_SET.has(lang)) throw badRequest("invalid_lang", "不支持的字幕语言");
  return lang;
}

export function normalizeTitle(raw: string, filename: string): string {
  const title = raw.trim().slice(0, 190);
  return title.length > 0 ? title : filename.slice(0, 190);
}

type SubtitleRow = {
  id: number;
  torrent_id: number;
  lang: string;
  title: string;
  filename: string;
  ext: string;
  size: number;
  hits: number;
  anonymous: number;
  created_at: number;
  user_id: number;
  username: string | null;
};

function toItem(
  row: SubtitleRow,
  viewer: { userId: number | null; canManage: boolean },
): SubtitleItem {
  const anonymous = Number(row.anonymous) === 1;
  const isOwner = viewer.userId !== null && Number(row.user_id) === viewer.userId;
  return {
    id: Number(row.id),
    torrent_id: Number(row.torrent_id),
    lang: row.lang,
    lang_label: SUBTITLE_LANG_LABEL[row.lang] ?? row.lang,
    title: row.title,
    filename: row.filename,
    ext: row.ext,
    size: Number(row.size),
    hits: Number(row.hits),
    // 匿名只对"别人"隐藏；本人和站务仍能看到是谁传的。
    uploader_name: anonymous && !isOwner && !viewer.canManage ? null : (row.username ?? null),
    anonymous,
    created_at: Number(row.created_at),
    is_mine: isOwner,
    can_delete: isOwner || viewer.canManage,
  };
}

/** 列出某颗种子的字幕（不含二进制）。 */
export async function listSubtitles(
  db: Db,
  input: {
    torrentId: number;
    userId: number | null;
    canUpload: boolean;
    cannotReason: string | null;
    canManage: boolean;
  },
): Promise<SubtitlesResponse> {
  const torrent = await db
    .selectFrom("torrents")
    .select("id")
    .where("id", "=", input.torrentId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!torrent) throw notFound("torrent_not_found", "种子不存在");

  const rows = await db
    .selectFrom("subtitles as s")
    .leftJoin("users as u", "u.id", "s.user_id")
    .select([
      "s.id as id",
      "s.torrent_id as torrent_id",
      "s.lang as lang",
      "s.title as title",
      "s.filename as filename",
      "s.ext as ext",
      "s.size as size",
      "s.hits as hits",
      "s.anonymous as anonymous",
      "s.created_at as created_at",
      "s.user_id as user_id",
      "u.username as username",
    ])
    .where("s.torrent_id", "=", input.torrentId)
    .where("s.deleted_at", "is", null)
    .orderBy("s.lang", "asc")
    .orderBy("s.id", "desc")
    .execute();

  return {
    items: rows.map((row) =>
      toItem(row as SubtitleRow, { userId: input.userId, canManage: input.canManage }),
    ),
    can_upload: input.canUpload,
    can_manage: input.canManage,
    cannot_reason: input.canUpload ? null : input.cannotReason,
    max_bytes: MAX_SUBTITLE_BYTES,
  };
}

/** 新增字幕。 */
export async function createSubtitle(
  db: Db,
  input: {
    torrentId: number;
    userId: number;
    lang: string;
    title: string;
    rawFilename: string;
    anonymous: boolean;
    bytes: Buffer;
    now?: number;
  },
): Promise<number> {
  const now = input.now ?? Date.now();
  const lang = normalizeLang(input.lang);
  const { filename, ext } = parseSubtitleFilename(input.rawFilename);
  const title = normalizeTitle(input.title, filename);

  if (input.bytes.length === 0) throw badRequest("file_required", "请选择字幕文件");
  if (input.bytes.length > MAX_SUBTITLE_BYTES) {
    throw badRequest("file_too_large", `字幕文件不能超过 ${String(MAX_SUBTITLE_BYTES / 1024 / 1024)}MB`);
  }

  const torrent = await db
    .selectFrom("torrents")
    .select("id")
    .where("id", "=", input.torrentId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!torrent) throw notFound("torrent_not_found", "种子不存在");

  const duplicate = await db
    .selectFrom("subtitles")
    .select("id")
    .where("torrent_id", "=", input.torrentId)
    .where("lang", "=", lang)
    .where("title", "=", title)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (duplicate) {
    throw badRequest("subtitle_duplicate", "同语言同标题的字幕已存在，请改个标题或删掉旧的");
  }

  const inserted = await db
    .insertInto("subtitles")
    .values({
      torrent_id: input.torrentId,
      user_id: input.userId,
      lang,
      title,
      filename,
      ext,
      size: input.bytes.length,
      anonymous: input.anonymous ? 1 : 0,
      hits: 0,
      subtitle_blob: input.bytes,
      deleted_at: null,
      deleted_by: null,
      delete_reason: null,
      created_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  return Number(inserted.id);
}

/** 取字幕二进制（下载用），顺便 `hits + 1`。 */
export async function takeSubtitleFile(
  db: Db,
  subtitleId: number,
): Promise<{ filename: string; ext: string; bytes: Buffer }> {
  const row = await db
    .selectFrom("subtitles")
    .select(["id", "filename", "ext", "subtitle_blob", "deleted_at"])
    .where("id", "=", subtitleId)
    .executeTakeFirst();
  if (!row || row.deleted_at !== null) throw notFound("subtitle_not_found", "字幕不存在");

  await db
    .updateTable("subtitles")
    .set((eb) => ({ hits: eb("hits", "+", 1) }))
    .where("id", "=", subtitleId)
    .execute();

  const blob = row.subtitle_blob;
  const bytes = Buffer.isBuffer(blob) ? blob : Buffer.from(blob as ArrayBuffer);
  return { filename: row.filename, ext: row.ext, bytes };
}

/**
 * 删除字幕（软删）。
 *
 * 作者自删不要求理由；站务删别人的必须给理由并写审计。
 */
export async function deleteSubtitle(
  db: Db,
  input: {
    subtitleId: number;
    actorId: number;
    staff: boolean;
    reason: string | null;
    now?: number;
  },
): Promise<void> {
  const now = input.now ?? Date.now();
  const row = await db
    .selectFrom("subtitles")
    .select(["id", "user_id", "torrent_id", "deleted_at"])
    .where("id", "=", input.subtitleId)
    .executeTakeFirst();
  if (!row) throw notFound("subtitle_not_found", "字幕不存在");
  if (row.deleted_at !== null) throw badRequest("subtitle_deleted", "字幕已删除");

  const isOwner = Number(row.user_id) === input.actorId;
  if (!isOwner && !input.staff) throw forbidden("subtitle_not_owner", "只能删除自己上传的字幕");

  const reasonInput = input.reason?.trim() ?? null;
  if (input.staff && !isOwner && (reasonInput === null || reasonInput.length < 2)) {
    throw badRequest("reason_required", "请填写删除理由（至少 2 个字）");
  }
  const reason = reasonInput !== null && reasonInput.length > 0 ? reasonInput : null;

  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("subtitles")
      .set({ deleted_at: now, deleted_by: input.actorId, delete_reason: reason })
      .where("id", "=", input.subtitleId)
      .where("deleted_at", "is", null)
      .execute();

    if (input.staff && !isOwner) {
      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: input.actorId,
          action: "subtitle.delete",
          target_type: "subtitle",
          target_id: String(input.subtitleId),
          detail_json: JSON.stringify({
            reason,
            uploader_id: Number(row.user_id),
            torrent_id: Number(row.torrent_id),
          }),
          ip: null,
          created_at: now,
        })
        .execute();
    }
  });
}
