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
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const isDark = () => document.documentElement.dataset.theme === 'dark'
const loading = $('#loading')
const statList = $('#stat-list')
const fitnessNote = $('#fitness-note')
const table = $('#rides')
const views = { stats: $('#stats-view'), activities: $('#activities-view'), training: $('#training-view') }

let rides = [] // newest first, straight from /api/rides
let fitnessChart = null
let heatmapPainted = false
let trainingReady = false


//////// PAGES (hash routing: #stats / #activities / #training) ////////
const route = () => {
  const name = views[location.hash.slice(1)] ? location.hash.slice(1) : 'stats'
  Object.entries(views).forEach(([key, el]) => (el.hidden = key !== name))
  document.querySelectorAll('.nav-bar a').forEach((a) => a.classList.toggle('active', a.dataset.view === name))
  // cal-heatmap can't measure itself while hidden, so paint it the first time the page is shown
  if (name === 'activities' && rides.length && !heatmapPainted) {
    initActivitiesHeatmap()
    heatmapPainted = true
  }
  // same idea for the Training page charts
  if (name === 'training' && rides.length && !trainingReady) {
    initTraining()
    trainingReady = true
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
  const inPeriod = rides.filter(period.test)
  const totals = summarize(inPeriod)
  statList.innerHTML = STATS.map(([icon, label, value]) => `
    <div class="stat-row">
      <div class="stat-icon"><img src="./Assets/${icon}" alt=""></div>
      <p>${label}: ${value(totals)}</p>
    </div>`).join('')
  showRecords(inPeriod)
}

// Reusable picker: a .rider-stats wrapper holding a .dropbtn and an empty .dropdown-content
const makeDropdown = (wrapper, options, onPick) => {
  const btn = wrapper.querySelector('.dropbtn')
  const menu = wrapper.querySelector('.dropdown-content')
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    document.querySelectorAll('.dropdown-content.show').forEach((m) => m !== menu && m.classList.remove('show'))
    menu.classList.toggle('show')
  })
  options.forEach((opt) => {
    const a = document.createElement('a')
    a.href = '#'
    a.textContent = opt.label
    a.addEventListener('click', (e) => {
      e.preventDefault() // don't let '#' change the page
      btn.textContent = opt.label
      menu.classList.remove('show')
      onPick(opt)
    })
    menu.appendChild(a)
  })
}


// Row of pill buttons (Training page): click one to pick it
const makeChips = (container, options, onPick) => {
  options.forEach((opt, i) => {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'chip' + (i === 0 ? ' active' : '')
    chip.textContent = opt.label
    chip.addEventListener('click', () => {
      container.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip))
      onPick(opt)
    })
    container.appendChild(chip)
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
    // name + date wrapped together so the whole block highlights on hover and opens the ride
    const inner = `<span class="pr-name">${esc(best.name)}</span><br><span>${fmtDate(best.date)}</span>`
    const ride = best.id
      ? `<a class="pr-ride" href="https://intervals.icu/activities/${esc(best.id)}" target="_blank" rel="noopener">${inner}</a>`
      : `<div class="pr-ride">${inner}</div>`
    return `<tr><td>${label}</td><td class="pr-value">${show(best)}</td><td>${ride}</td></tr>`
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
// Current year = Pirate Black (light gray in dark mode). Older years use the Training heatmap palette, ordered so neighboring
// years contrast. Each time the palette runs out it repeats with a new line style: solid, dashed, dotted.
// current-year color comes from --yoy-current: Pirate Black in light mode, light gray in dark mode
const YOY_PALETTE = [
  '#065eff', // cobalt (Pyramidal)
  '#ee1616', // red (HIIT)
  '#d9f943', // lime (Base)
  '#0d4752', // dark teal (Polarized)
  '#eb683e', // orange (Unique)
  '#c1b5ff', // lavender (Threshold)
]
const YOY_DASHES = [[], [6, 4], [2, 3]] // solid, dashed, dotted
const yoyStyle = (i) => {
  if (i === 0) return { color: cssVar('--yoy-current'), dash: YOY_DASHES[0] }
  const n = i - 1
  return {
    color: YOY_PALETTE[n % YOY_PALETTE.length],
    dash: YOY_DASHES[Math.floor(n / YOY_PALETTE.length) % YOY_DASHES.length],
  }
}
const MONTH_STARTS = [1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335]
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayOfYear = (iso) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / DAY + 1
}

