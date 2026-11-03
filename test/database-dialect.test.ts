import { describe, expect, it } from "vitest";
import { isMariaDbVersion } from "../src/db/migrate.js";

describe("database server version detection", () => {
  it("recognizes MariaDB version strings", () => {
    expect(isMariaDbVersion("11.4.2-MariaDB-1:11.4.2+maria~ubu2404")).toBe(true);
    expect(isMariaDbVersion("10.11.6-MariaDB")).toBe(true);
  });

  it("keeps MySQL version strings as MySQL", () => {
    expect(isMariaDbVersion("8.4.0")).toBe(false);
    expect(isMariaDbVersion("8.0.36-0ubuntu0.22.04.1")).toBe(false);
  });
});
