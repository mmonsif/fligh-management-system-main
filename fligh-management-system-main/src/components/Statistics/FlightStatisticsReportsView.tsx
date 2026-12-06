import React, { useState } from 'react';
import { BarChart3, Plane } from 'lucide-react';
import { AuthUser, Flight } from '../../types';
import { FlightStatisticsView } from './FlightStatisticsView';
import { HistoricalForecastDashboard } from './HistoricalForecastDashboard';

interface FlightStatisticsReportsViewProps {
  flights: Flight[];
  user: AuthUser;
}

/** Keeps the existing operational reports intact and adds a separate history view. */
export const FlightStatisticsReportsView: React.FC<FlightStatisticsReportsViewProps> = ({ flights, user }) => {
  const [view, setView] = useState<'operations' | 'historical'>('operations');

  const tabClass = (selected: boolean) =>
    `inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
      selected
        ? 'bg-sky-600 text-white shadow-sm'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <div className="space-y-3">
      <div className="glass-card rounded-xl p-2 flex flex-wrap items-center gap-2">
        <button type="button" className={tabClass(view === 'operations')} onClick={() => setView('operations')}>
          <Plane className="w-3.5 h-3.5" /> Operational Statistics
        </button>
        <button type="button" className={tabClass(view === 'historical')} onClick={() => setView('historical')}>
          <BarChart3 className="w-3.5 h-3.5" /> Historical &amp; Forecast
        </button>
      </div>

      {view === 'operations'
        ? <FlightStatisticsView flights={flights} />
        : <HistoricalForecastDashboard flights={flights} user={user} />}
    </div>
  );
};
