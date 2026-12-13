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
  dashboard: ["dashboard_profiles"],
};

const OWNER_EMAIL = "jaybhee84@gmail.com";

// Each allowed list, the app it opens, and (for Media) the role it admits.
const ALLOWED_LISTS: Record<string, { app: string; role?: string }> = {
  report: { app: "report" },
  portal: { app: "portal" },
  news: { app: "news", role: "teacher" },
  news_student: { app: "news", role: "student" },
  dashboard: { app: "dashboard" },
};

const sameEmail = (a: unknown, b: string) =>
  typeof a === "string" && a.trim().toLowerCase() === b;

// Admin Portal and older Media accounts share `profiles`. Rows with no label
// go by the allowed lists, the same way the dashboard lists them.
// deno-lint-ignore no-explicit-any
async function sharedRowApp(row: any): Promise<string> {
  if (row.app_source) return row.app_source === "news" ? "news" : "report";
  const email = String(row.email ?? "").trim().toLowerCase();
  const [report, news] = await Promise.all(
    ["report_allowed_users", "news_allowed_users"].map((table) =>
      supabaseAdmin.from(table).select("id").eq("email", email).maybeSingle()
    ),
  );
  if (report.error || news.error) throw new Error("Could not check the allowed lists.");
  return news.data && !report.data ? "news" : "report";
}

// Removes one app's profile, and the shared login only if no other app uses it.
async function deleteFromApp(
  userId: string,
  app: string,
  callerId: string,
): Promise<{ status: number; error?: string; authDeleted?: boolean }> {
  if (userId === callerId) {
    return { status: 400, error: "You cannot delete your own account." };
  }

  const lookups = await Promise.all(
    PROFILE_TABLES.map(({ table, key }) =>
      supabaseAdmin.from(table).select("*").eq(key, userId).maybeSingle()
    ),
  );
  // A failed lookup must never be read as "not used by another app".
  if (lookups.some((lookup) => lookup.error)) {
    return {
      status: 500,
      error: "Could not check the user's other applications. Nothing was deleted.",
    };
  }
  const rowIn = (name: string) =>
    lookups[PROFILE_TABLES.findIndex(({ table }) => table === name)].data;
  if (rowIn("dashboard_profiles")?.role === "owner") {
    return { status: 403, error: "The system owner account cannot be deleted." };
  }

  const found = PROFILE_TABLES.filter((_, index) => lookups[index].data);
  const sharedRow = rowIn("profiles");
  const sharedApp = sharedRow ? await sharedRowApp(sharedRow) : null;
  const isOwn = (table: string) =>
    APP_TABLES[app].includes(table) && (table !== "profiles" || sharedApp === app);
  if (!found.some(({ table }) => isOwn(table))) {
    return { status: 404, error: "This user has no account in that application." };
  }

  if (found.some(({ table }) => !isOwn(table))) {
    for (const { table, key } of found.filter(({ table }) => isOwn(table))) {
      const { error } = await supabaseAdmin.from(table).delete().eq(key, userId);
      if (error) return { status: 500, error: error.message };
    }
    return { status: 200, authDeleted: false };
  }
  // Profile rows are removed with the login (on delete cascade).
  const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
  return error ? { status: 500, error: error.message } : { status: 200, authDeleted: true };
}

