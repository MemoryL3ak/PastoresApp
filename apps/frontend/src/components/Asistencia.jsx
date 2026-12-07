import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCheck, Search, X, CheckSquare2, ScanBarcode, CheckCircle2, AlertCircle } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../context/AuthContext";
import {
  eventDays, formatDayKey, groupJornadas, localDateKey, localTime, localToIso, sessionForDay, todayKey,
} from "../lib/jornadas";
import {
  QUEUE_CHANGED, enqueueCheckin, loadWithCache, readQueue, slimPastors, syncQueue, writeCache,
} from "../lib/offlineAttendance";
import OfflineAttendancePanel from "./OfflineAttendancePanel";

/* ── Barcode scanner hook ──────────────────────────────────────── */
// Physical barcode scanners type very fast (< 50ms/char) then press Enter.
// This hook captures that pattern globally.
function useBarcodeScanner({ enabled, onScan, ignoreRef }) {
  const buffer = useRef("");
  const lastTime = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    const handler = (e) => {
      // The scan input handles its own Enter; avoid processing the same scan twice
      if (ignoreRef?.current && e.target === ignoreRef.current) {
        buffer.current = "";
        return;
      }

      const now = Date.now();
      const delta = now - lastTime.current;
      lastTime.current = now;

      if (e.key === "Enter") {
        if (buffer.current.length >= 3) onScan(buffer.current.trim());
        buffer.current = "";
        return;
      }

      // If gap > 100ms, it's manual typing — reset buffer
      if (delta > 100) buffer.current = "";
      if (e.key.length === 1) buffer.current += e.key;
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled, onScan, ignoreRef]);
}

function formatCheckin(dateIso) {
  if (!dateIso) return "—";
  const d = new Date(dateIso);
  const date = d.toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit", year: "numeric" });
  const time = d.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${date} ${time}`;
}

/* ── Feedback toast ────────────────────────────────────────────── */
const RESULT_STYLES = {
  success: "bg-emerald-50 border-emerald-200 text-emerald-800",
  queued: "bg-amber-50 border-amber-200 text-amber-800",
  error: "bg-red-50 border-red-200 text-red-700",
};

function ScanResult({ result }) {
  if (!result) return null;
  return (
    <div className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-sm font-medium transition-all ${RESULT_STYLES[result.type]}`}>
      {result.type === "success" && <CheckCircle2 size={18} className="flex-shrink-0 text-emerald-600" />}
      {result.type === "queued" && <CheckCircle2 size={18} className="flex-shrink-0 text-amber-600" />}
      {result.type === "error" && <AlertCircle size={18} className="flex-shrink-0 text-red-500" />}
      {result.message}
    </div>
  );
}

/* ── Main component ────────────────────────────────────────────── */
const ALL_DAYS = "all";

// Default jornada: the one happening now, else the first of the day
function pickDefaultJornada(jornadas) {
  if (jornadas.length === 0) return "";
  const now = localTime(Date.now());
  return (jornadas.find((j) => j.start <= now && now <= j.end) ?? jornadas[0]).label;
}

