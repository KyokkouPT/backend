import type { FastifyPluginAsync } from "fastify";
import { API_PREFIX, PERMISSIONS, uploadImageResponse, uploadQuotaResponse } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, badRequest, notFound } from "../lib/problem.js";
import { loadSettings } from "../lib/settings.js";
import { deleteImage, getImage, loadUploadQuota, saveImage } from "../lib/uploads.js";

/**
 * 统一上传接口。
 *
 * `POST /uploads/image` 要求登录 + CSRF + 站点开关打开；
 * `GET /uploads/:id` **不要求登录、也不看开关** —— 图片是内容的一部分，
 * 关掉上传之后历史文章里的图必须继续显示。
 */
export function uploadRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.post(`${API_PREFIX}/uploads/image`, async (request, reply) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);

      const settings = await loadSettings(db);
      if (!settings.uploads.images_enabled) {
        throw new HttpProblem(
          403,
          "uploads_disabled",
          "站点当前已关闭图片上传（已上传的图片仍可访问）",
        );
      }
      if (auth.user.status !== "active") {
        throw new HttpProblem(403, "forbidden", "账号状态不允许上传");
      }

      let bytes: Buffer | null = null;
      let filename = "image";

      for await (const part of request.parts()) {
        if (part.type !== "file") continue;
        if (part.fieldname !== "file" || bytes) {
          await part.toBuffer();
          continue;
        }
        filename = part.filename ?? filename;
        const chunks: Buffer[] = [];
        for await (const chunk of part.file) chunks.push(Buffer.from(chunk));
        if (part.file.truncated) {
          throw badRequest(
            "file_too_large",
            `图片不能超过 ${(settings.uploads.max_image_bytes / 1024 / 1024).toFixed(2)} MB`,
          );
        }
        bytes = Buffer.concat(chunks);
      }

      if (!bytes || bytes.length === 0) throw badRequest("file_required", "请选择图片文件");

      const result = await saveImage(db, {
        userId: Number(auth.user.id),
        bytes,
        filename,
        maxBytes: settings.uploads.max_image_bytes,
        dailyCount: settings.uploads.daily_image_count,
        totalBytes: settings.uploads.total_bytes_per_user,
      });

      return reply.status(201).send(
        uploadImageResponse.parse({
          ok: true,
          id: result.id,
          url: result.url,
          mime: result.mime,
          size: result.size,
        }),
      );
    });

    /** 当前用户的用量与限额；编辑器用它显示"今天还能传几张"。 */
    app.get(`${API_PREFIX}/uploads/quota`, async (request) => {
      const auth = requireAuth(request);
      const settings = await loadSettings(db);
      const quota = await loadUploadQuota(db, Number(auth.user.id), {
        dailyCount: settings.uploads.daily_image_count,
        totalBytes: settings.uploads.total_bytes_per_user,
      });
      return uploadQuotaResponse.parse({
        enabled: settings.uploads.images_enabled,
        used_today: quota.usedToday,
        daily_limit: quota.dailyLimit,
        used_bytes: quota.usedBytes,
        total_limit: quota.totalLimit,
      });
    });

    app.get(`${API_PREFIX}/uploads/:id`, async (request, reply) => {
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("upload_not_found", "图片不存在");

      const image = await getImage(db, id);

      // 内容不可变（id 对应唯一字节），可以放心长缓存 + 强校验 ETag。
      const etag = `"${image.sha256.slice(0, 32)}"`;
      if (request.headers["if-none-match"] === etag) {
        return reply.status(304).send();
      }

      reply.header("etag", etag);
      reply.header("cache-control", "public, max-age=31536000, immutable");
      reply.header("x-content-type-options", "nosniff");
      reply.header("content-security-policy", "default-src 'none'; sandbox");
      reply.type(image.mime);
      return reply.send(image.bytes);
    });

    app.delete(`${API_PREFIX}/uploads/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("upload_not_found", "图片不存在");

      await deleteImage(db, {
        id,
        actorId: Number(auth.user.id),
        canManage: auth.permissions.includes(PERMISSIONS.staffPages),
      });
      return { ok: true };
    });
  };
}