// The accounts in one app that were registered with this allowed email.
async function accountsFor(email: string, list: string): Promise<string[]> {
  const { app, role } = ALLOWED_LISTS[list];
  const search = async (table: string, column: string) => {
    // ilike treats "_" as a wildcard, so the exact match is checked again here.
    const { data, error } = await supabaseAdmin.from(table).select("*").ilike(column, email);
    if (error) throw new Error(error.message);
    return (data ?? []).filter((row) => sameEmail(row[column], email));
  };
  if (app === "portal") {
    return (await search("portal_profile", "real_email")).map((row) => row.id);
  }
  if (app === "dashboard") {
    return (await search("dashboard_profiles", "email")).map((row) => row.user_id).filter(Boolean);
  }
  const ids: string[] = [];
  let otherRole: string[] = [];
  if (app === "news") {
    const media = await search("media_profiles", "real_email");
    ids.push(...media.filter((row) => (row.role ?? "teacher") === role).map((row) => row.id));
    otherRole = media.filter((row) => !ids.includes(row.id)).map((row) => row.id);
    // Students never registered into the older shared table.
    if (role === "student") return ids;
  }
  for (const row of await search("profiles", "email")) {
    if (row.app_source === "owner" || ids.includes(row.id) || otherRole.includes(row.id)) continue;
    if ((await sharedRowApp(row)) === app) {
      ids.push(row.id);
    }
  }
  return ids;
}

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

  const { action, email, password, username, display_name, user_id, app, list, allowed_id } =
    (await request.json()) as {
      action?: string;
      email?: string;
      password?: string;
      username?: string;
      display_name?: string;
      user_id?: string;
      app?: string;
      list?: string;
      allowed_id?: string | number;
    };

  // ── REGISTER ───────────────────────────────────────────────────────────────
  if (action === "register") {
    if (!email || !password || !username) {
      return json(400, { error: "Email, username, and password are required." });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedUsername = username.trim().toLowerCase();

    if (!/^[a-z0-9._-]{3,32}$/.test(normalizedUsername)) {
      return json(400, { error: "Username format is invalid." });
    }
    if (normalizedUsername === "admin" && normalizedEmail !== OWNER_EMAIL) {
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
        role: normalizedEmail === OWNER_EMAIL ? "owner" : "manager",
      });

    if (profileErr) {
      return json(500, { error: profileErr.message });
    }

    return json(200, { success: true });
  }

  // ── DELETE ACCOUNT / REMOVE ALLOWED EMAIL ──────────────────────────────────
  if (action === "delete_app_user" || action === "remove_allowed_email") {
    const removing = action === "remove_allowed_email";
    const target = removing
      ? Object.hasOwn(ALLOWED_LISTS, list ?? "") ? ALLOWED_LISTS[list!].app : undefined
      : Object.hasOwn(APP_TABLES, app ?? "") ? app : undefined;
    if (!target || !(removing ? allowed_id : user_id)) {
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
      .select("id, role")
      .eq("user_id", caller.user.id)
      .maybeSingle();
    if (!manager) {
      return json(403, { error: "Dashboard Manager access is required." });
    }
    if (target === "dashboard" && manager.role !== "owner") {
      return json(403, { error: "Only the system owner can remove administrators." });
    }

    try {
      if (!removing) {
        const result = await deleteFromApp(user_id!, target, caller.user.id);
        return result.error
          ? json(result.status, { error: result.error })
          : json(200, { success: true, auth_deleted: result.authDeleted });
      }

      const listTable = `${list}_allowed_users`;
      const { data: entry, error: entryError } = await supabaseAdmin
        .from(listTable)
        .select("email")
        .eq("id", allowed_id)
        .maybeSingle();
      if (entryError) return json(500, { error: entryError.message });
      if (!entry) return json(404, { error: "That email is no longer in the list." });
      const targetEmail = entry.email.trim().toLowerCase();
      if (targetEmail === OWNER_EMAIL) {
        return json(403, { error: "The system owner's email cannot be removed." });
      }
      // The account goes first: if that fails the email stays, so it can be retried.
      const ids = await accountsFor(targetEmail, list!);
      for (const id of ids) {
        const result = await deleteFromApp(id, target, caller.user.id);
        if (result.error) return json(result.status, { error: result.error });
      }
      const { error } = await supabaseAdmin
        .from(listTable)
        .delete()
        .eq("id", allowed_id);
      if (error) return json(500, { error: error.message });
      return json(200, { success: true, account_deleted: ids.length > 0 });
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : "The removal failed." });
    }
  }

  return json(400, { error: "Unknown action." });
});
