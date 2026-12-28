import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

type CreateEmployeePayload = {
  name: string;
  surname: string;
  email: string;
  password: string;
  role: string;
  position?: string | null;
  phone?: string | null;
  note?: string | null;
  warehouse_id?: string | number | null;
  attendance_profile_id?: string | number | null;
  employment_type?: string | null;
  employment_start_date?: string | null;
  employment_end_date?: string | null;
  contracted_weekly_hours?: string | number | null;
  annual_hours_limit?: string | number | null;
  vacation_allowance_days?: string | number | null;
  vacation_carryover_days?: string | number | null;
  active?: boolean;
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function optionalNumber(value: unknown, label: string, maximum: number) {
  if (value == null || value === "") return null;
  const number = typeof value === "number" || (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value))
    ? Number(value) : NaN;
  if (!Number.isFinite(number) || number < 0 || number > maximum) {
    throw new Error(`${label}: zadejte číslo od 0 do ${maximum}.`);
  }
  return number;
}

function optionalDate(value: unknown, label: string) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) {
    throw new Error(`${label}: zadejte platné datum.`);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`${label}: zadejte platné datum.`);
  }
  return value;
}

function enrollmentFields(payload: CreateEmployeePayload) {
  const employmentType = payload.employment_type || null;
  if (employmentType !== null && !["hpp", "dpp", "dpc", "external"].includes(employmentType)) {
    throw new Error("Vyberte platný typ pracovního vztahu.");
  }
  const attendanceProfile = optionalNumber(payload.attendance_profile_id, "Docházkový profil", Number.MAX_SAFE_INTEGER);
  if (attendanceProfile !== null && (!Number.isSafeInteger(attendanceProfile) || attendanceProfile < 1)) {
    throw new Error("Vyberte platný docházkový profil.");
  }
  return {
    attendance_profile_id: attendanceProfile,
    employment_type: employmentType,
    employment_start_date: optionalDate(payload.employment_start_date, "Začátek pracovního vztahu"),
    employment_end_date: optionalDate(payload.employment_end_date, "Konec pracovního vztahu"),
    contracted_weekly_hours: optionalNumber(payload.contracted_weekly_hours, "Týdenní fond hodin", 9999.99),
    annual_hours_limit: optionalNumber(payload.annual_hours_limit, "Roční limit hodin", 999999.99),
    vacation_allowance_days: optionalNumber(payload.vacation_allowance_days, "Roční nárok dovolené", 9999.99),
    vacation_carryover_days: optionalNumber(payload.vacation_carryover_days, "Převod dovolené", 9999.99),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      return json({ error: "Missing Supabase environment variables." }, 500);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return json({ error: "Missing Authorization header." }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: {
        headers: {
          Authorization: authHeader,
        },
      },
    });

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    const {
      data: { user: currentUser },
      error: currentUserError,
    } = await userClient.auth.getUser();

    if (currentUserError || !currentUser) {
      return json({ error: "Unauthorized user." }, 401);
    }

    const { data: currentEmployee, error: currentEmployeeError } = await adminClient
      .from("employees")
      .select("id, role, active")
      .eq("auth_user_id", currentUser.id)
      .maybeSingle();

    if (currentEmployeeError) {
      return json({ error: currentEmployeeError.message }, 400);
    }

    if (!currentEmployee || currentEmployee.active === false) {
      return json({ error: "Current user is not linked to an active employee." }, 403);
    }

    if (!["admin", "manager"].includes(String(currentEmployee.role ?? "").toLowerCase())) {
      return json({ error: "Only admin or manager can create employees." }, 403);
    }

    const payload = (await req.json()) as CreateEmployeePayload;

    if (!payload.name?.trim() || !payload.surname?.trim()) {
      return json({ error: "Name and surname are required." }, 400);
    }

    if (!payload.email?.trim() || !payload.password?.trim()) {
      return json({ error: "Email and password are required." }, 400);
    }

    if (!payload.role?.trim()) {
      return json({ error: "Role is required." }, 400);
    }

    let enrollment: ReturnType<typeof enrollmentFields>;
    try {
      enrollment = enrollmentFields(payload);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Neplatné údaje k pracovnímu vztahu." }, 400);
    }

    const email = normalizeEmail(payload.email);

    const { data: existingEmployee, error: existingEmployeeError } = await adminClient
      .from("employees")
      .select("id, auth_user_id, employment_type, employment_start_date, employment_end_date, annual_hours_limit")
      .eq("email", email)
      .maybeSingle();

    if (existingEmployeeError) return json({ error: "Nepodařilo se ověřit, zda už zaměstnanec existuje." }, 500);
    if (existingEmployee?.auth_user_id) {
      return json({ error: "Employee account already exists for this email." }, 409);
    }

    const start = enrollment.employment_start_date ?? existingEmployee?.employment_start_date;
    const end = enrollment.employment_end_date ?? existingEmployee?.employment_end_date;
    if (start && end && end < start) {
      return json({ error: "Konec pracovního vztahu nesmí předcházet jeho začátku." }, 400);
    }
    const employmentType = enrollment.employment_type ?? existingEmployee?.employment_type;
    const annualHours = enrollment.annual_hours_limit ?? existingEmployee?.annual_hours_limit;
    if (employmentType === "dpp" && annualHours != null && Number(annualHours) > 300) {
      return json({ error: "Roční limit DPP může být nejvýše 300 hodin." }, 400);
    }
    if (enrollment.attendance_profile_id !== null) {
      const { data: profile, error } = await adminClient.from("attendance_profiles")
        .select("id").eq("id", enrollment.attendance_profile_id).eq("active", true).maybeSingle();
      if (error) return json({ error: "Nepodařilo se ověřit docházkový profil." }, 500);
      if (!profile) return json({ error: "Vyberte aktivní docházkový profil." }, 400);
    }

    const { data: createdUser, error: createUserError } = await adminClient.auth.admin.createUser({
      email,
      password: payload.password,
      email_confirm: true,
      user_metadata: {
        name: payload.name.trim(),
        surname: payload.surname.trim(),
        role: payload.role.trim(),
      },
    });

    if (createUserError || !createdUser.user) {
      return json({ error: createUserError?.message ?? "Unable to create auth user." }, 400);
    }

    const employeePayload = {
      name: payload.name.trim(),
      surname: payload.surname.trim(),
      email,
      role: payload.role.trim(),
      position: payload.position?.trim() || null,
      phone: payload.phone?.trim() || null,
      note: payload.note?.trim() || null,
      warehouse_id: payload.warehouse_id || null,
      active: payload.active !== false,
      auth_user_id: createdUser.user.id,
      created_by: currentUser.id,
    };

    // Blank onboarding fields must not clear an existing attendance or employment setup.
    const employeeQuery = existingEmployee?.id
      ? adminClient.from("employees").update({
        ...employeePayload,
        ...Object.fromEntries(Object.entries(enrollment).filter(([, value]) => value !== null)),
      }).eq("id", existingEmployee.id).is("auth_user_id", null)
      : adminClient.from("employees").insert({ ...employeePayload, ...enrollment });
    const employeeResult = await employeeQuery.select("id, name, surname, email, role, auth_user_id, active, warehouse_id").single();

    if (employeeResult.error) {
      const { error: cleanupError } = await adminClient.auth.admin.deleteUser(createdUser.user.id);
      if (cleanupError) console.error("Employee auth creation rollback failed:", cleanupError.code);
      return json({ error: employeeResult.error.message }, 400);
    }

    return json({
      employee: employeeResult.data,
      auth_user_id: createdUser.user.id,
      message: "Employee account created successfully.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown server error.";
    return json({ error: message }, 500);
  }
});
