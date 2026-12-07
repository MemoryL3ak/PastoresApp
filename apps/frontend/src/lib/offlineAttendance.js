/**
 * Offline attendance.
 *
 * Check-ins marked without connection are kept in a queue in this device's localStorage
 * (survives reloads and closing the browser) and uploaded when the connection returns.
 * The queue can also be downloaded as a JSON file (backup) and imported on any device.
 *
 * Each queued check-in carries what's needed to upload it later even if the jornada's row
 * for that day didn't exist yet: event, jornada label/times and the local day it was marked.
 * The original checked_in_at is preserved, so reports show the real arrival time.
 *
 * Reference data (events, pastors, jornadas, attendance already uploaded) is cached on each
 * successful load so the screen also works after reloading the page offline.
 */
import { api } from "./api";
import { localDateKey, localToIso } from "./jornadas";

const QUEUE_KEY = "pastores.attendanceQueue.v1";
const CACHE_PREFIX = "pastores.cache.v1.";
export const QUEUE_CHANGED = "pastores:attendance-queue";
const FILE_KIND = "pastores-asistencia-offline";

/* ── Reference data cache ──────────────────────────────────────── */

export function readCache(name) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + name);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function writeCache(name, value) {
  try { localStorage.setItem(CACHE_PREFIX + name, JSON.stringify(value)); }
  catch { /* storage full or unavailable: the online flow keeps working */ }
}

/**
 * Runs `load`, caching its result (through `slim`). Without connection returns the cached
 * copy (`fromCache: true`), or `fallback` if there's none; any other error is rethrown.
 */
export async function loadWithCache(name, load, { slim = (v) => v, fallback } = {}) {
  try {
    const value = await load();
    writeCache(name, slim(value));
    return { value, fromCache: false };
  } catch (err) {
    if (!err?.offline) throw err;
    const cached = readCache(name) ?? fallback;
    if (cached == null) throw new Error("Sin conexión y sin datos guardados en este dispositivo. Abre esta pantalla con internet al menos una vez.");
    return { value: cached, fromCache: true };
  }
}

/** Only what the attendance screen needs, to keep thousands of pastors small in storage. */
export const slimPastors = (pastors) => (pastors ?? []).map((p) => ({
  id: p.id,
  full_name: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
  document_number: p.document_number ?? "",
  churches: p.churches?.name ? { name: p.churches.name } : null,
}));

/* ── Queue ─────────────────────────────────────────────────────── */

export function readQueue() {
  try {
    const items = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
    return Array.isArray(items) ? items : [];
  } catch { return []; }
}

function writeQueue(items) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  window.dispatchEvent(new Event(QUEUE_CHANGED));
}

const newId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Adds a check-in to the queue. Throws if it can't be stored (the caller must tell the
 * user, since the check-in would otherwise be lost).
 */
export function enqueueCheckin({ event, jornada, day, sessionId, pastor, method, checkedInAt }) {
  const item = {
    client_id: newId(),
    event_id: event.id,
    event_title: event.title ?? "",
    jornada_label: jornada.label,
    jornada_start: jornada.start,
    jornada_end: jornada.end,
    day,
    event_session_id: sessionId ?? null,
    pastor_id: pastor.id,
    pastor_name: pastor.nombre ?? pastor.full_name ?? "",
    pastor_rut: pastor.rut ?? pastor.document_number ?? "",
    church_name: pastor.iglesia ?? pastor.churches?.name ?? "",
    checkin_method: method,
    checked_in_at: checkedInAt ?? new Date().toISOString(),
    queued_at: new Date().toISOString(),
    error: null,
  };
  writeQueue([...readQueue(), item]);
  return item;
}

export function removeFromQueue(clientIds) {
  const ids = new Set(clientIds);
  writeQueue(readQueue().filter((i) => !ids.has(i.client_id)));
}

/** Same pastor, same jornada, same day: the server would reject it as duplicate. */
export const sameCheckin = (a, b) =>
  a.event_id === b.event_id && a.jornada_label === b.jornada_label && a.day === b.day && a.pastor_id === b.pastor_id;

