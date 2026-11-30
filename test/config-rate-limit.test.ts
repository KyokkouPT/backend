import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

/**
 * 限流配置。
 *
 * 压测与"反代后集中入口"都需要调整它；0 表示关闭。
 * 这里只验解析，不验 fastify 行为（那属于 @fastify/rate-limit 的事）。
 */
describe("rate limit config", () => {
  const base = { NODE_ENV: "test", SESSION_SECRET: "x".repeat(40) } as const;

  it("默认 600 / 1 minute", () => {
    const config = loadConfig({ ...base });
    expect(config.rateLimitMax).toBe(600);
    expect(config.rateLimitWindow).toBe("1 minute");
  });

  it("可以调大或关闭（0）", () => {
    expect(loadConfig({ ...base, RATE_LIMIT_MAX: "100000" }).rateLimitMax).toBe(100000);
    expect(loadConfig({ ...base, RATE_LIMIT_MAX: "0" }).rateLimitMax).toBe(0);
  });

  it("可以改窗口", () => {
    expect(loadConfig({ ...base, RATE_LIMIT_WINDOW: "10 seconds" }).rateLimitWindow).toBe("10 seconds");
  });

  it("非法值被拒", () => {
    expect(() => loadConfig({ ...base, RATE_LIMIT_MAX: "-1" })).toThrow();
    expect(() => loadConfig({ ...base, RATE_LIMIT_MAX: "abc" })).toThrow();
    expect(() => loadConfig({ ...base, RATE_LIMIT_WINDOW: "" })).toThrow();
  });
});
