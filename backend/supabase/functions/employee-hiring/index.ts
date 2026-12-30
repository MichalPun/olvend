import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { hiringMail, mobileProfile } from "./mail.mjs";

const origin = new URL(mobileProfile).origin;
const login = origin + "/index.html";
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
};
const projectUrl = Deno.env.get("SUPABASE_URL")!;
const anonymousKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const clientOptions = { auth: { autoRefreshToken: false, persistSession: false } };
const db = createClient(projectUrl, serviceKey, clientOptions);

const visibleColumns = "id,created_at,expires_at,first_name,last_name,email,employee_id,submitted_at,first_login_at,activation_sent_at,manager_notice_sent_at,profile_notice_sent_at,delivery_error";
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const emailPattern = /^[^@<>\s]+@[^@<>\s]+\.[^@<>\s]+$/;
const validName = /^[\p{L}\p{M}][\p{L}\p{M} .’'\-]{0,79}$/u;

class RequestError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

async function tokenHash(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const newToken = () => crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
const clean = (value: unknown) => typeof value === "string" ? value.trim().normalize("NFC") : "";

function requireMailSetup() {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("EMAIL_FROM");
  if (!key || !from) throw new RequestError("Rozesílání pozvánek teď není dostupné.", 503);
  return { key, from };
}

async function getInvitation(id: string) {
  const { data, error } = await db.from("employee_hiring_invites").select("*").eq("id", id).is("cancelled_at", null).single();
  if (error || !data) throw new RequestError("Pozvánka není dostupná.", 404);
  return data;
}

async function trackMail(id: string, values: Record<string, unknown>) {
  const { error } = await db.from("employee_hiring_invites").update(values).eq("id", id);
  if (error) throw error;
}

async function dispatch(kind: "activation" | "manager" | "profile", id: string) {
  const row = await getInvitation(id);
  const fields = { activation: "activation_sent_at", manager: "manager_notice_sent_at", profile: "profile_notice_sent_at" } as const;
  const sentField = fields[kind];
  if (row[sentField]) return true;
  if (!row.employee_id || (kind === "profile" && !row.first_login_at)) return false;
  const lease = new Date(Date.now() + 90_000).toISOString();
  let ownsActivation = false;
  try {
    const { key, from } = requireMailSetup();
    if (kind === "activation") {
      const now = new Date().toISOString();
      const { data: claim, error } = await db.from("employee_hiring_invites")
        .update({ activation_claimed_until: lease }).eq("id", id).is("activation_sent_at", null)
        .or(`activation_claimed_until.is.null,activation_claimed_until.lt.${now}`).select("activation_link").maybeSingle();
      if (error) throw error;
      if (!claim) return Boolean((await getInvitation(id)).activation_sent_at);
      ownsActivation = true;
      row.activation_link = claim.activation_link;
    }
    if (kind === "activation" && !row.activation_link) {
      const response = await db.auth.admin.generateLink({ type: "recovery", email: row.email, options: { redirectTo: login } });
      if (response.error || !response.data?.properties?.action_link) throw new Error("activation-link");
      const { error } = await db.from("employee_hiring_invites")
        .update({ activation_link: response.data.properties.action_link }).eq("id", id)
        .is("activation_link", null).is("activation_sent_at", null);
      if (error) throw error;
      const saved = await getInvitation(id);
      if (saved.activation_sent_at) return true;
      row.activation_link = saved.activation_link;
    }
    const mail = hiringMail(kind, row);
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "Idempotency-Key": "employee-hiring/" + kind + "/" + id },
      body: JSON.stringify({ from, to: [kind === "manager" ? row.owner_email : row.email], ...mail }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("provider-" + response.status);
    await trackMail(id, { [sentField]: new Date().toISOString(), ...(kind === "activation" ? { activation_link: null } : {}) });
    return true;
  } catch {
    return false;
  } finally {
    if (ownsActivation) {
      await db.from("employee_hiring_invites").update({ activation_claimed_until: null })
        .eq("id", id).eq("activation_claimed_until", lease);
    }
  }
}

async function provisionAccount(row: Record<string, string>) {
  if (row.employee_id) return;
  let { data: userId, error } = await db.rpc("employee_hiring_owned_auth", { p_id: row.id });
  if (error) throw error;
  if (!userId) {
    const created = await db.auth.admin.createUser({
      email: row.email, password: newToken(), email_confirm: true,
      app_metadata: { olvend_hiring_id: row.id },
      user_metadata: { name: row.first_name, surname: row.last_name },
    });
    if (created.error) {
      // A retry or another tab may already have provisioned this account.
      ({ data: userId, error } = await db.rpc("employee_hiring_owned_auth", { p_id: row.id }));
      if (error || !userId) throw created.error;
    } else {
      userId = created.data.user?.id;
    }
  }
  const attached = await db.rpc("employee_hiring_attach", { p_id: row.id, p_auth_id: userId });
  if (attached.error) throw attached.error;
}

async function initialNotices(id: string) {
  const [activation, manager] = await Promise.all([dispatch("activation", id), dispatch("manager", id)]);
  const error = !activation ? "Pozvánku k nastavení hesla se nepodařilo odeslat."
    : !manager ? "Výzvu k pracovním podmínkám se nepodařilo odeslat." : null;
  await trackMail(id, { delivery_error: error });
  return { activation, manager };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Nepodporovaná metoda." }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body?.action === "accept") {
      const token = clean(body.token);
      const first = clean(body.first_name);
      const last = clean(body.last_name);
      const email = clean(body.email).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(token)) throw new RequestError("Odkaz na pozvánku není platný.");
      if (!validName.test(first) || !validName.test(last) || email.length > 254 || !emailPattern.test(email)) {
        throw new RequestError("Zkontrolujte jméno, příjmení a e-mail.");
      }
      requireMailSetup();
      const { data, error } = await db.rpc("employee_hiring_claim", {
        p_hash: await tokenHash(token), p_first: first, p_last: last, p_email: email,
      });
      if (error?.code === "22023") throw new RequestError(error.message);
      if (error || !data) throw error || new Error("claim");
      await provisionAccount(data);
      return json({ ok: true, ...(await initialNotices(data.id)) });
    }

    const authorization = req.headers.get("Authorization");
    if (!authorization) throw new RequestError("Přihlaste se do OLVENDU.", 401);
    const session = createClient(projectUrl, anonymousKey, { ...clientOptions, global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: verifyError } = await session.auth.getUser();
    if (verifyError || !user) throw new RequestError("Přihlaste se do OLVENDU.", 401);

    if (body.action === "first_login") {
      const id = user.app_metadata?.olvend_hiring_id;
      if (typeof id !== "string" || !uuid.test(id)) throw new RequestError("Pozvánka není dostupná.", 404);
      const row = await getInvitation(id);
      if (row.auth_user_id !== user.id) throw new RequestError("Přístup odepřen.", 403);
      const { error } = await db.from("employee_hiring_invites").update({ first_login_at: new Date().toISOString() })
        .eq("id", id).is("first_login_at", null);
      if (error) throw error;
      const profile = await dispatch("profile", id);
      if (!profile) await trackMail(id, { delivery_error: "Výzvu k doplnění mzdové karty se nepodařilo odeslat." });
      return json({ ok: true, profile });
    }

    const { data: canManage, error: roleError } = await session.rpc("has_payroll_card_access");
    if (roleError || canManage !== true) throw new RequestError("Přístup vyžaduje oprávnění ke mzdovým kartám.", 403);
    if (body.action === "create") {
      requireMailSetup();
      if (!user.email || !emailPattern.test(user.email)) throw new RequestError("Na vašem účtu chybí doručovací e-mail.");
      const token = newToken();
      const { data, error } = await db.from("employee_hiring_invites").insert({
        token_hash: await tokenHash(token), owner_auth_id: user.id, owner_email: user.email,
      }).select("id,expires_at").single();
      if (error) throw error;
      return json({ ...data, url: origin + "/employee-start.html#" + token });
    }
    if (body.action === "list") {
      const { data, error } = await db.from("employee_hiring_invites").select(visibleColumns)
        .eq("owner_auth_id", user.id).is("cancelled_at", null).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      const employeeIds = (data || []).flatMap((row) => row.employee_id ? [row.employee_id] : []);
      if (!employeeIds.length) return json({ invitations: data });
      const [contracts, employees, submissions, manager] = await Promise.all([
        db.from("payroll_employment_contracts").select("employee_id").in("employee_id", employeeIds)
          .eq("current_version", true).neq("status", "ended"),
        db.from("employees").select("id,auth_user_id").in("id", employeeIds),
        db.from("payroll_employee_self_service_submissions").select("employee_id,status")
          .in("employee_id", employeeIds).order("created_at", { ascending: false }),
        session.rpc("has_manager_access"),
      ]);
      if (contracts.error || employees.error || submissions.error || manager.error) throw contracts.error || employees.error || submissions.error || manager.error;
      const terms = new Set(contracts.data.map((contract) => contract.employee_id));
      const linked = new Set(employees.data.filter((person) => person.auth_user_id).map((person) => person.id));
      return json({ invitations: data.map((row) => ({
        ...row, has_terms: terms.has(row.employee_id), operational_access: linked.has(row.employee_id),
        profile_status: submissions.data.find((submission) => submission.employee_id === row.employee_id)?.status,
        can_enable_access: manager.data === true,
      })) });
    }
    if (typeof body.id !== "string" || !uuid.test(body.id)) throw new RequestError("Pozvánka není dostupná.", 404);
    const row = await getInvitation(body.id);
    if (row.owner_auth_id !== user.id) throw new RequestError("Pozvánka není dostupná.", 404);
    if (body.action === "cancel") {
      const { data, error } = await db.from("employee_hiring_invites").update({ cancelled_at: new Date().toISOString() })
        .eq("id", row.id).is("submitted_at", null).select("id");
      if (error) throw error;
      if (!data?.length) throw new RequestError("Už použitou pozvánku nelze zrušit.");
      return json({ ok: true });
    }
    if (body.action === "retry") {
      if (!row.submitted_at) throw new RequestError("Čekáme na úvodní údaje.");
      await provisionAccount(row);
      const notices = await initialNotices(row.id);
      if (row.first_login_at && !(await dispatch("profile", row.id))) {
        await trackMail(row.id, { delivery_error: "Výzvu k doplnění mzdové karty se nepodařilo odeslat." });
      }
      return json({ ok: true, ...notices });
    }
    if (body.action === "enable_access") {
      const { error } = await session.rpc("employee_hiring_enable_access", { p_id: row.id, p_role: body.role });
      if (error) throw new RequestError(error.message, error.code === "42501" ? 403 : 400);
      return json({ ok: true });
    }
    throw new RequestError("Neznámá akce.");
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    return json({ error: "Nástup se teď nepodařilo zpracovat. Zkuste akci zopakovat." }, 500);
  }
});
