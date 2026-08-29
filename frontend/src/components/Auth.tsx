"use client";

import React, { useState, useId } from "react";
import { supabase } from "@/lib/supabase";
import { Logo } from "@/components/Logo";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowRight,
  ShieldCheck,
  Lock,
  Mail,
  Eye,
  EyeOff,
  AlertTriangle,
  Check,
} from "lucide-react";
import { toast } from "sonner";

export default function Auth() {
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLogin, setIsLogin] = useState(true);
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState({ email: false, password: false });
  const [capsLockActive, setCapsLockActive] = useState(false);

  const emailId = useId();
  const passwordId = useId();

  // Caps lock detection
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.getModifierState) {
      setCapsLockActive(e.getModifierState("CapsLock"));
    }
  };

  // Validation
  const validateEmail = (val: string) => {
    if (!val.trim()) return "Work email is required";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim())) {
      return "Please enter a valid work email address";
    }
    return null;
  };

  const validatePassword = (val: string) => {
    if (!val) return "Password is required";
    if (val.length < 8) return "Password must be at least 8 characters";
    return null;
  };

  const emailError = touched.email ? validateEmail(email) : null;
  const passwordError = touched.password ? validatePassword(password) : null;

  // Password requirements for sign up
  const passRequirements = [
    { label: "8+ characters", met: password.length >= 8 },
    { label: "Uppercase letter", met: /[A-Z]/.test(password) },
    { label: "Number", met: /[0-9]/.test(password) },
  ];

  const handleGoogleAuth = async () => {
    setLoading(true);
    setError(null);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: typeof window !== "undefined" ? window.location.origin : "",
        },
      });
      if (error) throw error;
    } catch (e: unknown) {
      const msg = (e as Error).message || "Google authentication failed";
      setError(msg);
      toast.error(msg);
      setLoading(false);
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({ email: true, password: true });

    const mailErr = validateEmail(email);
    const passErr = validatePassword(password);
    if (mailErr || passErr) {
      setError(mailErr || passErr);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      if (isLogin) {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) throw error;
        toast.success("Welcome back! Loading workspace…");
      } else {
        const { error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (error) throw error;
        toast.success("Account created! Check your email to verify.");
        setError("Verification email dispatched. Please check your inbox.");
      }
    } catch (e: unknown) {
      const msg = (e as Error).message || "Authentication failed. Please check your credentials.";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!email.trim()) {
      toast.info("Please enter your work email first, then click 'Forgot password?'.");
      setTouched((prev) => ({ ...prev, email: true }));
      return;
    }
    const mailErr = validateEmail(email);
    if (mailErr) {
      toast.error("Please enter a valid work email address.");
      return;
    }
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${typeof window !== "undefined" ? window.location.origin : ""}/reset-password`,
      });
      if (error) throw error;
      toast.success(`Password reset instructions sent to ${email}`);
    } catch (err: unknown) {
      toast.error((err as Error).message || "Could not send password reset email.");
    }
  };

  return (
    <div className="relative min-h-screen w-full bg-[#09090b] text-[#f4f4f5] flex flex-col items-center justify-center p-4 sm:p-6 selection:bg-[#10b981] selection:text-black">
      
      {/* ── AMBIENT LUMINOUS GLOW (Ultra-clean, subtle center halo) ─────────── */}
      <div
        className="pointer-events-none absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 h-[550px] w-[550px] rounded-full bg-[radial-gradient(circle,rgba(16,185,129,0.12)_0%,rgba(5,150,105,0.03)_50%,transparent_75%)] blur-[90px]"
        aria-hidden="true"
      />

      {/* ── CARD CONTAINER ─────────────────────────────────────────────────── */}
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
        className="relative z-10 w-full max-w-[420px]"
      >
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center mb-8">
          <div className="relative mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-800 bg-[#121216] shadow-xl shadow-black/40">
            <Logo className="h-7 w-7 text-white" />
            <div className="absolute -inset-0.5 rounded-2xl bg-emerald-500/20 blur-sm -z-10" />
          </div>
          
          <h1 className="text-xl font-bold tracking-tight text-white">
            {isLogin ? "Sign in to BidForge" : "Create your account"}
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            {isLogin
              ? "Access your enterprise proposal studio"
              : "Start generating validated, submission-ready bids"}
          </p>
        </div>

        {/* Elevated Surface Card */}
        <div className="rounded-2xl border border-zinc-800/90 bg-[#111115]/95 p-6 sm:p-8 shadow-[0_20px_50px_rgba(0,0,0,0.7),inset_0_1px_0_0_rgba(255,255,255,0.04)] backdrop-blur-2xl">
          
          {/* Google SSO */}
          <button
            type="button"
            onClick={handleGoogleAuth}
            disabled={loading}
            className="group relative flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-zinc-800 bg-[#17171d] px-4 text-xs font-semibold text-zinc-200 transition-all duration-200 hover:border-zinc-700 hover:bg-[#1e1e26] hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-50 cursor-pointer shadow-sm"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" className="shrink-0">
              <path
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                fill="#4285F4"
              />
              <path
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                fill="#34A853"
              />
              <path
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                fill="#FBBC05"
              />
              <path
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                fill="#EA4335"
              />
            </svg>
            <span>Continue with Google</span>
          </button>

          {/* Minimalist Divider */}
          <div className="relative my-5 flex items-center justify-center">
            <div className="w-full border-t border-zinc-800/80" />
            <span className="relative bg-[#111115] px-3 text-[11px] font-medium text-zinc-500">
              or continue with email
            </span>
          </div>

          {/* Error Banner */}
          <AnimatePresence>
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -4, height: 0 }}
                animate={{ opacity: 1, y: 0, height: "auto" }}
                exit={{ opacity: 0, y: -4, height: 0 }}
                role="alert"
                className="mb-4 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300"
              >
                <AlertTriangle size={14} className="shrink-0 mt-0.5 text-rose-400" />
                <span>{error}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Credentials Form */}
          <form onSubmit={handleAuth} onKeyDown={handleKeyDown} className="space-y-4" noValidate>
            
            {/* Work Email */}
            <div>
              <label htmlFor={emailId} className="block text-xs font-medium text-zinc-300 mb-1.5">
                Work email
              </label>
              <div className="relative">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-500">
                  <Mail size={14} />
                </div>
                <input
                  id={emailId}
                  type="email"
                  required
                  autoComplete="username"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) setError(null);
                  }}
                  onBlur={() => setTouched((prev) => ({ ...prev, email: true }))}
                  placeholder="name@company.com"
                  className={`w-full rounded-xl border bg-[#0a0a0e] py-2.5 pr-3 pl-9 text-xs text-white placeholder-zinc-500 transition-colors duration-150 outline-none ${
                    emailError
                      ? "border-rose-500 focus:border-rose-500 focus:ring-1 focus:ring-rose-500"
                      : "border-zinc-800 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                  }`}
                  aria-invalid={Boolean(emailError)}
                  aria-describedby={emailError ? `${emailId}-error` : undefined}
                />
              </div>
              {emailError && (
                <p id={`${emailId}-error`} className="mt-1.5 text-[11px] text-rose-400">
                  {emailError}
                </p>
              )}
            </div>

            {/* Password */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor={passwordId} className="block text-xs font-medium text-zinc-300">
                  Password
                </label>
                {isLogin && (
                  <button
                    type="button"
                    onClick={handleForgotPassword}
                    className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-500">
                  <Lock size={14} />
                </div>
                <input
                  id={passwordId}
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete={isLogin ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  onBlur={() => setTouched((prev) => ({ ...prev, password: true }))}
                  placeholder="••••••••••••"
                  className={`w-full rounded-xl border bg-[#0a0a0e] py-2.5 pr-10 pl-9 text-xs text-white placeholder-zinc-500 transition-colors duration-150 outline-none ${
                    passwordError
                      ? "border-rose-500 focus:border-rose-500 focus:ring-1 focus:ring-rose-500"
                      : "border-zinc-800 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                  }`}
                  aria-invalid={Boolean(passwordError)}
                  aria-describedby={passwordError ? `${passwordId}-error` : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 flex items-center pr-3 text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>

              {/* Caps Lock Alert */}
              {capsLockActive && (
                <p className="mt-1.5 text-[11px] text-amber-400 flex items-center gap-1">
                  <AlertTriangle size={11} />
                  <span>Caps Lock is on</span>
                </p>
              )}

              {passwordError && !capsLockActive && (
                <p id={`${passwordId}-error`} className="mt-1.5 text-[11px] text-rose-400">
                  {passwordError}
                </p>
              )}

              {/* Password checklist (Sign Up Only) */}
              {!isLogin && (
                <div className="mt-2.5 flex flex-wrap gap-2 pt-1">
                  {passRequirements.map((req) => (
                    <div
                      key={req.label}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                        req.met
                          ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                          : "bg-zinc-800/60 text-zinc-400 border border-zinc-800"
                      }`}
                    >
                      <Check size={10} className={req.met ? "text-emerald-400" : "text-zinc-500"} />
                      <span>{req.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Remember Me */}
            {isLogin && (
              <div className="flex items-center justify-between pt-0.5">
                <label className="flex items-center gap-2 text-xs text-zinc-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-zinc-800 bg-[#0a0a0e] accent-emerald-500"
                  />
                  <span>Remember this device</span>
                </label>
              </div>
            )}

            {/* Primary Submit Button */}
            <button
              type="submit"
              disabled={loading}
              className="group relative mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-zinc-950 shadow-md shadow-emerald-500/20 transition-all duration-150 hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-50 cursor-pointer"
            >
              {loading ? (
                <div className="flex items-center gap-2">
                  <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-black/40 border-t-black" />
                  <span>{isLogin ? "Signing in…" : "Creating account…"}</span>
                </div>
              ) : (
                <>
                  <span>{isLogin ? "Sign in" : "Create account"}</span>
                  <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
                </>
              )}
            </button>
          </form>

          {/* Toggle Login / Register */}
          <div className="mt-6 pt-4 border-t border-zinc-800/80 text-center">
            <button
              type="button"
              onClick={() => {
                setIsLogin(!isLogin);
                setError(null);
              }}
              className="text-xs text-zinc-400 hover:text-white transition-colors cursor-pointer"
            >
              {isLogin ? (
                <>
                  Don&apos;t have an account?{" "}
                  <span className="font-semibold text-emerald-400 hover:underline">Sign up</span>
                </>
              ) : (
                <>
                  Already have an account?{" "}
                  <span className="font-semibold text-emerald-400 hover:underline">Sign in</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Security / Compliance Guarantee */}
        <div className="mt-6 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500">
          <ShieldCheck size={13} className="text-zinc-400" />
          <span>SOC-2 Type II certified • 256-bit TLS encryption</span>
        </div>
      </motion.div>
    </div>
  );
}