const drawYearOverYear = () => {
  Chart.getChart('yoy-chart')?.destroy() // so it can be redrawn when the theme changes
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
      <span class="swatch" style="border-top: 3px ${['solid', 'dashed', 'dotted'][YOY_DASHES.indexOf(ds.borderDash)]} ${ds.borderColor}"></span>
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


//////// TRAINING DISTRIBUTION (Training page) ////////
// Each ride carries zones = [easy Z1+Z2, threshold Z3+Z4, hard Z5+] seconds (from the function).
// Classification follows the rules Intervals.icu's developer posted on their forum (checked in order),
// with one tweak: Polarized needs at least 5% hard time (like their Pyramidal rule), so an easy Z1 ride
// with a few seconds of power spikes reads as Base instead of Polarized.
// Race day palette
const TID_TYPES = {
  Base:      { color: '#d9f943', about: 'Almost all easy riding, very little intensity' },
  Pyramidal: { color: '#065eff', about: 'Mostly easy, some threshold, a little hard' },
  Polarized: { color: '#0d4752', about: 'Mostly easy plus hard efforts, little in between' },
  Threshold: { color: '#c1b5ff', about: 'Heavy on tempo / threshold work' },
  HIIT:      { color: '#ee1616', about: 'Hard efforts dominate' },
  Unique:    { color: '#eb683e', about: "Doesn't fit the usual patterns" },
}
const ZONE_GROUPS = [
  ['Easy', 'Z1-Z2', '#d9f943'],
  ['Threshold', 'Z3-Z4', '#c1b5ff'],
  ['Hard', 'Z5+', '#ee1616'],
]
const fmtPI = (pi) => (Math.floor(pi * 100) / 100).toFixed(2) // truncated, like Intervals.icu

const sumZones = (list) =>
  list.reduce((t, r) => (r.zones ? t.map((v, i) => v + r.zones[i]) : t), [0, 0, 0])

const classify = (zones) => {
  const total = zones[0] + zones[1] + zones[2]
  if (!total) return null
  const [s1, s2, s3] = zones.map((v) => (v / total) * 100)
  let type
  if (s3 > s2 && s3 > (s1 + s2) / 2) type = 'HIIT'
  else if (s3 > s2 && s1 > s2 && s3 >= 5) type = 'Polarized'
  else if (s1 > 3.99 * s2 && s1 > 3 * (s2 + s3)) type = 'Base'
  else if (s1 >= 1.4 * s2 && s2 >= 1.4 * s3 && s3 >= 5) type = 'Pyramidal'
  else if (s1 < 4 * s2 && s2 > s3 / 2) type = 'Threshold'
  else type = 'Unique'
  // Polarization index (Treff et al.): log10(easy/threshold x hard%)
  const pi = s2 > 0 && s3 > 0 ? Math.log10((s1 / s2) * s3) : null
  return { type, pi, pct: [s1, s2, s3], hours: total / 3600 }
}

const showTrainingResult = (list) => {
  const result = classify(sumZones(list))
  const box = $('#tid-result')
  if (!result) {
    box.innerHTML = '<p class="card-note">No power or heart rate zone data for this period.</p>'
    return
  }
  const { type, pi, pct, hours } = result
  box.innerHTML = `
    <div class="tid-type" style="color:${TID_TYPES[type].color}">${type}</div>
    ${pi != null ? `<p class="tid-meta">Polarization index ${fmtPI(pi)}</p>` : ''}
    <p class="tid-meta">${fmt(hours)} hrs of zone data</p>
    <p class="tid-about">${TID_TYPES[type].about}</p>
    <div class="tid-bar">
      ${ZONE_GROUPS.map(([, , color], i) => `<span style="width:${pct[i]}%;background:${color}"></span>`).join('')}
    </div>
    <div class="tid-rows">
      ${ZONE_GROUPS.map(([name, zones, color], i) => `
        <div class="tid-row-item">
          <span class="swatch" style="border-top: 3px solid ${color}"></span>
          <b>${name}</b>
          <span class="tid-zones">${zones}</span>
          <span class="tid-pct">${round(pct[i], 1)}%</span>
        </div>`).join('')}
    </div>`
}

// Daily training heatmap (same library as the Activities heatmap): each day colored by its type
const TYPE_NAMES = Object.keys(TID_TYPES) // value 1..6 in the heatmap = index + 1
let tidCals = [] // one heatmap per year shown
let tidPeriod = null

// Biggest square that fits 12 months (about 53 week columns) inside a container
const heatmapCellSize = (container, gutter, domainGutter) => {
  const style = getComputedStyle(container)
  const available = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 40 // day labels
  if (available <= 0) return 12
  const size = Math.floor((available - 11 * domainGutter) / 53 - gutter)
  return Math.max(10, Math.min(size, 24))
}

// All Time: one weekly heatmap (a row per year, a square per Mon-Sun week)
const paintWeeklyHeatmap = () => {
  const weeks = {}
  rides.filter((r) => r.zones).forEach((r) => {
    const w = weekStart(r.date)
    weeks[w] = (weeks[w] || [0, 0, 0]).map((v, i) => v + r.zones[i])
  })
  const years = [...new Set(Object.keys(weeks).map((w) => w.slice(0, 4)))].sort().reverse()
  const box = $('#tid-heatmap')
  if (!years.length) {
    box.innerHTML = '<p class="card-note">No power or heart rate zone data yet.</p>'
    return
  }
  // every Monday that falls in the year = one column
  const mondaysOf = (year) => {
    const out = []
    for (let m = weekStart(`${year}-01-07`); m.startsWith(year); m = addDays(m, 7)) out.push(m)
    return out
  }
  // month names placed over the week where each month starts (using the newest year as the guide)
  const guide = mondaysOf(years[0])
  const heads = MONTHS.map((name, i) => {
    const col = guide.findIndex((m) => Number(m.slice(5, 7)) === i + 1)
    return col === -1 ? '' : `<span style="grid-column:${col + 2} / span 4">${name}</span>`
  }).join('')

  // each year is its own grid row, so 52- and 53-week years both line up from the left
  const rows = years.map((year) => `<div class="tid-weekly"><span class="tid-wk-year">${year}</span>` + mondaysOf(year).map((monday) => {
    const res = weeks[monday] ? classify(weeks[monday]) : null
    const tip = res
      ? `Week of ${fmtDate(monday)}: ${res.type}<br>Easy ${round(res.pct[0])}% / Threshold ${round(res.pct[1])}% / Hard ${round(res.pct[2])}%<br>${round(res.hours, 1)} hrs of zone data`
      : `Week of ${fmtDate(monday)}: no zone data`
    return `<span class="tid-wk${res ? '' : ' empty'}" style="${res ? `background:${TID_TYPES[res.type].color}` : ''}" data-tip="${esc(tip)}"></span>`
  }).join('') + '</div>').join('')

  box.innerHTML = `<div class="tid-weekly tid-weekly-head">${heads}</div>${rows}`
}

// Instant tooltip for the weekly squares, styled like cal-heatmap's daily one
const weekTip = document.createElement('div')
weekTip.id = 'tid-week-tooltip'
document.body.appendChild(weekTip)
document.addEventListener('mouseover', (e) => {
  const square = e.target.closest?.('.tid-wk')
  if (!square) return weekTip.classList.remove('show')
  weekTip.innerHTML = square.dataset.tip
  const r = square.getBoundingClientRect()
  weekTip.style.left = `${r.left + r.width / 2 + window.scrollX}px`
  weekTip.style.top = `${r.top + window.scrollY - 8}px`
  weekTip.classList.add('show')
})

const paintTrainingHeatmap = async (period) => {
  tidPeriod = period
  await Promise.all(tidCals.map((c) => c.destroy()))
  tidCals = []
  const box = $('#tid-heatmap')
  box.classList.toggle('weekly', period.label === 'All Time')

  if (period.label === 'All Time') {
    paintWeeklyHeatmap()
  } else {
    // a single year: daily heatmap, each day colored by that day's training type
    const days = {}
    rides.filter((r) => r.zones && r.date.startsWith(period.label)).forEach((r) => {
      const day = r.date.slice(0, 10)
      days[day] = (days[day] || [0, 0, 0]).map((v, i) => v + r.zones[i])
    })
    const info = {}
    Object.entries(days).forEach(([day, z]) => (info[day] = classify(z)))
    const source = Object.entries(info).map(([day, res]) => ({ date: `${day}T12:00:00`, type: TYPE_NAMES.indexOf(res.type) + 1 }))

    const gutter = 3
    const domainGutter = 10
    const cell = heatmapCellSize($('.tid-cal'), gutter, domainGutter)
    box.innerHTML = '<div id="tid-hm-year"></div>'
    const cal = new CalHeatmap()
    tidCals.push(cal)
    cal.paint(
      {
        itemSelector: '#tid-hm-year',
        data: { source, x: 'date', y: 'type', groupY: 'max' },
        date: { start: new Date(Number(period.label), 0, 1) },
        range: 12,
        domain: { type: 'month', gutter: domainGutter, label: { text: 'MMM', textAlign: 'start', position: 'top' } },
        subDomain: { type: 'ghDay', width: cell, height: cell, gutter, radius: Math.round(cell / 5) },
        scale: {
          color: {
            type: 'ordinal',
            domain: TYPE_NAMES.map((_, n) => n + 1),
            range: TYPE_NAMES.map((name) => TID_TYPES[name].color),
          },
        },
      },
      [
        [Tooltip, {
          text: (date, value, dayjsDate) => {
            const res = info[dayjsDate.format('YYYY-MM-DD')]
            if (!res) return `${dayjsDate.format('LL')}: no zone data`
            return `${dayjsDate.format('LL')}: ${res.type}<br>` +
              `Easy ${round(res.pct[0])}% / Threshold ${round(res.pct[1])}% / Hard ${round(res.pct[2])}%<br>` +
              `${round(res.hours, 1)} hrs of zone data`
          },
        }],
        [CalendarLabel, {
          position: 'left',
          key: 'left',
          text: () => ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'],
          textAlign: 'end',
          width: 30,
          padding: [25, 5, 0, 0],
        }],
      ]
    )
  }

  $('#tid-legend').innerHTML = Object.entries(TID_TYPES).map(([name, { color, about }]) => `
    <div class="tid-chip" title="${esc(about)}"><span class="swatch-dot" style="background:${color}"></span>${name}</div>`).join('')
}

const initTraining = () => {
  const zoneYears = [...new Set(rides.filter((r) => r.zones).map((r) => r.date.slice(0, 4)))].sort().reverse()
  const periods = [
    { label: 'All Time', test: () => true },
    ...zoneYears.map((y) => ({ label: y, test: (r) => r.date.startsWith(y) })),
  ]
  const show = (period) => {
    const list = rides.filter(period.test)
    showTrainingResult(list)
    drawFitness(list)
    paintTrainingHeatmap(period)
  }
  makeChips($('#training-picker'), periods, show)
  show(periods[0])
}


//////// FITNESS & FORM CHART ////////
Chart.defaults.font.family = "'Roboto Mono', monospace"
// labels and grid lines follow the theme (re-run on toggle)
const applyChartTheme = () => {
  Chart.defaults.color = cssVar('--chart-text')
  Chart.defaults.borderColor = cssVar('--chart-grid')
}
applyChartTheme()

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
      line('Form', '#0d4752', shown.map(([, r]) => round(r.ctl - r.atl, 1)), { borderDash: [5, 4] }),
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
// Ride time per day, GitHub style. Lime to slate: one domain stop (minutes) per color, longer rides cap at the darkest.
const HM_COLORS = ['#eef7c8', '#d9f943', '#8bb503', '#363837']
const HM_COLORS_DARK = ['#2f3b1a', '#5f7a00', '#a3c80f', '#d9f943'] // dark mode: more riding = brighter lime
const hmColors = () => (isDark() ? HM_COLORS_DARK : HM_COLORS)
const HM_MINUTES = [0, 40, 80, 150]
let hmCal = null
let hmPeriod = null

const paintHeatmap = async (period) => {
  hmPeriod = period
  // Last 12 Months = rolling year ending this month; a year = Jan to Dec of that year
  let start
  if (period.label === 'Last 12 Months') {
    start = new Date()
    start.setMonth(start.getMonth() - 11)
    start.setDate(1)
  } else {
    start = new Date(Number(period.label), 0, 1)
  }

  const gutter = 3
  const domainGutter = 10
  const cell = heatmapCellSize($('#heatmap-container'), gutter, domainGutter)

  if (hmCal) await hmCal.destroy()
  hmCal = new CalHeatmap()
  hmCal.paint(
    {
      data: {
        source: rides.map((r) => ({ date: r.date, time: Math.floor(r.movingTime / 60) })),
        x: 'date',
        y: 'time',
        groupY: 'sum',
      },
      date: { start },
      range: 12,
      domain: { type: 'month', gutter: domainGutter, label: { text: 'MMM', textAlign: 'start', position: 'top' } },
      subDomain: { type: 'ghDay', width: cell, height: cell, gutter, radius: Math.round(cell / 5) },
      scale: { color: { type: 'linear', range: hmColors(), domain: HM_MINUTES, clamp: true } },
    },
    [
      [Tooltip, { text: (date, time, dayDate) => `${time ? time + ' minutes' : 'No rides'} on ${dayDate.format('LL')}` }],
      [CalendarLabel, {
        position: 'left',
        key: 'left',
        text: () => ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'],
        textAlign: 'end',
        width: 30,
        padding: [25, 5, 0, 0],
      }],
    ]
  ).then(() => {
    // on narrow screens the heatmap scrolls sideways: start at the newest months, like GitHub
    const box = $('#cal-heatmap')
    box.scrollLeft = box.scrollWidth
  })

  // GitHub-style legend: the four colors with their minute stops
  $('#heatmap-legend').innerHTML = `<span>Ride time</span>` +
    hmColors().map((c, i) => `<span class="hm-swatch" style="background:${c}"></span><span>${HM_MINUTES[i]}${i === HM_MINUTES.length - 1 ? '+' : ''}</span>`).join('') +
    `<span>min</span>`
}

// Stepper: [Last 12 Months] [‹] [year] [›]. ‹ goes back a year, › goes forward (past the newest year
// it lands back on Last 12 Months). Clicking the year itself picks that year.
const makeYearStepper = (container, years, onPick) => {
  let mode = 'last' // 'last' or 'year'
  let i = 0 // index into years, 0 = newest
  container.innerHTML = `
    <button type="button" class="chip" data-role="last">Last 12 Months</button>
    <button type="button" class="chip chip-arrow" data-role="older" aria-label="Previous year">‹</button>
    <button type="button" class="chip chip-year" data-role="year"></button>
    <button type="button" class="chip chip-arrow" data-role="newer" aria-label="Next year">›</button>`
  const [lastBtn, olderBtn, yearBtn, newerBtn] = container.querySelectorAll('button')

  const update = () => {
    lastBtn.classList.toggle('active', mode === 'last')
    yearBtn.classList.toggle('active', mode === 'year')
    yearBtn.textContent = years[i]
    olderBtn.disabled = mode === 'year' && i === years.length - 1
    newerBtn.disabled = mode === 'last'
    onPick({ label: mode === 'last' ? 'Last 12 Months' : years[i] })
  }
  lastBtn.addEventListener('click', () => { mode = 'last'; i = 0; update() }) // reset so ‹ starts at the newest year
  yearBtn.addEventListener('click', () => { mode = 'year'; update() })
  olderBtn.addEventListener('click', () => {
    if (mode === 'year') i = Math.min(i + 1, years.length - 1)
    mode = 'year' // from Last 12 Months, ‹ starts at the newest year
    update()
  })
  newerBtn.addEventListener('click', () => {
    if (i === 0) mode = 'last'
    else i -= 1
    update()
  })
  update()
}

const initActivitiesHeatmap = () => {
  const years = [...new Set(rides.map((r) => r.date.slice(0, 4)))].sort().reverse()
  makeYearStepper($('#hm-picker'), years, paintHeatmap)
}


//////// ACTIVITY TABLE (click a header to sort, click again to flip) ////////
// show = what's displayed, key = what it sorts by (raw numbers), num = right-aligned, firstDir = direction on first click
// fixed decimals so a column lines up (48.9 mi / 49.0 mi)
const unit = (v, suffix, decimals = 0) =>
  v == null ? null : `${v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix ? ` ${suffix}` : ''}`
const columns = [
  { label: 'Date', show: (r) => fmtDate(r.date), key: (r) => r.date },
  {
    label: 'Ride', key: (r) => (r.name || '').toLowerCase(), firstDir: 'asc', html: true, cls: 'ride',
    show: (r) => (r.id
      ? `<a href="https://intervals.icu/activities/${esc(r.id)}" target="_blank" rel="noopener">${esc(r.name)}</a>`
      : esc(r.name)),
  },
  { label: 'Time', show: (r) => fmtDuration(r.movingTime), key: (r) => r.movingTime, num: true },
  { label: 'Distance', show: (r) => unit(r.distance * M_TO_MI, 'mi', 1), key: (r) => r.distance, num: true },
  { label: 'Elevation', show: (r) => unit(r.elevation * M_TO_FT, 'ft'), key: (r) => r.elevation, num: true },
  { label: 'Avg Speed', show: (r) => unit(r.avgSpeed * MPS_TO_MPH, 'mph', 1), key: (r) => r.avgSpeed, num: true },
  { label: 'Power', show: (r) => unit(r.avgWatts, 'W'), key: (r) => r.avgWatts, num: true },
  { label: 'NP', show: (r) => unit(r.np, 'W'), key: (r) => r.np, num: true },
  { label: 'Load', show: (r) => unit(r.load, ''), key: (r) => r.load, num: true },
  { label: 'Heart Rate', show: (r) => unit(r.avgHr, 'bpm'), key: (r) => r.avgHr, num: true },
]
let sort = { col: 0, dir: 'desc' } // newest first

const renderTable = () => {
  const { key } = columns[sort.col]
  table.innerHTML = '' // header + rows get rebuilt below
  const sorted = [...rides].sort((a, b) => {
    const x = key(a)
    const y = key(b)
    if (x == null) return 1 // rides with no value always sink to the bottom
    if (y == null) return -1
    const cmp = typeof x === 'string' ? x.localeCompare(y) : x - y
    return sort.dir === 'asc' ? cmp : -cmp
  })

  const head = table.createTHead().insertRow()
  columns.forEach((col, i) => {
    const th = document.createElement('th')
    const active = i === sort.col
    th.innerHTML = `${col.label}<span class="sort-arrow">${active ? (sort.dir === 'asc' ? '↑' : '↓') : ''}</span>`
    th.classList.toggle('sorted', active)
    th.classList.toggle('num', !!col.num)
    if (col.cls) th.classList.add(col.cls)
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
    columns.forEach((col) => {
      const cell = row.insertCell()
      const value = col.show(ride)
      if (col.num) cell.className = 'num'
      if (col.cls) cell.classList.add(col.cls)
      if (value == null || (col.num && col.key(ride) == null)) {
        cell.textContent = '–'
        cell.classList.add('empty')
      } else if (col.html) cell.innerHTML = value
      else cell.textContent = value
    })
  })

  renderCards(sorted)
}


//////// ACTIVITY CARDS (phones; same rides + same sort as the table) ////////
// chips pick a table column to sort by, tapping the active chip flips the direction
const CARD_SORTS = [['Newest', 'Date'], ['Distance', 'Distance'], ['Elevation', 'Elevation'], ['Time', 'Time'],
  ['Load', 'Load'], ['Power', 'NP'], ['Speed', 'Avg Speed']]
  .map(([label, col]) => ({ label, col: columns.findIndex((c) => c.label === col) }))
const CARD_PAGE = 25
let cardsShown = CARD_PAGE

const cardHtml = (r) => {
  const big = [
    ['Distance', unit(r.distance * M_TO_MI, 'mi', 1)],
    ['Elev', unit(r.elevation * M_TO_FT, 'ft')],
    ['Time', fmtDuration(r.movingTime)],
  ]
  const small = [
    [r.avgSpeed == null ? null : (r.avgSpeed * MPS_TO_MPH).toFixed(1), 'mph'],
    [r.avgWatts, 'W'], [r.np, 'W NP'], [r.avgHr, 'bpm'], [r.load, 'load'],
  ].filter(([v]) => v != null)
  const body = `
    <div class="rc-date">${fmtDate(r.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div>
    <div class="rc-name">${esc(r.name)}</div>
    <div class="rc-big">${big.map(([l, v]) => `<div><div class="rc-label">${l}</div><div class="rc-value">${v ?? '–'}</div></div>`).join('')}</div>
    ${small.length ? `<div class="rc-small">${small.map(([v, u]) => `<span><b>${v}</b> ${u}</span>`).join('')}</div>` : ''}`
  return r.id
    ? `<a class="ride-card" href="https://intervals.icu/activities/${esc(r.id)}" target="_blank" rel="noopener">${body}</a>`
    : `<div class="ride-card">${body}</div>`
}

const renderCards = (sorted) => {
  $('#ride-sort').innerHTML = CARD_SORTS.map((s, i) => {
    const on = s.col === sort.col
    return `<button type="button" class="chip${on ? ' active' : ''}" data-i="${i}">${s.label}${on ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>`
  }).join('')
  $('#ride-cards').innerHTML = sorted.slice(0, cardsShown).map(cardHtml).join('')
  $('#ride-more').hidden = cardsShown >= sorted.length
}

$('#ride-sort').addEventListener('click', (e) => {
  const btn = e.target.closest('button')
  if (!btn) return
  const { col } = CARD_SORTS[btn.dataset.i]
  sort = col === sort.col ? { col, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'desc' }
  cardsShown = CARD_PAGE
  renderTable()
})

$('#ride-more').addEventListener('click', () => {
  cardsShown += CARD_PAGE
  renderTable()
})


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
  makeDropdown($('#stats-picker'), periods, showPeriod)
  showPeriod(periods[0])
  showConsistency()
  drawYearOverYear()
  renderTable()

  loading.innerHTML = ''
  route() // paints the heatmap / training charts if we landed on those pages
})


