import { Pool } from "pg";

// Never reuse a migration/owner connection for auth traffic.
export async function createAuthPostgresPool(databaseUrl: string) {
  let url: URL;
  try { url = new URL(databaseUrl); }
  catch { throw new Error("Invalid PostgreSQL connection configuration"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Invalid PostgreSQL connection configuration");
  url.searchParams.set("sslmode", "verify-full");
  url.searchParams.delete("options");
  const pool = new Pool({ connectionString: url.toString(), options: "-c search_path=swifttip_auth,pg_catalog", max: 5 });
  try {
    const { rows } = await pool.query<{ safe: boolean }>(
      "select not (r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb) and pg_has_role(current_user,'swifttip_auth_server','USAGE') and not pg_has_role(current_user,n.nspowner,'MEMBER') and not exists(select 1 from pg_class c where c.relnamespace=n.oid and pg_has_role(current_user,c.relowner,'MEMBER')) as safe from pg_roles r cross join pg_namespace n where r.rolname=current_user and n.nspname='swifttip_auth'",
    );
    if (rows[0]?.safe !== true) throw new Error("A restricted auth database role is required");
    return pool;
  } catch {
    await pool.end();
    throw new Error("The restricted auth database connection could not be verified");
  }
}

export function postgresMfaGuards(pool: Pick<Pool, "query">) {
  return {
    async admitMfaAttempt(userId: string, sessionId: string) {
      const result = await pool.query<{ allowed: boolean }>("select swifttip_auth.admit_mfa_attempt($1::uuid,$2::uuid) as allowed", [userId, sessionId]);
      return result.rows[0]?.allowed === true;
    },
    async consumeMfaCode(userId: string, digest: string) {
      const result = await pool.query<{ allowed: boolean }>("select swifttip_auth.consume_mfa_code($1::uuid,$2::text) as allowed", [userId, digest]);
      return result.rows[0]?.allowed === true;
    },
  };
}
