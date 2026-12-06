import React, { useState, useEffect, useRef } from 'react';
import { ActiveTab, AuthUser, Flight, Airline, Agency, FlightTemplate, UserRole } from './types';
import {
  INITIAL_FLIGHTS,
  INITIAL_AIRLINES,
  INITIAL_AGENCIES,
  INITIAL_TEMPLATES,
} from './data/initialData';
import { calculateFlightStatus } from './utils/flightUtils';
import { Navbar } from './components/Navbar';
import { ManageFlightsView } from './components/FlightManagement/ManageFlightsView';
import { BulkFlightsView } from './components/BulkFlights/BulkFlightsView';
import { FlightStatisticsReportsView } from './components/Statistics/FlightStatisticsReportsView';
import { ManageAirlinesView } from './components/Airlines/ManageAirlinesView';
import { ManageAgenciesView } from './components/Agencies/ManageAgenciesView';
import { LoginPage } from './components/LoginPage';
import { ManageUsersView } from './components/Users/ManageUsersView';
import { AuditTrailView } from './components/Audit/AuditTrailView';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import {
  DatabaseSnapshot,
  loadDatabaseSnapshot,
  recordAuditEvent,
  saveDatabaseSnapshot,
  subscribeToDatabaseChanges,
  validateSession,
} from './lib/database';

const mergeFlightIntoSnapshot = (
  snapshot: DatabaseSnapshot | undefined,
  record: Flight,
  eventType: 'INSERT' | 'UPDATE' | 'DELETE'
): DatabaseSnapshot | undefined => {
  if (!snapshot) return snapshot;
  const flights = eventType === 'DELETE'
    ? snapshot.flights.filter((flight) => flight.flightId !== record.flightId)
    : snapshot.flights.some((flight) => flight.flightId === record.flightId)
      ? snapshot.flights.map((flight) => flight.flightId === record.flightId ? record : flight)
      : [...snapshot.flights, record];
  return { ...snapshot, flights };
};

const snapshotsEqual = (a: DatabaseSnapshot, b: DatabaseSnapshot): boolean =>
  a.flights === b.flights &&
  a.airlines === b.airlines &&
  a.agencies === b.agencies &&
  a.templates === b.templates;

// Idle session timeout. The signed-in session is dropped automatically once the
// user has been inactive for this long (no input, no interaction, tab hidden).
const IDLE_SESSION_TIMEOUT_MS = 15 * 60 * 1000;
const IDLE_ACTIVITY_WRITE_THROTTLE_MS = 5000;
// Written by a timer running in ANY tab of this origin, so activity performed in
// one tab keeps every other tab's session alive instead of letting a background
// tab sign itself out while the user is still working next to it.
const LAST_ACTIVITY_STORAGE_KEY = 'fms_last_activity';

const safeGetItem = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeSetItem = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode / storage disabled: fall back to the in-session state only.
  }
};

const safeRemoveItem = (key: string): void => {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
};

/**
 * Resolves the timestamp of the user's most recent activity, writing a fresh one
 * when nothing is stored yet (i.e. right after a login) or when the stored value
 * is corrupted. A stored timestamp from the future is clamped to `now` so a clock
 * change can never keep a session alive past its true idle deadline.
 */
const readLastActivity = (existing: string | null, now: number): number => {
  const parsed = existing ? Number(existing) : NaN;
  if (Number.isFinite(parsed) && parsed > 0 && parsed <= now) return parsed;
  safeSetItem(LAST_ACTIVITY_STORAGE_KEY, String(now));
  return now;
};

