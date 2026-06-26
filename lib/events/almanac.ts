/**
 * A small Tamil festival almanac — dated in advance, the way a real calendar is.
 * Festivals are tied to a city on Elango's route so they can become a QUEST
 * ("reach Madurai for Pongal") with a real deadline.
 */
export interface Festival {
  name: string;
  month: number; // 1-12
  day: number;
  city: string;
  note: string;
}

export const FESTIVALS: Festival[] = [
  { name: "Pongal", month: 1, day: 14, city: "Madurai", note: "the harvest festival — sugarcane, sweet rice, decorated cattle" },
  { name: "Thaipusam", month: 2, day: 1, city: "Madurai", note: "kavadi processions and pierced devotion" },
  { name: "Maha Shivaratri", month: 3, day: 8, city: "Thanjavur", note: "a night-long vigil for Shiva" },
  { name: "Chithirai Festival", month: 4, day: 14, city: "Madurai", note: "the celestial wedding of Meenakshi" },
  { name: "Aadi Perukku", month: 8, day: 3, city: "Tiruchirappalli", note: "honouring the Kaveri in full flood" },
  { name: "Navaratri", month: 10, day: 2, city: "Chidambaram", note: "nine nights of music and dance" },
  { name: "Deepavali", month: 11, day: 12, city: "Chennai", note: "the festival of lights and dawn firecrackers" },
];

export interface UpcomingFestival {
  fest: Festival;
  daysUntil: number;
}

/** The soonest festival on or after `now` (rolling into next year if all past). */
export function nearestUpcoming(now: Date, withinDays = 365): UpcomingFestival | null {
  let best: UpcomingFestival | null = null;
  for (const fest of FESTIVALS) {
    let d = new Date(now.getFullYear(), fest.month - 1, fest.day);
    if (d.getTime() < now.getTime() - 86400000) d = new Date(now.getFullYear() + 1, fest.month - 1, fest.day);
    const daysUntil = Math.max(0, Math.ceil((d.getTime() - now.getTime()) / 86400000));
    if (daysUntil <= withinDays && (!best || daysUntil < best.daysUntil)) best = { fest, daysUntil };
  }
  return best;
}
