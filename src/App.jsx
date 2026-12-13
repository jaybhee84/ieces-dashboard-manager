import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, isSuperadminEmail } from "./lib/supabaseClient";
import DigitalRain from "./lib/DigitalRain";
import { withTransition } from "./lib/transition";
import LoginPage from "./pages/LoginPage";
import DashboardPage, { Icon } from "./pages/DashboardPage";
import AllowedEmailsPage from "./pages/AllowedEmailsPage";
import GuidePage from "./pages/GuidePage";
import logo from "./image/idm.png";

function Toast({ toasts, dismiss }) {
  return (
    <div className="toast-container">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.type}`}>
          <div className="toast-content">
            <span>{toast.message}</span>
            {typeof toast.progress === "number" ? (
              <div
                className="update-progress"
                role="progressbar"
                aria-label="Update download progress"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={toast.progress}
              >
                <span style={{ width: `${toast.progress}%` }} />
              </div>
            ) : null}
          </div>
          <button
            onClick={() => dismiss(toast.id)}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

const SPLASH_MS = 2000;

const metadataContainers = (profile) => [
  profile,
  profile.user_metadata,
  profile.raw_user_meta_data,
  profile.metadata,
  profile.app_metadata,
].filter((value) => value && typeof value === "object");

const valueFromProfile = (profile, keys) => {
  const normalizedKeys = new Set(
    keys.map((key) => key.toLowerCase().replace(/[^a-z0-9]/g, "")),
  );

  for (const container of metadataContainers(profile)) {
    for (const [key, value] of Object.entries(container)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (normalizedKeys.has(normalizedKey) && typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }
  return "";
};

const profileEmail = (profile) =>
  valueFromProfile(profile, [
    "email",
    "email_address",
    "emailAddress",
    "user_email",
    "userEmail",
    "recovery_email",
  ]);

const profileSource = (profile) =>
  valueFromProfile(profile, [
    "app_source",
    "appSource",
    "source_app",
    "sourceApp",
    "app_id",
    "appId",
    "application",
  ]).toLowerCase();

const sourceAliases = {
  report: new Set(["report", "ieces-report"]),
  portal: new Set(["portal", "ieces-portal"]),
  news: new Set(["news", "media", "news-manager", "ieces-media-manager"]),
};

const matchesSource = (registeredSource, source) =>
  sourceAliases[source]?.has(registeredSource) ?? registeredSource === source;

const isSuperadmin = (profile) =>
  isSuperadminEmail(profileEmail(profile)) ||
  profile.username?.toLowerCase() === "superadmin";

const normalizeProfile = (profile, source) => ({
  id: profile.id,
  email: profileEmail(profile) || profile.username || "No email available",
  full_name:
    profile.full_name ||
    profile.fullname ||
    [
      profile.first_name || profile.firstname,
      profile.family_name || profile.lastname,
    ]
      .filter(Boolean)
      .join(" ") ||
    profile.username ||
    "Unnamed user",
  role: profile.role || "user",
  source,
  superadmin: isSuperadmin(profile),
  // Newer Media logins use a private address that cannot receive email.
  canEmailReset: !profile.auth_email || profile.auth_email === profile.real_email,
});

// shortcut: hides rows on screen only; add RLS rules if managers must not be able to read them.
// SHA-256, because this repository is public.
const SUPERADMIN_CODE_HASH =
  "f31f9d774ee2dbe58087480ed69f30799e634d7d0828b97d32d9301d49eea389";

const sha256 = async (text) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
};

const withoutSuperadmins = (directories) =>
  Object.fromEntries(
    Object.entries(directories).map(([key, { users, presence }]) => [
      key,
      {
        users: users.filter((row) => !row.superadmin),
        presence: presence.filter((row) => !row.superadmin),
      },
    ]),
  );

// ── Pages ────────────────────────────────────────────────────────────────────
const PAGES = {
  dashboard: "dashboard",
  allowedEmails: "allowedEmails",
  guide: "guide",
};

function App() {
  const [session, setSession] = useState(null);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [booting, setBooting] = useState(true);
  const appliedToken = useRef(undefined);
  const logoutDialog = useRef(null);
  const [toasts, setToasts] = useState([]);
  const [checking, setChecking] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [activePage, setActivePage] = useState(PAGES.dashboard);
  const [dashboardNavigationKey, setDashboardNavigationKey] = useState(0);
  const [directories, setDirectories] = useState({
    report: { users: [], presence: [] },
    portal: { users: [], presence: [] },
    news: { users: [], presence: [] },
  });

  const [showSuperadmin, setShowSuperadmin] = useState(false);
  const [codeError, setCodeError] = useState("");
  const codeDialog = useRef(null);
  const logoClicks = useRef({ count: 0, last: 0 });

  const addToast = useCallback((message, type = "info", duration = 4000) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((previous) => [...previous, { id, message, type }]);
    requestAnimationFrame(() => {
      window.focus();
      window.electron?.restoreFocus?.();
    });
    setTimeout(() => {
      setToasts((previous) => previous.filter((toast) => toast.id !== id));
    }, duration);
  }, []);

  const loadDirectories = useCallback(async () => {
    const [sharedProfiles, portalProfiles, mediaProfiles, presence, reportAllowed, newsAllowed] = await Promise.all([
      supabase.from("profiles").select("*"),
      supabase.from("portal_profile").select("*"),
      supabase.from("media_profiles").select("*"),
      supabase.from("user_presence").select("*"),
      supabase.from("report_allowed_users").select("email"),
      supabase.from("news_allowed_users").select("email"),
    ]);

    if (sharedProfiles.error)
      console.warn("Could not load IECES profiles:", sharedProfiles.error.message);
    if (portalProfiles.error)
      console.warn("Could not load Portal profiles:", portalProfiles.error.message);
    if (mediaProfiles.error)
      console.warn("Could not load Media profiles:", mediaProfiles.error.message);

    const mediaRows = (mediaProfiles.data ?? []).map((profile) => ({
      ...profile,
      email: profile.real_email,
    }));
    const mediaIds = new Set(mediaRows.map((profile) => profile.id));

    const superadminIds = new Set(
      [...(sharedProfiles.data ?? []), ...(portalProfiles.data ?? []), ...mediaRows]
        .filter(isSuperadmin)
        .map((profile) => profile.id),
    );
    const presenceRows = (presence.data ?? []).map((row) => ({
      ...row,
      superadmin: superadminIds.has(row.user_id) || isSuperadminEmail(row.email),
    }));
    const allowedSet = (result) => new Set(
      (result.data ?? []).map((row) => row.email?.trim().toLowerCase()),
    );
    const profilesFor = (profiles, allowed, source) =>
      (profiles.data ?? [])
        .filter((profile) => {
          const registeredSource = profileSource(profile);
          const registeredEmail = profileEmail(profile).toLowerCase();
          return (
            matchesSource(registeredSource, source) ||
            (!registeredSource && registeredEmail && allowed.has(registeredEmail))
          );
        })
        .map((profile) => normalizeProfile(profile, source));
    const newsUsers = [
      // media_profiles holds current accounts; older ones may only be in profiles.
      ...mediaRows.map((profile) => normalizeProfile(profile, "news")),
      ...profilesFor(sharedProfiles, allowedSet(newsAllowed), "news").filter(
        (profile) => !mediaIds.has(profile.id),
      ),
    ];
    const reportUsers = profilesFor(sharedProfiles, allowedSet(reportAllowed), "report");
    // Registered accounts with no app label and no allowed email still belong
    // here: the Admin Portal is the only app that registers into profiles now.
    const listedIds = new Set([...newsUsers, ...reportUsers].map((profile) => profile.id));
    const unlabelledUsers = (sharedProfiles.data ?? [])
      .filter((profile) => !profileSource(profile) && !listedIds.has(profile.id))
      .map((profile) => normalizeProfile(profile, "report"));
    setDirectories({
      report: {
        users: [...reportUsers, ...unlabelledUsers],
        presence: presenceRows.filter((row) => row.app_id === "report"),
      },
      portal: {
        // portal_profile is app-specific, so every row represents a registered
        // Portal account. Registration does not imply the email is still in the
        // whitelist, and older rows may not contain app_source metadata.
        users: (portalProfiles.data ?? []).map((profile) =>
          normalizeProfile(profile, "portal"),
        ),
        presence: presenceRows.filter((row) => row.app_id === "portal"),
      },
      news: {
        users: newsUsers,
        presence: presenceRows.filter((row) => row.app_id === "media"),
      },
    });
  }, []);

  const loadSession = useCallback(
    async (nextSession) => {
      const applySession = () => {
        setSession(nextSession);
        setUser(nextSession?.user ?? null);
        if (!nextSession) {
          setIsOwner(false);
          setShowSuperadmin(false);
          setActivePage(PAGES.dashboard);
        }
      };
      const token = nextSession?.access_token ?? null;
      const previous = appliedToken.current;
      appliedToken.current = token;
      // Supabase also reports each login and logout itself; applying the same
      // session twice would cut the transition short.
      if (token !== previous) {
        if (previous !== undefined && Boolean(token) !== Boolean(previous))
          withTransition(applySession);
        else applySession();
      }
      if (nextSession) {
        // Only the owner manages who may register a dashboard admin account.
        const [owner] = await Promise.all([
          supabase.rpc("is_dashboard_owner"),
          loadDirectories(),
        ]);
        // Ignore the answer if the user logged out while waiting for it.
        if (appliedToken.current === token) setIsOwner(owner.data === true);
      }
      setLoading(false);
    },
    [loadDirectories],
  );

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => loadSession(data.session));
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      // Defer: awaiting Supabase calls inside this callback can deadlock the auth lock.
      setTimeout(() => loadSession(nextSession), 0);
    });
    return () => subscription.unsubscribe();
  }, [loadSession]);

  useEffect(() => {
    if (loading) return undefined;
    const timer = setTimeout(
      () =>
        withTransition(() => {
          document.getElementById("splash")?.remove();
          setBooting(false);
        }),
      Math.max(0, SPLASH_MS - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [loading]);

  useEffect(() => {
    if (!session) return undefined;
    const channel = supabase
      .channel("admin-user-presence")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "user_presence" },
        loadDirectories,
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [session, loadDirectories]);

  useEffect(() => {
    if (!session) return undefined;

    const refreshPresence = () => {
      if (document.visibilityState === "visible") loadDirectories();
    };
    const intervalId = window.setInterval(refreshPresence, 15000);
    window.addEventListener("focus", refreshPresence);
    document.addEventListener("visibilitychange", refreshPresence);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshPresence);
      document.removeEventListener("visibilitychange", refreshPresence);
    };
  }, [session, loadDirectories]);

  useEffect(() => {
    if (!window.electron?.onUpdateStatus) return undefined;
    return window.electron.onUpdateStatus(({ status, message, progress }) => {
      const type = status === "error" ? "error" : "info";
      const updateToast = {
        id: "app-update",
        message,
        type,
        progress: status === "downloading" ? (progress ?? 0) : null,
      };
      setToasts((previous) => [
        ...previous.filter((toast) => toast.id !== updateToast.id),
        updateToast,
      ]);

      if (
        status === "downloaded" ||
        status === "not-available" ||
        status === "development" ||
        status === "error"
      ) {
        setTimeout(() => {
          setToasts((previous) =>
            previous.filter((toast) => toast.id !== updateToast.id),
          );
        }, 6000);
      }
      setChecking(
        status === "checking" ||
          status === "available" ||
          status === "downloading",
      );
    });
  }, []);

  const logout = async () => {
    logoutDialog.current?.close();
    await supabase.auth.signOut();
    await loadSession(null);
    addToast("Logged out successfully.", "success");
  };

  // Hidden entry: five quick clicks on the logo ask for the superadmin code.
  const handleLogoClick = () => {
    const now = Date.now();
    const clicks = logoClicks.current;
    clicks.count = now - clicks.last > 1500 ? 1 : clicks.count + 1;
    clicks.last = now;
    if (clicks.count < 5) return;
    clicks.count = 0;
    if (showSuperadmin) {
      setShowSuperadmin(false);
      addToast("Superadmin accounts are hidden.");
      return;
    }
    setCodeError("");
    codeDialog.current?.showModal();
  };

  const submitCode = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const code = new FormData(form).get("code").trim();
    if ((await sha256(code)) !== SUPERADMIN_CODE_HASH) {
      setCodeError("Incorrect code. Try again.");
      form.reset();
      return;
    }
    setShowSuperadmin(true);
    codeDialog.current?.close();
    addToast("Superadmin accounts are now shown.", "success");
  };

  const openPage = (page) =>
    withTransition(() => {
      setActivePage(page);
      window.scrollTo(0, 0);
    });

  const checkForUpdates = async () => {
    setChecking(true);
    try {
      if (!window.electron?.checkForUpdates) {
        throw new Error("Update checks are only available in the installed app.");
      }
      await window.electron.checkForUpdates();
    } catch (error) {
      addToast(error.message || "Failed to check for updates.", "error");
      setChecking(false);
    }
  };

  const dismissToast = (id) =>
    setToasts((previous) => previous.filter((toast) => toast.id !== id));

  // The splash in index.html covers the window until this point.
  if (loading || booting) return null;

  if (!session)
    return (
      <div className="auth-screen">
        <LoginPage onSuccess={loadSession} addToast={addToast} />
        <Toast toasts={toasts} dismiss={dismissToast} />
      </div>
    );

  return (
    <div className="admin-shell">
      <DigitalRain
        className="shell-rain"
        color="#2563eb"
        headColor="#1d4ed8"
        opacity={0.28}
      />
      <aside className="sidebar">
        <div className="brand" onClick={handleLogoClick}>
          <img src={logo} alt="IECES" />
          <div>
            <strong>IECES</strong>
            <span>Admin Console</span>
          </div>
        </div>
        <nav aria-label="Main navigation">
          <button
            className={activePage === PAGES.dashboard ? "active" : ""}
            onClick={() => {
              withTransition(() => {
                setActivePage(PAGES.dashboard);
                setDashboardNavigationKey((key) => key + 1);
                window.scrollTo(0, 0);
              }, "back");
            }}
          >
            <Icon name="grid" /> Dashboard
          </button>
          {isOwner && (
            <>
              <p>Access Control</p>
              <button
                className={activePage === PAGES.allowedEmails ? "active" : ""}
                onClick={() => openPage(PAGES.allowedEmails)}
              >
                <Icon name="users" /> Allowed Emails
              </button>
            </>
          )}
          <p>Help</p>
          <button
            className={activePage === PAGES.guide ? "active" : ""}
            onClick={() => openPage(PAGES.guide)}
          >
            <Icon name="book" /> User Guide
          </button>
          <p>Tools</p>
          <button
            className={`check-updates-btn ${checking ? "checking" : ""}`}
            onClick={checkForUpdates}
            disabled={checking}
          >
            <Icon name="download" /> Check Updates
          </button>
        </nav>
        <div className="sidebar-user">
          <div className="avatar">{(user?.email || "A")[0].toUpperCase()}</div>
          <div>
            <strong>
              {user?.user_metadata?.full_name ||
                (isOwner ? "System owner" : "Administrator")}
            </strong>
            <span>{user?.email} · IECES</span>
          </div>
          <button
            onClick={() => logoutDialog.current?.showModal()}
            aria-label="Log out"
            title="Log out"
          >
            <Icon name="logout" size={18} />
          </button>
        </div>
      </aside>
      <main className="main-content">
        {activePage === PAGES.dashboard && (
          <DashboardPage
            key={dashboardNavigationKey}
            user={user}
            directories={showSuperadmin ? directories : withoutSuperadmins(directories)}
            showSuperadmin={showSuperadmin}
            onRefresh={loadDirectories}
            addToast={addToast}
          />
        )}
        {activePage === PAGES.guide && <GuidePage isOwner={isOwner} />}
        {isOwner && activePage === PAGES.allowedEmails && (
          <AllowedEmailsPage
            currentUserEmail={user?.email}
            addToast={addToast}
          />
        )}
      </main>
      <dialog
        ref={logoutDialog}
        className="code-dialog"
        aria-labelledby="logout-dialog-title"
        aria-describedby="logout-dialog-text"
      >
        <div className="manage-form">
          <h3 id="logout-dialog-title">Log out?</h3>
          <p id="logout-dialog-text">
            You will need your username and password to sign in again.
          </p>
          <div className="code-dialog-actions">
            <button
              className="manage-link"
              onClick={() => logoutDialog.current?.close()}
            >
              Cancel
            </button>
            <button className="manage-btn" onClick={logout} autoFocus>
              Log out
            </button>
          </div>
        </div>
      </dialog>
      <dialog
        ref={codeDialog}
        className="code-dialog"
        aria-labelledby="code-dialog-title"
        onClose={(event) => event.currentTarget.querySelector("form").reset()}
      >
        <form className="manage-form" onSubmit={submitCode}>
          <h3 id="code-dialog-title">Enter code</h3>
          <div className="manage-form-row">
            <input
              name="code"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Code"
              aria-describedby="code-dialog-error"
              autoFocus
              required
            />
            <button type="submit" className="manage-btn">Continue</button>
            <button
              type="button"
              className="manage-link"
              onClick={() => codeDialog.current?.close()}
            >
              Cancel
            </button>
          </div>
          <p id="code-dialog-error" role="alert">{codeError}</p>
        </form>
      </dialog>
      <Toast toasts={toasts} dismiss={dismissToast} />
    </div>
  );
}

export default App;
