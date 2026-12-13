import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL ||
  "https://joilvslvsioayrjshuxg.supabase.co";
const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  "sb_publishable_aozkBamT5C58KY03X9kUgA_iehy73ZU";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storageKey: "ieces-admin-auth",
    persistSession: false,
  },
});

// ── Dashboard-auth edge function ─────────────────────────────────────────────

async function callDashboardAuth(body) {
  const { data, error } = await supabase.functions.invoke("dashboard-auth", {
    body,
  });
  if (error) {
    // Non-2xx replies carry the real reason in the response body.
    const details = await error.context?.json?.().catch(() => null);
    return { error: details?.error || error.message || "Edge function error." };
  }
  return data;
}

// action: "account_status" | "set_password" | "confirm_email" | "set_disabled"
// Runs in SQL (dashboard_account_action) because every IECES app shares this
// Supabase Auth project.
export async function dashboardAccountAction(action, profile, extra = {}) {
  const { data, error } = await supabase.rpc("dashboard_account_action", {
    action,
    target_user_id: profile.id ? String(profile.id) : null,
    target_email: profile.email ?? null,
    new_password: extra.password ?? null,
    disable: extra.disabled ?? null,
  });
  if (error) {
    return {
      error:
        error.code === "PGRST202"
          ? "Account help is not set up in the database yet. Run the dashboard_account_action SQL script."
          : error.message || "The account could not be updated.",
    };
  }
  return { account: data };
}

export function dashboardRegister({ email, password, username, display_name }) {
  return callDashboardAuth({ action: "register", email, password, username, display_name });
}

export async function dashboardLoginEmail(username) {
  const { data, error } = await supabase.rpc("dashboard_login_email", {
    candidate_username: username.trim().toLowerCase(),
  });
  return { email: data || null, error };
}

// Removes the user from one app; the login stays if another app uses it.
export async function dashboardDeleteUser(user_id, app) {
  const result = await callDashboardAuth({ action: "delete_app_user", user_id, app });
  return result?.error === "Unknown action."
    ? { error: "Deleting accounts is paused until the updated dashboard-auth function is deployed in Supabase." }
    : result;
}

// ── Dashboard allowed emails ──────────────────────────────────────────────────

export async function addAllowedEmail(email, added_by) {
  const { error } = await supabase
    .from("dashboard_allowed_users")
    .insert({ email: email.trim().toLowerCase(), added_by });
  return error;
}

export async function removeAllowedEmail(id) {
  const { error } = await supabase
    .from("dashboard_allowed_users")
    .delete()
    .eq("id", id);
  return error;
}

export async function getAllowedEmails() {
  const { data, error } = await supabase
    .from("dashboard_allowed_users")
    .select("*")
    .order("created_at", { ascending: true });
  return { data: data ?? [], error };
}

// ── Per-app allowed emails ────────────────────────────────────────────────────
// appKey: "report" | "portal" | "news" (teachers) | "news_student"
// Maps to table: report_allowed_users, portal_allowed_users, etc.

const appTable = (appKey) => `${appKey}_allowed_users`;

// The system owner and the Portal superadmin are listed only after the code is entered.
const SUPERADMIN_EMAILS = ["jaybhee84@gmail.com", "superadmin@ieces.local"];
export const isSuperadminEmail = (email) =>
  SUPERADMIN_EMAILS.includes(email?.trim().toLowerCase());

export async function getAppAllowedEmails(appKey) {
  const { data, error } = await supabase
    .from(appTable(appKey))
    .select("*")
    .order("created_at", { ascending: true });
  return { data: data ?? [], error };
}

export async function addAppAllowedEmail(appKey, email, added_by) {
  const { error } = await supabase
    .from(appTable(appKey))
    .insert({ email: email.trim().toLowerCase(), added_by });
  return error;
}

export async function removeAppAllowedEmail(appKey, id) {
  const { error } = await supabase
    .from(appTable(appKey))
    .delete()
    .eq("id", id);
  return error;
}
