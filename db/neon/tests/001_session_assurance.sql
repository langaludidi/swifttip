-- Synthetic records and temporary test role memberships roll back together.
-- Assertion errors propagate; only the successful-fixture sentinel is caught.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000000001';
  v_first uuid := '00000000-0000-4000-8000-000000000011';
  v_second uuid := '00000000-0000-4000-8000-000000000012';
  v_n integer;
begin
  begin
    execute format('grant swifttip_runtime to %I with inherit false, set true',session_user);
    execute format('grant swifttip_auth_server to %I with inherit false, set true',session_user);
    insert into swifttip_auth."user"(id,name,email,"emailVerified","createdAt","updatedAt","twoFactorEnabled","phoneNumberVerified")
    values(v_user,'Synthetic fixture','fixture@example.invalid',true,now()-interval '1 day',now(),true,true);
    insert into swifttip_auth."session"(id,"userId",token,"createdAt","updatedAt","expiresAt") values
      (v_first,v_user,'fixture-session-one',now()-interval '1 hour',now(),now()+interval '1 day'),
      (v_second,v_user,'fixture-session-two',now()-interval '1 hour',now(),now()+interval '1 day');

    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin')) then raise exception 'Unproved admin session admitted'; end if;
    if not exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','venue') where aal='aal1') then raise exception 'Verified email session unavailable'; end if;
    if has_table_privilege(current_user,'swifttip_auth.session','SELECT') or has_table_privilege(current_user,'swifttip_auth.session','UPDATE') then raise exception 'Runtime can read/alter raw sessions'; end if;
    if has_table_privilege(current_user,'swifttip_auth.user','SELECT') then raise exception 'Runtime can read identities'; end if;
    if has_function_privilege(current_user,'swifttip_auth.consume_mfa_code(uuid,text)','EXECUTE') then raise exception 'Runtime can claim second-factor verification'; end if;

    set local role swifttip_auth_server;
    for v_n in 1..5 loop
      if not swifttip_auth.admit_mfa_attempt(v_user,v_first) then raise exception 'Valid attempt rejected'; end if;
    end loop;
    if swifttip_auth.admit_mfa_attempt(v_user,v_second) then raise exception 'Account throttle bypassed with another session'; end if;
    if not swifttip_auth.consume_mfa_code(v_user,repeat('a',64)) then raise exception 'First code consumption rejected'; end if;
    if swifttip_auth.consume_mfa_code(v_user,repeat('a',64)) then raise exception 'Code consumed twice'; end if;
    if swifttip_auth.consume_mfa_code(v_user,'invalid') then raise exception 'Malformed digest accepted'; end if;
    update swifttip_auth."session" set "mfaVerifiedAt"=now() where id=v_first;
    if has_table_privilege(current_user,'swifttip_auth.mfa_audit','DELETE') or has_table_privilege(current_user,'swifttip_auth.mfa_audit','UPDATE') then raise exception 'Auth role can edit audit history'; end if;

    set local role swifttip_runtime;
    if not exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin') where aal='aal2' and user_id=v_user and session_id=v_first) then raise exception 'Verified session not admitted'; end if;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-two','admin')) then raise exception 'Assurance leaked across sessions'; end if;
    if exists(select 1 from swifttip_auth.session_assurance('unknown','admin')) then raise exception 'Unknown token admitted'; end if;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','unknown')) then raise exception 'Unknown surface admitted'; end if;

    set local role swifttip_auth_server;
    update swifttip_auth."session" set "mfaVerifiedAt"=now()+interval '1 minute' where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin')) then raise exception 'Future proof admitted'; end if;
    set local role swifttip_auth_server;
    update swifttip_auth."session" set "mfaVerifiedAt"=now()-interval '2 hours' where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin')) then raise exception 'Proof older than session admitted'; end if;

    set local role swifttip_auth_server;
    update swifttip_auth."session" set "mfaVerifiedAt"=now(),"createdAt"=now()-interval '8 hours' where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin')) then raise exception 'Stale admin admitted'; end if;
    set local role swifttip_auth_server;
    update swifttip_auth."session" set "createdAt"=now()-interval '24 hours' where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','venue')) then raise exception 'Stale venue admitted'; end if;
    set local role swifttip_auth_server;
    update swifttip_auth."session" set "createdAt"=now()-interval '7 days' where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','worker')) then raise exception 'Stale worker admitted'; end if;

    set local role swifttip_auth_server;
    update swifttip_auth."session" set "createdAt"=now()-interval '1 hour',"expiresAt"=now() where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin')) then raise exception 'Expired session admitted'; end if;
    set local role swifttip_auth_server;
    delete from swifttip_auth."session" where id=v_first;
    set local role swifttip_runtime;
    if exists(select 1 from swifttip_auth.session_assurance('fixture-session-one','admin')) then raise exception 'Revoked session admitted'; end if;

    reset role;
    if not exists(select 1 from swifttip_auth.mfa_audit where user_id=v_user) then raise exception 'Audit evidence missing'; end if;
    raise exception using errcode='ST001',message='Rollback successful fixture';
  exception when sqlstate 'ST001' then null;
  end;
  if exists(select 1 from swifttip_auth."user" where id=v_user) then raise exception 'Fixture rollback failed'; end if;
end;
$$;
