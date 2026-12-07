"use client";

import { useEffect } from "react";

/** Registers /sw.js (offline support). Production only, so dev builds are never cached. */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => { /* offline support unavailable */ });
  }, []);
  return null;
}
