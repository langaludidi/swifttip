import { createHmac, randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx, isAPIError } from "better-auth/api";
import { emailOTP, phoneNumber, twoFactor } from "better-auth/plugins";
import { sessionAssurance, type StoredSession, type StoredIdentity } from "./session-policy";

type CandidateDependencies = {
  database: NonNullable<BetterAuthOptions["database"]>;
  baseURL: string;
  secret: string;
  sendSms: (phone: string, code: string) => Promise<void>;
  sendEmail: (email: string, code: string) => Promise<void>;
  isActiveAdmin: (userId: string) => Promise<boolean>;
  // Persistent account/session admission. Failures must reject the operation.
  admitMfaAttempt: (userId: string, sessionId: string) => Promise<boolean>;
  // Atomically reject reuse across sessions; retain each digest for at least 120s.
  consumeMfaCode: (userId: string, codeDigest: string) => Promise<boolean>;
};

const allowedPaths = new Set([
  "/phone-number/send-otp", "/phone-number/verify",
  "/email-otp/send-verification-otp", "/sign-in/email-otp",
  "/get-session", "/sign-out", "/two-factor/enable", "/two-factor/verify-totp",
]);

// Isolated migration candidate: not mounted on the application's live routes.
export function createAuthCandidate(deps: CandidateDependencies) {
  const origin = new URL(deps.baseURL);
  if (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname))) throw new Error("Auth requires HTTPS outside localhost");
  if (deps.secret.length < 32) throw new Error("A server-managed auth secret of at least 32 characters is required");

  return betterAuth({
    appName: "SwiftTip", baseURL: origin.origin, secret: deps.secret, database: deps.database,
    advanced: { database: { generateId: () => randomUUID() } },
    session: {
      expiresIn: 7 * 24 * 60 * 60, updateAge: 0, cookieCache: { enabled: false },
      additionalFields: { mfaVerifiedAt: { type: "date", required: false, input: false, returned: false } },
    },
    rateLimit: {
      enabled: true, storage: "database", window: 60, max: 60,
      customRules: {
        "/phone-number/send-otp": { window: 60, max: 1 },
        "/email-otp/send-verification-otp": { window: 60, max: 1 },
        "/phone-number/verify": { window: 60, max: 5 },
        "/sign-in/email-otp": { window: 60, max: 5 },
      },
    },
    databaseHooks: { session: { create: { before: async (session) => ({ data: { ...session, mfaVerifiedAt: null } }) } } },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!allowedPaths.has(ctx.path)) throw new APIError("NOT_FOUND");
        if (!ctx.path.startsWith("/two-factor/")) return;
        if (ctx.path === "/two-factor/enable" && ctx.body?.method && ctx.body.method !== "totp") throw new APIError("BAD_REQUEST");
        const current = await getAuthoritativeSessionFromCtx(ctx);
        if (!current || !sessionAssurance(current.session, current.user, "venue") ||
            Date.now() - current.session.createdAt.getTime() >= 8 * 60 * 60 * 1000 ||
            !(await deps.isActiveAdmin(current.user.id))) throw new APIError("UNAUTHORIZED");
        let admitted: boolean;
        try { admitted = await deps.admitMfaAttempt(current.user.id, current.session.id); }
        catch { throw new APIError("SERVICE_UNAVAILABLE"); }
        if (!admitted) throw new APIError("TOO_MANY_REQUESTS");
        if (ctx.body?.trustDevice) throw new APIError("BAD_REQUEST", { message: "Verify this session with your authenticator" });
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/two-factor/verify-totp" || isAPIError(ctx.context.returned)) return;
        // Enrolment may rotate the session. Elevate only the surviving session;
        // never accept a token/session ID supplied in the request body.
        const current = ctx.context.newSession ?? ctx.context.session;
        if (!current) throw new APIError("UNAUTHORIZED");
        const persisted = await ctx.context.internalAdapter.findSession(current.session.token);
        if (!persisted || persisted.session.id !== current.session.id || persisted.user.twoFactorEnabled !== true) throw new APIError("UNAUTHORIZED");
        const digest = createHmac("sha256", deps.secret).update(`${persisted.user.id}:${ctx.body.code}`).digest("hex");
        let consumed: boolean;
        try { consumed = await deps.consumeMfaCode(persisted.user.id, digest); }
        catch { throw new APIError("SERVICE_UNAVAILABLE"); }
        if (!consumed) throw new APIError("UNAUTHORIZED");
        const updated = await ctx.context.internalAdapter.updateSession(persisted.session.token, { mfaVerifiedAt: new Date() });
        if (!updated) throw new APIError("UNAUTHORIZED");
      }),
    },
    plugins: [
      phoneNumber({
        otpLength: 6, expiresIn: 300, allowedAttempts: 3, requireVerification: true,
        phoneNumberValidator: (phone) => /^\+27[6-8][0-9]{8}$/.test(phone),
        sendOTP: ({ phoneNumber: phone, code }) => deps.sendSms(phone, code),
        signUpOnVerification: {
          getTempEmail: (phone) => `${createHmac("sha256", deps.secret).update(phone).digest("hex")}@worker.invalid`,
          getTempName: () => "Worker",
        },
      }),
      emailOTP({
        otpLength: 6, expiresIn: 300, allowedAttempts: 3, storeOTP: "hashed",
        sendVerificationOTP: ({ email, otp, type }) => {
          if (type !== "sign-in") throw new APIError("BAD_REQUEST");
          return deps.sendEmail(email, otp);
        },
      }),
      twoFactor({ issuer: "SwiftTip", allowPasswordless: true, skipVerificationOnEnable: false, backupCodeOptions: { storeBackupCodes: "encrypted" } }),
    ],
  });
}

export type AuthCandidate = ReturnType<typeof createAuthCandidate>;

export async function getCandidateSessionAssurance(auth: AuthCandidate, headers: Headers, surface: "worker" | "venue" | "admin", isActiveAdmin: (userId: string) => Promise<boolean>) {
  const verified = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
  if (!verified) return null;
  const adapter = (await auth.$context).adapter;
  // findSession()/getSession() strip returned:false fields. Read proof directly
  // from the server adapter only after validating the signed session cookie.
  const session = await adapter.findOne<StoredSession>({ model: "session", where: [{ field: "id", value: verified.session.id }, { field: "token", value: verified.session.token }] });
  const user = await adapter.findOne<StoredIdentity>({ model: "user", where: [{ field: "id", value: verified.user.id }] });
  if (!session || !user || session.userId !== user.id) return null;
  if (surface === "admin" && !(await isActiveAdmin(user.id))) return null;
  return sessionAssurance(session, user, surface);
}
