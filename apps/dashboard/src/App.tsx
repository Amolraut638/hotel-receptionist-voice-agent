import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  confirmBooking,
  createFaq,
  deleteFaq,
  fetchBookings,
  fetchCalls,
  fetchCurrentSession,
  fetchFaqs,
  fetchHandoffs,
  fetchRates,
  fetchServiceRequests,
  logoutStaff,
  resolveHandoff,
  resolveServiceRequest,
  updateFaq,
  updateRates,
} from './api';
import { BookingsTable } from './components/BookingsTable';
import { CallsPanel } from './components/CallsPanel';
import { FaqsPanel } from './components/FaqsPanel';
import { HandoffsTable } from './components/HandoffsTable';
import { LoginForm } from './components/LoginForm';
import { RatesPanel } from './components/RatesPanel';
import { ServiceRequestsTable } from './components/ServiceRequestsTable';
import type {
  DashboardBooking,
  DashboardCallTranscript,
  DashboardFaqsPayload,
  DashboardHandoff,
  DashboardRatesPayload,
  DashboardServiceRequest,
  SessionState,
  UpdateRatesPayload,
  UpsertFaqPayload,
} from './types';

type DashboardTab = 'bookings' | 'handoffs' | 'service_requests' | 'rates' | 'faqs' | 'calls';

