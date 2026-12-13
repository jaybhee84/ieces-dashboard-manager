import { createClient } from "@supabase/supabase-js";

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Response | Promise<Response>): void;
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// Every table that ties a login to an IECES app. Add new apps here.
const PROFILE_TABLES = [
  { table: "profiles", key: "id" },
  { table: "portal_profile", key: "id" },
  { table: "media_profiles", key: "id" },
  { table: "bmi_profiles", key: "id" },
  { table: "dashboard_profiles", key: "user_id" },
];

// The tables each managed app owns.
const APP_TABLES: Record<string, string[]> = {
  report: ["profiles"],
  portal: ["portal_profile"],
  news: ["media_profiles", "profiles"],
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const { action, email, password, username, display_name, user_id, app } =
    (await request.json()) as {
      action?: string;
      email?: string;
      password?: string;
      username?: string;
      display_name?: string;
      user_id?: string;
      app?: string;
    };

  // ── REGISTER ───────────────────────────────────────────────────────────────
  if (action === "register") {
    if (!email || !password || !username) {
      return json(400, { error: "Email, username, and password are required." });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedUsername = username.trim().toLowerCase();
    const creatorEmail = "jaybhee84@gmail.com";

    if (!/^[a-z0-9._-]{3,32}$/.test(normalizedUsername)) {
      return json(400, { error: "Username format is invalid." });
    }
    if (normalizedUsername === "admin" && normalizedEmail !== creatorEmail) {
      return json(403, { error: "The admin username is reserved for the creator." });
    }

    // 1. Whitelist check
    const { data: allowed } = await supabaseAdmin
      .from("dashboard_allowed_users")
      .select("id")
      .eq("email", normalizedEmail)
      .maybeSingle();

    if (!allowed) {
      return json(403, {
        error: "This email is not approved for registration. Contact your administrator.",
      });
    }

    // 2. Prevent duplicate dashboard_profile
    const { data: existingProfile } = await supabaseAdmin
      .from("dashboard_profiles")
      .select("id")
      .eq("email", normalizedEmail)
      .maybeSingle();

    if (existingProfile) {
      return json(409, {
        error: "This email already has a Dashboard Manager account. Please log in.",
      });
    }

    const { data: existingUsername } = await supabaseAdmin
      .from("dashboard_profiles")
      .select("id")
      .eq("username", normalizedUsername)
      .maybeSingle();
    if (existingUsername) {
      return json(409, { error: "That username is already registered." });
    }

    // 3. Check if email already exists in auth.users (used by another app)
    const { data: listData, error: listErr } =
      await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });

    if (listErr) {
      return json(500, { error: "Could not verify user registry." });
    }

    const existingAuthUser = listData.users.find(
      (u: { email?: string }) => u.email === normalizedEmail,
    );

    let authUserId: string;

    if (existingAuthUser) {
      // Email already in Auth (registered in BMI, Portal, etc.)
      // Reuse the same auth.users record — no "email exists" error.
      authUserId = existingAuthUser.id as string;
    } else {
      // Brand-new email — create the auth user.
      const { data: newUser, error: createErr } =
        await supabaseAdmin.auth.admin.createUser({
          email: normalizedEmail,
          password,
          email_confirm: true,
        });

      if (createErr) {
        return json(400, { error: createErr.message });
      }
      authUserId = newUser.user!.id;
    }

    // 4. Insert the per-app dashboard_profile
    const { error: profileErr } = await supabaseAdmin
      .from("dashboard_profiles")
      .insert({
        user_id: authUserId,
        email: normalizedEmail,
        username: normalizedUsername,
        display_name: display_name?.trim() || normalizedEmail,
        role: normalizedEmail === creatorEmail ? "owner" : "manager",
      });

    if (profileErr) {
      return json(500, { error: profileErr.message });
    }

    return json(200, { success: true });
  }

  // ── DELETE ACCOUNT ─────────────────────────────────────────────────────────
  // Removes one app's profile, and the shared login only if no other app uses it.
  if (action === "delete_app_user") {
    const ownTables = app ? APP_TABLES[app] : undefined;
    if (!user_id || !ownTables) {
      return json(400, { error: "A user and an application are required." });
    }

    // Only signed-in Dashboard Manager accounts may delete users.
    const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
    const { data: caller } = token
      ? await supabaseAdmin.auth.getUser(token)
      : { data: { user: null } };
    if (!caller.user) {
      return json(401, { error: "Authentication required." });
    }
    const { data: manager } = await supabaseAdmin
      .from("dashboard_profiles")
      .select("id")
      .eq("user_id", caller.user.id)
      .maybeSingle();
    if (!manager) {
      return json(403, { error: "Dashboard Manager access is required." });
    }
    if (user_id === caller.user.id) {
      return json(400, { error: "You cannot delete your own account." });
    }

    const { data: targetDashboardProfile } = await supabaseAdmin
      .from("dashboard_profiles")
      .select("role")
      .eq("user_id", user_id)
      .maybeSingle();
    if (targetDashboardProfile?.role === "owner") {
      return json(403, { error: "The system owner account cannot be deleted." });
    }

    const lookups = await Promise.all(
      PROFILE_TABLES.map(({ table, key }) =>
        supabaseAdmin.from(table).select("*").eq(key, user_id).maybeSingle()
      ),
    );
    // A failed lookup must never be read as "not used by another app".
    if (lookups.some((lookup) => lookup.error)) {
      return json(500, {
        error: "Could not check the user's other applications. Nothing was deleted.",
      });
    }

    const found = PROFILE_TABLES.filter((_, index) => lookups[index].data);
    const sharedRow = lookups[PROFILE_TABLES.findIndex(({ table }) => table === "profiles")].data;
    const isOwn = (table: string) =>
      ownTables.includes(table) &&
      // Report and older Media accounts share this table.
      (table !== "profiles" || (sharedRow?.app_source === "news") === (app === "news"));
    if (!found.some(({ table }) => isOwn(table))) {
      return json(404, { error: "This user has no account in that application." });
    }
    const usedElsewhere = found.some(({ table }) => !isOwn(table));

    if (usedElsewhere) {
      for (const { table, key } of found.filter(({ table }) => isOwn(table))) {
        const { error } = await supabaseAdmin.from(table).delete().eq(key, user_id);
        if (error) return json(500, { error: error.message });
      }
    } else {
      // Profile rows are removed with the login (on delete cascade).
      const { error: delErr } = await supabaseAdmin.auth.admin.deleteUser(user_id);
      if (delErr) {
        return json(500, { error: delErr.message });
      }
    }

    return json(200, { success: true, auth_deleted: !usedElsewhere });
  }

  return json(400, { error: "Unknown action." });
});
