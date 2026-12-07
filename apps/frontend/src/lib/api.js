import { supabase } from "@/lib/supabase";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/v1";

async function apiFetch(path, options = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const headers = { ...(options.headers ?? {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers,
      ...(options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {})
    });
  } catch (err) {
    // No connection (or it timed out): callers that work offline check `err.offline`
    const offlineError = new Error("Sin conexión con el servidor");
    offlineError.offline = true;
    offlineError.cause = err;
    throw offlineError;
  }

  if (!response.ok) {
    const text = await response.text();
    let message = text || `HTTP ${response.status}`;
    try {
      const body = JSON.parse(text);
      message = body.message || body.error || message;
    } catch { /* response wasn't JSON — keep raw text */ }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return response.status === 204 ? null : response.json();
}

export const api = {
  getDashboardSummary: () => apiFetch("/dashboard/summary"),

  listChurches: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return apiFetch(`/churches${qs ? "?" + qs : ""}`);
  },
  listAllChurches: () => apiFetch("/churches?all=true"),
  createChurch: (payload) =>
    apiFetch("/churches", { method: "POST", body: JSON.stringify(payload) }),
  updateChurch: (id, payload) =>
    apiFetch(`/churches/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteChurch: (id) =>
    apiFetch(`/churches/${id}`, { method: "DELETE" }),

  listUsers: () => apiFetch("/users"),
  createUser: (payload) =>
    apiFetch("/users", { method: "POST", body: JSON.stringify(payload) }),
  updateUser: (id, payload) =>
    apiFetch(`/users/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  resetUserPassword: (id, password) =>
    apiFetch(`/users/${id}/reset-password`, { method: "PATCH", body: JSON.stringify({ password }) }),
  deleteUser: (id) =>
    apiFetch(`/users/${id}`, { method: "DELETE" }),

  listPastors: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return apiFetch(`/pastors${qs ? "?" + qs : ""}`);
  },
  // Bulk list without photos — callers use it for stats, lookups and exports
  listAllPastors: () => apiFetch("/pastors?limit=5000&photos=false").then((r) => r.data ?? r),
  // Full records (with photo) for a specific set of pastors, in chunks to keep URLs short
  listPastorsByIds: async (ids) => {
    const chunks = [];
    for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
    const results = await Promise.all(
      chunks.map((chunk) =>
        apiFetch(`/pastors?ids=${chunk.join(",")}&limit=${chunk.length}`).then((r) => r.data ?? r)
      )
    );
    return results.flat();
  },
  createPastor: (payload) =>
    apiFetch("/pastors", { method: "POST", body: JSON.stringify(payload) }),
  updatePastor: (id, payload) =>
    apiFetch(`/pastors/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deletePastor: (id) =>
    apiFetch(`/pastors/${id}`, { method: "DELETE" }),

  listEvents: () => apiFetch("/events"),
  createEvent: (payload) =>
    apiFetch("/events", { method: "POST", body: JSON.stringify(payload) }),
  updateEvent: (id, payload) =>
    apiFetch(`/events/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteEvent: (id) =>
    apiFetch(`/events/${id}`, { method: "DELETE" }),
  listEventSessions: (eventId) => apiFetch(`/events/${eventId}/sessions`),
  createEventSession: (eventId, payload) =>
    apiFetch(`/events/${eventId}/sessions`, { method: "POST", body: JSON.stringify(payload) }),
  updateEventSession: (eventId, sessionId, payload) =>
    apiFetch(`/events/${eventId}/sessions/${sessionId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteEventSession: (eventId, sessionId) =>
    apiFetch(`/events/${eventId}/sessions/${sessionId}`, { method: "DELETE" }),

  // Short timeout: a hanging connection (Wi-Fi without internet) falls back to the offline queue
  checkinAttendance: (payload) =>
    apiFetch("/attendance/checkin", { method: "POST", body: JSON.stringify(payload), timeoutMs: 10000 }),
  listAttendanceBySession: (eventSessionId) =>
    apiFetch(`/attendance?event_session_id=${eventSessionId}`),
  // All days of a jornada at once (one session row per day)
  listAttendanceBySessions: (eventSessionIds) =>
    eventSessionIds.length === 0
      ? Promise.resolve([])
      : apiFetch(`/attendance?event_session_ids=${eventSessionIds.join(",")}`),

  getAttendanceSummaryByEvent: (eventId) =>
    apiFetch(`/reports/attendance-summary?event_id=${eventId}`)
};
