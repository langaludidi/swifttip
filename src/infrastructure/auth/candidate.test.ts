import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthCandidate, getCandidateSessionAssurance } from "./candidate";

// RFC 6238 fixture generator. Production verification belongs to Better Auth.
function totp(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.toUpperCase().replace(/=+$/, "")].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  return String((hash.readUInt32BE(hash[hash.length - 1] & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}

function fixture() {
  const db: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [], rateLimit: [], twoFactor: [] };
  let emailCode = "";
  let smsCode = "";
  const consumed = new Map<string, number>();
  const isActiveAdmin = vi.fn(async () => true);
  const admitMfaAttempt = vi.fn(async () => true);
  const consumeMfaCode = vi.fn(async (_user: string, digest: string) => {
    if ((consumed.get(digest) ?? 0) > Date.now()) return false;
    consumed.set(digest, Date.now() + 120000);
    return true;
  });
  const auth = createAuthCandidate({
    database: memoryAdapter(db), baseURL: "http://localhost:3100",
    secret: "test-only-auth-contract-secret-not-for-deployment",
    sendEmail: async (_email, code) => { emailCode = code; },
    sendSms: async (_phone, code) => { smsCode = code; },
    isActiveAdmin, admitMfaAttempt, consumeMfaCode,
  });
  async function request(path: string, body: unknown = {}, cookie = "") {
    return auth.handler(new Request(`http://localhost:3100/api/auth${path}`, {
      method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3100", cookie }, body: JSON.stringify(body),
    }));
  }
  function cookies(response: Response) { return response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; "); }
  async function login() {
    vi.setSystemTime(Date.now() + 61000);
    expect((await request("/email-otp/send-verification-otp", { email: "admin@example.test", type: "sign-in" })).status).toBe(200);
    const response = await request("/sign-in/email-otp", { email: "admin@example.test", otp: emailCode });
    expect(response.status).toBe(200);
    return cookies(response);
  }
  async function enroll() {
    const cookie = await login();
    const response = await request("/two-factor/enable", {}, cookie);
    expect(response.status).toBe(200);
    const secret = new URL((await response.json()).totpURI).searchParams.get("secret")!;
    const verified = await request("/two-factor/verify-totp", { code: totp(secret) }, cookie);
    expect(verified.status).toBe(200);
    return { cookie: cookies(verified) || cookie, secret };
  }
  const assurance = (cookie: string, surface: "worker" | "venue" | "admin" = "admin") => getCandidateSessionAssurance(auth, new Headers({ cookie }), surface, isActiveAdmin);
  return { auth, db, request, login, enroll, assurance, cookies, isActiveAdmin, admitMfaAttempt, consumeMfaCode, get smsCode() { return smsCode; } };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-27T12:00:00Z")); });
afterEach(() => vi.useRealTimers());

describe("auth candidate session-specific MFA", () => {
  it("denies admin access until this email-OTP session passes TOTP", async () => {
    const f = fixture();
    const cookie = await f.login();
    expect(await f.assurance(cookie)).toBeNull();
    expect(await f.assurance(cookie, "venue")).toBe("aal1");
    const enabled = await f.request("/two-factor/enable", {}, cookie);
    const secret = new URL((await enabled.json()).totpURI).searchParams.get("secret")!;
    expect(await f.assurance(cookie)).toBeNull();
    const response = await f.request("/two-factor/verify-totp", { code: totp(secret) }, cookie);
    expect(response.status).toBe(200);
    expect(await f.assurance(f.cookies(response))).toBe("aal2");
    expect(await f.assurance(cookie)).toBeNull();
    const session = await f.auth.api.getSession({ headers: new Headers({ cookie: f.cookies(response) }) });
    expect(session?.session).not.toHaveProperty("mfaVerifiedAt");
  });
  it("does not inherit proof from another session on an enrolled account", async () => {
    const f = fixture();
    const first = await f.enroll();
    const second = await f.login();
    expect(await f.assurance(first.cookie)).toBe("aal2");
    expect(await f.assurance(second)).toBeNull();
    expect((await f.request("/two-factor/verify-totp", { code: totp(first.secret) }, second)).status).toBe(200);
    expect(await f.assurance(second)).toBe("aal2");
  });
  it("rejects an invalid code and forged proof/session fields", async () => {
    const f = fixture();
    const enrolled = await f.enroll();
    const cookie = await f.login();
    const wrongCode = totp(enrolled.secret) === "000000" ? "999999" : "000000";
    expect((await f.request("/two-factor/verify-totp", { code: wrongCode, mfaVerifiedAt: new Date(), sessionId: f.db.session[0].id }, cookie)).status).not.toBe(200);
    expect(await f.assurance(cookie)).toBeNull();
    expect((await f.request("/update-session", { mfaVerifiedAt: new Date() }, cookie)).status).toBe(404);
    expect(await f.assurance(cookie)).toBeNull();
    expect(await f.assurance(enrolled.cookie)).toBe("aal2");
  });
  it("fails closed when persistent throttling denies or fails", async () => {
    const f = fixture();
    const enrolled = await f.enroll();
    const cookie = await f.login();
    f.admitMfaAttempt.mockResolvedValue(false);
    expect((await f.request("/two-factor/verify-totp", { code: totp(enrolled.secret) }, cookie)).status).toBe(429);
    expect(await f.assurance(cookie)).toBeNull();
    f.admitMfaAttempt.mockRejectedValue(new Error("Unavailable"));
    expect((await f.request("/two-factor/verify-totp", { code: totp(enrolled.secret) }, cookie)).status).toBe(503);
    expect(await f.assurance(cookie)).toBeNull();
  });
  it("rejects code reuse across sessions", async () => {
    const f = fixture();
    const enrolled = await f.enroll();
    const first = await f.login();
    const second = await f.login();
    const code = totp(enrolled.secret);
    expect((await f.request("/two-factor/verify-totp", { code }, first)).status).toBe(200);
    expect((await f.request("/two-factor/verify-totp", { code }, second)).status).not.toBe(200);
    expect(await f.assurance(second)).toBeNull();
  });
  it("does not elevate when the durable replay guard is unavailable", async () => {
    const f = fixture();
    const enrolled = await f.enroll();
    const cookie = await f.login();
    f.consumeMfaCode.mockRejectedValue(new Error("Unavailable"));
    expect((await f.request("/two-factor/verify-totp", { code: totp(enrolled.secret) }, cookie)).status).toBe(503);
    expect(await f.assurance(cookie)).toBeNull();
  });
  it("rechecks membership and persisted session revocation", async () => {
    const f = fixture();
    const enrolled = await f.enroll();
    f.isActiveAdmin.mockResolvedValue(false);
    expect(await f.assurance(enrolled.cookie)).toBeNull();
    f.isActiveAdmin.mockResolvedValue(true);
    expect((await f.request("/sign-out", {}, enrolled.cookie)).status).toBe(200);
    expect(await f.assurance(enrolled.cookie)).toBeNull();
  });
  it("rejects MFA operations for nonadmins and stale sessions", async () => {
    const f = fixture();
    const cookie = await f.login();
    f.isActiveAdmin.mockResolvedValue(false);
    expect((await f.request("/two-factor/enable", {}, cookie)).status).toBe(401);
    f.isActiveAdmin.mockResolvedValue(true);
    vi.setSystemTime(Date.now() + 8 * 3600000);
    expect((await f.request("/two-factor/enable", {}, cookie)).status).toBe(401);
  });
  it("cannot replace authenticator enrolment with the plugin's OTP method", async () => {
    const f = fixture();
    const cookie = await f.login();
    expect((await f.request("/two-factor/enable", { method: "otp" }, cookie)).status).toBe(400);
    expect(await f.assurance(cookie)).toBeNull();
    expect(f.db.user[0].twoFactorEnabled).not.toBe(true);
  });
  it("rejects disable, recovery and trusted-device bypass endpoints", async () => {
    const f = fixture();
    const enrolled = await f.enroll();
    expect((await f.request("/two-factor/disable", {}, enrolled.cookie)).status).toBe(404);
    expect((await f.request("/two-factor/verify-backup-code", { code: "anything" }, enrolled.cookie)).status).toBe(404);
    const cookie = await f.login();
    expect((await f.request("/two-factor/verify-totp", { code: totp(enrolled.secret), trustDevice: true }, cookie)).status).toBe(400);
    expect(await f.assurance(cookie)).toBeNull();
  });
  it("creates a verified phone identity only after OTP without admin assurance", async () => {
    const f = fixture();
    const phoneNumber = "+27710000001";
    expect((await f.request("/phone-number/send-otp", { phoneNumber })).status).toBe(200);
    expect(f.db.user).toHaveLength(0);
    const response = await f.request("/phone-number/verify", { phoneNumber, code: f.smsCode, mfaVerifiedAt: new Date() });
    expect(response.status).toBe(200);
    expect(f.db.user).toHaveLength(1);
    expect(f.db.user[0].phoneNumberVerified).toBe(true);
    expect(await f.assurance(f.cookies(response), "worker")).toBe("aal1");
    expect(await f.assurance(f.cookies(response))).toBeNull();
    expect((await f.request("/phone-number/verify", { phoneNumber, code: f.smsCode })).status).not.toBe(200);
  });
});
