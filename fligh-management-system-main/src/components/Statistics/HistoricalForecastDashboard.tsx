import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, ArrowDownRight, ArrowUpRight, BarChart3, Calculator, Save, TrendingUp } from 'lucide-react';
import { AuthUser, Flight } from '../../types';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  ACTUAL_FLIGHTS_2026_JAN_AUG,
  FORECAST_FLIGHTS_2026,
  HISTORICAL_FLIGHTS_BY_YEAR,
  MONTH_LABELS,
} from '../../data/historicalFlightFigures';
import { loadFlightForecasts, saveFlightForecast, SavedFlightForecast } from '../../lib/flightForecasts';

interface HistoricalForecastDashboardProps {
  flights: Flight[];
  user: AuthUser;
}

interface MonthlyActual {
  flights: number | null;
  source: 'Historical workbook' | 'Application records' | 'Not available';
  recordedRows: number;
}

const formatter = new Intl.NumberFormat('en-US');
const dateFormatter = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const sourceHistoricalYears = Object.keys(HISTORICAL_FLIGHTS_BY_YEAR).map(Number).sort((a, b) => a - b);
const LOCAL_FORECAST_NOTE = 'Forecasts are saved in this browser. Configure Supabase and run supabase/flight_forecasts.sql to share them across users.';

const panelClass = 'glass-card rounded-2xl border border-slate-200 p-4 sm:p-5';
const inputClass = 'glass-input w-full rounded-lg px-3 py-2 text-sm';
const primaryButtonClass = 'inline-flex items-center justify-center gap-2 rounded-lg bg-sky-600 px-3 py-2 text-xs font-bold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50';

const annualTotal = (months: number[]) => months.reduce((total, count) => total + count, 0);

const compactTick = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);

const getAppMonthlyActuals = (flights: Flight[], dashboardAsOf: Date) => {
  const counts = new Map<string, { completed: number; records: number }>();
  const asOfEnd = Date.UTC(dashboardAsOf.getUTCFullYear(), dashboardAsOf.getUTCMonth(), dashboardAsOf.getUTCDate(), 23, 59, 59, 999);
  flights.forEach((flight) => {
    const date = new Date(flight.staUtc);
    if (Number.isNaN(date.getTime()) || date.getTime() > asOfEnd) return;
    const key = `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}`;
    const item = counts.get(key) ?? { completed: 0, records: 0 };
    item.records += 1;
    if (flight.flightStatus === 'Completed') item.completed += 1;
    counts.set(key, item);
  });
  return counts;
};

