export type AuthSurface = "worker" | "venue" | "admin";
export type StoredSession = {
  id: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  mfaVerifiedAt?: Date | null;
};
export type StoredIdentity = {
  id: string;
  emailVerified: boolean;
  phoneNumberVerified?: boolean;
  twoFactorEnabled?: boolean;
};

export const sessionMaxAgeSeconds: Record<AuthSurface, number> = {
  worker: 7 * 24 * 60 * 60,
  venue: 24 * 60 * 60,
  admin: 8 * 60 * 60,
};

// Inputs come from current persisted auth records, never browser claims.
// Domain membership and financial activation remain additional checks.
export function sessionAssurance(session: StoredSession | null, user: StoredIdentity | null, surface: AuthSurface, now = new Date()): "aal1" | "aal2" | null {
  if (!Object.hasOwn(sessionMaxAgeSeconds, surface)) return null;
  if (!session || !user || session.userId !== user.id || !session.id) return null;
  const time = now.getTime();
  const created = session.createdAt.getTime();
  const expires = session.expiresAt.getTime();
  if (![time, created, expires].every(Number.isFinite) || created > time || expires <= time || time - created >= sessionMaxAgeSeconds[surface] * 1000) return null;
  if (surface === "worker" && user.phoneNumberVerified !== true) return null;
  if (surface !== "worker" && user.emailVerified !== true) return null;
  const proof = session.mfaVerifiedAt?.getTime();
  const mfa = user.twoFactorEnabled === true && proof !== undefined && Number.isFinite(proof) && proof >= created && proof <= time;
  if (surface === "admin" && !mfa) return null;
  return mfa ? "aal2" : "aal1";
}
