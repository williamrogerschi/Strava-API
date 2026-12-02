//////// UNIT CONVERSIONS + FORMATTING ////////
const M_TO_MI = 0.000621371
const M_TO_FT = 3.28084
const MPS_TO_MPH = 2.23694
const round = (n, places = 0) => Math.round(n * 10 ** places) / 10 ** places
const fmt = (n) => Math.round(n).toLocaleString()
const dash = (v, fn = Math.round) => (v == null ? '-' : fn(v))
const fmtDuration = (sec) => `${Math.floor(sec / 3600)}h ${String(Math.round((sec % 3600) / 60)).padStart(2, '0')}m`
const fmtDate = (iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) =>
  new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', opts)
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const DAY = 864e5


//////// ELEMENTS + STATE ////////
const $ = (sel) => document.querySelector(sel)
const loading = $('#loading')
const dropBtn = $('.dropbtn')
const dropdown = $('#myDropdown')
const statList = $('#stat-list')
const fitnessNote = $('#fitness-note')
const table = $('#rides')
const views = { stats: $('#stats-view'), activities: $('#activities-view') }

let rides = [] // newest first, straight from /api/rides
let fitnessChart = null
let heatmapPainted = false


//////// PAGES (hash routing: #stats / #activities) ////////
const route = () => {
  const name = views[location.hash.slice(1)] ? location.hash.slice(1) : 'stats'
  Object.entries(views).forEach(([key, el]) => (el.hidden = key !== name))
  document.querySelectorAll('.nav-bar a').forEach((a) => a.classList.toggle('active', a.dataset.view === name))
  // cal-heatmap can't measure itself while hidden, so paint it the first time the page is shown
  if (name === 'activities' && rides.length && !heatmapPainted) {
    paintHeatmap(rides)
    heatmapPainted = true
  }
}
window.addEventListener('hashchange', route)


//////// STATS PAGE ////////
const buildPeriods = () => {
  const now = new Date()
  const y = now.getFullYear()
  const fourWeeksAgo = new Date(now - 28 * 864e5).toISOString().slice(0, 10)
  const year = (yr) => ({ label: String(yr), test: (r) => r.date.startsWith(String(yr)) })
  return [
    { label: 'All Time', test: () => true },
    year(y),
    year(y - 1),
    year(y - 2),
    { label: 'Last 4 Weeks', test: (r) => r.date >= fourWeeksAgo },
  ]
}

const summarize = (list) =>
  list.reduce(
    (t, r) => ({
      count: t.count + 1,
      distance: t.distance + r.distance,
      elevation: t.elevation + r.elevation,
      time: t.time + (r.movingTime || 0),
      load: t.load + (r.load || 0),
    }),
    { count: 0, distance: 0, elevation: 0, time: 0, load: 0 }
  )

// [icon file in Assets/, label, value]
const STATS = [
  ['road.svg', 'Ride Distance', (t) => `${fmt(t.distance * M_TO_MI)} miles`],
  ['mountain.svg', 'Elevation Gain', (t) => `${fmt(t.elevation * M_TO_FT)} ft.`],
  ['stopwatch.svg', 'Total Time', (t) => `${fmt(t.time / 3600)} hrs`],
  ['speedometer.svg', 'Avg Speed', (t) => (t.time ? `${round((t.distance / t.time) * MPS_TO_MPH, 1)} mph` : '-')],
  ['bike.svg', 'Total Rides', (t) => fmt(t.count)],
  ['bolt.svg', 'Total Load', (t) => fmt(t.load)],
]

const showPeriod = (period) => {
  dropBtn.textContent = period.label
  const inPeriod = rides.filter(period.test)
  const totals = summarize(inPeriod)
  statList.innerHTML = STATS.map(([icon, label, value]) => `
    <div class="stat-row">
      <div class="stat-icon"><img src="./Assets/${icon}" alt=""></div>
      <p>${label}: ${value(totals)}</p>
    </div>`).join('')
  showRecords(inPeriod)
  drawFitness(inPeriod)
}

