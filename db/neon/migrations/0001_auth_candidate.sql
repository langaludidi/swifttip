-- Isolated auth candidate. Legacy/domain and existing neon_auth objects are untouched.
-- Schema verified against Better Auth 1.7.14 and development PostgreSQL metadata.
create schema swifttip_auth;
revoke all on schema swifttip_auth from public;
create role swifttip_auth_server nologin noinherit nobypassrls;
create role swifttip_runtime nologin noinherit nobypassrls;
grant usage on schema swifttip_auth to swifttip_auth_server, swifttip_runtime;

create table swifttip_auth."user" (
  "id" uuid not null,
  "name" text not null,
  "email" text not null,
  "emailVerified" boolean default false not null,
  "image" text,
  "createdAt" timestamp with time zone not null,
  "updatedAt" timestamp with time zone not null,
  "phoneNumber" text,
  "phoneNumberVerified" boolean,
  "twoFactorEnabled" boolean default false,
  constraint "user_email_key" UNIQUE (email),
  constraint "user_phoneNumber_key" UNIQUE ("phoneNumber"),
  constraint "user_pkey" PRIMARY KEY (id)
);

revoke all on swifttip_auth."user" from public;
grant select,insert,update,delete on swifttip_auth."user" to swifttip_auth_server;

create table swifttip_auth."session" (
  "id" uuid not null,
  "expiresAt" timestamp with time zone not null,
  "token" text not null,
  "createdAt" timestamp with time zone not null,
  "updatedAt" timestamp with time zone not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" uuid not null,
  "mfaVerifiedAt" timestamp with time zone,
  constraint "session_pkey" PRIMARY KEY (id),
  constraint "session_token_key" UNIQUE (token),
  constraint "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES swifttip_auth."user"(id) ON DELETE CASCADE
);
CREATE INDEX "auth_session_userId_idx" ON swifttip_auth.session USING btree ("userId");
revoke all on swifttip_auth."session" from public;
grant select,insert,update,delete on swifttip_auth."session" to swifttip_auth_server;

create table swifttip_auth."account" (
  "id" uuid not null,
  "accountId" text not null,
  "providerId" text not null,
  "userId" uuid not null,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamp with time zone,
  "refreshTokenExpiresAt" timestamp with time zone,
  "scope" text,
  "password" text,
  "createdAt" timestamp with time zone not null,
  "updatedAt" timestamp with time zone not null,
  constraint "account_pkey" PRIMARY KEY (id),
  constraint "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES swifttip_auth."user"(id) ON DELETE CASCADE
);
CREATE INDEX "auth_account_userId_idx" ON swifttip_auth.account USING btree ("userId");
revoke all on swifttip_auth."account" from public;
grant select,insert,update,delete on swifttip_auth."account" to swifttip_auth_server;

create table swifttip_auth."verification" (
  "id" uuid not null,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" timestamp with time zone not null,
  "createdAt" timestamp with time zone not null,
  "updatedAt" timestamp with time zone not null,
  constraint "verification_pkey" PRIMARY KEY (id)
);
CREATE INDEX auth_verification_identifier_idx ON swifttip_auth.verification USING btree (identifier);
revoke all on swifttip_auth."verification" from public;
grant select,insert,update,delete on swifttip_auth."verification" to swifttip_auth_server;

create table swifttip_auth."twoFactor" (
  "id" uuid not null,
  "secret" text not null,
  "backupCodes" text not null,
  "userId" uuid not null,
  "verified" boolean default true,
  "failedVerificationCount" integer default 0,
  "lockedUntil" timestamp with time zone,
  constraint "twoFactor_pkey" PRIMARY KEY (id),
  constraint "twoFactor_userId_fkey" FOREIGN KEY ("userId") REFERENCES swifttip_auth."user"(id) ON DELETE RESTRICT
);
CREATE INDEX "auth_twoFactor_secret_idx" ON swifttip_auth."twoFactor" USING btree (secret);
CREATE INDEX "auth_twoFactor_userId_idx" ON swifttip_auth."twoFactor" USING btree ("userId");
revoke all on swifttip_auth."twoFactor" from public;
grant select,insert,update,delete on swifttip_auth."twoFactor" to swifttip_auth_server;

create table swifttip_auth."rateLimit" (
  "id" uuid not null,
  "key" text not null,
  "count" integer not null,
  "lastRequest" bigint not null,
  constraint "rateLimit_key_key" UNIQUE (key),
  constraint "rateLimit_pkey" PRIMARY KEY (id)
);

revoke all on swifttip_auth."rateLimit" from public;
grant select,insert,update,delete on swifttip_auth."rateLimit" to swifttip_auth_server;

