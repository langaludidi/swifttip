import { describe, expect, it } from "vitest";
import { sessionAssurance } from "./session-policy";

const now = new Date("2026-10-27T12:00:00Z");
const user = { id: "user-1", emailVerified: true, phoneNumberVerified: true, twoFactorEnabled: true };
const session = { id: "session-1", userId: user.id, createdAt: new Date(now.getTime() - 60000), expiresAt: new Date(now.getTime() + 86400000), mfaVerifiedAt: now };

describe("persisted session assurance", () => {
  it("rejects unsupported surfaces", () => {
    expect(sessionAssurance(session, user, "unknown" as "admin", now)).toBeNull();
  });
  it("requires proof on this session even if the account has MFA enabled", () => {
    expect(sessionAssurance(session, user, "admin", now)).toBe("aal2");
    expect(sessionAssurance({ ...session, id: "new-session", mfaVerifiedAt: null }, user, "admin", now)).toBeNull();
  });
  it.each([
    { ...session, userId: "another-user" },
    { ...session, createdAt: new Date(now.getTime() + 1) },
    { ...session, expiresAt: now },
    { ...session, mfaVerifiedAt: new Date(session.createdAt.getTime() - 1) },
    { ...session, mfaVerifiedAt: new Date(now.getTime() + 1) },
    { ...session, createdAt: new Date("invalid") },
    { ...session, mfaVerifiedAt: new Date("invalid") },
    { ...session, createdAt: new Date(now.getTime() - 8 * 3600000) },
  ])("rejects mismatched, expired, malformed or stale proof", (value) => {
    expect(sessionAssurance(value, user, "admin", now)).toBeNull();
  });
  it("requires verified phone for workers and verified email for venue/admin", () => {
    expect(sessionAssurance(session, { ...user, phoneNumberVerified: false }, "worker", now)).toBeNull();
    expect(sessionAssurance(session, { ...user, emailVerified: false }, "venue", now)).toBeNull();
    expect(sessionAssurance(session, { ...user, emailVerified: false }, "admin", now)).toBeNull();
  });
  it.each([["worker", 7 * 24], ["venue", 24]] as const)("enforces the %s session age limit", (surface, hours) => {
    expect(sessionAssurance({ ...session, createdAt: new Date(now.getTime() - hours * 3600000) }, user, surface, now)).toBeNull();
  });
});