const buildDropdown = (periods) => {
  periods.forEach((period) => {
    const a = document.createElement('a')
    a.href = '#stats'
    a.textContent = period.label
    a.addEventListener('click', (e) => {
      e.preventDefault()
      showPeriod(period)
    })
    dropdown.appendChild(a)
  })
}


//////// PERSONAL RECORDS (follows the period picker) ////////
const MIN_SPEED_MILES = 20 // so short errand rides can't win fastest avg speed

// [label, value to maximize (null = not eligible), how to display it]
const RECORDS = [
  ['Longest Ride', (r) => r.distance, (r) => `${round(r.distance * M_TO_MI, 1)} mi`],
  ['Longest Time', (r) => r.movingTime, (r) => fmtDuration(r.movingTime)],
  ['Most Climbing', (r) => r.elevation, (r) => `${fmt(r.elevation * M_TO_FT)} ft`],
  [`Fastest Avg Speed (${MIN_SPEED_MILES}+ mi)`,
    (r) => (r.distance * M_TO_MI >= MIN_SPEED_MILES ? r.avgSpeed : null),
    (r) => `${round(r.avgSpeed * MPS_TO_MPH, 1)} mph`],
  ['Highest NP', (r) => r.np, (r) => `${Math.round(r.np)} W`],
  ['Biggest Load', (r) => r.load, (r) => fmt(r.load)],
]

const showRecords = (list) => {
  $('#records').innerHTML = RECORDS.map(([label, value, show]) => {
    const best = list.reduce((top, r) => {
      const v = value(r)
      return v != null && v > 0 && (!top || v > value(top)) ? r : top
    }, null)
    if (!best) return `<tr><td>${label}</td><td>-</td><td></td></tr>`
    const name = esc(best.name)
    const link = best.id
      ? `<a href="https://intervals.icu/activities/${esc(best.id)}" target="_blank" rel="noopener">${name}</a>`
      : name
    return `<tr><td>${label}</td><td class="pr-value">${show(best)}</td><td>${link}<br><span>${fmtDate(best.date)}</span></td></tr>`
  }).join('')
}


//////// CONSISTENCY (all time, ignores the picker) ////////
// Weeks run Monday to Sunday. A week "counts" if it has at least one ride.
const weekStart = (isoDate) => {
  const d = new Date(isoDate.slice(0, 10) + 'T00:00:00Z')
  return new Date(d - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10)
}
const addDays = (isoDate, n) => new Date(Date.parse(isoDate + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10)

const showConsistency = () => {
  const weeks = new Set(rides.map((r) => weekStart(r.date)))

  // longest run of back-to-back weeks
  let best = { len: 0 }
  let run = null
  ;[...weeks].sort().forEach((w) => {
    run = run && addDays(run.end, 7) === w ? { ...run, end: w, len: run.len + 1 } : { start: w, end: w, len: 1 }
    if (run.len > best.len) best = run
  })

  // current run, counting back from this week (or last week, if you haven't ridden yet this week)
  const today = new Date().toISOString().slice(0, 10)
  let w = weekStart(today)
  if (!weeks.has(w)) w = addDays(w, -7)
  let current = 0
  while (weeks.has(w)) {
    current++
    w = addDays(w, -7)
  }

  const yearAgo = addDays(today, -365)
  const lastYear = rides.filter((r) => r.date >= yearAgo)
  const monthYear = { month: 'short', year: 'numeric' }

  const rows = [
    ['flame.svg', 'Current Streak', `${current} week${current === 1 ? '' : 's'}`],
    ['trophy.svg', 'Longest Streak', best.len
      ? `${best.len} weeks (${fmtDate(best.start, monthYear)} to ${
          best.end >= addDays(weekStart(today), -7) ? 'now' : fmtDate(addDays(best.end, 6), monthYear)
        })`
      : '-'],
    ['calendar.svg', 'Rides / Week (last 12 mo.)', round(lastYear.length / 52.14, 1)],
  ]
  $('#consistency-list').innerHTML = rows.map(([icon, label, value]) => `
    <div class="stat-row">
      <div class="stat-icon"><img src="./Assets/${icon}" alt=""></div>
      <p>${label}: ${value}</p>
    </div>`).join('')
}


//////// YEAR OVER YEAR (cumulative miles, last few years) ////////
// Current year = Pirate Black. Older years cycle through the palette, alternating color families so
// neighboring years don't blend. Once the palette runs out, the cycle repeats as dashed lines.
const YOY_CURRENT = '#363837' // Pirate Black
const YOY_PALETTE = [
  '#718f6b', // Turf Green
  '#91662f', // Golden Brown
  '#6c6867', // Charcoal Gray
  '#756d48', // Olive Drab
  '#bd8a49', // Spruce Yellow
  '#ab8570', // Tawny Brown
  '#96a480', // PMS 4179 C
  '#cf9d62', // Oak Buff
  '#c2a595', // Rugby Tan
  '#acbaa1', // Laurel Green
  '#e3c8b5', // Cream Tan
]
const yoyStyle = (i) => {
  if (i === 0) return { color: YOY_CURRENT, dash: [] }
  const n = i - 1
  return { color: YOY_PALETTE[n % YOY_PALETTE.length], dash: n >= YOY_PALETTE.length ? [6, 4] : [] }
}
const MONTH_STARTS = [1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335]
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayOfYear = (iso) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / DAY + 1
}

