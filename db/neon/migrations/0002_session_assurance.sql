-- Durable session-specific assurance, replay protection and audit.
create table swifttip_auth."mfa_attempts" (
  "user_id" uuid not null,
  "window_started_at" timestamp with time zone not null,
  "attempts" integer not null,
  constraint "mfa_attempts_attempts_check" CHECK ((attempts > 0)),
  constraint "mfa_attempts_pkey" PRIMARY KEY (user_id),
  constraint "mfa_attempts_user_id_fkey" FOREIGN KEY (user_id) REFERENCES swifttip_auth."user"(id) ON DELETE CASCADE
);


create table swifttip_auth."used_mfa_codes" (
  "user_id" uuid not null,
  "code_digest" text not null,
  "expires_at" timestamp with time zone not null,
  constraint "used_mfa_codes_code_digest_check" CHECK ((code_digest ~ '^[0-9a-f]{64}$'::text)),
  constraint "used_mfa_codes_pkey" PRIMARY KEY (user_id, code_digest),
  constraint "used_mfa_codes_user_id_fkey" FOREIGN KEY (user_id) REFERENCES swifttip_auth."user"(id) ON DELETE CASCADE
);


create table swifttip_auth."mfa_audit" (
  "id" uuid default gen_random_uuid() not null,
  "session_id" uuid not null,
  "user_id" uuid not null,
  "action" text not null,
  "recorded_at" timestamp with time zone default now() not null,
  constraint "mfa_audit_action_check" CHECK ((action = ANY (ARRAY['session_mfa_verified'::text, 'session_mfa_cleared'::text]))),
  constraint "mfa_audit_pkey" PRIMARY KEY (id)
);

revoke all on swifttip_auth.mfa_attempts,swifttip_auth.used_mfa_codes,swifttip_auth.mfa_audit from public,swifttip_auth_server,swifttip_runtime;

CREATE OR REPLACE FUNCTION swifttip_auth.admit_mfa_attempt(p_user_id uuid, p_session_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'swifttip_auth', 'pg_temp'
AS $function$
declare v_allowed boolean;
begin
  if not exists(select 1 from swifttip_auth."session" s join swifttip_auth."user" u on u.id=s."userId"
    where s.id=p_session_id and s."userId"=p_user_id and u."emailVerified" is true
    and s."expiresAt">now() and s."createdAt">now()-interval '8 hours' and s."createdAt"<=now()) then return false; end if;
  insert into swifttip_auth.mfa_attempts as a(user_id,window_started_at,attempts)
  values(p_user_id,now(),1)
  on conflict(user_id) do update set
    attempts=case when a.window_started_at<=now()-interval '15 minutes' then 1 else a.attempts+1 end,
    window_started_at=case when a.window_started_at<=now()-interval '15 minutes' then now() else a.window_started_at end
  returning attempts<=5 into v_allowed;
  return v_allowed;
end;
$function$;

CREATE OR REPLACE FUNCTION swifttip_auth.audit_session_mfa()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'swifttip_auth', 'pg_temp'
AS $function$
begin
  if new."mfaVerifiedAt" is distinct from old."mfaVerifiedAt" then
    insert into swifttip_auth.mfa_audit(session_id,user_id,action)
    values(new.id,new."userId",case when new."mfaVerifiedAt" is null then 'session_mfa_cleared' else 'session_mfa_verified' end);
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION swifttip_auth.consume_mfa_code(p_user_id uuid, p_digest text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'swifttip_auth', 'pg_temp'
AS $function$
declare v_claimed boolean;
begin
  if p_digest is null or p_digest!~'^[0-9a-f]{64}$' then return false; end if;
  insert into swifttip_auth.used_mfa_codes as c(user_id,code_digest,expires_at)
  values(p_user_id,p_digest,now()+interval '120 seconds')
  on conflict(user_id,code_digest) do update set expires_at=excluded.expires_at where c.expires_at<=now()
  returning true into v_claimed;
  return coalesce(v_claimed,false);
end;
$function$;

CREATE OR REPLACE FUNCTION swifttip_auth.session_assurance(p_token text, p_surface text)
 RETURNS TABLE(session_id uuid, user_id uuid, aal text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'swifttip_auth', 'pg_temp'
AS $function$
  select s.id,s."userId",
    case when u."twoFactorEnabled" is true and s."mfaVerifiedAt" >= s."createdAt" and s."mfaVerifiedAt" <= now() then 'aal2' else 'aal1' end
  from swifttip_auth."session" s join swifttip_auth."user" u on u.id=s."userId"
  where s.token=p_token and s."expiresAt">now() and s."createdAt"<=now()
    and s."createdAt">now()-case p_surface when 'worker' then interval '7 days' when 'venue' then interval '24 hours' when 'admin' then interval '8 hours' else interval '0 seconds' end
    and ((p_surface='worker' and u."phoneNumberVerified" is true) or (p_surface in ('venue','admin') and u."emailVerified" is true))
    and (p_surface<>'admin' or (u."twoFactorEnabled" is true and s."mfaVerifiedAt">=s."createdAt" and s."mfaVerifiedAt"<=now()));
$function$;

revoke all on function swifttip_auth.session_assurance(text,text) from public;
grant execute on function swifttip_auth.session_assurance(text,text) to swifttip_runtime,swifttip_auth_server;
revoke all on function swifttip_auth.admit_mfa_attempt(uuid,uuid) from public;
grant execute on function swifttip_auth.admit_mfa_attempt(uuid,uuid) to swifttip_auth_server;
revoke all on function swifttip_auth.consume_mfa_code(uuid,text) from public;
grant execute on function swifttip_auth.consume_mfa_code(uuid,text) to swifttip_auth_server;
revoke all on function swifttip_auth.audit_session_mfa() from public;
create trigger session_mfa_audit after update of "mfaVerifiedAt" on swifttip_auth."session"
for each row execute function swifttip_auth.audit_session_mfa();