export default function Asistencia() {
  const { canEdit } = useAuth();
  const [events, setEvents] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [pastores, setPastores] = useState([]);
  const [selectedEvent, setSelectedEvent] = useState("");
  const [selectedLabel, setSelectedLabel] = useState("");
  const [viewDay, setViewDay] = useState(todayKey());
  const [asistencia, setAsistencia] = useState([]);
  const [error, setError] = useState("");

  // Offline: check-ins queued on this device, and whether the server is reachable
  const [queue, setQueue] = useState([]);
  const [online, setOnline] = useState(true);
  const [unreachable, setUnreachable] = useState(false); // connected, but the server didn't answer
  const [usingCache, setUsingCache] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState(null);
  const offline = !online || unreachable;

  // Manual selection mode
  const [isSelecting, setIsSelecting] = useState(false);
  const [selectedPastorIds, setSelectedPastorIds] = useState([]);
  const [filterName, setFilterName] = useState("");
  const [filterChurch, setFilterChurch] = useState("");

  // Barcode scanner mode
  const [scannerActive, setScannerActive] = useState(false);
  const [scanInput, setScanInput] = useState("");
  const [scanResult, setScanResult] = useState(null);
  const scanInputRef = useRef(null);
  const resultTimeout = useRef(null);
  const creatingToday = useRef(null); // in-flight creation of today's row, so fast scans don't duplicate it

  const today = todayKey();
  const event = events.find((e) => e.id === selectedEvent) ?? null;
  const jornadas = useMemo(() => groupJornadas(sessions), [sessions]);
  const jornada = jornadas.find((j) => j.label === selectedLabel) ?? null;
  const todaySession = sessionForDay(jornada, today);
  const todayInEvent = event ? eventDays(event).includes(today) : true;
  const sessionIdsKey = (jornada?.sessions ?? []).map((s) => s.id).join(",");

  // Every load falls back to the copy saved on this device when there's no connection
  const noteSource = useCallback(({ value, fromCache }) => {
    if (fromCache) { setUsingCache(true); setUnreachable(true); }
    return value;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [eventsData, pastorsData] = await Promise.all([
          loadWithCache("events", api.listEvents).then(noteSource),
          loadWithCache("pastors", api.listAllPastors, { slim: slimPastors }).then(noteSource),
        ]);
        setEvents(eventsData);
        setPastores(pastorsData);
      } catch (err) {
        setError(err.message || "No se pudo cargar asistencia");
      }
    })();
  }, [noteSource]);

  useEffect(() => {
    setViewDay(todayKey());
    if (!selectedEvent) { setSessions([]); setSelectedLabel(""); return; }
    (async () => {
      try {
        const sessionData = await loadWithCache(`sessions.${selectedEvent}`, () => api.listEventSessions(selectedEvent)).then(noteSource);
        setSessions(sessionData);
        setSelectedLabel(pickDefaultJornada(groupJornadas(sessionData)));
      } catch (err) { setError(err.message || "No se pudieron cargar las jornadas"); }
    })();
  }, [selectedEvent, noteSource]);

  const attendanceCacheKey = `attendance.${selectedEvent}.${selectedLabel}`;
  const loadAttendance = useCallback(async (ids, cacheKey) => {
    // A jornada never opened online on this device has no copy: show only what's marked here
    try { setAsistencia(await loadWithCache(cacheKey, () => api.listAttendanceBySessions(ids), { fallback: [] }).then(noteSource)); }
    catch (err) { setAsistencia([]); setError(err.message || "No se pudo cargar asistencia"); }
  }, [noteSource]);

  useEffect(() => {
    if (!sessionIdsKey) { setAsistencia([]); return; }
    loadAttendance(sessionIdsKey.split(","), attendanceCacheKey);
  }, [sessionIdsKey, loadAttendance]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Row of the selected jornada for today; created on first use (days added later, or outside the generated range). */
  const ensureTodaySession = useCallback(async () => {
    if (!jornada || !selectedEvent) throw new Error("Selecciona una jornada.");
    const existing = sessionForDay(jornada, today);
    if (existing) return existing.id;
    creatingToday.current ??= api
      .createEventSession(selectedEvent, { label: jornada.label, starts_at: localToIso(today, jornada.start), ends_at: localToIso(today, jornada.end) })
      .then((created) => {
        setSessions((prev) => {
          const next = [...prev, created];
          writeCache(`sessions.${selectedEvent}`, next);
          return next;
        });
        return created.id;
      })
      .finally(() => { creatingToday.current = null; });
    return creatingToday.current;
  }, [jornada, selectedEvent, today]);

  const reloadAttendance = (extraId) => {
    const ids = new Set((jornada?.sessions ?? []).map((s) => s.id));
    if (extraId) ids.add(extraId);
    return loadAttendance([...ids], attendanceCacheKey);
  };

  /* ── Offline queue and sync ── */
  useEffect(() => {
    const refreshQueue = () => setQueue(readQueue());
    const updateOnline = () => { setOnline(navigator.onLine); if (navigator.onLine) setUnreachable(false); };
    refreshQueue();
    updateOnline();
    window.addEventListener(QUEUE_CHANGED, refreshQueue);
    window.addEventListener("storage", refreshQueue); // other tabs
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.removeEventListener(QUEUE_CHANGED, refreshQueue);
      window.removeEventListener("storage", refreshQueue);
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);

  // Latest selection, for reloading the screen after a background sync
  const selectionRef = useRef({});
  selectionRef.current = { selectedEvent, selectedLabel, jornada, attendanceCacheKey };

  const runSync = useCallback(async ({ manual = false } = {}) => {
    if (!navigator.onLine) {
      if (manual) setSyncMessage({ type: "error", text: "Sin conexión: se subirán solas cuando vuelva internet." });
      return;
    }
    setSyncing(true);
    try {
      const result = await syncQueue({ retryFailed: manual });
      setUnreachable(result.offline);
      const sent = result.uploaded + result.duplicates;
      if (manual || sent || result.failed) {
        const parts = [];
        if (result.uploaded) parts.push(`${result.uploaded} asistencia${result.uploaded !== 1 ? "s" : ""} subida${result.uploaded !== 1 ? "s" : ""}`);
        if (result.duplicates) parts.push(`${result.duplicates} ya estaba${result.duplicates !== 1 ? "n" : ""} registrada${result.duplicates !== 1 ? "s" : ""}`);
        if (result.failed) parts.push(`${result.failed} con error`);
        if (result.offline) parts.push("el servidor no responde, se reintentará automáticamente");
        if (!parts.length) parts.push("No hay asistencias pendientes");
        setSyncMessage({ type: result.failed || result.offline ? "error" : "success", text: parts.join(" · ") });
      }
      if (sent) {
        const { selectedEvent: eventId, jornada: j, attendanceCacheKey: key } = selectionRef.current;
        if (eventId && result.createdSessions.length) {
          // New day rows of the selected jornada: the attendance effect reloads with them
          const data = await api.listEventSessions(eventId);
          writeCache(`sessions.${eventId}`, data);
          setSessions(data);
        } else if (j) {
          await loadAttendance(j.sessions.map((x) => x.id), key);
        }
      }
    } catch (err) {
      if (err?.offline) setUnreachable(true);
      else setSyncMessage({ type: "error", text: err.message || "No se pudo sincronizar" });
    } finally {
      setSyncing(false);
    }
  }, [loadAttendance]);

  // Upload on load, when the connection returns, and every 30 s while something is pending
  const pendingCount = queue.filter((i) => !i.error).length;
  useEffect(() => { if (online) runSync(); }, [online, runSync]);
  useEffect(() => {
    if (!online || (!pendingCount && !unreachable)) return;
    const id = setInterval(async () => {
      if (pendingCount) return runSync();
      try { await api.listEvents(); setUnreachable(false); } catch { /* still unreachable */ }
    }, 30_000);
    return () => clearInterval(id);
  }, [online, pendingCount, unreachable, runSync]);

  /**
   * Marks one pastor for today in the selected jornada. Online it goes straight to the
   * server; without connection (or if the server doesn't answer) it's queued on this device.
   */
  const markCheckin = async (pastor, method) => {
    const checkedInAt = new Date().toISOString();
    if (!offline) {
      try {
        const sessionId = await ensureTodaySession();
        await api.checkinAttendance({ event_session_id: sessionId, pastor_id: pastor.id, checkin_method: method });
        return { queued: false, sessionId };
      } catch (err) {
        if (!err?.offline) throw err;
        setUnreachable(true);
      }
    }
    try {
      enqueueCheckin({
        event, jornada, day: localDateKey(checkedInAt), sessionId: sessionForDay(jornada, localDateKey(checkedInAt))?.id,
        pastor, method, checkedInAt,
      });
    } catch {
      throw new Error("Sin conexión y no se pudo guardar en este dispositivo (almacenamiento lleno o bloqueado).");
    }
    return { queued: true };
  };

  const normalizedPastores = useMemo(() =>
    pastores.map((p) => ({
      id: p.id,
      nombre: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
      iglesia: p.churches?.name ?? "",
      rut: p.document_number ?? "",
    })),
    [pastores]
  );

  const filteredPastores = useMemo(() => {
    const name = filterName.toLowerCase();
    const church = filterChurch.toLowerCase();
    return normalizedPastores.filter(
      (p) => p.nombre.toLowerCase().includes(name) && p.iglesia.toLowerCase().includes(church)
    );
  }, [filterName, filterChurch, normalizedPastores]);

  // Check-ins of this jornada still waiting on this device, shown as rows of the table
  const queuedRows = useMemo(() =>
    queue
      .filter((i) => i.event_id === selectedEvent && i.jornada_label === jornada?.label)
      .map((i) => ({
        id: i.client_id,
        pastor_id: i.pastor_id,
        day: i.day,
        checked_in_at: i.checked_in_at,
        checkin_method: i.checkin_method,
        pastors: { id: i.pastor_id, full_name: i.pastor_name, churches: { name: i.church_name } },
        queued: true,
        error: i.error,
      })),
    [queue, selectedEvent, jornada]
  );
  const rows = useMemo(() =>
    [...queuedRows, ...asistencia].sort((a, b) => b.checked_in_at.localeCompare(a.checked_in_at)),
    [queuedRows, asistencia]
  );

  // Duplicates are per day: the same pastor can attend Jornada AM every day
  const alreadyCheckedIn = useMemo(() => new Set([
    ...asistencia.filter((a) => todaySession && a.event_session_id === todaySession.id).map((a) => a.pastors?.id),
    ...queuedRows.filter((r) => r.day === today).map((r) => r.pastor_id),
  ].filter(Boolean)), [asistencia, todaySession, queuedRows, today]);

  // Table: filtered by the date the attendance was marked
  const daysWithRecords = useMemo(() =>
    [...new Set(rows.map((a) => localDateKey(a.checked_in_at)))].sort().reverse(),
    [rows]
  );
  const visibleAsistencia = viewDay === ALL_DAYS ? rows : rows.filter((a) => localDateKey(a.checked_in_at) === viewDay);
  const todayCount = rows.filter((a) => localDateKey(a.checked_in_at) === today).length;

  const showScanResult = (type, message) => {
    setScanResult({ type, message });
    clearTimeout(resultTimeout.current);
    resultTimeout.current = setTimeout(() => setScanResult(null), 4000);
  };

  const processScan = useCallback(async (code) => {
    if (!jornada) {
      showScanResult("error", "Selecciona una jornada antes de escanear.");
      return;
    }
    // Match by RUT (document_number) keeping only digits and the K verifier.
    // Scanners configured with a US layout on a Spanish-layout PC send "-" as "'",
    // so any separator character is ignored.
    const clean = (s) => s.toUpperCase().replace(/[^0-9K]/g, "").replace(/^0+/, "");
    const pastor = normalizedPastores.find((p) => p.rut && clean(p.rut) === clean(code));

    if (!pastor) {
      showScanResult("error", `Código "${code}" no corresponde a ningún pastor registrado.`);
      setScanInput("");
      return;
    }

    if (alreadyCheckedIn.has(pastor.id)) {
      showScanResult("error", `${pastor.nombre} ya tiene asistencia registrada hoy en ${jornada.label}.`);
      setScanInput("");
      return;
    }

    try {
      const { queued, sessionId } = await markCheckin(pastor, "barcode");
      if (queued) {
        showScanResult("queued", `✓ Guardada sin conexión: ${pastor.nombre} — ${pastor.iglesia || "sin iglesia"}. Se subirá al volver la conexión.`);
      } else {
        await reloadAttendance(sessionId);
        showScanResult("success", `✓ Asistencia registrada: ${pastor.nombre} — ${pastor.iglesia || "sin iglesia"}`);
      }
    } catch (err) {
      showScanResult("error", err.message || "Error al registrar asistencia.");
    }
    setScanInput("");
    scanInputRef.current?.focus();
  }, [jornada, normalizedPastores, alreadyCheckedIn, ensureTodaySession, offline, event]); // eslint-disable-line react-hooks/exhaustive-deps

  // Global keyboard capture for physical scanners
  useBarcodeScanner({ enabled: scannerActive, onScan: processScan, ignoreRef: scanInputRef });

  // Focus input when scanner mode activates
  useEffect(() => {
    if (scannerActive) setTimeout(() => scanInputRef.current?.focus(), 50);
  }, [scannerActive]);

  const handleTogglePastor = (id) => {
    setSelectedPastorIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  };

  const handleSaveSelection = async () => {
    if (!jornada || selectedPastorIds.length === 0) return;
    const byId = new Map(normalizedPastores.map((p) => [p.id, p]));
    const results = await Promise.allSettled(selectedPastorIds.map((id) => markCheckin(byId.get(id) ?? { id }, "manual")));
    const failed = selectedPastorIds.filter((_, i) => results[i].status === "rejected");
    const queuedCount = results.filter((r) => r.value?.queued).length;
    const sessionId = results.find((r) => r.value?.sessionId)?.value.sessionId;
    if (sessionId) await reloadAttendance(sessionId);
    if (failed.length) {
      // Keep only the ones that failed selected, so the user can retry them
      setSelectedPastorIds(failed);
      setError(results.find((r) => r.status === "rejected").reason?.message || "No se pudo registrar asistencia");
      return;
    }
    setIsSelecting(false);
    setSelectedPastorIds([]);
    setViewDay(today);
    setError("");
    if (queuedCount) setSyncMessage({ type: "queued", text: `${queuedCount} asistencia${queuedCount !== 1 ? "s" : ""} guardada${queuedCount !== 1 ? "s" : ""} sin conexión en este dispositivo.` });
  };

  const noJornadas = Boolean(selectedEvent) && jornadas.length === 0;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="view-title">Control de Asistencia</h2>
        <p className="mt-0.5 text-sm text-slate-500">Selecciona el evento y la jornada. La asistencia se registra con la fecha y hora en que se marca.</p>
      </div>

      {error && <div className="alert-error">{error}</div>}

      <OfflineAttendancePanel
        queue={queue}
        offline={offline}
        online={online}
        usingCache={usingCache}
        syncing={syncing}
        message={syncMessage}
        canEdit={canEdit}
        onSync={() => runSync({ manual: true })}
        onMessage={setSyncMessage}
      />

      {/* Selectors */}
      <div className="rounded-2xl border border-brand-100 bg-brand-50/60 px-4 py-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
          <label className="field-label">
            Evento
            <select className="field-input" value={selectedEvent} onChange={(e) => setSelectedEvent(e.target.value)}>
              <option value="">Seleccionar evento...</option>
              {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.title}</option>)}
            </select>
          </label>
          <label className="field-label">
            Jornada
            <select className="field-input" value={selectedLabel} onChange={(e) => setSelectedLabel(e.target.value)} disabled={!selectedEvent || noJornadas}>
              <option value="">{noJornadas ? "Este evento no tiene jornadas" : "Seleccionar jornada..."}</option>
              {jornadas.map((j) => <option key={j.label} value={j.label}>{j.label} ({j.start}–{j.end})</option>)}
            </select>
          </label>
        </div>

        {noJornadas && (
          <p className="text-sm text-amber-700 mb-3">Este evento no tiene jornadas. Agrégalas en Eventos → columna Jornadas.</p>
        )}
        {jornada && !todayInEvent && (
          <p className="text-sm text-amber-700 mb-3">Hoy ({formatDayKey(today)}) no está dentro de las fechas del evento; la asistencia se registrará igual con la fecha de hoy.</p>
        )}

        {canEdit && (
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-primary" onClick={() => { setIsSelecting(true); setScannerActive(false); setSelectedPastorIds([]); setFilterName(""); setFilterChurch(""); }} disabled={!jornada}>
              <ClipboardCheck size={16} />
              Registro manual
            </button>
            <button
              className={`btn-primary gap-2 ${scannerActive ? "bg-emerald-600 hover:bg-emerald-700" : ""}`}
              onClick={() => { setScannerActive((v) => !v); setIsSelecting(false); setScanResult(null); }}
              disabled={!jornada}
            >
              <ScanBarcode size={16} />
              {scannerActive ? "Escáner activo" : "Escanear código"}
            </button>
            {jornada && <span className="text-xs text-slate-500">Se registra para hoy, {formatDayKey(today)}</span>}
          </div>
        )}
      </div>

      {/* Scanner mode */}
      {scannerActive && (
        <div className="card border-emerald-200 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-semibold text-slate-900 flex items-center gap-2">
                <ScanBarcode size={18} className="text-emerald-600" />
                Modo escáner activo
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Escanea el código de barras de la credencial o ingrésalo manualmente
              </p>
            </div>
            <button type="button" className="btn-ghost btn-sm p-1.5" onClick={() => { setScannerActive(false); setScanResult(null); }}>
              <X size={16} />
            </button>
          </div>

          <ScanResult result={scanResult} />

          <div className="flex gap-2">
            <div className="relative flex-1">
              <ScanBarcode size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-brand-400 pointer-events-none" />
              <input
                ref={scanInputRef}
                type="text"
                className="field-input pl-9 font-mono"
                placeholder="Escanea o escribe el RUT y presiona Enter..."
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && scanInput.trim()) processScan(scanInput.trim()); }}
                autoComplete="off"
              />
            </div>
            <button className="btn-primary" onClick={() => { if (scanInput.trim()) processScan(scanInput.trim()); }}>
              Registrar
            </button>
          </div>

          <p className="text-xs text-slate-400">
            {todayCount} pastor{todayCount !== 1 ? "es" : ""} registrado{todayCount !== 1 ? "s" : ""} hoy en {jornada?.label}
          </p>
        </div>
      )}

      {/* Manual selection */}
      {isSelecting && (
        <div className="card space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-900">
              Registro manual · {jornada?.label} · hoy
              {selectedPastorIds.length > 0 && (
                <span className="ml-2 badge-info">{selectedPastorIds.length} seleccionado{selectedPastorIds.length !== 1 ? "s" : ""}</span>
              )}
            </h3>
            <button type="button" className="btn-ghost btn-sm p-1.5" onClick={() => { setIsSelecting(false); setSelectedPastorIds([]); }}>
              <X size={16} />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-brand-400 pointer-events-none" />
              <input type="text" className="field-input pl-9" placeholder="Filtrar por nombre..." value={filterName} onChange={(e) => setFilterName(e.target.value)} />
            </div>
            <input type="text" className="field-input" placeholder="Filtrar por iglesia..." value={filterChurch} onChange={(e) => setFilterChurch(e.target.value)} />
          </div>

          <div className="table-wrapper max-h-64 overflow-y-auto">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 44 }}>
                    <input type="checkbox"
                      checked={filteredPastores.length > 0 && filteredPastores.every((p) => selectedPastorIds.includes(p.id))}
                      onChange={(e) => setSelectedPastorIds(e.target.checked ? filteredPastores.filter((p) => !alreadyCheckedIn.has(p.id)).map((p) => p.id) : [])}
                      className="rounded border-slate-300 accent-brand-600"
                    />
                  </th>
                  <th>Nombre</th>
                  <th>Iglesia</th>
                </tr>
              </thead>
              <tbody>
                {filteredPastores.map((p) => (
                  <tr key={p.id} className={`cursor-pointer ${alreadyCheckedIn.has(p.id) ? "opacity-40" : ""}`} onClick={() => !alreadyCheckedIn.has(p.id) && handleTogglePastor(p.id)}>
                    <td>
                      <input type="checkbox" checked={selectedPastorIds.includes(p.id)} onChange={() => handleTogglePastor(p.id)}
                        className="rounded border-slate-300 accent-brand-600" onClick={(e) => e.stopPropagation()} disabled={alreadyCheckedIn.has(p.id)} />
                    </td>
                    <td className="font-medium text-slate-900">
                      {p.nombre}
                      {alreadyCheckedIn.has(p.id) && <span className="ml-2 badge-success text-xs">Ya registrado hoy</span>}
                    </td>
                    <td className="text-slate-500">{p.iglesia || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
            <button className="btn-secondary" onClick={() => { setIsSelecting(false); setSelectedPastorIds([]); }}>Cancelar</button>
            <button className="btn-primary" onClick={handleSaveSelection} disabled={selectedPastorIds.length === 0}>
              <CheckSquare2 size={15} />
              Guardar asistencia ({selectedPastorIds.length})
            </button>
          </div>
        </div>
      )}

      {/* Attendance table */}
      {jornada && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600">
            <span className="font-semibold text-slate-900">{visibleAsistencia.length}</span> registro{visibleAsistencia.length !== 1 ? "s" : ""} en {jornada.label}
          </p>
          <label className="flex items-center gap-2 text-sm text-slate-500">
            Fecha de asistencia
            <select className="field-input !w-auto py-1.5" value={viewDay} onChange={(e) => setViewDay(e.target.value)}>
              <option value={today}>Hoy ({formatDayKey(today)})</option>
              <option value={ALL_DAYS}>Todos los días</option>
              {daysWithRecords.filter((d) => d !== today).map((d) => <option key={d} value={d}>{formatDayKey(d)}</option>)}
            </select>
          </label>
        </div>
      )}
      <div className="table-wrapper">
        <table className="table">
          <thead>
            <tr>
              <th>Pastor</th>
              <th>Iglesia</th>
              <th>Método</th>
              <th>Fecha y hora</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {visibleAsistencia.map((a) => (
              <tr key={a.id} className={a.queued ? "bg-amber-50/40" : ""}>
                <td className="font-medium text-slate-900">{a.pastors?.full_name ?? "—"}</td>
                <td className="text-slate-500">{a.pastors?.churches?.name || "—"}</td>
                <td>
                  <span className={a.checkin_method === "barcode" ? "badge-info" : "badge-muted"}>
                    {a.checkin_method === "barcode" ? "Escáner" : a.checkin_method === "qr" ? "QR" : "Manual"}
                  </span>
                </td>
                <td className="text-slate-500 tabular-nums whitespace-nowrap">{formatCheckin(a.checked_in_at)}</td>
                <td>
                  {!a.queued && <span className="badge-success">Presente</span>}
                  {a.queued && !a.error && <span className="badge-warning" title="Guardada en este dispositivo; se subirá al volver la conexión">Pendiente de subir</span>}
                  {a.queued && a.error && <span className="badge-danger" title={a.error}>No se pudo subir</span>}
                </td>
              </tr>
            ))}
            {visibleAsistencia.length === 0 && (
              <tr>
                <td colSpan={5} className="py-12 text-center text-sm text-slate-400">
                  {!jornada
                    ? "Selecciona un evento y una jornada para ver la asistencia."
                    : viewDay === ALL_DAYS ? `Todavía no hay asistencia en ${jornada.label}.`
                    : `No hay asistencia en ${jornada.label} ${viewDay === today ? "hoy" : `el ${formatDayKey(viewDay)}`}.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