const drawYearOverYear = () => {
  // every year you have rides in, newest first
  const years = [...new Set(rides.map((r) => r.date.slice(0, 4)))].sort().reverse()
  const datasets = []
  years.forEach((year, i) => {
    const yearRides = rides.filter((r) => r.date.startsWith(year)).reverse() // oldest first
    let total = 0
    const points = [{ x: 1, y: 0 }]
    yearRides.forEach((r) => {
      total += r.distance * M_TO_MI
      points.push({ x: dayOfYear(r.date), y: Math.round(total) })
    })
    const { color, dash } = yoyStyle(i)
    datasets.push({
      label: year,
      total, // miles, shown in the legend
      data: points,
      borderColor: color,
      backgroundColor: color,
      borderDash: dash,
      borderWidth: i === 0 ? 3 : 1.5, // current year stands out
    })
  })

  const chart = new Chart($('#yoy-chart'), {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      elements: { point: { radius: 0, hitRadius: 6 }, line: { tension: 0 } },
      interaction: { mode: 'nearest', intersect: false },
      scales: {
        x: {
          type: 'linear',
          min: 1,
          max: 366,
          afterBuildTicks: (axis) => (axis.ticks = MONTH_STARTS.map((value) => ({ value }))),
          ticks: { callback: (v) => MONTHS[MONTH_STARTS.indexOf(v)] ?? '' },
        },
        y: { beginAtZero: true, ticks: { callback: (v) => `${fmt(v)} mi` } },
      },
      plugins: {
        legend: { display: false }, // custom grid legend below the chart instead
        tooltip: {
          callbacks: {
            title: (items) => {
              const d = new Date(Date.UTC(2001, 0, items[0].parsed.x))
              return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
            },
            label: (item) => `${item.dataset.label}: ${fmt(item.parsed.y)} mi`,
          },
        },
      },
    },
  })

  // Uniform legend grid: color line, year, miles. Click to hide/show a year.
  const legend = $('#yoy-legend')
  legend.innerHTML = ''
  datasets.forEach((ds, i) => {
    const item = document.createElement('button')
    item.type = 'button'
    item.innerHTML = `
      <span class="swatch" style="border-top: 3px ${ds.borderDash.length ? 'dashed' : 'solid'} ${ds.borderColor}"></span>
      <span class="yoy-year">${ds.label}</span>
      <span class="yoy-miles">${fmt(ds.total)} mi</span>`
    item.addEventListener('click', () => {
      const visible = !chart.isDatasetVisible(i)
      chart.setDatasetVisibility(i, visible)
      item.classList.toggle('off', !visible)
      chart.update()
    })
    legend.appendChild(item)
  })
}


