import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  confirmBooking,
  fetchBookings,
  fetchCurrentSession,
  fetchHandoffs,
  fetchServiceRequests,
  logoutStaff,
  resolveHandoff,
  resolveServiceRequest,
} from './api';
import { BookingsTable } from './components/BookingsTable';
import { HandoffsTable } from './components/HandoffsTable';
import { LoginForm } from './components/LoginForm';
import { ServiceRequestsTable } from './components/ServiceRequestsTable';
import type {
  DashboardBooking,
  DashboardHandoff,
  DashboardServiceRequest,
  SessionState,
} from './types';

type DashboardTab = 'bookings' | 'handoffs' | 'service_requests';

export function App() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<DashboardTab>('bookings');
  const [showOpenOnly, setShowOpenOnly] = useState(false);

  const [bookings, setBookings] = useState<DashboardBooking[]>([]);
  const [handoffs, setHandoffs] = useState<DashboardHandoff[]>([]);
  const [serviceRequests, setServiceRequests] = useState<DashboardServiceRequest[]>([]);

  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    try {
      const [nextBookings, nextHandoffs, nextRequests] = await Promise.all([
        fetchBookings(),
        fetchHandoffs(),
        fetchServiceRequests(),
      ]);
      setBookings(nextBookings);
      setHandoffs(nextHandoffs);
      setServiceRequests(nextRequests);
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
  }, []);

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

  async function handleLogout(): Promise<void> {
    try {
      await logoutStaff();
    } finally {
      setSession(null);
      setBookings([]);
      setHandoffs([]);
      setServiceRequests([]);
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
        </nav>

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
        ) : (
          <ServiceRequestsTable
            requests={visibleRequests}
            timeZone={session.hotel.timezone}
            busyId={busyId}
            onResolve={(id) => {
              void handleResolveServiceRequest(id);
            }}
          />
        )}
      </main>
    </div>
  );
}
