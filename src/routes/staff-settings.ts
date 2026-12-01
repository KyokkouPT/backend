import type { FastifyPluginAsync } from "fastify";
import { DEFAULT_BONUS_FORMULA, DEFAULT_SEED_POINTS_FORMULA, SETTING_KEYS, settingsSchema } from "@kyokkou/config";
import {
  API_PREFIX,
  PERMISSIONS,
  bonusFormulaPreviewBody,
  bonusFormulaPreviewResponse,
  bonusFormulaSimulateBody,
  bonusFormulaSimulateResponse,
  createCategoryBody,
  createSectionBody,
  staffActionResponse,
  staffOperationsResponse,
  sectionField as sectionFieldSchema,
  staffSectionsResponse,
  staffSettingsResponse,
  updateCategoryBody,
  updateSectionBody,
  updateSectionResponse,
  updateStaffOperationsBody,
  updateStaffSettingsBody,
  type SectionField,
  type StaffSectionItem,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, conflict, notFound } from "../lib/problem.js";
import { nextRunAt, reloadSchedulers } from "../lib/scheduler.js";
import { loadSettings } from "../lib/settings.js";
import { voidOpenHnrObligations } from "../lib/hnr.js";
import { compileFormula, evaluateFormula, FormulaError, sampleFormula } from "../lib/bonus-formula.js";
import { presetsFor } from "../lib/formula-presets.js";
import { loadBonusContexts } from "../lib/bonus-context.js";
import { parseOrThrow } from "../lib/validate.js";

function requireSettings(request: Parameters<typeof requireAuth>[0]) {
  const auth = requireAuth(request);
  if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
    throw new HttpProblem(403, "forbidden", "没有权限");
  }
  return auth;
}

function requireOperations(request: Parameters<typeof requireAuth>[0]) {
  const auth = requireAuth(request);
  if (!auth.permissions.includes(PERMISSIONS.staffOperations)) {
    throw new HttpProblem(403, "forbidden", "没有运营设置权限");
  }
  return auth;
}

async function saveSetting(db: Db, key: string, value: unknown): Promise<void> {
  const now = Date.now();
  const updated = await db
    .updateTable("site_settings")
    .set({ value_json: JSON.stringify(value), updated_at: now })
    .where("key", "=", key)
    .execute();
  if (Number(updated[0]?.numUpdatedRows ?? 0) === 0) {
    await db
      .insertInto("site_settings")
      .values({ key, value_json: JSON.stringify(value), updated_at: now })
      .execute();
  }
}

/** 读分区字段定义；配置损坏时返回空数组。 */
function parseSectionFields(configJson: string): SectionField[] {
  let config: unknown;
  try {
    config = JSON.parse(configJson);
  } catch {
    return [];
  }
  if (typeof config !== "object" || config === null) return [];
  const result = sectionFieldSchema.array().safeParse((config as { fields?: unknown }).fields ?? []);
  return result.success ? result.data : [];
}

function parseCharter(configJson: string): string {
  try {
    const parsed = JSON.parse(configJson) as { charter?: unknown };
    return typeof parsed.charter === "string" ? parsed.charter : "";
  } catch {
    return "";
  }
}