//////// FITNESS & FORM CHART ////////
Chart.defaults.font.family = "'Roboto Mono', monospace"

const drawFitness = (list) => {
  // One point per day (the day's last ride), oldest first, only where Intervals.icu has numbers
  const byDay = new Map()
  ;[...list].reverse().forEach((r) => {
    if (r.ctl != null && r.atl != null) byDay.set(r.date.slice(0, 10), r)
  })
  const points = [...byDay.entries()]
  // Skip the flat-zero stretch from before there was any training load (e.g. the Chicago years)
  const first = points.findIndex(([, r]) => r.ctl > 0)
  const shown = first === -1 ? [] : points.slice(first)

  fitnessNote.textContent = shown.length
    ? 'Fitness = long-term training load (42 days). Fatigue = short-term (7 days). Form = Fitness minus Fatigue.'
    : 'No fitness data for this period.'

  const line = (label, color, values, extra = {}) => ({
    label, data: values, borderColor: color, backgroundColor: color, ...extra,
  })
  const data = {
    labels: shown.map(([day]) => day),
    datasets: [
      line('Fitness', 'rgb(217, 249, 67, 1)', shown.map(([, r]) => round(r.ctl, 1))),
      line('Fatigue', 'rgb(238, 22, 22)', shown.map(([, r]) => round(r.atl, 1))),
      line('Form', 'rgb(3, 73, 64)', shown.map(([, r]) => round(r.ctl - r.atl, 1)), { borderDash: [5, 4] }),
    ],
  }

  if (fitnessChart) {
    fitnessChart.data = data
    fitnessChart.update()
    return
  }
  fitnessChart = new Chart($('#fitness-chart'), {
    type: 'line',
    data,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      elements: { point: { radius: 0, hitRadius: 6 }, line: { borderWidth: 2, tension: 0.3 } },
      interaction: { mode: 'index', intersect: false },
      scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } } },
    },
  })
}


//////// HEATMAP ////////
const paintHeatmap = (list) => {
  const start = new Date()
  start.setMonth(start.getMonth() - 5) // 6 month window ending this month
  start.setDate(1)

  new CalHeatmap().paint(
    {
      data: {
        source: list.map((r) => ({ date: r.date, time: Math.floor(r.movingTime / 60) })),
        x: 'date',
        y: 'time',
        groupY: 'sum',
      },
      date: { start },
      domain: { type: 'month', gutter: 20 },
      subDomain: { type: 'ghDay', height: 20, width: 20 },
      range: 6,
      scale: { color: { scheme: 'PuBuGn', type: 'linear', domain: [0, 80] } },
    },
    [
      [Tooltip, { text: (date, time, dayDate) => `${time ? time + ' minutes' : 'No data'} on ${dayDate.format('LL')}` }],
      [Legend, { tickSize: 0, width: 120, itemSelector: '#heatmap-legend', label: 'Ride Time (minutes)' }],
      [CalendarLabel, {
        position: 'left',
        key: 'left',
        text: () => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        textAlign: 'end',
        width: 30,
        padding: [0, 5, 0, 0],
      }],
    ]
  )
}


//////// ACTIVITY TABLE (click a header to sort, click again to flip) ////////
// show = what's displayed, key = what it sorts by, firstDir = direction on first click
const columns = [
  { label: 'Date', show: (r) => r.date.slice(0, 10), key: (r) => r.date },
  { label: 'Name', show: (r) => r.name, key: (r) => (r.name || '').toLowerCase(), firstDir: 'asc' },
  { label: 'Time (min.)', show: (r) => Math.floor(r.movingTime / 60), key: (r) => r.movingTime },
  { label: 'Distance (miles)', show: (r) => round(r.distance * M_TO_MI, 2), key: (r) => r.distance },
  { label: 'Elev. (ft)', show: (r) => fmt(r.elevation * M_TO_FT), key: (r) => r.elevation },
  { label: 'Avg Speed', show: (r) => round(r.avgSpeed * MPS_TO_MPH, 1), key: (r) => r.avgSpeed },
  { label: 'Power ⚡⚡', show: (r) => dash(r.avgWatts), key: (r) => r.avgWatts },
  { label: 'NP', show: (r) => dash(r.np), key: (r) => r.np },
  { label: 'Load', show: (r) => dash(r.load), key: (r) => r.load },
  { label: 'Heart Rate ❤️', show: (r) => dash(r.avgHr), key: (r) => r.avgHr },
]
let sort = { col: 0, dir: 'desc' } // newest first

