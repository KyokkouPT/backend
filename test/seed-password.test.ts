import { describe, expect, it } from "vitest";
import { resolveSeedPassword } from "../src/db/seed-cli.js";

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