const roleTabs: Record<UserRole, ActiveTab[]> = {
  staff: ['manage-flights'],
  // Managers are read-only and only see statistics & reports. The audit trail is
  // restricted to administrators.
  manager: ['manage-flights', 'statistics'],
  'data-insert': ['manage-flights', 'bulk-flights', 'airlines', 'agencies'],
  admin: ['manage-flights', 'bulk-flights', 'statistics', 'airlines', 'agencies', 'users', 'audit'],
  'load-control': ['manage-flights'],
  ramp: ['manage-flights'],
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('manage-flights');
  // Restore the persisted session, but only while it is still within the idle
  // timeout. Without this check a reload/browser restart would resurrect a
  // session the timeout had already (or should have) expired.
  const [user, setUser] = useState<AuthUser | null>(() => {
    const saved = safeGetItem('fms_user');
    if (!saved) return null;

    const lastActivity = readLastActivity(safeGetItem(LAST_ACTIVITY_STORAGE_KEY), Date.now());
    if (Date.now() - lastActivity >= IDLE_SESSION_TIMEOUT_MS) {
      safeRemoveItem('fms_user');
      safeRemoveItem(LAST_ACTIVITY_STORAGE_KEY);
      return null;
    }

    try {
      const parsed = JSON.parse(saved) as AuthUser;
      if (!parsed?.username || !parsed?.role || !parsed?.sessionId) return null;
      return parsed;
    } catch {
      return null;
    }
  });
  const [sessionExpired, setSessionExpired] = useState(false);
  /** Last time the session was renewed (drives the idle countdown) + write throttle. */
  const lastActivityRef = useRef(readLastActivity(safeGetItem(LAST_ACTIVITY_STORAGE_KEY), Date.now()));
  const lastActivityWriteRef = useRef(0);
  const [databaseLoaded, setDatabaseLoaded] = useState(!isSupabaseConfigured);
  // Baseline of the last state we know is persisted in Supabase. The save effect
  // diffs the current state against this to compute changed rows, so it MUST stay
  // in sync with every state change that is (or is not) written to the database.
  const lastPersistedSnapshot = useRef<DatabaseSnapshot | undefined>(undefined);
  // Serialises saves so overlapping effects cannot compute deletions/upserts from
  // inconsistent states and cannot clobber each other with stale data.
  const saveQueue = useRef<Promise<void>>(Promise.resolve());

  const allowedTabs = user ? roleTabs[user.role] : [];

  // Idle sign-out. While a user is signed in, any real interaction (mouse, key,
  // touch, scroll, tab focus) renews the session; once 15 minutes pass with no
  // activity the session is cleared and the login screen is shown again.
  useEffect(() => {
    if (!user) return undefined;

    const now = Date.now();
    lastActivityRef.current = readLastActivity(safeGetItem(LAST_ACTIVITY_STORAGE_KEY), now);
    lastActivityWriteRef.current = now;

    const markActivity = () => {
      const current = Date.now();
      lastActivityRef.current = current;
      // Throttle the storage write: the in-memory ref already keeps this tab
      // accurate, so the cross-tab timestamp only needs rough granularity.
      if (current - lastActivityWriteRef.current >= IDLE_ACTIVITY_WRITE_THROTTLE_MS) {
        lastActivityWriteRef.current = current;
        safeSetItem(LAST_ACTIVITY_STORAGE_KEY, String(current));
      }
    };

    const expireSession = () => {
      safeRemoveItem('fms_user');
      safeRemoveItem(LAST_ACTIVITY_STORAGE_KEY);
      lastActivityRef.current = Date.now();
      setUser(null);
      setSessionExpired(true);
    };

    // Any of these signals proves the user is present and using the app.
    const activityEvents: (keyof WindowEventMap)[] = [
      'pointermove',
      'pointerdown',
      'keydown',
      'wheel',
      'touchstart',
      'scroll',
      'focus',
    ];
    const handleVisibilityChange = () => {
      // Returning to the tab is activity; the interval below still verifies that
      // the tab was not left hidden for longer than the whole timeout window.
      if (document.visibilityState === 'visible') markActivity();
    };

    activityEvents.forEach((eventName) =>
      window.addEventListener(eventName, markActivity, { capture: true, passive: true })
    );
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', markActivity);

    const intervalId = window.setInterval(() => {
      const now = Date.now();
      // A longer write from another tab (user is working there) also renews us.
      const stored = Number(safeGetItem(LAST_ACTIVITY_STORAGE_KEY));
      if (Number.isFinite(stored) && stored > lastActivityRef.current) {
        lastActivityRef.current = stored;
      }
      if (now - lastActivityRef.current >= IDLE_SESSION_TIMEOUT_MS) {
        expireSession();
      }
    }, 1000);

    return () => {
      activityEvents.forEach((eventName) =>
        window.removeEventListener(eventName, markActivity, { capture: true })
      );
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', markActivity);
      window.clearInterval(intervalId);
    };
  }, [user]);

  useEffect(() => {
    if (user) {
      safeSetItem('fms_user', JSON.stringify(user));
    }
  }, [user]);

  useEffect(() => {
    if (!user?.sessionId || !isSupabaseConfigured) return undefined;

    let isMounted = true;
    validateSession(user.sessionId)
      .then((valid) => {
        if (!isMounted) return;
        if (!valid) {
          safeRemoveItem('fms_user');
          safeRemoveItem(LAST_ACTIVITY_STORAGE_KEY);
          setUser(null);
          return;
        }
        if (valid.username !== user.username || valid.role !== user.role) {
          setUser(valid);
        }
      })
      .catch((error) => {
        console.error('Session validation failed:', error);
      });

    return () => {
      isMounted = false;
    };
  }, [user]);

  useEffect(() => {
    const handleSessionCleanup = () => {
      safeRemoveItem('fms_user');
      safeRemoveItem(LAST_ACTIVITY_STORAGE_KEY);
      setUser(null);
    };

    window.addEventListener('beforeunload', handleSessionCleanup);
    window.addEventListener('pagehide', handleSessionCleanup);

    return () => {
      window.removeEventListener('beforeunload', handleSessionCleanup);
      window.removeEventListener('pagehide', handleSessionCleanup);
    };
  }, []);

  useEffect(() => {
    let isMounted = true;

    if (!isSupabaseConfigured) return undefined;

    loadDatabaseSnapshot()
      .then((snapshot) => {
        if (!isMounted || !snapshot) return;
        setFlights(snapshot.flights);
        setAirlines(snapshot.airlines);
        setAgencies(snapshot.agencies);
        setTemplates(snapshot.templates);
        lastPersistedSnapshot.current = snapshot;
        setDatabaseLoaded(true);
      })
      .catch((error) => {
        console.error('Supabase load failed; using local data:', error);
      });

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;

    return subscribeToDatabaseChanges((change) => {
      if (change.table === 'flights') {
        setFlights((current) => change.eventType === 'DELETE'
          ? current.filter((flight) => flight.flightId !== change.id)
          : current.some((flight) => flight.flightId === change.id)
            ? current.map((flight) => flight.flightId === change.id ? change.record! : flight)
            : [change.record!, ...current]);
        // Keep the persistence baseline aligned with what the server actually holds
        // so realtime echoes of our own writes never desynchronise the diff baseline.
        const record = change.record;
        if (record) {
          lastPersistedSnapshot.current = mergeFlightIntoSnapshot(lastPersistedSnapshot.current, record, change.eventType);
        } else if (change.eventType === 'DELETE' && lastPersistedSnapshot.current) {
          lastPersistedSnapshot.current = {
            ...lastPersistedSnapshot.current,
            flights: lastPersistedSnapshot.current.flights.filter((flight) => flight.flightId !== change.id),
          };
        }
      } else if (change.table === 'airlines') {
        setAirlines((current) => change.eventType === 'DELETE'
          ? current.filter((airline) => airline.airlineId !== change.id)
          : current.some((airline) => airline.airlineId === change.id)
            ? current.map((airline) => airline.airlineId === change.id ? change.record! : airline)
            : [...current, change.record!]);
      } else if (change.table === 'agencies') {
        setAgencies((current) => change.eventType === 'DELETE'
          ? current.filter((agency) => agency.agencyId !== change.id)
          : current.some((agency) => agency.agencyId === change.id)
            ? current.map((agency) => agency.agencyId === change.id ? change.record! : agency)
            : [...current, change.record!]);
      } else if (change.table === 'flight_templates') {
        setTemplates((current) => change.eventType === 'DELETE'
          ? current.filter((template) => template.templateId !== change.id)
          : current.some((template) => template.templateId === change.id)
            ? current.map((template) => template.templateId === change.id
              ? { ...change.record!, schedule: template.schedule }
              : template)
            : [...current, change.record!]);
      } else {
        setTemplates((current) => current.map((template) => {
          if (template.templateId !== change.id) return template;
          return { ...template, schedule: change.eventType === 'DELETE' ? undefined : change.record! };
        }));
      }
    });
  }, []);

  useEffect(() => {
    if (user && !allowedTabs.includes(activeTab)) {
      setActiveTab(allowedTabs[0]);
    }
  }, [activeTab, allowedTabs, user]);

  const handleLogin = (nextUser: AuthUser) => {
    // Start the idle countdown from the moment of sign-in.
    const now = Date.now();
    lastActivityRef.current = now;
    lastActivityWriteRef.current = now;
    safeSetItem(LAST_ACTIVITY_STORAGE_KEY, String(now));
    setSessionExpired(false);
    setUser(nextUser);
    setActiveTab(roleTabs[nextUser.role][0]);
  };

  const handleLogout = () => {
    if (user?.sessionId) {
      void recordAuditEvent(user.sessionId, 'auth.logout', 'session', user.sessionId, 'Signed out');
    }
    safeRemoveItem('fms_user');
    safeRemoveItem(LAST_ACTIVITY_STORAGE_KEY);
    setSessionExpired(false);
    setUser(null);
  };

  // Ensure dark mode is permanently disabled
  useEffect(() => {
    try {
      localStorage.removeItem('fms_theme');
    } catch {
      // ignore
    }
    document.documentElement.classList.remove('dark');
  }, []);

  // Load persisted states or fall back to defaults
  const [flights, setFlights] = useState<Flight[]>(() => {
    if (isSupabaseConfigured) return [];

    try {
      const saved = localStorage.getItem('fms_flights');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length >= 25) {
          return parsed;
        }
      }
      return INITIAL_FLIGHTS;
    } catch {
      return INITIAL_FLIGHTS;
    }
  });

  const [airlines, setAirlines] = useState<Airline[]>(() => {
    if (isSupabaseConfigured) return [];

    try {
      const saved = localStorage.getItem('fms_airlines');
      return saved ? JSON.parse(saved) : INITIAL_AIRLINES;
    } catch {
      return INITIAL_AIRLINES;
    }
  });

  const [agencies, setAgencies] = useState<Agency[]>(() => {
    if (isSupabaseConfigured) return [];

    try {
      const saved = localStorage.getItem('fms_agencies');
      return saved ? JSON.parse(saved) : INITIAL_AGENCIES;
    } catch {
      return INITIAL_AGENCIES;
    }
  });

  const [templates, setTemplates] = useState<FlightTemplate[]>(() => {
    if (isSupabaseConfigured) return [];

    try {
      const saved = localStorage.getItem('fms_templates');
      return saved ? JSON.parse(saved) : INITIAL_TEMPLATES;
    } catch {
      return INITIAL_TEMPLATES;
    }
  });

  // Sync with LocalStorage
  useEffect(() => {
    try {
      localStorage.setItem('fms_flights', JSON.stringify(flights));
    } catch (e) {
      console.error('Failed to save flights to localStorage', e);
    }
  }, [flights]);

  useEffect(() => {
    try {
      localStorage.setItem('fms_airlines', JSON.stringify(airlines));
    } catch (e) {
      console.error('Failed to save airlines to localStorage', e);
    }
  }, [airlines]);

  useEffect(() => {
    try {
      localStorage.setItem('fms_agencies', JSON.stringify(agencies));
    } catch (e) {
      console.error('Failed to save agencies to localStorage', e);
    }
  }, [agencies]);

  useEffect(() => {
    try {
      localStorage.setItem('fms_templates', JSON.stringify(templates));
    } catch (e) {
      console.error('Failed to save templates to localStorage', e);
    }
  }, [templates]);

  useEffect(() => {
    if (!databaseLoaded) return;

    const snapshot = { flights, airlines, agencies, templates };
    // Chain every save onto the previous one so writes never overlap. Each task
    // recomputes the diff from the freshest baseline at the moment it runs.
    saveQueue.current = saveQueue.current
      .catch(() => undefined)
      .then(async () => {
        const baseline = lastPersistedSnapshot.current;
        const current = { ...snapshot };
        // Nothing actually changed relative to the last persisted state -> skip.
        if (baseline && snapshotsEqual(baseline, current)) return;
        await saveDatabaseSnapshot(current, baseline);
        // Advance the baseline to exactly what we just wrote. Only overwrite when the
        // queued task is still the latest one (guards against out-of-order updates).
        if (current.flights === snapshot.flights && current.airlines === snapshot.airlines
          && current.templates === snapshot.templates) {
          lastPersistedSnapshot.current = current;
        }
      })
      .catch((error) => console.error('Supabase sync failed:', error));
  }, [databaseLoaded, flights, airlines, agencies, templates]);

  if (!user) {
    return <LoginPage onLogin={handleLogin} autoSignOutNotice={sessionExpired} />;
  }

  const logAudit = (
    action: string,
    entityType: string,
    entityId: string | number | null,
    summary: string,
    details?: Record<string, unknown>
  ) => {
    void recordAuditEvent(user.sessionId, action, entityType, entityId, summary, details);
  };

  // Reset data handler
  const handleResetData = () => {
    setFlights(INITIAL_FLIGHTS);
    setAirlines(INITIAL_AIRLINES);
    setAgencies(INITIAL_AGENCIES);
    setTemplates(INITIAL_TEMPLATES);
    localStorage.removeItem('fms_flights');
    localStorage.removeItem('fms_airlines');
    localStorage.removeItem('fms_agencies');
    localStorage.removeItem('fms_templates');
  };

  // Add flight
  const handleAddFlight = (
    flightData: Omit<Flight, 'flightId' | 'flightStatus' | 'delayMinutesTotal'>
  ) => {
    const nextId = flights.length > 0 ? Math.max(...flights.map((f) => f.flightId)) + 1 : 101;
    const delayTotal = (flightData.delays || []).reduce((acc, d) => acc + (d.minutes || 0), 0);
    const status = calculateFlightStatus(
      flightData.staUtc,
      flightData.stdUtc,
      flightData.ataUtc,
      flightData.atdUtc,
      false
    );

    const newFlight: Flight = {
      ...flightData,
      flightId: nextId,
      flightStatus: status,
      delayMinutesTotal: delayTotal,
    };

    setFlights((prev) => [newFlight, ...prev]);
    logAudit('flight.create', 'flight', nextId, `Added flight ${newFlight.inboundFlightNumber}/${newFlight.outboundFlightNumber}`);
  };

  // Update schedule
  const handleUpdateSchedule = (flightId: number, scheduleData: Partial<Flight>) => {
    logAudit('flight.update_schedule', 'flight', flightId, `Updated schedule for flight ${flightId}`);
    setFlights((prev) =>
      prev.map((f) => {
        if (f.flightId !== flightId) return f;
        const updatedSta = scheduleData.staUtc || f.staUtc;
        const updatedStd = scheduleData.stdUtc || f.stdUtc;
        const status =
          f.flightStatus === 'Canceled'
            ? 'Canceled'
            : calculateFlightStatus(updatedSta, updatedStd, f.ataUtc, f.atdUtc, false);

        return {
          ...f,
          ...scheduleData,
          flightStatus: status,
        };
      })
    );
  };

  // Update actuals
  const handleUpdateActuals = (flightId: number, actualsData: Partial<Flight>) => {
    logAudit('flight.update_actuals', 'flight', flightId, `Updated actuals for flight ${flightId}`);
    setFlights((prev) =>
      prev.map((f) => {
        if (f.flightId !== flightId) return f;
        const newAta = actualsData.ataUtc !== undefined ? actualsData.ataUtc : f.ataUtc;
        const newAtd = actualsData.atdUtc !== undefined ? actualsData.atdUtc : f.atdUtc;
        const status =
          f.flightStatus === 'Canceled'
            ? 'Canceled'
            : calculateFlightStatus(f.staUtc, f.stdUtc, newAta, newAtd, false);

        return {
          ...f,
          ...actualsData,
          flightStatus: status,
        };
      })
    );
  };

  // Update delays
  const handleUpdateDelays = (flightId: number, newDelays: Flight['delays']) => {
    logAudit('flight.update_delays', 'flight', flightId, `Updated delays for flight ${flightId}`);
    const totalMinutes = newDelays.reduce((acc, d) => acc + (d.minutes || 0), 0);
    setFlights((prev) =>
      prev.map((f) => {
        if (f.flightId !== flightId) return f;
        return {
          ...f,
          delays: newDelays,
          delayMinutesTotal: totalMinutes,
        };
      })
    );
  };

  // Cancel flight
  const handleCancelFlight = (flightId: number, reason: string) => {
    logAudit('flight.cancel', 'flight', flightId, `Canceled flight ${flightId}`, { reason });
    setFlights((prev) =>
      prev.map((f) => {
        if (f.flightId !== flightId) return f;
        return {
          ...f,
          flightStatus: 'Canceled',
          cancellationReason: reason,
        };
      })
    );
  };

  // Delete flight
  const handleDeleteFlight = async (flightId: number) => {
    logAudit('flight.delete', 'flight', flightId, `Deleted flight ${flightId}`);
    setFlights((prev) => prev.filter((f) => f.flightId !== flightId));

    if (!isSupabaseConfigured || !supabase) return;

    try {
      const { error } = await supabase.from('flights').delete().eq('flight_id', flightId);
      if (error) throw new Error(error.message);
    } catch (error) {
      console.error('Supabase flight delete failed:', error);
    }
  };

  // Refresh operational status
  const handleRefresh = () => {
    setFlights((prev) =>
      prev.map((f) => {
        if (f.flightStatus === 'Canceled') return f;
        const recalculated = calculateFlightStatus(f.staUtc, f.stdUtc, f.ataUtc, f.atdUtc, false);
        return {
          ...f,
          flightStatus: recalculated,
        };
      })
    );
  };

  // Bulk Generator Handlers
  const handleCreateTemplate = (newTemplate: Omit<FlightTemplate, 'templateId'>) => {
    const nextId = templates.length > 0 ? Math.max(...templates.map((t) => t.templateId)) + 1 : 1;
    setTemplates((prev) => [...prev, { ...newTemplate, templateId: nextId }]);
    logAudit('template.create', 'template', nextId, `Created template ${newTemplate.templateName}`);
  };

  const handleAddSchedule = (
    templateId: number,
    schedule: { frequency: 'Daily' | 'Weekly'; daysOfWeek: string; startDate: string; endDate: string }
  ) => {
    setTemplates((prev) =>
      prev.map((t) => {
        if (t.templateId !== templateId) return t;
        return {
          ...t,
          schedule: {
            templateId,
            ...schedule,
          },
        };
      })
    );
    logAudit('template.schedule', 'template', templateId, `Updated schedule for template ${templateId}`);
  };

  const handleGenerateFlights = (templateId: number, startDateStr: string, endDateStr: string): number => {
    const template = templates.find((t) => t.templateId === templateId);
    if (!template) return 0;

    const airline = airlines.find((a) => a.airlineId === template.airlineId);
    const agency = agencies.find((a) => a.agencyId === template.agencyId);

    const freq = template.schedule?.frequency || 'Daily';
    const allowedDays = (template.schedule?.daysOfWeek || '1,2,3,4,5,6,7').split(',');

    const start = new Date(`${startDateStr}T00:00:00.000Z`);
    const end = new Date(`${endDateStr}T23:59:59.999Z`);
    let current = new Date(start);

    const generated: Flight[] = [];
    let curId = flights.length > 0 ? Math.max(...flights.map((f) => f.flightId)) + 1 : 200;

    while (current <= end) {
      // Check day of week: 1=Monday, 7=Sunday
      const jsDay = current.getDay();
      const dayCode = jsDay === 0 ? '7' : String(jsDay);

      if (freq === 'Daily' || allowedDays.includes(dayCode)) {
        const year = current.getUTCFullYear();
        const month = String(current.getUTCMonth() + 1).padStart(2, '0');
        const day = String(current.getUTCDate()).padStart(2, '0');
        const datePrefix = `${year}-${month}-${day}`;

        const staIso = `${datePrefix}T${template.staTimeOfDay}:00Z`;
        const stdIso = `${datePrefix}T${template.stdTimeOfDay}:00Z`;

        const newFlt: Flight = {
          flightId: curId++,
          inboundFlightNumber: template.inboundFlightNumber,
          outboundFlightNumber: template.outboundFlightNumber,
          staUtc: staIso,
          stdUtc: stdIso,
          ataUtc: null,
          atdUtc: null,
          origin: template.origin,
          destination: template.destination,
          via: template.via || undefined,
          finalDestination: template.finalDestination,
          airlineId: template.airlineId,
          airlineName: airline?.airlineName || 'Scheduled Airline',
          agencyId: template.agencyId,
          agencyName: agency?.agencyName || 'Scheduled Agency',
          aircraftType: template.aircraftType,
          registration: '',
          remarks: `Generated from template: ${template.templateName}`,
          numberOfBags: null,
          adultPax: null,
          childPax: null,
          infantPax: null,
          totalPax: null,
          delays: [],
          delayMinutesTotal: 0,
          flightStatus: 'Scheduled',
        };

        generated.push(newFlt);
      }

      // Next day
      current.setUTCDate(current.getUTCDate() + 1);
    }

    if (generated.length > 0) {
      setFlights((prev) => [...generated, ...prev]);
      logAudit(
        'flight.generate',
        'template',
        templateId,
        `Generated ${generated.length} flights from template ${template.templateName}`,
        { count: generated.length, startDateStr, endDateStr }
      );
    }

    return generated.length;
  };

  // Airline CRUD
  const handleAddAirline = (name: string, iataCode?: string, country?: string) => {
    const nextId = airlines.length > 0 ? Math.max(...airlines.map((a) => a.airlineId)) + 1 : 1;
    setAirlines((prev) => [...prev, { airlineId: nextId, airlineName: name, iataCode, country }]);
    logAudit('airline.create', 'airline', nextId, `Added airline ${name}`);
  };

  const handleUpdateAirline = (id: number, name: string, iataCode?: string, country?: string) => {
    setAirlines((prev) =>
      prev.map((a) => (a.airlineId === id ? { ...a, airlineName: name, iataCode, country } : a))
    );
    // Also update airline names on existing flights
    setFlights((prev) =>
      prev.map((f) => (f.airlineId === id ? { ...f, airlineName: name } : f))
    );
    logAudit('airline.update', 'airline', id, `Updated airline ${name}`);
  };

  const handleDeleteAirline = (id: number) => {
    const airline = airlines.find((a) => a.airlineId === id);
    setAirlines((prev) => prev.filter((a) => a.airlineId !== id));
    logAudit('airline.delete', 'airline', id, `Deleted airline ${airline?.airlineName || id}`);
  };

  // Agency CRUD
  const handleAddAgency = (name: string, contactEmail?: string, phone?: string) => {
    const nextId = agencies.length > 0 ? Math.max(...agencies.map((g) => g.agencyId)) + 1 : 1;
    setAgencies((prev) => [...prev, { agencyId: nextId, agencyName: name, contactEmail, phone }]);
    logAudit('agency.create', 'agency', nextId, `Added agency ${name}`);
  };

  const handleUpdateAgency = (id: number, name: string, contactEmail?: string, phone?: string) => {
    setAgencies((prev) =>
      prev.map((g) => (g.agencyId === id ? { ...g, agencyName: name, contactEmail, phone } : g))
    );
    setFlights((prev) =>
      prev.map((f) => (f.agencyId === id ? { ...f, agencyName: name } : f))
    );
    logAudit('agency.update', 'agency', id, `Updated agency ${name}`);
  };

  const handleDeleteAgency = (id: number) => {
    const agency = agencies.find((g) => g.agencyId === id);
    setAgencies((prev) => prev.filter((g) => g.agencyId !== id));
    logAudit('agency.delete', 'agency', id, `Deleted agency ${agency?.agencyName || id}`);
  };

  return (
    <div className="min-h-screen text-slate-900 bg-slate-50 flex flex-col font-sans relative selection:bg-sky-500/20 selection:text-sky-900">
      {/* Subtle ambient glow elements */}
      <div className="fixed top-0 left-1/4 w-96 h-96 bg-sky-500/5 rounded-full blur-3xl pointer-events-none -z-10" />
      <div className="fixed bottom-10 right-1/4 w-96 h-96 bg-indigo-500/5 rounded-full blur-3xl pointer-events-none -z-10" />

      {/* Top Navbar */}
      <Navbar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        flightCount={flights.length}
        user={user}
        allowedTabs={allowedTabs}
        onLogout={handleLogout}
      />

      {/* Main Content View - Full viewport width */}
      <main className="flex-1 w-full px-3 sm:px-5 lg:px-6 py-4">
        {activeTab === 'manage-flights' && (
          <ManageFlightsView
            flights={flights}
            airlines={airlines}
            agencies={agencies}
            user={user}
            canAddFlight={user.role === 'data-insert' || user.role === 'admin'}
            onAddFlight={handleAddFlight}
            onUpdateSchedule={handleUpdateSchedule}
            onUpdateActuals={handleUpdateActuals}
            onUpdateDelays={handleUpdateDelays}
            onCancelFlight={handleCancelFlight}
            onDeleteFlight={handleDeleteFlight}
            onRefresh={handleRefresh}
          />
        )}

        {activeTab === 'bulk-flights' && (
          <BulkFlightsView
            templates={templates}
            airlines={airlines}
            agencies={agencies}
            onCreateTemplate={handleCreateTemplate}
            onAddSchedule={handleAddSchedule}
            onGenerateFlights={handleGenerateFlights}
          />
        )}

        {activeTab === 'statistics' && <FlightStatisticsReportsView flights={flights} user={user} />}

        {activeTab === 'airlines' && (
          <ManageAirlinesView
            airlines={airlines}
            flights={flights}
            onAddAirline={handleAddAirline}
            onUpdateAirline={handleUpdateAirline}
            onDeleteAirline={handleDeleteAirline}
          />
        )}

        {activeTab === 'agencies' && (
          <ManageAgenciesView
            agencies={agencies}
            flights={flights}
            onAddAgency={handleAddAgency}
            onUpdateAgency={handleUpdateAgency}
            onDeleteAgency={handleDeleteAgency}
          />
        )}

        {activeTab === 'users' && <ManageUsersView sessionId={user.sessionId} />}

        {activeTab === 'audit' && user.role === 'admin' && <AuditTrailView sessionId={user.sessionId} />}
      </main>

      {/* Footer - Full viewport width */}
      <footer className="py-3 px-3 sm:px-5 lg:px-6 border-t border-slate-200 bg-white/90 backdrop-blur-xl text-center text-xs text-slate-500">
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-sky-500 shadow-xs"></span>
            Flight Management System (FMS) &bull; Ground Handling &amp; Operational Dispatch
          </span>
          <span className="font-mono text-[11px] text-slate-400">All times in UTC standard &bull; ISO 8601</span>
        </div>
      </footer>
    </div>
  );
}
