/**
 * Real current weather at Elango's coordinates via Open-Meteo (keyless).
 *
 * Grounding rule (spec 03): a beat must trace to a real signal. Weather is the
 * most reliable one. Fetches are cached per-location and time-bounded so the hot
 * path never blocks on the network; failure degrades to `null` (he just doesn't
 * comment on the sky — degradation is personality, not error).
 *
 * MOCK_WEATHER=<code-or-name>:<tempC> forces a deterministic value (tests/demos).
 */

export interface WeatherObs {
  tempC: number;
  code: number;
  text: string; // human label, e.g. "thunderstorm"
  notable: boolean; // worth reacting to (rain/storm/heat/fog…)
  isDay: boolean;
  windKmh: number;
}

const CACHE_MS = 10 * 60 * 1000; // weather changes slowly
const cache = new Map<string, { obs: WeatherObs | null; ts: number }>();

// WMO weather interpretation codes → label + whether it's story-worthy.
const WMO: Record<number, { text: string; notable: boolean }> = {
  0: { text: "clear sky", notable: false },
  1: { text: "mostly clear", notable: false },
  2: { text: "partly cloudy", notable: false },
  3: { text: "overcast", notable: false },
  45: { text: "fog", notable: true },
  48: { text: "freezing fog", notable: true },
  51: { text: "light drizzle", notable: true },
  53: { text: "drizzle", notable: true },
  55: { text: "heavy drizzle", notable: true },
  61: { text: "light rain", notable: true },
  63: { text: "rain", notable: true },
  65: { text: "heavy rain", notable: true },
  66: { text: "freezing rain", notable: true },
  67: { text: "freezing rain", notable: true },
  71: { text: "light snow", notable: true },
  73: { text: "snow", notable: true },
  75: { text: "heavy snow", notable: true },
  77: { text: "snow grains", notable: true },
  80: { text: "rain showers", notable: true },
  81: { text: "rain showers", notable: true },
  82: { text: "violent rain showers", notable: true },
  85: { text: "snow showers", notable: true },
  86: { text: "snow showers", notable: true },
  95: { text: "thunderstorm", notable: true },
  96: { text: "thunderstorm with hail", notable: true },
  99: { text: "thunderstorm with hail", notable: true },
};

function describe(code: number, tempC: number, isDay: boolean, windKmh: number): WeatherObs {
  const m = WMO[code] ?? { text: "unsettled skies", notable: false };
  // heat is its own notable signal in Tamil Nadu
  const notable = m.notable || tempC >= 36 || tempC <= 8 || windKmh >= 40;
  return { tempC, code, text: m.text, notable, isDay, windKmh };
}

function mockWeather(): WeatherObs | null {
  const raw = process.env.MOCK_WEATHER;
  if (!raw) return null;
  const [kind, temp] = raw.split(":");
  const tempC = Number(temp ?? 30);
  const byName = Object.entries(WMO).find(([, v]) => v.text === kind);
  const code = byName ? Number(byName[0]) : Number(kind);
  return describe(Number.isFinite(code) ? code : 0, tempC, true, 5);
}

async function fetchFromApi(lat: number, lon: number): Promise<WeatherObs | null> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    `&current=temperature_2m,is_day,weather_code,wind_speed_10m`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      current?: {
        temperature_2m: number;
        is_day: number;
        weather_code: number;
        wind_speed_10m: number;
      };
    };
    const c = j.current;
    if (!c) return null;
    return describe(c.weather_code, c.temperature_2m, c.is_day === 1, c.wind_speed_10m);
  } catch {
    return null; // timeout / offline / parse error → graceful null
  }
}

/** Cached, non-throwing weather for a location. */
export async function getWeather(lat: number, lon: number): Promise<WeatherObs | null> {
  const mock = mockWeather();
  if (mock) return mock;

  // round to ~11km so a whole area shares one cached reading (fewer fetches, fewer misses)
  const key = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && hit.obs && now - hit.ts < CACHE_MS) return hit.obs;

  const obs = await fetchFromApi(lat, lon);
  if (obs) {
    cache.set(key, { obs, ts: now });
    return obs;
  }
  // a transient failure shouldn't blank the sky — reuse the last good reading here
  return hit?.obs ?? null;
}

/** A short spoken aside about the weather, or "" when not worth mentioning. */
export function weatherAside(obs: WeatherObs | null): string {
  if (!obs || !obs.notable) return "";
  if (obs.code >= 95) return "Thunder cracking overhead — what weather!";
  if (obs.code >= 61 && obs.code <= 82) return `The rain's coming down, ${Math.round(obs.tempC)}°C and wet.`;
  if (obs.code === 45 || obs.code === 48) return "Thick fog, can barely see the road.";
  if (obs.tempC >= 36) return `Aiyo, ${Math.round(obs.tempC)}°C — this heat is punishing.`;
  if (obs.windKmh >= 40) return "Wind's really picking up.";
  return "";
}