export function App() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<DashboardTab>('bookings');
  const [showOpenOnly, setShowOpenOnly] = useState(false);

  const [bookings, setBookings] = useState<DashboardBooking[]>([]);
  const [handoffs, setHandoffs] = useState<DashboardHandoff[]>([]);
  const [serviceRequests, setServiceRequests] = useState<DashboardServiceRequest[]>([]);
  const [ratesPayload, setRatesPayload] = useState<DashboardRatesPayload | null>(null);
  const [faqsPayload, setFaqsPayload] = useState<DashboardFaqsPayload | null>(null);
  const [calls, setCalls] = useState<DashboardCallTranscript[]>([]);

  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadDashboardData = useCallback(
    async (rateStart?: string, rateDays?: number) => {
      setLoading(true);
      try {
        const [nextBookings, nextHandoffs, nextRequests, nextRates, nextFaqs, nextCalls] =
          await Promise.all([
            fetchBookings(),
            fetchHandoffs(),
            fetchServiceRequests(),
            fetchRates(rateStart ?? ratesPayload?.start_date, rateDays ?? ratesPayload?.days ?? 14),
            fetchFaqs(),
            fetchCalls(),
          ]);
        setBookings(nextBookings);
        setHandoffs(nextHandoffs);
        setServiceRequests(nextRequests);
        setRatesPayload(nextRates);
        setFaqsPayload(nextFaqs);
        setCalls(nextCalls);
        setNowMs(Date.now());
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setSession(null);
          return;
        }
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to load dashboard data',
        });
      } finally {
        setLoading(false);
      }
    },
    [ratesPayload?.start_date, ratesPayload?.days],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const current = await fetchCurrentSession(controller.signal);
        if (!controller.signal.aborted) {
          setSession(current);
        }
      } catch {
        if (!controller.signal.aborted) {
          setSession(null);
        }
      } finally {
        if (!controller.signal.aborted) {
          setAuthChecked(true);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    void loadDashboardData();
  }, [session, loadDashboardData]);

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [session]);

  async function handleConfirmBooking(id: string): Promise<void> {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await confirmBooking(id);
      setBanner({
        kind: 'success',
        text: `Booking ${res.booking_ref} confirmed.`,
      });
      await loadDashboardData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not confirm booking',
      });
      await loadDashboardData();
    } finally {
      setBusyId(null);
    }
  }

  async function handleResolveHandoff(id: string): Promise<void> {
    setBusyId(id);
    setBanner(null);
    try {
      await resolveHandoff(id);
      setBanner({ kind: 'success', text: 'Handoff marked resolved.' });
      await loadDashboardData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not resolve handoff',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleResolveServiceRequest(id: string): Promise<void> {
    setBusyId(id);
    setBanner(null);
    try {
      await resolveServiceRequest(id);
      setBanner({ kind: 'success', text: 'Service request marked resolved.' });
      await loadDashboardData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not resolve service request',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleChangeRatesWindow(startDate: string, days: number): Promise<void> {
    setBanner(null);
    try {
      const next = await fetchRates(startDate, days);
      setRatesPayload(next);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load rates window',
      });
    }
  }

  async function handleSaveRate(payload: UpdateRatesPayload): Promise<boolean> {
    setBusyId('rates-save');
    setBanner(null);
    try {
      await updateRates(payload);
      setBanner({ kind: 'success', text: 'Rates and availability updated.' });
      await loadDashboardData();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return false;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not save rate update',
      });
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateFaq(payload: UpsertFaqPayload): Promise<boolean> {
    setBusyId('faq-create');
    setBanner(null);
    try {
      await createFaq(payload);
      setBanner({ kind: 'success', text: 'FAQ saved.' });
      await loadDashboardData();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return false;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not save FAQ',
      });
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateFaq(id: string, payload: UpsertFaqPayload): Promise<boolean> {
    setBusyId(id);
    setBanner(null);
    try {
      await updateFaq(id, payload);
      setBanner({ kind: 'success', text: 'FAQ updated.' });
      await loadDashboardData();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return false;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not update FAQ',
      });
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteFaq(id: string): Promise<void> {
    setBusyId(id);
    setBanner(null);
    try {
      await deleteFaq(id);
      setBanner({ kind: 'success', text: 'FAQ deleted.' });
      await loadDashboardData();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        return;
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not delete FAQ',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleLogout(): Promise<void> {
    try {
      await logoutStaff();
    } finally {
      setSession(null);
      setBookings([]);
      setHandoffs([]);
      setServiceRequests([]);
      setRatesPayload(null);
      setFaqsPayload(null);
      setCalls([]);
      setBanner(null);
    }
  }

  if (!authChecked) {
    return (
      <div className="loading-screen">
        <p className="muted">Checking session...</p>
      </div>
    );
  }

  if (!session) {
    return <LoginForm onSuccess={setSession} />;
  }

  const visibleBookings = showOpenOnly
    ? bookings.filter((b) => b.status === 'REQUESTED' || b.status === 'STAFF_REVIEW')
    : bookings;
  const visibleHandoffs = showOpenOnly ? handoffs.filter((h) => h.status !== 'RESOLVED') : handoffs;
  const visibleRequests = showOpenOnly
    ? serviceRequests.filter((r) => r.status === 'OPEN' || r.status === 'IN_PROGRESS')
    : serviceRequests;

  const pendingBookingsCount = bookings.filter((b) => b.status === 'REQUESTED').length;
  const openHandoffsCount = handoffs.filter((h) => h.status !== 'RESOLVED').length;
  const openRequestsCount = serviceRequests.filter(
    (r) => r.status === 'OPEN' || r.status === 'IN_PROGRESS',
  ).length;
  const showActionableToggle =
    activeTab === 'bookings' || activeTab === 'handoffs' || activeTab === 'service_requests';

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <h1>{session.hotel.name}</h1>
          <p className="muted">
            {session.hotel.city} · Signed in as {session.user.name} ({session.user.email})
          </p>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn-secondary"
            disabled={loading}
            onClick={() => {
              void loadDashboardData();
            }}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              void handleLogout();
            }}
          >
            Logout
          </button>
        </div>
      </header>

      <div className="toolbar">
        <nav className="tabs" aria-label="Dashboard sections">
          <button
            type="button"
            className={activeTab === 'bookings' ? 'tab active' : 'tab'}
            onClick={() => {
              setActiveTab('bookings');
            }}
          >
            Bookings ({String(pendingBookingsCount)} pending)
          </button>
          <button
            type="button"
            className={activeTab === 'handoffs' ? 'tab active' : 'tab'}
            onClick={() => {
              setActiveTab('handoffs');
            }}
          >
            Handoffs ({String(openHandoffsCount)} open)
          </button>
          <button
            type="button"
            className={activeTab === 'service_requests' ? 'tab active' : 'tab'}
            onClick={() => {
              setActiveTab('service_requests');
            }}
          >
            Service Requests ({String(openRequestsCount)} open)
          </button>
          <button
            type="button"
            className={activeTab === 'rates' ? 'tab active' : 'tab'}
            onClick={() => {
              setActiveTab('rates');
            }}
          >
            Rates & Availability
          </button>
          <button
            type="button"
            className={activeTab === 'faqs' ? 'tab active' : 'tab'}
            onClick={() => {
              setActiveTab('faqs');
            }}
          >
            Hotel FAQs ({String(faqsPayload?.faqs.length ?? 0)})
          </button>
          <button
            type="button"
            className={activeTab === 'calls' ? 'tab active' : 'tab'}
            onClick={() => {
              setActiveTab('calls');
            }}
          >
            Call Transcripts ({String(calls.length)})
          </button>
        </nav>

        {showActionableToggle ? (
          <label className="filter-toggle">
            <input
              type="checkbox"
              checked={showOpenOnly}
              onChange={(e) => {
                setShowOpenOnly(e.target.checked);
              }}
            />
            <span>Show actionable only</span>
          </label>
        ) : null}
      </div>

      {banner ? (
        <div className={banner.kind === 'error' ? 'alert-error' : 'alert-success'} role="status">
          {banner.text}
        </div>
      ) : null}

      <main className="panel">
        {activeTab === 'bookings' ? (
          <BookingsTable
            bookings={visibleBookings}
            timeZone={session.hotel.timezone}
            nowMs={nowMs}
            busyId={busyId}
            onConfirm={(id) => {
              void handleConfirmBooking(id);
            }}
          />
        ) : activeTab === 'handoffs' ? (
          <HandoffsTable
            handoffs={visibleHandoffs}
            timeZone={session.hotel.timezone}
            busyId={busyId}
            onResolve={(id) => {
              void handleResolveHandoff(id);
            }}
          />
        ) : activeTab === 'service_requests' ? (
          <ServiceRequestsTable
            requests={visibleRequests}
            timeZone={session.hotel.timezone}
            busyId={busyId}
            onResolve={(id) => {
              void handleResolveServiceRequest(id);
            }}
          />
        ) : activeTab === 'rates' ? (
          <RatesPanel
            payload={ratesPayload}
            busy={busyId !== null}
            onChangeRange={handleChangeRatesWindow}
            onSaveRate={handleSaveRate}
          />
        ) : activeTab === 'faqs' ? (
          <FaqsPanel
            payload={faqsPayload}
            timeZone={session.hotel.timezone}
            busy={busyId !== null}
            onCreateFaq={handleCreateFaq}
            onUpdateFaq={handleUpdateFaq}
            onDeleteFaq={handleDeleteFaq}
          />
        ) : (
          <CallsPanel calls={calls} timeZone={session.hotel.timezone} />
        )}
      </main>
    </div>
  );
}
