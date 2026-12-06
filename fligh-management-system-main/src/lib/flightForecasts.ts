import { isSupabaseConfigured, supabase } from './supabase';

export interface SavedFlightForecast {
  forecastYear: number;
  baseYear: number;
  growthRate: number;
  method: string;
  updatedBy: string;
  updatedAt: string;
  monthlyFlights: number[];
}

interface ForecastDatabaseRow {
  forecast_year: number;
  base_year: number;
  growth_rate: number;
  forecast_method: string;
  updated_by: string;
  updated_at: string;
  month: number;
  flight_count: number;
}

const LOCAL_FORECASTS_KEY = 'fms_flight_forecasts';

const readLocalForecasts = (): SavedFlightForecast[] => {
  try {
    const raw = localStorage.getItem(LOCAL_FORECASTS_KEY);
    const value = raw ? JSON.parse(raw) as SavedFlightForecast[] : [];
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};

export const loadFlightForecasts = async (sessionId: string): Promise<SavedFlightForecast[]> => {
  if (!isSupabaseConfigured || !supabase) return readLocalForecasts();

  const { data, error } = await supabase.rpc('list_flight_forecasts', { p_session_id: sessionId });
  if (error) throw new Error(error.message);

  const byYear = new Map<number, SavedFlightForecast>();
  ((data || []) as ForecastDatabaseRow[]).forEach((row) => {
    let forecast = byYear.get(row.forecast_year);
    if (!forecast) {
      forecast = {
        forecastYear: row.forecast_year,
        baseYear: row.base_year,
        growthRate: Number(row.growth_rate),
        method: row.forecast_method,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
        monthlyFlights: Array(12).fill(0),
      };
      byYear.set(row.forecast_year, forecast);
    }
    if (row.month >= 1 && row.month <= 12) forecast.monthlyFlights[row.month - 1] = row.flight_count;
  });
  return [...byYear.values()];
};

export const saveFlightForecast = async (
  sessionId: string,
  forecast: SavedFlightForecast
): Promise<void> => {
  if (forecast.monthlyFlights.length !== 12 || forecast.monthlyFlights.some((value) => !Number.isInteger(value) || value < 0)) {
    throw new Error('Enter a whole, nonnegative flight count for every month.');
  }

  if (!isSupabaseConfigured || !supabase) {
    const forecasts = readLocalForecasts().filter((item) => item.forecastYear !== forecast.forecastYear);
    localStorage.setItem(LOCAL_FORECASTS_KEY, JSON.stringify([...forecasts, forecast]));
    return;
  }

  const { error } = await supabase.rpc('save_flight_forecast', {
    p_session_id: sessionId,
    p_forecast_year: forecast.forecastYear,
    p_base_year: forecast.baseYear,
    p_growth_rate: forecast.growthRate,
    p_forecast_method: forecast.method,
    p_months: forecast.monthlyFlights.map((flightCount, index) => ({ month: index + 1, flight_count: flightCount })),
  });
  if (error) throw new Error(error.message);
};
