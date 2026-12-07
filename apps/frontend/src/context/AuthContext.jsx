"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

const AuthContext = createContext(null);

// Offline support: reloading a page without connection can't refresh the Supabase token,
// so the last signed-in user and profile are kept to let the app open (e.g. to mark
// attendance offline). The API still requires a real token; nothing is trusted from here.
const OFFLINE_SESSION_KEY = "pastores.offlineSession.v1";
const profileKey = (userId) => `pastores.profile.v1.${userId}`;
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

function readStored(key) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}
function rememberSession(sess) {
  const { id, email, user_metadata } = sess.user;
  store(OFFLINE_SESSION_KEY, { offline: true, user: { id, email, user_metadata } });
}

export function AuthProvider({ children }) {
  const [session, setSession]   = useState(undefined); // undefined = loading
  const [profile, setProfile]   = useState(null);

  useEffect(() => {
    // No session because there's no connection to refresh it: use the remembered one
    const resolve = (sess, event) => {
      if (sess) { rememberSession(sess); return sess; }
      if (event !== "SIGNED_OUT" && isOffline()) return readStored(OFFLINE_SESSION_KEY);
      return null;
    };

    supabase.auth.getSession().then(({ data }) => {
      const sess = resolve(data.session);
      setSession(sess);
      if (sess) loadProfile(sess.user.id);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, rawSess) => {
      const sess = resolve(rawSess, event);
      setSession(sess);
      if (sess) {
        loadProfile(sess.user.id);
      } else {
        setProfile(null);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const loadProfile = async (userId) => {
    const { data, error } = await supabase
      .schema("core")
      .from("profiles")
      .select("id, full_name, role, assigned_country, is_active")
      .eq("id", userId)
      .single();
    if (data) store(profileKey(userId), data);
    // Network failures come without a PostgREST code; "no rows" etc. must not fall back
    const networkError = error && !error.code;
    setProfile(data ?? (networkError ? readStored(profileKey(userId)) : null));
  };

  const signIn = async (email, password) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    try { localStorage.removeItem(OFFLINE_SESSION_KEY); } catch { /* storage unavailable */ }
  };

  const mustChangePassword = Boolean(session?.user?.user_metadata?.must_change_password);
  const canEdit = profile?.role === "admin" || profile?.role === "country_assigned";

  return (
    <AuthContext.Provider value={{
      session,
      profile,
      signIn,
      signOut,
      mustChangePassword,
      canEdit,
      loading: session === undefined,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
