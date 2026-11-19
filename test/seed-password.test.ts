import { describe, expect, it } from "vitest";
import { assertSeedAllowed, resolveSeedPassword } from "../src/db/seed-cli.js";

describe("seed password resolution", () => {
  it("uses an explicit SEED_PASSWORD without printing a generated one", () => {
    const result = resolveSeedPassword("explicit-password");
    expect(result).toEqual({ password: "explicit-password", generated: false });
  });

  it("generates a distinct random password when SEED_PASSWORD is absent", () => {
    const first = resolveSeedPassword(null);
    const second = resolveSeedPassword(null);
    expect(first.generated).toBe(true);
    expect(first.password.length).toBeGreaterThanOrEqual(16);
    expect(second.generated).toBe(true);
    expect(first.password).not.toBe(second.password);
  });
});

describe("seed guard", () => {
  it("refuses to seed a production environment", () => {
    expect(() => assertSeedAllowed("production")).toThrow(/生产环境禁止执行 pnpm seed/);
  });

  it("allows development and test environments", () => {
    expect(() => assertSeedAllowed("development")).not.toThrow();
    expect(() => assertSeedAllowed("test")).not.toThrow();
  });
});