const renderTable = () => {
  const { key } = columns[sort.col]
  const sorted = [...rides].sort((a, b) => {
    const x = key(a)
    const y = key(b)
    if (x == null) return 1 // rides with no value always sink to the bottom
    if (y == null) return -1
    const cmp = typeof x === 'string' ? x.localeCompare(y) : x - y
    return sort.dir === 'asc' ? cmp : -cmp
  })

  table.innerHTML = ''
  const head = table.createTHead().insertRow()
  columns.forEach((col, i) => {
    const th = document.createElement('th')
    const active = i === sort.col
    th.textContent = col.label + (active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')
    th.classList.toggle('sorted', active)
    th.addEventListener('click', () => {
      sort = active
        ? { col: i, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
        : { col: i, dir: col.firstDir || 'desc' }
      renderTable()
    })
    head.appendChild(th)
  })

  const body = table.createTBody()
  sorted.forEach((ride) => {
    const row = body.insertRow()
    columns.forEach((col) => (row.insertCell().textContent = col.show(ride)))
  })
}


//////// MAIN: LOAD EVERYTHING ON PAGE LOAD ////////
route() // show the right page right away, data fills in once it arrives

window.addEventListener('load', async () => {
  let data
  try {
    data = (await axios.get('/api/rides')).data
  } catch (err) {
    loading.innerHTML = `Couldn't load ride data (${err.response?.data?.error || err.message})`
    return
  }

  rides = data.rides
  if (data.skipped) console.warn(`${data.skipped} rides skipped (no data from Intervals.icu, likely Strava-synced)`)

  const { profile } = data
  if (profile.photo) $('#profile-img').innerHTML = `<img src="${profile.photo}">`
  $('#profile-name').textContent = profile.name
  $('#about-city').textContent = [profile.city, profile.state].filter(Boolean).join(', ')

  const periods = buildPeriods()
  buildDropdown(periods)
  showPeriod(periods[0])
  showConsistency()
  drawYearOverYear()
  renderTable()

  loading.innerHTML = ''
  route() // paints the heatmap if we landed on #activities
})


//////// DROPDOWN ////////
const statsDD = () => dropdown.classList.toggle('show')

window.onclick = (event) => {
  if (!event.target.matches('.dropbtn')) {
    document.querySelectorAll('.dropdown-content.show').forEach((d) => d.classList.remove('show'))
  }
}


//////// NAV HOVER PILL (slides between links, like netlify.com) ////////
const navList = document.querySelector('.nav-bar')
const pill = document.createElement('span')
pill.className = 'nav-highlight'
navList.prepend(pill)

navList.querySelectorAll('a').forEach((link) => {
  link.addEventListener('mouseenter', () => {
    const entering = !navList.classList.contains('hovering')
    // Coming in from outside: jump straight to the link and fade in. Already hovering: slide over.
    if (entering) pill.style.transition = 'opacity 0.15s'
    navList.style.setProperty('--hl-x', `${link.offsetLeft}px`)
    navList.style.setProperty('--hl-w', `${link.offsetWidth}px`)
    navList.classList.add('hovering')
    if (entering) {
      pill.getBoundingClientRect() // apply the jump before turning sliding back on
      pill.style.transition = ''
    }
  })
})
navList.addEventListener('mouseleave', () => navList.classList.remove('hovering'))


//////// STICKY NAV ////////
const navbar = document.getElementById('navbar')
const sticky = navbar.offsetTop
window.onscroll = () => navbar.classList.toggle('sticky', window.scrollY >= sticky)
