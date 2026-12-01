import { useCallback, useEffect, useRef, useState } from 'react';
import logoNegativo from './assets/brand/wetracking-logo-negativo.png';
import { ApiError, api } from './api/client';
import type { JobSummaryView, JobView, ModeView, PrinterMode, PrinterStatusView, PrinterSummary, TemplateView } from './api/types';
import { ErrorAlert } from './components/ErrorAlert';
import { JobPanel } from './components/JobPanel';
import { ModeBar } from './components/ModeBar';
import { OffsetSettings } from './components/OffsetSettings';
import { PaperControls } from './components/PaperControls';
import { PrinterList } from './components/PrinterList';
import { PrintPanel } from './components/PrintPanel';
import { RecentJobs } from './components/RecentJobs';
import { StatusPanel } from './components/StatusPanel';

const POLL_MS = 700;

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('ERROR', 'Se produjo un error inesperado en la pantalla.', String(error));
}

const isRunning = (job: JobView | null) => job !== null && (job.status === 'queued' || job.status === 'processing');

export function App() {
  const [mode, setMode] = useState<ModeView | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [modeError, setModeError] = useState<ApiError | null>(null);
  /** La estación no puede funcionar en esta pestaña (p. ej. ya está abierta en otra). */
  const [startupError, setStartupError] = useState<ApiError | null>(null);
  const [recovered, setRecovered] = useState(0);

  const [printers, setPrinters] = useState<PrinterSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [listError, setListError] = useState<ApiError | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState<PrinterStatusView | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [statusError, setStatusError] = useState<ApiError | null>(null);

  const [templates, setTemplates] = useState<TemplateView[]>([]);
  const [job, setJob] = useState<JobView | null>(null);
  const [jobError, setJobError] = useState<ApiError | null>(null);
  const [recent, setRecent] = useState<JobSummaryView[]>([]);

  /** Descarta respuestas que llegan después de que el operario cambió la selección o el modo. */
  const statusRequest = useRef(0);

  const refreshRecent = useCallback(() => {
    api.listJobs(10).then(setRecent, () => undefined);
  }, []);

  const resetPrinters = useCallback(() => {
    statusRequest.current += 1;
    setPrinters(null);
    setSelectedId(null);
    setStatus(null);
    setListError(null);
    setStatusError(null);
    setLoadingStatus(false);
  }, []);

  useEffect(() => {
    api.getMode().then(setMode, (error: unknown) => {
      const failure = asApiError(error);
      if (failure.code === 'OTHER_TAB') setStartupError(failure);
      else setModeError(failure);
    });
    api.recovered().then(setRecovered, () => undefined);
    api.templates().then(setTemplates, (error: unknown) => setJobError(asApiError(error)));
    refreshRecent();
  }, [refreshRecent]);

  // Mientras el trabajo se imprime, se consulta su progreso.
  const jobId = job?.id;
  const running = isRunning(job);
  // En lotes grandes se consulta con menos frecuencia: cada respuesta trae todas las filas.
  const pollMs = (job?.items.length ?? 0) > 100 ? POLL_MS * 2 : POLL_MS;
  useEffect(() => {
    if (!running || jobId === undefined) return;
    const timer = setInterval(() => {
      api.getJob(jobId).then(
        (next) => {
          setJob((current) => (current?.id === next.id ? next : current));
          if (!isRunning(next)) refreshRecent();
        },
        (error: unknown) => setJobError(asApiError(error)),
      );
    }, pollMs);
    return () => clearInterval(timer);
  }, [running, jobId, pollMs, refreshRecent]);

  const changeConnection = async (url: string, networkPrinters: string) => {
    setModeBusy(true);
    setModeError(null);
    try {
      await api.setServiceUrl(url);
      setMode(await api.setNetworkPrinters(networkPrinters));
      resetPrinters();
    } catch (error) {
      setModeError(asApiError(error));
    } finally {
      setModeBusy(false);
    }
  };

  const changeMode = async (next: PrinterMode) => {
    setModeBusy(true);
    setModeError(null);
    try {
      setMode(await api.setMode(next));
      resetPrinters();
    } catch (error) {
      setModeError(asApiError(error));
    } finally {
      setModeBusy(false);
    }
  };

  const search = async () => {
    setSearching(true);
    setListError(null);
    try {
      const result = await api.listPrinters();
      setPrinters(result.printers);
      // Se conserva la elección del operario sólo si la misma impresora sigue en la lista.
      if (!result.printers.some((printer) => printer.id === selectedId)) {
        statusRequest.current += 1;
        setSelectedId(null);
        setStatus(null);
        setStatusError(null);
      }
    } catch (error) {
      setListError(asApiError(error));
    } finally {
      setSearching(false);
    }
  };

  const select = (id: string) => {
    if (id === selectedId) return;
    statusRequest.current += 1;
    setSelectedId(id);
    setStatus(null);
    setStatusError(null);
    setLoadingStatus(false);
  };

  const queryStatus = async () => {
    if (!selectedId) return;
    const request = ++statusRequest.current;
    setLoadingStatus(true);
    setStatusError(null);
    try {
      const result = await api.printerStatus(selectedId);
      if (request === statusRequest.current) setStatus(result);
    } catch (error) {
      if (request === statusRequest.current) {
        setStatus(null);
        setStatusError(asApiError(error));
      }
    } finally {
      if (request === statusRequest.current) setLoadingStatus(false);
    }
  };

  const openJob = async (id: number) => {
    setJobError(null);
    try {
      setJob(await api.getJob(id));
    } catch (error) {
      setJobError(asApiError(error));
    }
  };

  const selected = printers?.find((printer) => printer.id === selectedId) ?? null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar__brand">
          {/* Versión mínima negativa del logo (manual de marca, pág. 9 y 11): sin lema, sobre fondo azul. */}
          <img className="topbar__logo" src={logoNegativo} alt="WeTracking" width={174} height={32} />
          <span className="topbar__divider" aria-hidden="true" />
          <div>
            <h1 className="topbar__title">Estación de etiquetas RFID</h1>
            <p className="topbar__subtitle">Impresión y grabación de EPC</p>
          </div>
        </div>
        <span className="tag">Soluciones Integrales</span>
      </header>

      {startupError ? (
        <main className="content">
          <ErrorAlert title="La estación no está disponible en esta pestaña" error={startupError} />
        </main>
      ) : (
      <main className="content">
        <ModeBar mode={mode} busy={modeBusy || running} onChange={changeMode} onConnectionChange={changeConnection} />
        {recovered > 0 && (
          <div className="alert alert--warning" role="status">
            <p className="alert__title">La estación se cerró con un lote en marcha</p>
            <p>
              {recovered === 1 ? '1 etiqueta quedó' : `${recovered} etiquetas quedaron`} sin terminar. Lo que se estaba enviando aparece como
              «Requiere revisión» y lo pendiente como «No enviada». Abra el trabajo en «Trabajos recientes» y compruebe los tags con el lector.
            </p>
            <div className="actions">
              <button type="button" className="button button--secondary button--small" onClick={() => setRecovered(0)}>
                Entendido
              </button>
            </div>
          </div>
        )}
        {modeError && <ErrorAlert title="No se pudo cambiar o consultar el modo de trabajo" error={modeError} />}

        <div className="grid">
          <div className="stack">
            <PrinterList printers={printers} selectedId={selectedId} searching={searching} onSearch={search} onSelect={select} />
            {listError && <ErrorAlert title="No se pudo buscar impresoras" error={listError} />}
          </div>
          <div className="stack">
            <StatusPanel selected={selected} status={status} loading={loadingStatus} onQuery={queryStatus} />
            {statusError && <ErrorAlert title="No se pudo consultar el estado" error={statusError} />}
          </div>
        </div>

        <PaperControls printer={selected} mode={mode?.mode ?? null} busy={running} />

        <OffsetSettings />

        <PrintPanel
          templates={templates}
          printer={selected}
          mode={mode?.mode ?? null}
          busy={running}
          onJobCreated={(created) => {
            setJob(created);
            setJobError(null);
            refreshRecent();
          }}
        />

        {jobError && <ErrorAlert title="No se pudo consultar el trabajo" error={jobError} />}
        {job && <JobPanel job={job} onChange={setJob} />}
        <RecentJobs jobs={recent} currentId={job?.id ?? null} onOpen={openJob} />
      </main>
      )}
    </div>
  );
}
