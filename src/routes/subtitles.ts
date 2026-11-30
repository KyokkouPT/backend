import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  deleteSubtitleBody,
  subtitlesResponse,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, badRequest, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  createSubtitle,
  deleteSubtitle,
  listSubtitles,
  MAX_SUBTITLE_BYTES,
  takeSubtitleFile,
} from "../lib/subtitles.js";

/**
 * 字幕接口。
 *
 * 上传走 multipart（与种子发布同一套做法）：`file` + `lang` + `title` + `anonymous`。
 * 下载强制 `no-store`，避免共享缓存把别人的下载计数弄花。
 */
export function subtitleRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function torrentIdOf(request: { params: unknown }): number {
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");
      return id;
    }

    app.get(`${API_PREFIX}/torrents/:id/subtitles`, async (request) => {
      const auth = request.auth ?? null;
      const statusAllows = auth ? auth.user.status === "active" : false;
      const canUpload =
        auth !== null && auth.permissions.includes("subtitle.upload") && statusAllows;

      return subtitlesResponse.parse(
        await listSubtitles(db, {
          torrentId: torrentIdOf(request),
          userId: auth ? Number(auth.user.id) : null,
          canUpload,
          cannotReason: !auth
            ? "登录后可以上传字幕"
            : !auth.permissions.includes("subtitle.upload")
              ? "当前等级不能上传字幕"
              : !statusAllows
                ? "账号状态不允许上传字幕"
                : null,
          canManage: auth !== null && auth.permissions.includes("subtitle.manage"),
        }),
      );
    });

    app.post(`${API_PREFIX}/torrents/:id/subtitles`, async (request, reply) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes("subtitle.upload")) {
        throw new HttpProblem(403, "forbidden", "当前等级不能上传字幕");
      }
      assertCsrf(request, auth.session);
      const torrentId = torrentIdOf(request);

      let bytes: Buffer | null = null;
      const fields: Record<string, string> = {};

      const parts = request.parts();
      for await (const part of parts) {
        if (part.type === "file") {
          if (part.fieldname !== "file" || bytes) {
            await part.toBuffer();
            continue;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(Buffer.from(chunk));
          if (part.file.truncated) {
            throw badRequest("file_too_large", "字幕文件超过大小上限");
          }
          bytes = Buffer.concat(chunks);
        } else {
          fields[part.fieldname] = String(part.value ?? "");
        }
      }

      if (!bytes || bytes.length === 0) throw badRequest("file_required", "请选择字幕文件");
      if (bytes.length > MAX_SUBTITLE_BYTES) {
        throw badRequest("file_too_large", `字幕文件不能超过 ${String(MAX_SUBTITLE_BYTES / 1024 / 1024)}MB`);
      }

      const id = await createSubtitle(db, {
        torrentId,
        userId: Number(auth.user.id),
        lang: fields.lang ?? "",
        title: fields.title ?? "",
        rawFilename: fields.filename ?? "",
        anonymous: fields.anonymous === "1" || fields.anonymous === "true",
        bytes,
      });

      return reply.status(201).send({ ok: true, id });
    });

    app.get(`${API_PREFIX}/subtitles/:id/download`, async (request, reply) => {
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("subtitle_not_found", "字幕不存在");

      const file = await takeSubtitleFile(db, id);

      // 文件名可能是非 ASCII：用 RFC 5987 的 filename* 同时给出 ASCII 回退。
      const ascii = file.filename.replace(/[^\x20-\x7e]/g, "_");
      reply.header(
        "content-disposition",
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      );
      reply.header("cache-control", "no-store");
      reply.type("application/octet-stream");
      return reply.send(file.bytes);
    });

    app.delete(`${API_PREFIX}/subtitles/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("subtitle_not_found", "字幕不存在");

      const canManage = auth.permissions.includes("subtitle.manage");
      const raw = request.body ?? {};
      const reasonText =
        typeof (raw as { reason?: unknown }).reason === "string"
          ? (raw as { reason: string }).reason
          : null;
      const body = canManage && reasonText !== null ? parseOrThrow(deleteSubtitleBody, raw) : null;

      await deleteSubtitle(db, {
        subtitleId: id,
        actorId: Number(auth.user.id),
        staff: canManage,
        reason: body?.reason ?? null,
      });

      return { ok: true };
    });
  };
}
