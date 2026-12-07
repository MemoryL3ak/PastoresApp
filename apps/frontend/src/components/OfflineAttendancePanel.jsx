import { useRef } from "react";
import { CloudOff, CloudUpload, Download, Upload, Trash2, Loader2 } from "lucide-react";
import { downloadQueueFile, importQueueFile, removeFromQueue } from "../lib/offlineAttendance";
import { formatDayKey } from "../lib/jornadas";

const MESSAGE_STYLES = {
  success: "text-emerald-700",
  queued: "text-amber-800",
  error: "text-red-600",
};

/**
 * Connection status and check-ins saved on this device: upload now, download a backup
 * file, import one (e.g. marked on another computer), and discard the ones the server rejected.
 * Hidden while online with nothing pending.
 */
export default function OfflineAttendancePanel({ queue, offline, online, usingCache, syncing, message, canEdit, onSync, onMessage }) {
  const fileRef = useRef(null);
  const pending = queue.filter((i) => !i.error);
  const failed = queue.filter((i) => i.error);

  if (!offline && queue.length === 0 && !message) return null;

  const handleImport = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const added = await importQueueFile(file);
      onMessage({
        type: "success",
        text: added ? `${added} asistencia${added !== 1 ? "s" : ""} importada${added !== 1 ? "s" : ""}. Se subirán al haber conexión.` : "El archivo no tiene asistencias nuevas.",
      });
      if (added && online) onSync();
    } catch (err) { onMessage({ type: "error", text: err.message }); }
  };

  const discard = (item) => {
    if (!window.confirm(`¿Descartar la asistencia de ${item.pastor_name}? No se subirá.`)) return;
    removeFromQueue([item.client_id]);
  };

  const tone = offline ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white";

  return (
    <div className={`rounded-2xl border px-4 py-3 space-y-3 ${tone}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          {offline
            ? <CloudOff size={20} className="mt-0.5 flex-shrink-0 text-amber-600" />
            : <CloudUpload size={20} className="mt-0.5 flex-shrink-0 text-brand-600" />}
          <div className="text-sm">
            <p className="font-semibold text-slate-900">
              {offline ? "Sin conexión — modo offline" : pending.length ? "Asistencias pendientes de subir" : failed.length ? "Asistencias que no se pudieron subir" : "Conectado"}
            </p>
            <p className="text-slate-600">
              {offline
                ? "Las asistencias se guardan en este dispositivo y se suben solas cuando vuelva la conexión. No cierres sesión ni borres los datos del navegador."
                : pending.length ? "Se están subiendo automáticamente."
                : failed.length ? "El servidor las rechazó. Revísalas abajo: puedes reintentar o descartarlas."
                : "Todo lo marcado en este dispositivo ya está en la base."}
            </p>
            {usingCache && offline && <p className="text-xs text-slate-500 mt-0.5">Mostrando eventos y pastores guardados en este dispositivo.</p>}
          </div>
        </div>
        {queue.length > 0 && (
          <span className="badge-warning text-sm whitespace-nowrap">
            {pending.length} pendiente{pending.length !== 1 ? "s" : ""}
            {failed.length > 0 && ` · ${failed.length} con error`}
          </span>
        )}
      </div>

      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-primary btn-sm" onClick={onSync} disabled={syncing || queue.length === 0}>
            {syncing ? <Loader2 size={14} className="animate-spin" /> : <CloudUpload size={14} />}
            {syncing ? "Subiendo..." : "Subir ahora"}
          </button>
          <button className="btn-secondary btn-sm" onClick={() => downloadQueueFile()} disabled={queue.length === 0}
            title="Descarga un archivo con las asistencias pendientes, como respaldo o para subirlas desde otro computador">
            <Download size={14} />
            Descargar respaldo
          </button>
          <button className="btn-secondary btn-sm" onClick={() => fileRef.current?.click()}
            title="Carga un archivo de respaldo descargado en este u otro computador">
            <Upload size={14} />
            Importar respaldo
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={handleImport} />
        </div>
      )}

      {message && <p className={`text-sm ${MESSAGE_STYLES[message.type] ?? ""}`}>{message.text}</p>}

      {failed.length > 0 && (
        <div className="space-y-1.5 border-t border-slate-200 pt-2">
          <p className="text-xs font-semibold text-red-600">No se pudieron subir (se reintentan con “Subir ahora”):</p>
          {failed.map((item) => (
            <div key={item.client_id} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-700">
                <span className="font-medium">{item.pastor_name || item.pastor_id}</span>
                {" · "}{item.event_title} · {item.jornada_label} · {formatDayKey(item.day)}
                <span className="text-red-600"> — {item.error}</span>
              </span>
              {canEdit && (
                <button className="btn-ghost btn-sm p-1 text-red-600" title="Descartar" onClick={() => discard(item)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