/* ── Backup file ───────────────────────────────────────────────── */

export function downloadQueueFile(items = readQueue()) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const blob = new Blob(
    [JSON.stringify({ kind: FILE_KIND, version: 1, exported_at: new Date().toISOString(), items }, null, 2)],
    { type: "application/json" }
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `asistencia-offline-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Merges a backup file into the queue. Returns how many check-ins were added. */
export async function importQueueFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); }
  catch { throw new Error("El archivo no es un respaldo de asistencia válido."); }
  if (data?.kind !== FILE_KIND || !Array.isArray(data.items)) throw new Error("El archivo no es un respaldo de asistencia válido.");

  const required = ["client_id", "event_id", "jornada_label", "jornada_start", "jornada_end", "day", "pastor_id", "checked_in_at"];
  const queue = readQueue();
  const known = new Set(queue.map((i) => i.client_id));
  const added = data.items
    .filter((i) => required.every((k) => typeof i?.[k] === "string" && i[k]))
    .filter((i) => !known.has(i.client_id) && !queue.some((q) => sameCheckin(q, i)))
    .map((i) => ({ ...i, checkin_method: ["manual", "qr", "barcode"].includes(i.checkin_method) ? i.checkin_method : "manual", error: null }));
  if (added.length) writeQueue([...queue, ...added]);
  return added.length;
}

/* ── Sync ──────────────────────────────────────────────────────── */

let syncing = null;

/**
 * Uploads the queue. Check-ins the server already has (409) count as uploaded.
 * Stops at the first connection problem, leaving the rest queued; any other error is
 * stored on the item so the user can see it and decide (retried only with retryFailed).
 * Returns { uploaded, duplicates, failed, remaining, offline }.
 */
export function syncQueue({ retryFailed = false } = {}) {
  syncing ??= runSync(retryFailed).finally(() => { syncing = null; });
  return syncing;
}

async function runSync(retryFailed) {
  const result = { uploaded: 0, duplicates: 0, failed: 0, remaining: 0, offline: false, createdSessions: [] };
  const sessionsByEvent = new Map();

  const sessionIdFor = async (item) => {
    if (item.event_session_id) return item.event_session_id;
    if (!sessionsByEvent.has(item.event_id)) sessionsByEvent.set(item.event_id, await api.listEventSessions(item.event_id));
    const sessions = sessionsByEvent.get(item.event_id);
    const existing = sessions.find((s) => s.label.trim() === item.jornada_label && localDateKey(s.starts_at) === item.day);
    if (existing) return existing.id;
    const created = await api.createEventSession(item.event_id, {
      label: item.jornada_label,
      starts_at: localToIso(item.day, item.jornada_start),
      ends_at: localToIso(item.day, item.jornada_end),
    });
    sessions.push(created);
    result.createdSessions.push(created);
    return created.id;
  };

  for (const item of readQueue()) {
    // Automatic syncs skip check-ins the server already rejected; "Sincronizar" retries them
    if (item.error && !retryFailed) continue;
    try {
      const sessionId = await sessionIdFor(item);
      await api.checkinAttendance({
        event_session_id: sessionId,
        pastor_id: item.pastor_id,
        checkin_method: item.checkin_method,
        checked_in_at: item.checked_in_at,
      });
      removeFromQueue([item.client_id]);
      result.uploaded += 1;
    } catch (err) {
      if (err?.status === 409) {
        removeFromQueue([item.client_id]);
        result.duplicates += 1;
        continue;
      }
      // No connection, session expired or server down: retry everything later
      if (err?.offline || err?.status === 401 || err?.status >= 500) {
        result.offline = true;
        break;
      }
      result.failed += 1;
      writeQueue(readQueue().map((i) => (i.client_id === item.client_id ? { ...i, error: err?.message || "Error al subir" } : i)));
    }
  }
  result.remaining = readQueue().length;
  return result;
}
