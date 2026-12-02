// One-off: compare a Strava archive against Intervals.icu and copy the rides Intervals.icu
// is missing into ./missing/ (unzipped, ready to upload).
//
// Usage (from the repo root, with INTERVALS_API_KEY in .env):
//   node scripts/find-missing.mjs "C:\path\to\unzipped\strava_archive"

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

if (fs.existsSync('.env')) process.loadEnvFile('.env')
const key = process.env.INTERVALS_API_KEY
const archive = process.argv[2]
if (!key) throw new Error('INTERVALS_API_KEY missing from .env')
if (!archive) throw new Error('Pass the unzipped Strava archive folder as the first argument')

// --- CSV parser (Strava's CSV has quoted fields with commas and newlines) ---
const parseCsv = (text) => {
  const rows = []
  let row = [], field = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = '' }
    else field += c
  }
  if (field || row.length) { row.push(field); rows.push(row) }
  const [header, ...data] = rows
  // Strava repeats some headers (two "Distance" columns: km, then meters). Keep the first of each.
  return data.filter((r) => r.length > 1).map((r) => {
    const obj = {}
    header.forEach((h, i) => { if (!(h in obj)) obj[h] = r[i] })
    return obj
  })
}

// "Dec 1, 2026, 8:48:41 PM" (UTC) -> ms
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 }
const parseStravaDate = (s) => {
  const m = s.match(/(\w{3}) (\d+), (\d{4}), (\d+):(\d+):(\d+) (AM|PM)/)
  let hr = +m[4] % 12
  if (m[7] === 'PM') hr += 12
  return Date.UTC(+m[3], MONTHS[m[1]], +m[2], hr, +m[5], +m[6])
}

// --- Strava side ---
const csv = parseCsv(fs.readFileSync(path.join(archive, 'activities.csv'), 'utf8'))
const stravaRides = csv
  .filter((r) => r['Activity Type'] === 'Ride' || r['Activity Type'] === 'Virtual Ride')
  .map((r) => ({
    date: parseStravaDate(r['Activity Date']),
    label: r['Activity Date'],
    name: r['Activity Name'],
    type: r['Activity Type'],
    meters: parseFloat(String(r['Distance']).replace(/,/g, '')) * 1000, // export is in km
    file: r['Filename'],
  }))

// --- Intervals.icu side ---
const auth = 'Basic ' + Buffer.from(`API_KEY:${key}`).toString('base64')
const today = new Date().toISOString().slice(0, 10)
const res = await fetch(`https://intervals.icu/api/v1/athlete/0/activities?oldest=2000-01-01&newest=${today}`, {
  headers: { Authorization: auth },
})
if (!res.ok) throw new Error(`Intervals.icu returned ${res.status}`)
const icu = (await res.json())
  .filter((a) => a.distance != null) // Strava stubs have no data, so they count as missing
  .map((a) => ({ date: Date.parse(a.start_date_local + 'Z'), meters: a.distance, used: false }))

// --- Match: same ride if start is within 14h (local vs UTC) and distance within 3% / 300m ---
const missing = []
for (const ride of stravaRides) {
  const candidates = icu.filter(
    (a) => !a.used &&
      Math.abs(a.date - ride.date) <= 14 * 3600e3 &&
      Math.abs(a.meters - ride.meters) <= Math.max(300, ride.meters * 0.03)
  )
  if (candidates.length) {
    candidates.sort((a, b) => Math.abs(a.date - ride.date) - Math.abs(b.date - ride.date))[0].used = true
  } else missing.push(ride)
}

// --- Copy missing files into ./missing/, gunzipping .gz ---
// Outdoor rides go into batch-01, batch-02... (100 files each). Zwift rides go into zwift/.
const outDir = path.resolve('missing')
fs.rmSync(outDir, { recursive: true, force: true }) // start clean on every run
const noFile = []
const folderCounts = {}
let outdoorCount = 0
for (const ride of [...missing].sort((a, b) => a.date - b.date)) {
  if (!ride.file) { noFile.push(ride); continue }
  const src = path.join(archive, ride.file)
  if (!fs.existsSync(src)) { noFile.push(ride); continue }
  const folder = ride.type === 'Virtual Ride'
    ? 'zwift'
    : `batch-${String(Math.floor(outdoorCount++ / 100) + 1).padStart(2, '0')}`
  fs.mkdirSync(path.join(outDir, folder), { recursive: true })
  const base = path.basename(ride.file)
  const isGz = base.endsWith('.gz')
  const dest = path.join(outDir, folder, isGz ? base.slice(0, -3) : base)
  fs.writeFileSync(dest, isGz ? zlib.gunzipSync(fs.readFileSync(src)) : fs.readFileSync(src))
  folderCounts[folder] = (folderCounts[folder] || 0) + 1
}

const miles = (rides) => Math.round(rides.reduce((t, r) => t + r.meters, 0) / 1609.34)
console.log(`Strava rides: ${stravaRides.length} (${miles(stravaRides)} mi)`)
console.log(`Matched in Intervals.icu: ${stravaRides.length - missing.length}`)
console.log(`Missing: ${missing.length} (${miles(missing)} mi)`)
console.log(`\nFiles copied to ${outDir}:`)
Object.entries(folderCounts).forEach(([f, n]) => console.log(`  ${f}: ${n} files`))
if (noFile.length) {
  console.log(`\n${noFile.length} missing rides have no file in the archive (manual entries?):`)
  noFile.forEach((r) => console.log(`  ${r.label}  ${r.name}  ${(r.meters / 1609.34).toFixed(1)} mi`))
}
fs.writeFileSync(
  path.join(outDir, '_missing.csv'),
  'date,name,type,miles,file\n' +
    missing.map((r) => [r.label, r.name, r.type, (r.meters / 1609.34).toFixed(1), r.file].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
)
