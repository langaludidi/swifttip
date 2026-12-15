import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthPostgresPool, postgresMfaGuards } from "./postgres";

const mocks = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), config: vi.fn() }));
vi.mock("pg", () => ({ Pool: vi.fn(function (config: unknown) { mocks.config(config); return { query: mocks.query, end: mocks.end }; }) }));
beforeEach(() => { vi.resetAllMocks(); mocks.query.mockResolvedValue({ rows: [{ safe: true }] }); mocks.end.mockResolvedValue(undefined); });

describe("candidate PostgreSQL trust boundary", () => {
  it("pins verified TLS and the private schema, overriding URL options", async () => {
    await createAuthPostgresPool("postgresql://test:synthetic@db.example.invalid/auth?sslmode=disable&options=-c%20search_path%3Dpublic");
    const config = mocks.config.mock.calls[0][0];
    expect(new URL(config.connectionString).searchParams.get("sslmode")).toBe("verify-full");
    expect(new URL(config.connectionString).searchParams.has("options")).toBe(false);
    expect(config.options).toBe("-c search_path=swifttip_auth,pg_catalog");
  });
  it.each([{ rows: [] }, { rows: [{ safe: false }] }])("refuses unverified or overprivileged connections", async ({ rows }) => {
    mocks.query.mockResolvedValue({ rows });
    await expect(createAuthPostgresPool("postgres://test:synthetic@db.example.invalid/auth")).rejects.toThrow("could not be verified");
    expect(mocks.end).toHaveBeenCalledOnce();
  });
  it("does not expose a database error or malformed connection input", async () => {
    mocks.query.mockRejectedValue(new Error("private database detail"));
    await expect(createAuthPostgresPool("postgres://test:synthetic@db.example.invalid/auth")).rejects.toThrow("could not be verified");
    await expect(createAuthPostgresPool("not-a-url-with-private-data")).rejects.toThrow("Invalid PostgreSQL connection configuration");
  });
  it("binds MFA inputs as values and rejects missing admission results", async () => {
    const guards = postgresMfaGuards({ query: mocks.query } as Parameters<typeof postgresMfaGuards>[0]);
    mocks.query.mockResolvedValue({ rows: [] });
    expect(await guards.admitMfaAttempt("user-input", "session-input")).toBe(false);
    expect(mocks.query.mock.calls[0][0]).not.toContain("user-input");
    expect(mocks.query.mock.calls[0][1]).toEqual(["user-input", "session-input"]);
    expect(await guards.consumeMfaCode("user-input", "digest-input")).toBe(false);
    expect(mocks.query.mock.calls[1][0]).not.toContain("digest-input");
    expect(mocks.query.mock.calls[1][1]).toEqual(["user-input", "digest-input"]);
  });
});
