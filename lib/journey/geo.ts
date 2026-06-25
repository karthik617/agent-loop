export interface LatLon {
  lat: number;
  lon: number;
}

const R = 6371; // km

/** Great-circle distance in km. */
export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const lat1 = rad(a.lat);
  const lat2 = rad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Linear interpolation between two points — fine for short legs / display. */
export function lerpPoint(a: LatLon, b: LatLon, t: number): LatLon {
  const c = clamp01(t);
  return { lat: a.lat + (b.lat - a.lat) * c, lon: a.lon + (b.lon - a.lon) * c };
}

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function rad(deg: number): number {
  return (deg * Math.PI) / 180;
}
