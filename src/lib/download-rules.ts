import { sql, type Transaction } from "kysely";
import type { Db } from "../db/db.js";
import type { Database } from "../db/types.js";
import { HttpProblem } from "./problem.js";

export async function downloadRulesFor(db: Db, userId: number | null) {
  const state = await db.selectFrom("download_rule_state").selectAll().where("id", "=", 1).executeTakeFirstOrThrow();
  const published = state.current_version > 0 ? await db.selectFrom("download_rule_versions").selectAll()
    .where("version", "=", state.current_version).executeTakeFirstOrThrow() : null;
  const accepted = userId !== null && published !== null && Boolean(await db.selectFrom("download_rule_acceptances").select("user_id")
    .where("user_id", "=", userId).where("version", "=", published.version).executeTakeFirst());
  const enabled = Number(state.enabled) === 1 && published !== null;
  return { version: published?.version ?? 0, markdown: published?.markdown ?? "", published_at: published ? Number(published.published_at) : null,
    enabled, accepted, required: enabled && !accepted };
}

export async function assertDownloadRulesAccepted(db: Db, userId: number): Promise<void> {
  const status = await downloadRulesFor(db, userId);
  if (status.required) throw new HttpProblem(403, "download_rules_confirmation_required", "请先登录网页确认当前版本的下载规则，再使用下载或 RSS");
}

async function lockState(trx: Transaction<Database>) {
  await trx.updateTable("download_rule_state").set({ lock_revision: sql`lock_revision + 1` }).where("id", "=", 1).execute();
  return trx.selectFrom("download_rule_state").selectAll().where("id", "=", 1).executeTakeFirstOrThrow();
}

export async function acceptDownloadRules(db: Db, userId: number, version: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const state = await lockState(trx);
    const user = await trx.selectFrom("users").select("status").where("id", "=", userId).executeTakeFirst();
    if (user?.status !== "active") throw new HttpProblem(403, "forbidden", "当前账号无法确认下载规则");
    if (version < 1 || Number(state.current_version) !== version) throw new HttpProblem(409, "download_rules_version_changed", "规则已更新，请重新阅读当前版本");
    const existing = await trx.selectFrom("download_rule_acceptances").select("user_id").where("user_id", "=", userId).where("version", "=", version).executeTakeFirst();
    if (!existing) {
      await trx.insertInto("download_rule_acceptances").values({ user_id: userId, version, accepted_at: Date.now() }).execute();
    }
  });
}

export async function saveDownloadRulesDraft(db: Db, input: { markdown: string; revision: number; enabled?: boolean }, actorId: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const state = await lockState(trx);
    if (Number(state.draft_revision) !== input.revision) throw new HttpProblem(409, "download_rules_draft_changed", "草稿已被其他管理员修改，请刷新");
    if (input.enabled && Number(state.current_version) === 0) throw new HttpProblem(409, "download_rules_not_published", "请先发布下载规则");
    await trx.updateTable("download_rule_state").set({ draft_markdown: input.markdown,
      draft_revision: Number(state.draft_revision) + 1, ...(input.enabled === undefined ? {} : { enabled: input.enabled ? 1 : 0 }) }).where("id", "=", 1).execute();
    await trx.insertInto("audit_logs").values({ actor_id: actorId, action: "download_rules.draft", target_type: "download_rules",
      target_id: String(state.current_version), detail_json: JSON.stringify({ enabled: input.enabled }), ip: null, created_at: Date.now() }).execute();
  });
}

export async function publishDownloadRules(db: Db, revision: number, actorId: number): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const state = await lockState(trx);
    if (Number(state.draft_revision) !== revision) throw new HttpProblem(409, "download_rules_draft_changed", "草稿已更新，请刷新后发布");
    if (!state.draft_markdown.trim()) throw new HttpProblem(400, "download_rules_empty", "不能发布空规则");
    const version = Number(state.current_version) + 1;
    await trx.insertInto("download_rule_versions").values({ version, markdown: state.draft_markdown, published_at: Date.now(), publisher_id: actorId }).execute();
    await trx.updateTable("download_rule_state").set({ current_version: version, enabled: 1, draft_revision: revision + 1 }).where("id", "=", 1).execute();
    await trx.insertInto("audit_logs").values({ actor_id: actorId, action: "download_rules.publish", target_type: "download_rules",
      target_id: String(version), detail_json: null, ip: null, created_at: Date.now() }).execute();
    return version;
  });
}
