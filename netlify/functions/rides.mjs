// Pulls profile + ride history from Intervals.icu and returns one trimmed JSON payload.
// The API key lives in a Netlify env var (INTERVALS_API_KEY), so it never reaches the browser.

import movingTimeFixes from './moving-time-fixes.json' with { type: 'json' }

const BASE = 'https://intervals.icu/api/v1/athlete/0' // 0 = whoever owns the API key
const IS_RIDE = /Ride$/ // Ride, VirtualRide, GravelRide, MountainBikeRide, EBikeRide
// Outdoor rides before this date were in Chicago (flat), mostly phone GPS that inflates climbing.
// Cap them at 5 ft/mile, the average of the Chicago rides that had real device elevation.
const FLAT_UNTIL = '2023-01-01'
const FLAT_FT_PER_MILE = 5
const elevationFor = (a) => {
  const raw = a.total_elevation_gain ?? 0 // meters
  if (a.type === 'VirtualRide' || a.start_date_local >= FLAT_UNTIL) return raw
  return Math.min(raw, a.distance * (FLAT_FT_PER_MILE / 5280)) // ft/mile is unitless, so it works on meters too
}

// Time in the 3 training-distribution buckets: [easy Z1+Z2, threshold Z3+Z4, hard Z5+], in seconds.
// Like Intervals.icu's "combined zones": power zones if the ride has them, otherwise heart rate zones.
const threeZones = (a) => {
  const power = Array.isArray(a.icu_zone_times) ? a.icu_zone_times.filter((z) => /^Z\d$/.test(z?.id)) : []
  if (power.some((z) => z.secs > 0)) {
    const sum = (lo, hi) =>
      power.filter((z) => +z.id.slice(1) >= lo && +z.id.slice(1) <= hi).reduce((t, z) => t + (z.secs || 0), 0)
    return { src: 'power', z: [sum(1, 2), sum(3, 4), sum(5, 9)] }
  }
  const hr = Array.isArray(a.icu_hr_zone_times) ? a.icu_hr_zone_times : []
  if (hr.some((v) => v > 0)) {
    const sum = (lo, hi) => hr.slice(lo - 1, hi).reduce((t, v) => t + (v || 0), 0)
    return { src: 'hr', z: [sum(1, 2), sum(3, 4), sum(5, hr.length)] }
  }
  return { src: 'none', z: null }
}

const json = (body, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  })

export default async (req) => {
  const key = process.env.INTERVALS_API_KEY
  if (!key) return json({ error: 'INTERVALS_API_KEY is not set' }, 500)

  const headers = { Authorization: 'Basic ' + Buffer.from(`API_KEY:${key}`).toString('base64') }
  const today = new Date().toISOString().slice(0, 10)

  let athlete, activities
  try {
    const [athleteRes, actRes] = await Promise.all([
      fetch(BASE, { headers }),
      fetch(`${BASE}/activities?oldest=2000-01-01&newest=${today}`, { headers }),
    ])
    if (!athleteRes.ok || !actRes.ok) {
      return json({ error: `Intervals.icu returned ${athleteRes.status} / ${actRes.status}` }, 502)
    }
    athlete = await athleteRes.json()
    activities = await actRes.json()
  } catch (err) {
    return json({ error: `Could not reach Intervals.icu: ${err.message}` }, 502)
  }

  // Local debugging only (netlify dev sets CONTEXT=dev)
  //   /api/rides?raw    untouched payload (first 3 activities)
  //   /api/rides?debug  counts + miles by activity type and source
  const params = new URL(req.url).searchParams
  if (process.env.CONTEXT === 'dev' && params.has('raw')) {
    return json({ athlete, activities: activities.slice(0, 3) })
  }
  if (process.env.CONTEXT === 'dev' && params.has('debug')) {
    const tally = (keyFn) => {
      const out = {}
      for (const a of activities) {
        const k = keyFn(a) ?? '(none)'
        out[k] ??= { count: 0, miles: 0, elevFt: 0, noDistance: 0 }
        out[k].count++
        if (a.distance == null) out[k].noDistance++
        else out[k].miles += a.distance * 0.000621371
        out[k].elevFt += (a.total_elevation_gain || 0) * 3.28084
      }
      for (const k in out) {
        out[k].miles = Math.round(out[k].miles)
        out[k].elevFt = Math.round(out[k].elevFt)
      }
      return out
    }
    const dates = activities.map((a) => a.start_date_local).sort()
    return json({
      total: activities.length,
      oldest: dates[0],
      newest: dates[dates.length - 1],
      byType: tally((a) => a.type),
      bySource: tally((a) => a.source),
      byFileType: tally((a) => a.file_type),
      byYear: tally((a) => a.start_date_local?.slice(0, 4)),
      zoneSource: tally((a) => threeZones(a).src), // power / hr / none
      zoneFieldsSeen: {
        icu_zone_times: activities.find((a) => a.icu_zone_times)?.icu_zone_times ?? 'missing',
        icu_hr_zone_times: activities.find((a) => a.icu_hr_zone_times)?.icu_hr_zone_times ?? 'missing',
      },
    })
  }

  // Activities with no distance are stubs (e.g. Strava-synced ones Intervals.icu can't hand out)
  const rides = activities
    .filter((a) => IS_RIDE.test(a.type || '') && a.distance != null)
    .map((a) => {
      // Some old phone rides kept recording after the ride (GPS drift counted as moving).
      // scripts/find-missing.mjs saves Strava's moving time for those; use it instead.
      const fixedTime = movingTimeFixes[a.id]
      return {
      id: a.id, // for linking to the ride on intervals.icu
      date: a.start_date_local,
      name: a.name,
      distance: a.distance, // meters
      movingTime: fixedTime ?? a.moving_time, // seconds
      elevation: elevationFor(a), // meters
      avgSpeed: fixedTime ? a.distance / fixedTime : a.average_speed, // m/s
      avgWatts: a.icu_average_watts ?? a.average_watts ?? null,
      np: a.icu_weighted_avg_watts ?? null,
      avgHr: a.average_heartrate ?? null,
      load: a.icu_training_load ?? null,
      intensity: a.icu_intensity ?? null,
      ctl: a.icu_ctl ?? null, // fitness
      atl: a.icu_atl ?? null, // fatigue
      zones: threeZones(a).z, // [easy, threshold, hard] seconds, or null
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date))

  const skipped = activities.filter((a) => IS_RIDE.test(a.type || '') && a.distance == null).length

  // Only pass along public-safe profile fields (the raw athlete object has weight, birthday, etc.)
  const profile = {
    name: athlete.name || [athlete.firstname, athlete.lastname].filter(Boolean).join(' '),
    photo: athlete.profile_medium || athlete.profile || null,
    city: athlete.city || null,
    state: athlete.state || null,
  }

  return json({ profile, rides, skipped, updated: new Date().toISOString() }, 200, {
    // Netlify's CDN caches the response for an hour, then serves the stale copy while refreshing
    'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=3600, stale-while-revalidate=86400',
    'Cache-Control': 'public, max-age=0, must-revalidate',
  })
}

export const config = { path: '/api/rides' }