export function staffSettingsRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.get(`${API_PREFIX}/staff/settings`, async (request) => {
      requireSettings(request);
      const settings = await loadSettings(db);
      return staffSettingsResponse.parse({
        settings: {
          site: settings.site,
          registration: settings.registration,
          password_reset: settings.password_reset,
          tracker: settings.tracker,
          hnr: settings.hnr,
          uploads: settings.uploads,
          claims: settings.claims,
        },
      });
    });

    app.put(`${API_PREFIX}/staff/settings`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateStaffSettingsBody, request.body ?? {});
      const current = await loadSettings(db);

      const merged = settingsSchema.parse({
        ...current,
        site: { ...current.site, ...(body.site ?? {}) },
        registration: { ...current.registration, ...(body.registration ?? {}) },
        password_reset: { ...current.password_reset, ...(body.password_reset ?? {}) },
        tracker: { ...current.tracker, ...(body.tracker ?? {}) },
        hnr: { ...current.hnr, ...(body.hnr ?? {}) },
        uploads: { ...current.uploads, ...(body.uploads ?? {}) },
        claims: { ...current.claims, ...(body.claims ?? {}) },
      });

      for (const key of [
        "site",
        "registration",
        "password_reset",
        "tracker",
        "hnr",
        "uploads",
        "claims",
      ] as const) {
        if (body[key] !== undefined) await saveSetting(db, key, merged[key]);
      }

      // 从「开」切到「关」的那一刻，把进行中的义务批量作废。
      // 只在真正发生切换时执行：否则每次保存设置都会扫一遍表。
      let voidedObligations = 0;
      if (current.hnr.enabled && !merged.hnr.enabled) {
        voidedObligations = await voidOpenHnrObligations(db);
      }

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "settings.update",
          target_type: "settings",
          target_id: "site_settings",
          detail_json: JSON.stringify({
            keys: Object.keys(body),
            ...(voidedObligations > 0 ? { voided_hnr_obligations: voidedObligations } : {}),
          }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return staffSettingsResponse.parse({
        settings: {
          site: merged.site,
          registration: merged.registration,
          password_reset: merged.password_reset,
          tracker: merged.tracker,
          hnr: merged.hnr,
          uploads: merged.uploads,
          claims: merged.claims,
        },
      });
    });

    app.get(`${API_PREFIX}/staff/operations`, async (request) => {
      requireOperations(request);
      const settings = await loadSettings(db);
      return staffOperationsResponse.parse({
        settings: {
          economy: settings.economy,
          shop: settings.shop,
          bonus: {
            ...settings.bonus,
            next_run_at: nextRunAt(settings.bonus.cron),
            default_formula: DEFAULT_BONUS_FORMULA,
          },
          seed_points: {
            ...settings.seed_points,
            default_formula: DEFAULT_SEED_POINTS_FORMULA,
          },
        },
      });
    });

    app.put(`${API_PREFIX}/staff/operations`, async (request) => {
      const auth = requireOperations(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateStaffOperationsBody, request.body ?? {});
      const current = await loadSettings(db);
      const merged = settingsSchema.parse({
        ...current,
        economy: { ...current.economy, ...(body.economy ?? {}) },
        shop: { ...current.shop, ...(body.shop ?? {}) },
        bonus: { ...current.bonus, ...(body.bonus ?? {}) },
        seed_points: { ...current.seed_points, ...(body.seed_points ?? {}) },
      });

      if (body.bonus !== undefined) {
        const checked = nextRunAt(merged.bonus.cron);
        if (checked === null) {
          throw new HttpProblem(400, "invalid_cron", "魔力值 cron 表达式无效或间隔小于 5 分钟");
        }
        try {
          compileFormula(merged.bonus.formula);
        } catch (error) {
          if (error instanceof FormulaError) {
            throw new HttpProblem(
              400,
              "invalid_formula",
              `公式错误（${String(error.line)}:${String(error.column)}）：${error.message}`,
            );
          }
          throw error;
        }
      }
      if (body.seed_points !== undefined) {
        try {
          compileFormula(merged.seed_points.formula);
        } catch (error) {
          if (error instanceof FormulaError) {
            throw new HttpProblem(
              400,
              "invalid_formula",
              `做种积分公式错误（${String(error.line)}:${String(error.column)}）：${error.message}`,
            );
          }
          throw error;
        }
      }

      for (const key of ["economy", "shop", "bonus", "seed_points"] as const) {
        if (body[key] !== undefined) await saveSetting(db, key, merged[key]);
      }
      if (body.bonus !== undefined) await reloadSchedulers(db);

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "operations.update",
          target_type: "settings",
          target_id: "operations",
          detail_json: JSON.stringify({ keys: Object.keys(body) }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return staffOperationsResponse.parse({
        settings: {
          economy: merged.economy,
          shop: merged.shop,
          bonus: {
            ...merged.bonus,
            next_run_at: nextRunAt(merged.bonus.cron),
            default_formula: DEFAULT_BONUS_FORMULA,
          },
          seed_points: {
            ...merged.seed_points,
            default_formula: DEFAULT_SEED_POINTS_FORMULA,
          },
        },
      });
    });

    /**
     * 预设模板：只读，套用后仍要正常保存。
     *
     * 权限跟"能打开这个编辑器"对齐（运营设置也可），不是 `staff.settings` ——
     * 否则只有运营权限的站务会看到一个永远 403 的下拉框。
     */
    app.get(`${API_PREFIX}/staff/bonus/formula/presets`, async (request) => {
      const auth = requireAuth(request);
      if (
        !auth.permissions.includes(PERMISSIONS.staffSettings) &&
        !auth.permissions.includes(PERMISSIONS.staffOperations)
      ) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      const kind = (request.query as { kind?: unknown }).kind === "seed_points" ? "seed_points" : "bonus";
      return { items: presetsFor(kind) };
    });

    app.post(`${API_PREFIX}/staff/bonus/formula/preview`, async (request) => {
      requireSettings(request);
      const body = parseOrThrow(bonusFormulaPreviewBody, request.body ?? {});
      let evaluation;
      try {
        compileFormula(body.formula);
        evaluation = sampleFormula(body.formula);
      } catch (error) {
        if (error instanceof FormulaError) {
          throw new HttpProblem(
            400,
            "invalid_formula",
            `公式错误（${String(error.line)}:${String(error.column)}）：${error.message}`,
          );
        }
        throw error;
      }
      return bonusFormulaPreviewResponse.parse({
        result: evaluation.result,
        variables: evaluation.variables,
        samples: [
          {
            label: "样例用户",
            seeders: 2,
            total_gb: 52,
            result: evaluation.result,
          },
        ],
        torrents: evaluation.torrents,
        warnings: evaluation.warnings,
      });
    });

    app.post(`${API_PREFIX}/staff/bonus/formula/simulate`, async (request) => {
      requireSettings(request);
      const body = parseOrThrow(bonusFormulaSimulateBody, request.body ?? {});
      const user = await db
        .selectFrom("users")
        .select(["id", "username", "status"])
        .where("id", "=", body.user_id)
        .executeTakeFirst();
      if (!user || user.status !== "active") throw notFound("user_not_found", "用户不存在或不是 active");

      const contexts = await loadBonusContexts(db, [body.user_id]);
      const context = contexts.get(body.user_id);
      if (!context) throw notFound("user_not_found", "用户不存在或不是 active");

      let evaluation;
      try {
        compileFormula(body.formula);
        evaluation = evaluateFormula(body.formula, context);
      } catch (error) {
        if (error instanceof FormulaError) {
          throw new HttpProblem(
            400,
            "invalid_formula",
            `公式错误（${String(error.line)}:${String(error.column)}）：${error.message}`,
          );
        }
        throw error;
      }

      return bonusFormulaSimulateResponse.parse({
        user_id: Number(user.id),
        username: user.username,
        result: evaluation.result,
        variables: evaluation.variables,
        torrents: evaluation.torrents,
        warnings: evaluation.warnings,
      });
    });

    app.get(`${API_PREFIX}/staff/sections`, async (request) => {
      requireSettings(request);
      const sections = await db
        .selectFrom("sections")
        .selectAll()
        .orderBy("display_order", "asc")
        .execute();
      const categories = await db
        .selectFrom("categories")
        .selectAll()
        .orderBy("display_order", "asc")
        .execute();

      const items: StaffSectionItem[] = sections.map((section) => ({
        id: Number(section.id),
        slug: section.slug,
        name: section.name,
        display_order: Number(section.display_order),
        review_mode: section.review_mode,
        charter: parseCharter(section.config_json),
        fields: parseSectionFields(section.config_json),
        categories: categories
          .filter((category) => Number(category.section_id) === Number(section.id))
          .map((category) => ({
            id: Number(category.id),
            slug: category.slug,
            name: category.name,
            display_order: Number(category.display_order),
          })),
      }));

      return staffSectionsResponse.parse({ items });
    });

    app.post(`${API_PREFIX}/staff/sections`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createSectionBody, request.body ?? {});

      const existing = await db
        .selectFrom("sections")
        .select("id")
        .where("slug", "=", body.slug)
        .executeTakeFirst();
      if (existing) throw conflict("section_exists", "分区标识已存在");

      await db
        .insertInto("sections")
        .values({
          slug: body.slug,
          name: body.name.trim(),
          display_order: body.display_order ?? 0,
          review_mode: body.review_mode,
          config_json: JSON.stringify({ fields: [], charter: body.charter?.trim() ?? "" }),
        })
        .execute();

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "section.create",
          target_type: "section",
          target_id: body.slug,
          detail_json: null,
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return reply.status(201).send(
        staffActionResponse.parse({
          ok: true,
          status: "created",
          message: `已创建分区「${body.name.trim()}」`,
        }),
      );
    });

    app.post(`${API_PREFIX}/staff/categories`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createCategoryBody, request.body ?? {});

      const section = await db
        .selectFrom("sections")
        .select("id")
        .where("slug", "=", body.section_slug)
        .executeTakeFirst();
      if (!section) throw notFound("section_not_found", "分区不存在");

      const existing = await db
        .selectFrom("categories")
        .select("id")
        .where("section_id", "=", Number(section.id))
        .where("slug", "=", body.slug)
        .executeTakeFirst();
      if (existing) throw conflict("category_exists", "该分区下分类已存在");

      await db
        .insertInto("categories")
        .values({
          section_id: Number(section.id),
          slug: body.slug,
          name: body.name.trim(),
          display_order: body.display_order ?? 0,
        })
        .execute();

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "category.create",
          target_type: "category",
          target_id: `${body.section_slug}/${body.slug}`,
          detail_json: null,
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return reply.status(201).send(
        staffActionResponse.parse({
          ok: true,
          status: "created",
          message: `已创建分类「${body.name.trim()}」`,
        }),
      );
    });

    app.put(`${API_PREFIX}/staff/sections/:slug`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const slug = (request.params as { slug: string }).slug;
      const body = parseOrThrow(updateSectionBody, request.body ?? {});

      const section = await db
        .selectFrom("sections")
        .selectAll()
        .where("slug", "=", slug)
        .executeTakeFirst();
      if (!section) throw notFound("section_not_found", "分区不存在");

      const patch: Record<string, unknown> = {};
      const changed: string[] = [];
      if (body.name !== undefined) {
        patch.name = body.name;
        changed.push("name");
      }
      if (body.display_order !== undefined) {
        patch.display_order = body.display_order;
        changed.push("display_order");
      }
      if (body.review_mode !== undefined) {
        patch.review_mode = body.review_mode;
        changed.push("review_mode");
      }

      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(section.config_json) as Record<string, unknown>;
      } catch {
        config = {};
      }

      if (body.charter !== undefined) {
        config.charter = body.charter;
        changed.push("charter");
      }

      let orphaned: string[] = [];
      if (body.fields !== undefined) {
        // key 必须唯一，否则筛选参数会有歧义。
        const seen = new Set<string>();
        for (const field of body.fields) {
          if (seen.has(field.key)) {
            throw new HttpProblem(400, "duplicate_field_key", `字段标识重复：${field.key}`, [
              { path: "fields", message: `字段标识重复：${field.key}` },
            ]);
          }
          seen.add(field.key);
          // 选项型字段必须给出非空 options，否则上传表单没法渲染。
          if ((field.type === "select" || field.type === "multiselect") && (field.options ?? []).length === 0) {
            throw new HttpProblem(400, "field_options_required", `「${field.label}」需要至少一个选项`, [
              { path: `fields.${field.key}.options`, message: "选项型字段必须有选项" },
            ]);
          }
        }

        config.fields = body.fields.map((field, index) => ({
          ...field,
          options: field.type === "select" || field.type === "multiselect" ? field.options : undefined,
          display_order: field.display_order ?? index,
        }));
        changed.push("fields");

        // 被删掉的字段：已有种子数据保留（历史可查），但不再参与筛选。
        const keptKeys = new Set(body.fields.map((field) => field.key));
        const usedKeys = await db
          .selectFrom("torrent_field_values as fv")
          .innerJoin("torrents as t", "t.id", "fv.torrent_id")
          .select("fv.field_key as key")
          .distinct()
          .where("t.section_id", "=", section.id)
          .execute();
        orphaned = usedKeys
          .map((row) => row.key)
          .filter((key) => !keptKeys.has(key));
      }

      if (changed.includes("charter") || changed.includes("fields")) {
        patch.config_json = JSON.stringify(config);
      }

      if (Object.keys(patch).length > 0) {
        await db.updateTable("sections").set(patch).where("id", "=", section.id).execute();
      }

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "section.update",
          target_type: "section",
          target_id: slug,
          detail_json: JSON.stringify({ changed, orphaned_fields: orphaned }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return updateSectionResponse.parse({ ok: true, orphaned_fields: orphaned });
    });

    app.put(`${API_PREFIX}/staff/categories/:slug`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const slug = (request.params as { slug: string }).slug;
      const body = parseOrThrow(updateCategoryBody, request.body ?? {});

      const category = await db
        .selectFrom("categories")
        .selectAll()
        .where("slug", "=", slug)
        .executeTakeFirst();
      if (!category) throw notFound("category_not_found", "分类不存在");

      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.display_order !== undefined) patch.display_order = body.display_order;
      if (Object.keys(patch).length > 0) {
        await db.updateTable("categories").set(patch).where("id", "=", category.id).execute();
      }

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "category.update",
          target_type: "category",
          target_id: slug,
          detail_json: JSON.stringify({ fields: Object.keys(patch) }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true };
    });
  };
}