export const HistoricalForecastDashboard: React.FC<HistoricalForecastDashboardProps> = ({ flights, user }) => {
  const [dashboardAsOf, setDashboardAsOf] = useState(() => new Date());
  const [savedForecasts, setSavedForecasts] = useState<SavedFlightForecast[]>([]);
  const [isLoadingForecasts, setIsLoadingForecasts] = useState(true);
  const [isSavingForecast, setIsSavingForecast] = useState(false);
  const [forecastError, setForecastError] = useState('');
  const currentUtcYear = dashboardAsOf.getUTCFullYear();
  const dashboardAsOfLabel = dateFormatter.format(dashboardAsOf);
  const dashboardYtdMonth = dashboardAsOf.getUTCMonth();
  const dashboardYtdDayFraction = dashboardAsOf.getUTCDate() / new Date(Date.UTC(currentUtcYear, dashboardYtdMonth + 1, 0)).getUTCDate();
  const [selectedYear, setSelectedYear] = useState(currentUtcYear);
  const [profileYear, setProfileYear] = useState(currentUtcYear - 1);
  const [forecastTargetYear, setForecastTargetYear] = useState(currentUtcYear + 1);
  const [forecastBaseYear, setForecastBaseYear] = useState(currentUtcYear - 1);
  const [growthStartYear, setGrowthStartYear] = useState(2019);
  const [draftMonthlyForecast, setDraftMonthlyForecast] = useState<number[]>([]);
  const [draftGrowthRate, setDraftGrowthRate] = useState<number | null>(null);
  const [saveMessage, setSaveMessage] = useState('');

  const canSaveForecast = user.role === 'admin';
  const appMonthlyActuals = useMemo(() => getAppMonthlyActuals(flights, dashboardAsOf), [flights, dashboardAsOf]);
  useEffect(() => {
    const timer = window.setInterval(() => setDashboardAsOf(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const getActualForMonth = (year: number, monthIndex: number): MonthlyActual => {
    const historicalMonths = HISTORICAL_FLIGHTS_BY_YEAR[year];
    if (historicalMonths) return { flights: historicalMonths[monthIndex], source: 'Historical workbook', recordedRows: 0 };
    if (year === 2026 && monthIndex < ACTUAL_FLIGHTS_2026_JAN_AUG.length) {
      return { flights: ACTUAL_FLIGHTS_2026_JAN_AUG[monthIndex], source: 'Historical workbook', recordedRows: 0 };
    }
    const data = appMonthlyActuals.get(`${year}-${monthIndex + 1}`);
    return data ? { flights: data.completed, source: 'Application records', recordedRows: data.records } : { flights: null, source: 'Not available', recordedRows: 0 };
  };

  const monthlyHistory = useMemo(() => {
    const years = [...sourceHistoricalYears, ...(currentUtcYear >= 2026 ? [2026] : [])];
    return Object.fromEntries(years.map((year) => [year, MONTH_LABELS.map((_, month) => getActualForMonth(year, month).flights)])) as Record<number, (number | null)[]>;
  }, [currentUtcYear, appMonthlyActuals]);
  const completeHistoryYears = Object.keys(monthlyHistory).map(Number).filter((year) => monthlyHistory[year].every((value) => value !== null));
  const latestFullYear = Math.max(...completeHistoryYears.filter((year) => year < currentUtcYear));
  const annualHistory = completeHistoryYears.map((year) => ({ year, total: annualTotal(monthlyHistory[year] as number[]) }));
  const lastTenYearRows = completeHistoryYears.filter((year) => year <= latestFullYear).slice(-10).map((year) => {
    const months = monthlyHistory[year] as number[];
    const previous = monthlyHistory[year - 1];
    const previousTotal = previous?.every((value) => value !== null) ? annualTotal(previous as number[]) : 0;
    const total = annualTotal(months);
    return { year, months, total, change: total - previousTotal, growth: previousTotal > 0 ? (total - previousTotal) / previousTotal : null };
  });

  useEffect(() => {
    setSelectedYear(currentUtcYear);
    setProfileYear(latestFullYear);
    setForecastTargetYear(currentUtcYear + 1);
    setForecastBaseYear(latestFullYear);
  }, [currentUtcYear, latestFullYear]);

  useEffect(() => {
    let isMounted = true;
    setIsLoadingForecasts(true);
    loadFlightForecasts(user.sessionId)
      .then((forecasts) => {
        if (isMounted) {
          setSavedForecasts(forecasts);
          setForecastError('');
        }
      })
      .catch((error: unknown) => {
        if (isMounted) setForecastError(error instanceof Error ? error.message : 'Could not load saved forecasts.');
      })
      .finally(() => {
        if (isMounted) setIsLoadingForecasts(false);
      });
    return () => { isMounted = false; };
  }, [user.sessionId]);

  const forecastYears = [...new Set([currentUtcYear, ...(currentUtcYear === 2026 ? [2026] : []), ...savedForecasts.map((forecast) => forecast.forecastYear)])].sort((a, b) => a - b);

  const generatedCurrentForecast = useMemo(() => {
    const baseMonths = monthlyHistory[latestFullYear];
    const priorCandidates = completeHistoryYears.filter((year) => year < latestFullYear);
    const startYear = priorCandidates[Math.max(0, priorCandidates.length - 7)];
    const startMonths = monthlyHistory[startYear];
    if (!baseMonths?.every((value) => value !== null) || !startMonths?.every((value) => value !== null) || latestFullYear <= startYear) return null;
    const growth = Math.pow(annualTotal(baseMonths as number[]) / annualTotal(startMonths as number[]), 1 / (latestFullYear - startYear)) - 1;
    if (!Number.isFinite(growth) || growth <= -1) return null;
    const scale = Math.pow(1 + growth, currentUtcYear - latestFullYear);
    return (baseMonths as number[]).map((value) => Math.max(0, Math.round(value * scale)));
  }, [monthlyHistory, completeHistoryYears, latestFullYear, currentUtcYear]);

  const forecastForSelectedYear = useMemo(() => {
    if (selectedYear === 2026) return FORECAST_FLIGHTS_2026;
    if (selectedYear === currentUtcYear) return savedForecasts.find((forecast) => forecast.forecastYear === selectedYear)?.monthlyFlights ?? generatedCurrentForecast;
    return savedForecasts.find((forecast) => forecast.forecastYear === selectedYear)?.monthlyFlights ?? null;
  }, [savedForecasts, selectedYear, currentUtcYear, generatedCurrentForecast]);

  const selectedYearMonthlyData = useMemo(() => MONTH_LABELS.map((month, index) => {
    const actual = getActualForMonth(selectedYear, index);
    return {
      month,
      monthIndex: index,
      actual: actual.flights,
      forecast: forecastForSelectedYear?.[index] ?? null,
      actualSource: actual.source,
      recordedRows: actual.recordedRows,
    };
  }), [selectedYear, forecastForSelectedYear, appMonthlyActuals]);

  const selectedYearCumulativeData = useMemo(() => {
    let actualTotal = 0;
    let forecastTotal = 0;
    let actualIsContinuous = true;
    return selectedYearMonthlyData.map((month) => {
      if (month.actual === null) actualIsContinuous = false;
      else if (actualIsContinuous) actualTotal += month.actual;
      if (month.forecast !== null) forecastTotal += month.forecast;
      return {
        month: month.month,
        actual: actualIsContinuous ? actualTotal : null,
        forecast: month.forecast === null ? null : forecastTotal,
      };
    });
  }, [selectedYearMonthlyData]);

  const ytdActualMonths = Array.from({ length: dashboardYtdMonth + 1 }, (_, index) => getActualForMonth(currentUtcYear, index));
  const ytdKnownActualMonths = ytdActualMonths.filter((month) => month.flights !== null);
  const ytdActualTotal = ytdKnownActualMonths.reduce((total, month) => total + (month.flights ?? 0), 0);
  const activeYearForecast = savedForecasts.find((forecast) => forecast.forecastYear === currentUtcYear)?.monthlyFlights
    ?? (currentUtcYear === 2026 ? FORECAST_FLIGHTS_2026 : generatedCurrentForecast);
  const ytdForecastTotal = (activeYearForecast ?? [])
    .slice(0, dashboardYtdMonth + 1).reduce((total, monthForecast, index) => {
    const partialCurrentMonth = index === dashboardYtdMonth;
    return total + monthForecast * (partialCurrentMonth ? dashboardYtdDayFraction : 1);
  }, 0);
  const varianceThroughDate = ytdActualTotal - ytdForecastTotal;
  const varianceRate = ytdForecastTotal > 0 ? varianceThroughDate / ytdForecastTotal : 0;
  const contiguousActualMonths = selectedYearMonthlyData.slice(0, selectedYearMonthlyData.findIndex((month) => month.actual === null) < 0
    ? selectedYearMonthlyData.length
    : selectedYearMonthlyData.findIndex((month) => month.actual === null));
  const actualThroughCurrentData = contiguousActualMonths.length > 0 ? contiguousActualMonths : [];
  const actualToDateTotal = actualThroughCurrentData.reduce((total, month) => total + (month.actual ?? 0), 0);
  const forecastToDateTotal = actualThroughCurrentData.reduce((total, month) => total + (month.forecast ?? 0), 0);
  const actualVariance = actualToDateTotal - forecastToDateTotal;
  const selectedVarianceRate = forecastToDateTotal > 0 ? actualVariance / forecastToDateTotal : 0;
  const selectedActualThroughMonth = actualThroughCurrentData.at(-1)?.month;

  const historicalProfile = monthlyHistory[profileYear] ?? [];
  const profileData = MONTH_LABELS.map((month, index) => ({ month, flights: historicalProfile[index] }));

  const changeDraftMonth = (index: number, rawValue: string) => {
    const parsed = rawValue === '' ? 0 : Number.parseInt(rawValue, 10);
    setDraftMonthlyForecast((current) => current.map((value, monthIndex) => monthIndex === index
      ? (Number.isFinite(parsed) && parsed >= 0 ? parsed : 0)
      : value));
    setSaveMessage('');
  };

  const generateForecast = () => {
    const startMonths = monthlyHistory[growthStartYear];
    const baseMonths = monthlyHistory[forecastBaseYear];
    if (!startMonths?.every((value) => value !== null) || !baseMonths?.every((value) => value !== null) || growthStartYear >= forecastBaseYear) {
      setForecastError('Choose a trend start year earlier than the base year.');
      return;
    }
    if (forecastTargetYear <= forecastBaseYear) {
      setForecastError('The forecast year must be later than the base year.');
      return;
    }
    const startTotal = annualTotal(startMonths);
    const baseTotal = annualTotal(baseMonths);
    if (startTotal <= 0 || baseTotal <= 0) {
      setForecastError('The selected historical years do not contain valid annual totals.');
      return;
    }

    const historicalCagr = Math.pow(baseTotal / startTotal, 1 / (forecastBaseYear - growthStartYear)) - 1;
    const targetFactor = Math.pow(1 + historicalCagr, forecastTargetYear - forecastBaseYear);
    setDraftMonthlyForecast(baseMonths.map((monthCount) => Math.max(0, Math.round(monthCount * targetFactor))));
    setDraftGrowthRate(historicalCagr);
    setForecastError('');
    setSaveMessage('Forecast generated. Review or adjust the monthly values before saving.');
  };

  const handleSaveForecast = async () => {
    if (!canSaveForecast) return;
    if (forecastTargetYear <= forecastBaseYear || draftMonthlyForecast.length !== 12) {
      setForecastError('Generate a forecast for a year later than its base year before saving.');
      return;
    }
    setIsSavingForecast(true);
    setForecastError('');
    setSaveMessage('');
    try {
      const forecast: SavedFlightForecast = {
        forecastYear: forecastTargetYear,
        baseYear: forecastBaseYear,
        growthRate: draftGrowthRate ?? 0,
        method: 'Historical CAGR with base-year monthly seasonality; monthly values may be edited before saving',
        updatedBy: user.username,
        updatedAt: new Date().toISOString(),
        monthlyFlights: draftMonthlyForecast,
      };
      await saveFlightForecast(user.sessionId, forecast);
      const refreshed = await loadFlightForecasts(user.sessionId);
      setSavedForecasts(refreshed);
      setSelectedYear(forecastTargetYear);
      setSaveMessage(`Forecast for ${forecastTargetYear} saved.`);
    } catch (error) {
      setForecastError(error instanceof Error ? error.message : 'Could not save the forecast.');
    } finally {
      setIsSavingForecast(false);
    }
  };

  const selectedForecastMeta = savedForecasts.find((forecast) => forecast.forecastYear === selectedYear);
  const defaultForecastValue = forecastForSelectedYear ? annualTotal(forecastForSelectedYear) : 0;
  const latestFullTotal = annualTotal(monthlyHistory[latestFullYear] as number[]);
  const actualIndicator = varianceThroughDate >= 0
    ? <ArrowUpRight className="h-4 w-4 text-emerald-600" />
    : <ArrowDownRight className="h-4 w-4 text-rose-600" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-black tracking-tight text-slate-900">Historical Flight Trends &amp; Forecasts</h2>
          <p className="mt-1 text-xs text-slate-500">Historical monthly totals, {currentUtcYear} plan tracking, and editable forecasts for future years.</p>
        </div>
        <span className="rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-[11px] font-bold text-sky-800">
          Historical source: 2005–{latestFullYear} • Current-year tracking through {dashboardAsOfLabel} UTC
        </span>
      </div>

      {forecastError && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
          {forecastError}
          {isSupabaseConfigured && forecastError.toLowerCase().includes('function') && (
            <span className="mt-1 block font-normal">Apply <code>supabase/flight_forecasts.sql</code> in the Supabase SQL Editor, then reload this page.</span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className={panelClass}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Latest full historical year</div>
          <div className="mt-2 flex items-end justify-between"><span className="font-mono text-2xl font-black">{formatter.format(latestFullTotal)}</span><span className="text-xs text-slate-500">{latestFullYear} actual</span></div>
        </div>
        <div className={panelClass}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{currentUtcYear} actual year to date</div>
          <div className="mt-2 flex items-end justify-between"><span className="font-mono text-2xl font-black">{formatter.format(ytdActualTotal)}</span><span className="text-right text-[10px] text-slate-500">{ytdKnownActualMonths.length}/{dashboardYtdMonth + 1} months<br />through {dashboardAsOfLabel}</span></div>
        </div>
        <div className={panelClass}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{currentUtcYear} forecast year to date</div>
          <div className="mt-2 flex items-end justify-between"><span className="font-mono text-2xl font-black">{formatter.format(Math.round(ytdForecastTotal))}</span><span className="text-xs text-slate-500">Through {dashboardAsOfLabel}</span></div>
        </div>
        <div className={panelClass}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{currentUtcYear} YTD variance</div>
          <div className="mt-2 flex items-end justify-between"><span className={`font-mono text-2xl font-black ${varianceThroughDate < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{varianceThroughDate > 0 ? '+' : ''}{formatter.format(Math.round(varianceThroughDate))}</span><span className="flex items-center gap-1 text-xs text-slate-500">{actualIndicator}{(varianceRate * 100).toFixed(1)}%</span></div>
        </div>
      </div>
      <p className="-mt-2 text-[10px] text-slate-500">Actuals include recorded completed flights through the date shown. Months without application records are excluded; the current month’s forecast is prorated by calendar days elapsed.</p>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className={panelClass}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><h3 className="flex items-center gap-2 text-sm font-black"><TrendingUp className="h-4 w-4 text-sky-600" /> Annual flight history</h3><p className="mt-1 text-[11px] text-slate-500">Full-year actuals from the selected monthly series.</p></div>
            <span className="text-[10px] text-slate-400">2005–{latestFullYear}</span>
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={annualHistory} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="year" tick={{ fontSize: 10 }} interval={2} />
                <YAxis tickFormatter={compactTick} tick={{ fontSize: 10 }} width={44} />
                <Tooltip formatter={(value) => formatter.format(Number(value))} labelFormatter={(label) => `Year ${label}`} />
                <Bar dataKey="total" name="Actual flights" fill="#0284c7" radius={[3, 3, 0, 0]} />
                <Line dataKey="total" name="Trend" stroke="#f59e0b" strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className={panelClass}>
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div><h3 className="flex items-center gap-2 text-sm font-black"><BarChart3 className="h-4 w-4 text-indigo-600" /> Monthly seasonality</h3><p className="mt-1 text-[11px] text-slate-500">Compare the distribution of movements across the year.</p></div>
            <select className={`${inputClass} w-28`} value={profileYear} onChange={(event) => setProfileYear(Number(event.target.value))} aria-label="Historical seasonality year">
              {completeHistoryYears.map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={profileData} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                <YAxis tickFormatter={compactTick} tick={{ fontSize: 10 }} width={44} />
                <Tooltip formatter={(value) => formatter.format(Number(value))} />
                <Line dataKey="flights" name={`${profileYear} actual`} stroke="#4f46e5" strokeWidth={3} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      <section className={panelClass}>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div><h3 className="text-sm font-black">Last 10 full years: monthly comparison</h3><p className="mt-1 text-[11px] text-slate-500">Monthly flights, annual totals, and year-over-year change for {lastTenYearRows[0]?.year}–{lastTenYearRows.at(-1)?.year}.</p></div>
          <span className="text-[10px] text-slate-400">Source: approved historical monthly series</span>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-[1120px] w-full border-collapse text-right text-[11px]">
            <thead className="bg-slate-100 text-slate-600">
              <tr>
                <th scope="col" className="sticky left-0 bg-slate-100 px-2 py-2 text-left font-bold">Year</th>
                {MONTH_LABELS.map((month) => <th key={month} scope="col" className="px-2 py-2 font-bold">{month}</th>)}
                <th scope="col" className="bg-sky-50 px-2 py-2 font-black text-sky-800">Total</th>
                <th scope="col" className="px-2 py-2 font-bold">YoY</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono text-slate-700">
              {lastTenYearRows.map((row) => (
                <tr key={row.year} className="hover:bg-sky-50/60">
                  <th scope="row" className="sticky left-0 bg-white px-2 py-2 text-left font-black text-slate-900">{row.year}</th>
                  {row.months.map((count, index) => <td key={`${row.year}-${index}`} className="px-2 py-2">{formatter.format(count)}</td>)}
                  <td className="bg-sky-50/60 px-2 py-2 font-black text-sky-900">{formatter.format(row.total)}</td>
                  <td className={`px-2 py-2 font-bold ${row.growth !== null && row.growth < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{row.growth === null ? '—' : `${row.growth > 0 ? '+' : ''}${(row.growth * 100).toFixed(1)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={panelClass}>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div><h3 className="flex items-center gap-2 text-sm font-black"><Activity className="h-4 w-4 text-emerald-600" /> Forecast versus actual</h3><p className="mt-1 text-[11px] text-slate-500">Actual values use historical figures where loaded and completed application flight records through the current date.</p></div>
          <select className={`${inputClass} w-32`} value={selectedYear} onChange={(event) => setSelectedYear(Number(event.target.value))} aria-label="Forecast comparison year">
            {forecastYears.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </div>
        {forecastForSelectedYear ? (
          <>
            <div className="mb-4 flex flex-wrap gap-4 text-[11px] text-slate-600">
            <span>Annual forecast: <strong className="font-mono text-slate-900">{formatter.format(defaultForecastValue)}</strong>{selectedYear === currentUtcYear && !selectedForecastMeta ? <span className="ml-1 text-slate-500">(historical trend estimate)</span> : null}</span>
              {selectedActualThroughMonth && <span>Actual through {selectedActualThroughMonth}: <strong className="font-mono text-slate-900">{formatter.format(actualToDateTotal)}</strong> ({actualVariance > 0 ? '+' : ''}{formatter.format(actualVariance)} / {(selectedVarianceRate * 100).toFixed(1)}% versus forecast)</span>}
              {selectedForecastMeta && <span>Method: {selectedForecastMeta.method}</span>}
              {selectedForecastMeta && <span>Updated by {selectedForecastMeta.updatedBy}</span>}
            </div>
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <div><h4 className="mb-2 text-xs font-bold text-slate-700">Monthly flight movements</h4><div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={selectedYearMonthlyData} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                    <YAxis tickFormatter={compactTick} tick={{ fontSize: 10 }} width={44} />
                    <Tooltip formatter={(value, name) => [value === null ? 'No app actual recorded' : formatter.format(Number(value)), name]} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="forecast" name="Forecast" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                    <Line dataKey="actual" name="Actual" stroke="#0284c7" strokeWidth={3} connectNulls={false} dot={{ r: 3 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div></div>
              <div><h4 className="mb-2 text-xs font-bold text-slate-700">Cumulative actual versus forecast</h4><div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={selectedYearCumulativeData} margin={{ top: 8, right: 8, bottom: 4, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                    <YAxis tickFormatter={compactTick} tick={{ fontSize: 10 }} width={44} />
                    <Tooltip formatter={(value, name) => [value === null ? 'Actual data not available' : formatter.format(Number(value)), name]} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Line dataKey="forecast" name="Cumulative forecast" stroke="#94a3b8" strokeWidth={2} dot={false} />
                    <Line dataKey="actual" name="Cumulative actual" stroke="#0284c7" strokeWidth={3} connectNulls={false} dot={{ r: 3 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div></div>
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-500">No forecast is saved for {selectedYear} yet. Use the historical forecast tool below to create one.</div>
        )}
      </section>

      <section className={panelClass}>
        <div className="mb-4">
          <h3 className="flex items-center gap-2 text-sm font-black"><Calculator className="h-4 w-4 text-sky-600" /> Create a forecast from historical performance</h3>
          <p className="mt-1 text-[11px] text-slate-500">The tool calculates CAGR across the selected complete years, applies it to the base year total, and preserves the base year’s monthly pattern. Review and edit the generated values before saving.</p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="space-y-1 text-[11px] font-semibold text-slate-600">Forecast year
            <input type="number" min={Math.max(2027, currentUtcYear + 1)} max="2200" className={inputClass} value={forecastTargetYear} onChange={(event) => setForecastTargetYear(Number(event.target.value))} />
          </label>
          <label className="space-y-1 text-[11px] font-semibold text-slate-600">Base year monthly pattern
            <select className={inputClass} value={forecastBaseYear} onChange={(event) => { const year = Number(event.target.value); setForecastBaseYear(year); if (growthStartYear >= year) setGrowthStartYear(year - 1); }}>
              {completeHistoryYears.filter((year) => year > 2005).map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-[11px] font-semibold text-slate-600">Growth trend starts in
            <select className={inputClass} value={growthStartYear} onChange={(event) => setGrowthStartYear(Number(event.target.value))}>
              {completeHistoryYears.filter((year) => year < forecastBaseYear).map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
          <div className="flex flex-col justify-end gap-2">
            <button type="button" className={primaryButtonClass} onClick={generateForecast}><Calculator className="h-3.5 w-3.5" /> Generate from history</button>
            {draftGrowthRate !== null && <span className="text-center text-[11px] text-slate-500">Historical CAGR: <strong className="text-slate-800">{(draftGrowthRate * 100).toFixed(2)}%</strong> per year</span>}
          </div>
        </div>

        {draftMonthlyForecast.length === 12 && (
          <div className="mt-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-bold text-slate-700">Editable monthly forecast for {forecastTargetYear}</span><span className="text-[11px] text-slate-500">Total: {formatter.format(annualTotal(draftMonthlyForecast))}</span></div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {MONTH_LABELS.map((month, index) => (
                <label key={month} className="space-y-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{month}
                  <input type="number" min="0" step="1" className={inputClass} value={draftMonthlyForecast[index]} onChange={(event) => changeDraftMonth(index, event.target.value)} />
                </label>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[11px] text-slate-500">
                {saveMessage && <span className="text-emerald-700">{saveMessage}</span>}
                {!canSaveForecast && <span>Forecast preview is available; only an administrator can save shared forecasts.</span>}
                {canSaveForecast && !isSupabaseConfigured && <span>{LOCAL_FORECAST_NOTE}</span>}
              </div>
              {canSaveForecast && <button type="button" className={primaryButtonClass} onClick={handleSaveForecast} disabled={isSavingForecast || isLoadingForecasts}>
                <Save className="h-3.5 w-3.5" /> {isSavingForecast ? 'Saving…' : `Save ${forecastTargetYear} forecast`}
              </button>}
            </div>
          </div>
        )}
      </section>

      {isLoadingForecasts && <p className="text-center text-[11px] text-slate-400">Loading saved forecasts…</p>}
    </div>
  );
};