//////// DROPDOWNS: click anywhere else to close ////////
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


//////// LIGHT / DARK MODE (same switch + icons as the portfolio) ////////
// The <head> script already picked the starting theme (saved choice, else system setting).
const themeCheck = $('#theme-check')
const themeImg = $('.toggle-img')
const syncThemeToggle = () => {
  themeCheck.checked = isDark()
  if (!themeImg) return // icon is optional
  themeImg.src = isDark() ? './Assets/dm2.png' : './Assets/lm.png'
  themeImg.alt = isDark() ? 'Switch to light mode' : 'Switch to dark mode'
}

const setTheme = (theme, remember = true) => {
  document.documentElement.dataset.theme = theme
  if (remember) {
    try { localStorage.setItem('theme', theme) } catch (e) {}
  }
  syncThemeToggle()
  // charts and heatmaps get some colors from JS, so redraw them in the new theme
  applyChartTheme()
  if (rides.length) drawYearOverYear()
  fitnessChart?.update()
  if (hmPeriod) paintHeatmap(hmPeriod)
}

themeCheck.addEventListener('change', () => setTheme(themeCheck.checked ? 'dark' : 'light'))
syncThemeToggle()

// If they've never picked one, keep following the system setting live
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  let saved = null
  try { saved = localStorage.getItem('theme') } catch (err) {}
  if (!saved) setTheme(e.matches ? 'dark' : 'light', false)
})


//////// RESIZE: refit the heatmaps ////////
let resizeTimer
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    if (tidPeriod && !views.training.hidden) paintTrainingHeatmap(tidPeriod)
    if (hmPeriod && !views.activities.hidden) paintHeatmap(hmPeriod)
  }, 250)
})


//////// STICKY NAV ////////
const navbar = document.getElementById('navbar')
const sticky = navbar.offsetTop
window.onscroll = () => navbar.classList.toggle('sticky', window.scrollY >= sticky)
