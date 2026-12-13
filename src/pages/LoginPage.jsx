import { useRef, useState } from "react";
import { supabase, dashboardLoginEmail, dashboardRegister } from "../lib/supabaseClient";
import DigitalRain from "../lib/DigitalRain";
import logo from "../image/idm.png";
import "./LoginPage.css";

// ── Default admin shortcut ────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────

// Only the email or username is remembered on this computer, never the password.
const LAST_LOGIN_KEY = "ieces-last-login";
const lastLogin = () => localStorage.getItem(LAST_LOGIN_KEY) || "";

function PasswordInput({ id, value, onChange, placeholder }) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="password-field">
      <input
        id={id}
        type={visible ? "text" : "password"}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      <button
        type="button"
        className="password-toggle"
        onClick={() => setVisible((shown) => !shown)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        title={visible ? "Hide password" : "Show password"}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <line x1="3" y1="3" x2="21" y2="21" />}
        </svg>
      </button>
    </div>
  );
}

export default function LoginPage({ onSuccess, addToast }) {
  const identifierInput = useRef(null);
  const [identifier, setIdentifier]   = useState(lastLogin);
  const [password, setPassword]       = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername]       = useState("");
  const [mode,setMode]               = useState("login");
  const [loading, setLoading]         = useState(false);

  const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setLoading(true);

    try {
      // ── Register ────────────────────────────────────────────────────────────
      if (mode === "register") {
        const email = identifier.trim().toLowerCase();

        if (!isValidEmail(email)) {
          addToast("Enter a valid email address.", "error");
          return;
        }
        if (password.length < 6) {
          addToast("Password must be at least 6 characters.", "error");
          return;
        }
        if (password !== confirmPassword) {
          addToast("The passwords do not match. Re-enter them.", "error");
          return;
        }
        if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username.trim())) {
          addToast("Choose a valid username with 3-32 characters.", "error");
          return;
        }

        const result = await dashboardRegister({
          email,
          password,
          username: username.trim().toLowerCase(),
          display_name: displayName.trim() || email,
        });

        if (result.error) {
          addToast(result.error, "error");
          return;
        }

        addToast("Registration successful! You can now log in.", "success");
        switchTo("login");
        return;
      }

      // ── Login ───────────────────────────────────────────────────────────────
      const trimmedId = identifier.trim().toLowerCase();
      let loginEmail = trimmedId;
      if (!trimmedId.includes("@")) {
        const resolved = await dashboardLoginEmail(trimmedId);
        if (resolved.error || !resolved.email) {
          addToast("Username was not found.", "error");
          return;
        }
        loginEmail = resolved.email;
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: loginEmail,
        password,
      });

      if (error) {
        addToast(error.message || "Login failed.", "error");
        return;
      }

      if (data?.session) {
        localStorage.setItem(LAST_LOGIN_KEY, identifier.trim());
        addToast("Logged in to IECES.", "success");
        onSuccess(data.session);
      }
    } catch {
      addToast("Unexpected error. Please try again.", "error");
    } finally {
      setLoading(false);
    }
  };

  const resetFields = (nextIdentifier) => {
    setIdentifier(nextIdentifier);
    setPassword("");
    setConfirmPassword("");
    setDisplayName("");
    setUsername("");
  };

  const switchTo = (next) => {
    setMode(next);
    resetFields(next === "login" ? lastLogin() : "");
  };

  const clearEntries = () => {
    if (mode === "login") localStorage.removeItem(LAST_LOGIN_KEY);
    resetFields("");
    identifierInput.current?.focus();
  };

  return (
    <div className="login-page-container">
      <DigitalRain className="login-rain" />
      <div className="login-card">
        {/* ── Brand panel ── */}
        <div className="login-brand">
          <img src={logo} alt="IECES IDM Logo" className="login-logo" />
          <p className="brand-school"></p>
          <p className="brand-tagline">Integrated Data Management</p>
        </div>

        {/* ── Form panel ── */}
        <div className="login-section">
          <div className="login-heading">
            <h1 className="login-title">
              {mode === "register" ? "Create Account" : "Welcome back"}
            </h1>
            <p className="login-subtitle">
              {mode === "register"
                ? "Your email must be pre-approved by the administrator"
                : "Your IECES or BMI account will be detected automatically"}
            </p>
          </div>

          <form className="login-form" onSubmit={handleSubmit}>
            <div className="input-group">
              <label htmlFor="identifier">
                {mode === "register" ? "Email" : "Username or email"}
              </label>
              <div className="password-field">
                <input
                  id="identifier"
                  ref={identifierInput}
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={
                    mode === "register" ? "Enter your email" : "username here"
                  }
                />
                {identifier && (
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={clearEntries}
                    aria-label="Clear all entries"
                    title="Clear all entries"
                  >
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {mode === "register" && (
              <div className="input-group">
                <label htmlFor="username">Username</label>
                <input
                  id="username"
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Choose a login username"
                  autoCapitalize="none"
                />
              </div>
            )}

            {mode === "register" && (
              <div className="input-group">
                <label htmlFor="display_name">Display name</label>
                <input
                  id="display_name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your full name (optional)"
                />
              </div>
            )}

            <div className="input-group">
              <label htmlFor="password">Password</label>
              <PasswordInput
                key={mode}
                id="password"
                value={password}
                onChange={setPassword}
                placeholder="Enter password"
              />
            </div>

            {mode === "register" && (
              <div className="input-group">
                <label htmlFor="confirm_password">Confirm password</label>
                <PasswordInput
                  id="confirm_password"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  placeholder="Re-enter password"
                />
                {confirmPassword && confirmPassword !== password && (
                  <span className="input-error">Passwords do not match.</span>
                )}
              </div>
            )}

            <div className="form-actions">
              <button type="submit" className="primary-btn" disabled={loading}>
                {loading
                  ? mode === "register"
                    ? "Registering…"
                    : "Logging in…"
                  : mode === "register"
                  ? "Register"
                  : "Login"}
              </button>
            </div>
          </form>

          <div className="auth-switch">
            {mode === "login" ? (
              <span className="auth-switch-text">
                Need an account?{" "}
                <button
                  type="button"
                  className="auth-toggle"
                  onClick={() => switchTo("register")}
                >
                  Create account
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="auth-toggle"
                onClick={() => switchTo("login")}
              >
                ← Back to login
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
