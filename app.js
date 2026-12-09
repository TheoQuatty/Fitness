'use strict';

/* ============================================================
   Daily Tracker: water, supplements, lifts, body weight.
   All data lives in this phone's localStorage.
   ============================================================ */

const STORAGE_KEY = 'tracker.v1';
const SLOTS = [
  ['morning', 'Morning'],
  ['midday', 'Midday'],
  ['evening', 'Evening'],
  ['bedtime', 'Bedtime'],
];
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/* ---------- State ---------- */

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function defaultState() {
  return {
    version: 1,
    settings: { waterGoal: 100, bottles: [8, 16, 32], dayStartHour: 4, restSeconds: 90 },
    supplements: [
      { id: uid(), name: 'Parasite cleanse', dose: '', slot: 'morning', separate: false, gapHours: 2, note: '' },
      { id: uid(), name: 'NAC', dose: '', slot: 'morning', separate: false, gapHours: 2, note: '' },
      { id: uid(), name: 'Creatine', dose: '', slot: 'morning', separate: false, gapHours: 2, note: '' },
      {
        id: uid(), name: 'Bentonite clay', dose: '', slot: 'bedtime', separate: true, gapHours: 2,
        note: 'Take with a full glass of water. Keep apart from other supplements and meds.',
      },
    ],
    days: {},        // 'YYYY-MM-DD' -> { water: [{t, oz}], taken: {suppId: ts}, weight: number }
    workouts: [],    // { id, start, end, exercises: [{ name, sets: [{ w, r, done }] }] }
    activeWorkoutId: null,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const s = JSON.parse(raw);
    const d = defaultState();
    s.settings = Object.assign(d.settings, s.settings || {});
    s.supplements = s.supplements || [];
    s.days = s.days || {};
    s.workouts = s.workouts || [];
    return s;
  } catch (e) {
    console.error('Could not read saved data', e);
    return defaultState();
  }
}

let S = load();

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
}

if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}

/* ---------- Dates ---------- */

// A "day" starts at dayStartHour (default 4 AM) so a 12:30 AM clay dose counts for the night before.
function dayKey(ts = Date.now()) {
  const d = new Date(ts - S.settings.dayStartHour * HOUR);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}
function shiftKey(key, n) {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDate(ts, opts = { month: 'short', day: 'numeric' }) {
  return new Date(ts).toLocaleDateString([], opts);
}
function getDay(key) {
  if (!S.days[key]) S.days[key] = { water: [], taken: {}, weight: null };
  const d = S.days[key];
  d.water = d.water || [];
  d.taken = d.taken || {};
  return d;
}
function peekDay(key) {
  return S.days[key] || { water: [], taken: {}, weight: null };
}

/* ---------- UI state ---------- */

const ui = {
  tab: 'today',
  viewDay: dayKey(),
  progressExercise: null,
};

function $(sel, root = document) { return root.querySelector(sel); }
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function num(v) {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
function round1(n) { return Math.round(n * 10) / 10; }

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- Supplements: spacing rules ---------- */

function allDoses() {
  const out = [];
  for (const k of Object.keys(S.days)) {
    const taken = S.days[k].taken || {};
    for (const id of Object.keys(taken)) out.push({ id, t: taken[id] });
  }
  return out;
}
function suppById(id) { return S.supplements.find((s) => s.id === id); }

// Returns a conflict if taking `supp` at `now` would land inside another item's keep-apart window.
function findConflict(supp, now) {
  let worst = null;
  for (const d of allDoses()) {
    const other = suppById(d.id);
    if (!other || other.id === supp.id) continue;
    if (!supp.separate && !other.separate) continue;
    const gap = Math.max(supp.separate ? supp.gapHours || 2 : 0, other.separate ? other.gapHours || 2 : 0) * HOUR;
    if (d.t <= now && now - d.t < gap) {
      if (!worst || d.t > worst.t) worst = { other, t: d.t, clearAt: d.t + gap };
    }
  }
  return worst;
}

// Active "keep apart" window from an item flagged as separate, if any.
function activeSeparation(now = Date.now()) {
  let best = null;
  for (const d of allDoses()) {
    const s = suppById(d.id);
    if (!s || !s.separate) continue;
    const clearAt = d.t + (s.gapHours || 2) * HOUR;
    if (d.t <= now && now < clearAt && (!best || clearAt > best.clearAt)) best = { supp: s, t: d.t, clearAt };
  }
  return best;
}

/* ---------- Lifts helpers ---------- */

function e1rm(w, r) {
  if (!w || !r) return 0;
  return r === 1 ? w : w * (1 + r / 30); // Epley
}
function activeWorkout() {
  return S.workouts.find((w) => w.id === S.activeWorkoutId) || null;
}
function finishedWorkouts() {
  return S.workouts.filter((w) => w.end).sort((a, b) => b.start - a.start);
}
function doneSets(ex) {
  return ex.sets.filter((s) => s.done && num(s.w) !== null && num(s.r));
}
function sameName(a, b) { return a.trim().toLowerCase() === b.trim().toLowerCase(); }

function lastSession(name, beforeTs) {
  for (const w of finishedWorkouts()) {
    if (w.start >= beforeTs) continue;
    const ex = w.exercises.find((e) => sameName(e.name, name));
    if (ex && doneSets(ex).length) return { workout: w, ex };
  }
  return null;
}
function bestE1Before(name, beforeTs) {
  let best = 0;
  for (const w of S.workouts) {
    if (!w.end || w.start >= beforeTs) continue;
    for (const ex of w.exercises) {
      if (!sameName(ex.name, name)) continue;
      for (const s of doneSets(ex)) best = Math.max(best, e1rm(num(s.w), num(s.r)));
    }
  }
  return best;
}
function exerciseNames() {
  const seen = new Map();
  for (const w of finishedWorkouts()) {
    for (const ex of w.exercises) {
      const k = ex.name.trim().toLowerCase();
      if (!seen.has(k) && doneSets(ex).length) seen.set(k, ex.name.trim());
    }
  }
  return [...seen.values()];
}
const COMMON_LIFTS = [
  'Bench Press', 'Squat', 'Deadlift', 'Overhead Press', 'Barbell Row', 'Pull-up', 'Incline Dumbbell Press',
  'Romanian Deadlift', 'Leg Press', 'Lat Pulldown', 'Dumbbell Curl', 'Tricep Pushdown', 'Lateral Raise',
  'Hip Thrust', 'Seated Cable Row', 'Dip',
];
function setsSummary(ex) {
  const sets = doneSets(ex);
  if (!sets.length) return 'no sets';
  // Group identical consecutive sets: 185×8 ×3
  const parts = [];
  for (const s of sets) {
    const label = `${num(s.w)}×${num(s.r)}`;
    const last = parts[parts.length - 1];
    if (last && last.label === label) last.n++;
    else parts.push({ label, n: 1 });
  }
  return parts.map((p) => (p.n > 1 ? `${p.label} ×${p.n}` : p.label)).join(', ');
}

/* ---------- Rendering ---------- */

function render() {
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const showDayNav = ui.tab === 'today';
  document.querySelectorAll('.topbar .icon-btn').forEach((b) => b.classList.toggle('hidden', !showDayNav));

  const today = dayKey();
  ui.lastToday = today;
  const titles = { lifts: 'Lifts', progress: 'Progress', settings: 'Settings' };
  if (ui.tab === 'today') {
    const diff = Math.round((keyToDate(today) - keyToDate(ui.viewDay)) / DAY);
    $('#title-main').textContent = diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : fmtDate(keyToDate(ui.viewDay), { weekday: 'long' });
    $('#title-sub').textContent = fmtDate(keyToDate(ui.viewDay), { weekday: 'short', month: 'short', day: 'numeric' });
    $('[data-action="day-next"]').disabled = ui.viewDay >= today;
  } else {
    $('#title-main').textContent = titles[ui.tab];
    $('#title-sub').textContent = '';
  }

  const view = $('#view');
  if (ui.tab === 'today') view.innerHTML = renderToday();
  else if (ui.tab === 'lifts') view.innerHTML = renderLifts();
  else if (ui.tab === 'progress') { view.innerHTML = renderProgress(); bindCharts(); }
  else view.innerHTML = renderSettings();
}

/* ----- Today ----- */

function renderToday() {
  const key = ui.viewDay;
  const isToday = key === dayKey();
  const day = peekDay(key);
  return renderWater(day) + renderSupplements(day, isToday) + renderWeight(day, key) + (isToday ? renderWorkoutShortcut() : '');
}

function renderWater(day) {
  const goal = S.settings.waterGoal || 100;
  const total = day.water.reduce((a, w) => a + w.oz, 0);
  const pct = Math.min(1, total / goal);
  const r = 48, c = 2 * Math.PI * r;
  const last = day.water[day.water.length - 1];
  const buttons = S.settings.bottles.map((oz) => `<button class="btn" data-action="water-add" data-oz="${oz}">+${oz} oz</button>`).join('');
  return `
  <section class="card">
    <h2>Water <span class="count">${last ? 'last ' + fmtTime(last.t) : ''}</span></h2>
    <div class="water">
      <svg class="ring ${total >= goal ? 'done' : ''}" viewBox="0 0 112 112" role="img" aria-label="${total} of ${goal} ounces">
        <circle class="track" cx="56" cy="56" r="${r}" fill="none" stroke-width="10"/>
        <circle class="fill" cx="56" cy="56" r="${r}" fill="none" stroke-width="10" stroke-linecap="round"
          stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}" transform="rotate(-90 56 56)"/>
        <text x="56" y="56" text-anchor="middle" font-size="22" font-weight="700">${round1(total)}</text>
        <text class="sub" x="56" y="74" text-anchor="middle">of ${goal} oz</text>
      </svg>
      <div class="water-buttons">
        ${buttons}
        <button class="btn" data-action="water-custom">Other…</button>
        ${day.water.length ? '<button class="btn" data-action="water-undo">Undo last</button>' : ''}
      </div>
    </div>
  </section>`;
}

function renderSupplements(day, isToday) {
  const supps = S.supplements;
  if (!supps.length) {
    return `<section class="card"><h2>Supplements</h2><div class="empty">No supplements yet. Add them in Settings.</div></section>`;
  }
  const takenCount = supps.filter((s) => day.taken[s.id]).length;
  let banner = '';
  if (isToday) {
    const sep = activeSeparation();
    if (sep) {
      banner = `<div class="banner"><strong>${esc(sep.supp.name)}</strong> taken at ${fmtTime(sep.t)}. Hold other supplements until <strong>${fmtTime(sep.clearAt)}</strong>.</div>`;
    }
  }
  let groups = '';
  for (const [slot, label] of SLOTS) {
    const items = supps.filter((s) => s.slot === slot);
    if (!items.length) continue;
    groups += `<h3>${label}</h3>` + items.map((s) => {
      const t = day.taken[s.id];
      const meta = [s.dose ? esc(s.dose) : '', t ? 'Taken ' + fmtTime(t) : ''].filter(Boolean).join(' · ');
      return `
      <button class="supp ${t ? 'taken' : ''}" data-action="supp-toggle" data-id="${s.id}" aria-pressed="${!!t}">
        <span class="check">${t ? '✓' : ''}</span>
        <span>
          <span class="supp-name">${esc(s.name)}</span>${s.separate ? `<span class="tag">${s.gapHours || 2}h apart</span>` : ''}
          ${meta ? `<div class="muted small">${meta}</div>` : ''}
          ${s.note && !t ? `<div class="muted small">${esc(s.note)}</div>` : ''}
        </span>
      </button>`;
    }).join('');
  }
  return `
  <section class="card">
    <h2>Supplements <span class="count">${takenCount}/${supps.length}</span></h2>
    ${banner}
    ${groups}
  </section>`;
}

function weightSeries() {
  return Object.keys(S.days)
    .filter((k) => S.days[k].weight)
    .sort()
    .map((k) => ({ key: k, x: keyToDate(k).getTime(), y: S.days[k].weight }));
}
function rollingAvg(series, endKey, days = 7) {
  const end = keyToDate(endKey).getTime();
  const pts = series.filter((p) => p.x <= end && p.x > end - days * DAY);
  if (!pts.length) return null;
  return pts.reduce((a, p) => a + p.y, 0) / pts.length;
}

function renderWeight(day, key) {
  const series = weightSeries();
  const avg = rollingAvg(series, key);
  const prev = series.filter((p) => p.key < key).pop();
  let info = '';
  if (day.weight) {
    const bits = [];
    if (prev) {
      const d = round1(day.weight - prev.y);
      bits.push(`${d > 0 ? '+' : ''}${d} lb vs ${fmtDate(prev.x)}`);
    }
    if (avg) bits.push(`7-day avg ${round1(avg)} lb`);
    info = `<div class="muted small" style="margin-top:6px">${bits.join(' · ')}</div>`;
  }
  return `
  <section class="card">
    <h2>Body weight <span class="count">${day.weight ? day.weight + ' lb' : ''}</span></h2>
    <form class="row" data-form="weight">
      <input type="number" name="weight" inputmode="decimal" step="0.1" min="50" max="700" placeholder="lb" value="${day.weight || ''}" aria-label="Body weight in pounds">
      <button class="btn primary" type="submit">${day.weight ? 'Update' : 'Save'}</button>
    </form>
    ${info}
  </section>`;
}

function renderWorkoutShortcut() {
  const w = activeWorkout();
  if (w) {
    return `<section class="card"><h2>Workout in progress</h2>
      <div class="muted small" style="margin-bottom:10px">Started ${fmtTime(w.start)} · ${w.exercises.length} exercise${w.exercises.length === 1 ? '' : 's'}</div>
      <button class="btn primary block" data-tab-go="lifts">Continue workout</button></section>`;
  }
  const last = finishedWorkouts()[0];
  return `<section class="card"><h2>Workout</h2>
    ${last ? `<div class="muted small" style="margin-bottom:10px">Last: ${fmtDate(last.start, { weekday: 'short', month: 'short', day: 'numeric' })}, ${last.exercises.map((e) => esc(e.name)).join(', ')}</div>` : ''}
    <button class="btn primary block" data-action="workout-start">Start workout</button></section>`;
}

/* ----- Lifts ----- */

function renderLifts() {
  const w = activeWorkout();
  return (w ? renderActiveWorkout(w) : `<section class="card"><button class="btn primary block" data-action="workout-start">Start workout</button></section>`) + renderHistory();
}

function renderActiveWorkout(w) {
  const names = [...new Set([...exerciseNames(), ...COMMON_LIFTS])];
  const exHtml = w.exercises.map((ex, i) => {
    const last = lastSession(ex.name, w.start);
    const bestBefore = bestE1Before(ex.name, w.start);
    let runningBest = bestBefore;
    const rows = ex.sets.map((s, j) => {
      let pr = '';
      if (s.done) {
        const v = e1rm(num(s.w), num(s.r));
        if (v > runningBest && bestBefore > 0) { pr = '<span class="pr">PR</span>'; }
        runningBest = Math.max(runningBest, v);
      }
      return `
      <div class="set-row">
        <span class="num">${j + 1}${pr ? '<br>' + pr : ''}</span>
        <input type="number" inputmode="decimal" step="any" value="${s.w ?? ''}" placeholder="lb" data-field="w" data-ex="${i}" data-set="${j}" aria-label="Weight, set ${j + 1}">
        <input type="number" inputmode="numeric" step="1" value="${s.r ?? ''}" placeholder="reps" data-field="r" data-ex="${i}" data-set="${j}" aria-label="Reps, set ${j + 1}">
        <button class="done-btn ${s.done ? 'on' : ''}" data-action="set-done" data-ex="${i}" data-set="${j}" aria-label="Mark set ${j + 1} done">✓</button>
        <button class="x-btn" data-action="set-del" data-ex="${i}" data-set="${j}" aria-label="Delete set ${j + 1}">×</button>
      </div>`;
    }).join('');
    return `
    <div class="exercise">
      <div class="ex-head">
        <span class="ex-name">${esc(ex.name)}</span>
        <span class="spacer"></span>
        <button class="btn small danger" data-action="ex-del" data-ex="${i}">Remove</button>
      </div>
      <div class="last-time">${last ? `Last time (${fmtDate(last.workout.start)}): ${setsSummary(last.ex)}` : 'First time logging this one'}${bestBefore ? ` · best est. 1RM ${Math.round(bestBefore)}` : ''}</div>
      ${ex.sets.length ? '<div class="set-head"><span>Set</span><span>lb</span><span>Reps</span><span>Done</span><span></span></div>' : ''}
      ${rows}
      <button class="btn small" data-action="set-add" data-ex="${i}">+ Add set</button>
    </div>`;
  }).join('');

  const mins = Math.max(0, Math.round((Date.now() - w.start) / 60000));
  return `
  <section class="card">
    <h2>Current workout <span class="count">${fmtTime(w.start)} · ${mins} min</span></h2>
    ${exHtml || '<div class="empty">Add your first exercise below.</div>'}
    <form class="row" data-form="add-exercise" style="margin-top:14px">
      <input type="text" name="exname" list="exercise-list" placeholder="Add exercise (e.g. Bench Press)" autocomplete="off" aria-label="Exercise name">
      <button class="btn primary" type="submit">Add</button>
    </form>
    <datalist id="exercise-list">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
    <div class="row" style="margin-top:14px">
      <button class="btn danger" data-action="workout-discard">Discard</button>
      <span class="spacer"></span>
      <button class="btn primary" data-action="workout-finish">Finish workout</button>
    </div>
  </section>`;
}

function renderHistory() {
  const list = finishedWorkouts().slice(0, 30);
  if (!list.length) return `<section class="card"><h2>History</h2><div class="empty">Finished workouts will show up here.</div></section>`;
  const items = list.map((w) => {
    const mins = Math.round((w.end - w.start) / 60000);
    let volume = 0;
    let prs = 0;
    for (const ex of w.exercises) {
      const before = bestE1Before(ex.name, w.start);
      let best = before;
      for (const s of doneSets(ex)) {
        volume += num(s.w) * num(s.r);
        const v = e1rm(num(s.w), num(s.r));
        if (v > best && before > 0) { prs++; }
        best = Math.max(best, v);
      }
    }
    return `
    <details class="history">
      <summary>
        <div class="row"><strong>${fmtDate(w.start, { weekday: 'short', month: 'short', day: 'numeric' })}</strong>
          <span class="spacer"></span><span class="muted small">${mins} min · ${Math.round(volume).toLocaleString()} lb${prs ? ` · <span class="pr">${prs} PR</span>` : ''}</span></div>
        <div class="muted small">${w.exercises.map((e) => esc(e.name)).join(', ')}</div>
      </summary>
      ${w.exercises.map((e) => `<div class="history-ex"><strong>${esc(e.name)}</strong>: ${setsSummary(e)}</div>`).join('')}
      <div class="row" style="margin-top:8px">
        <button class="btn small" data-action="workout-repeat" data-id="${w.id}">Repeat this workout</button>
        <span class="spacer"></span>
        <button class="btn small danger" data-action="workout-delete" data-id="${w.id}">Delete</button>
      </div>
    </details>`;
  }).join('');
  return `<section class="card"><h2>History</h2>${items}</section>`;
}

/* ----- Progress ----- */

const chartData = {};

function renderProgress() {
  return renderLiftProgress() + renderWeightProgress() + renderWeek();
}

function liftSeries(name) {
  const pts = [];
  for (const w of [...finishedWorkouts()].reverse()) {
    let best = null;
    for (const ex of w.exercises) {
      if (!sameName(ex.name, name)) continue;
      for (const s of doneSets(ex)) {
        const v = e1rm(num(s.w), num(s.r));
        if (!best || v > best.v) best = { v, w: num(s.w), r: num(s.r) };
      }
    }
    if (best) pts.push({ x: w.start, y: Math.round(best.v), tip: `${fmtDate(w.start)}: est. 1RM <b>${Math.round(best.v)} lb</b><br>best set ${best.w}×${best.r}` });
  }
  return pts;
}

function renderLiftProgress() {
  const names = exerciseNames();
  if (!names.length) return `<section class="card"><h2>Lift progress</h2><div class="empty">Finish a workout to see your progress here.</div></section>`;
  if (!ui.progressExercise || !names.some((n) => sameName(n, ui.progressExercise))) ui.progressExercise = names[0];
  const pts = liftSeries(ui.progressExercise);
  chartData.lift = { points: pts, unit: 'lb' };
  const first = pts[0], last = pts[pts.length - 1];
  const best = Math.max(...pts.map((p) => p.y));
  const change = last.y - first.y;
  return `
  <section class="card">
    <h2>Lift progress</h2>
    <select data-action="progress-exercise" aria-label="Exercise">
      ${names.map((n) => `<option ${sameName(n, ui.progressExercise) ? 'selected' : ''}>${esc(n)}</option>`).join('')}
    </select>
    <div class="stats" style="margin-top:10px">
      <div class="stat"><div class="v">${last.y}</div><div class="k">Latest est. 1RM</div></div>
      <div class="stat"><div class="v">${best}</div><div class="k">Best est. 1RM</div></div>
      <div class="stat"><div class="v">${change > 0 ? '+' : ''}${change}</div><div class="k">Since ${fmtDate(first.x)}</div></div>
    </div>
    ${pts.length > 1 ? '<div class="chart" data-chart="lift"></div>' : '<div class="muted small">Log this lift again to start a trend line.</div>'}
    <div class="muted small" style="margin-top:6px">Estimated 1-rep max from your best set each session (Epley formula).</div>
  </section>`;
}

function renderWeightProgress() {
  const series = weightSeries().slice(-90);
  if (series.length < 2) {
    return `<section class="card"><h2>Body weight</h2><div class="empty">Log your weight on the Today tab for a few days to see a trend.</div></section>`;
  }
  const avg = series.map((p) => ({ x: p.x, y: round1(rollingAvg(series, p.key)) }));
  series.forEach((p, i) => { p.tip = `${fmtDate(p.x)}: <b>${p.y} lb</b><br>7-day avg ${avg[i].y} lb`; });
  chartData.weight = { points: series, avg, unit: 'lb' };
  return `
  <section class="card">
    <h2>Body weight <span class="count">last ${series.length} weigh-ins</span></h2>
    <div class="legend"><span><i style="background:var(--text-secondary)"></i>Daily</span><span><i class="line" style="background:var(--accent)"></i>7-day average</span></div>
    <div class="chart" data-chart="weight"></div>
  </section>`;
}

function renderWeek() {
  const goal = S.settings.waterGoal || 100;
  const total = S.supplements.length;
  let rows = '';
  let suppTaken = 0, suppDue = 0, waterHit = 0;
  for (let i = 6; i >= 0; i--) {
    const k = shiftKey(dayKey(), -i);
    const d = peekDay(k);
    const water = d.water.reduce((a, w) => a + w.oz, 0);
    const taken = S.supplements.filter((s) => d.taken[s.id]).length;
    suppTaken += taken; suppDue += total;
    if (water >= goal) waterHit++;
    rows += `<tr><td>${fmtDate(keyToDate(k), { weekday: 'short' })}</td>
      <td class="${water >= goal ? 'ok' : ''}">${Math.round(water)} oz${water >= goal ? ' ✓' : ''}</td>
      <td class="${total && taken === total ? 'ok' : ''}">${taken}/${total}${total && taken === total ? ' ✓' : ''}</td>
      <td>${d.weight || '–'}</td></tr>`;
  }
  const pct = suppDue ? Math.round((suppTaken / suppDue) * 100) : 0;
  return `
  <section class="card">
    <h2>Last 7 days</h2>
    <div class="stats">
      <div class="stat"><div class="v">${waterHit}/7</div><div class="k">Water goal days</div></div>
      <div class="stat"><div class="v">${pct}%</div><div class="k">Supplements taken</div></div>
      <div class="stat"><div class="v">${finishedWorkouts().filter((w) => w.start > Date.now() - 7 * DAY).length}</div><div class="k">Workouts</div></div>
    </div>
    <table class="week"><thead><tr><th>Day</th><th>Water</th><th>Supps</th><th>Weight</th></tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

/* ----- Charts (hand-rolled SVG, one y-axis, hover/tap tooltip) ----- */

function niceTicks(min, max, count = 4) {
  if (min === max) { min -= 5; max += 5; }
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

function drawChart(el, { points, avg, unit }) {
  const W = 340, H = 190, L = 36, R = 44, T = 10, B = 24;
  const lineSeries = avg || points;
  const ys = points.map((p) => p.y).concat(avg ? avg.map((p) => p.y) : []);
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  const yMin = ticks[0], yMax = ticks[ticks.length - 1];
  const xMin = points[0].x, xMax = points[points.length - 1].x;
  const sx = (x) => L + (xMax === xMin ? (W - L - R) / 2 : ((x - xMin) / (xMax - xMin)) * (W - L - R));
  const sy = (y) => T + (1 - (y - yMin) / (yMax - yMin || 1)) * (H - T - B);

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Trend chart">`;
  for (const t of ticks) {
    svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(t)}" y2="${sy(t)}"/>`;
    svg += `<text class="axis-label" x="${L - 6}" y="${sy(t) + 3}" text-anchor="end">${t}</text>`;
  }
  svg += `<text class="axis-label" x="${L}" y="${H - 6}">${fmtDate(xMin)}</text>`;
  svg += `<text class="axis-label" x="${W - R}" y="${H - 6}" text-anchor="end">${fmtDate(xMax)}</text>`;
  if (avg) for (const p of points) svg += `<circle class="dot raw" cx="${sx(p.x)}" cy="${sy(p.y)}" r="3"/>`;
  svg += `<path class="line" d="${lineSeries.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('')}"/>`;
  if (!avg) for (const p of points) svg += `<circle class="dot" cx="${sx(p.x)}" cy="${sy(p.y)}" r="4"/>`;
  const end = lineSeries[lineSeries.length - 1];
  svg += `<text class="end-label" x="${sx(end.x) + 8}" y="${sy(end.y) + 4}">${end.y}</text>`;
  svg += `<line class="cross" y1="${T}" y2="${H - B}" x1="-10" x2="-10" visibility="hidden"/>`;
  svg += `<circle class="hl" r="5" cx="-10" cy="-10" visibility="hidden"/>`;
  svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="transparent" class="hit"/>`;
  svg += `</svg><div class="tooltip" hidden></div>`;
  el.innerHTML = svg;

  const svgEl = el.querySelector('svg');
  const tip = el.querySelector('.tooltip');
  const cross = el.querySelector('.cross');
  const hl = el.querySelector('.hl');
  function show(evt) {
    const rect = svgEl.getBoundingClientRect();
    const x = ((evt.clientX - rect.left) / rect.width) * W;
    let best = points[0];
    for (const p of points) if (Math.abs(sx(p.x) - x) < Math.abs(sx(best.x) - x)) best = p;
    const px = sx(best.x), py = sy(best.y);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    hl.setAttribute('cx', px); hl.setAttribute('cy', py); hl.setAttribute('visibility', 'visible');
    tip.innerHTML = best.tip || `${fmtDate(best.x)}: ${best.y} ${unit}`;
    tip.hidden = false;
    const left = Math.min(Math.max((px / W) * rect.width, 70), rect.width - 70);
    tip.style.left = left + 'px';
    tip.style.top = Math.max((py / H) * rect.height - 10, 30) + 'px';
  }
  function hide() {
    tip.hidden = true;
    cross.setAttribute('visibility', 'hidden');
    hl.setAttribute('visibility', 'hidden');
  }
  svgEl.addEventListener('pointermove', show);
  svgEl.addEventListener('pointerdown', show);
  svgEl.addEventListener('pointerleave', hide);
}

function bindCharts() {
  document.querySelectorAll('[data-chart]').forEach((el) => {
    const data = chartData[el.dataset.chart];
    if (data && data.points.length > 1) drawChart(el, data);
  });
}

/* ----- Settings ----- */

function renderSettings() {
  const st = S.settings;
  const supps = S.supplements.map((s, i) => `
    <div class="supp-edit">
      <label class="field"><span>Name</span><input type="text" value="${esc(s.name)}" data-supp="${i}" data-key="name"></label>
      <div class="grid2">
        <label class="field"><span>Dose</span><input type="text" value="${esc(s.dose)}" placeholder="e.g. 5 g" data-supp="${i}" data-key="dose"></label>
        <label class="field"><span>When</span><select data-supp="${i}" data-key="slot">
          ${SLOTS.map(([v, l]) => `<option value="${v}" ${s.slot === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
      </div>
      <label class="field"><span>Note</span><input type="text" value="${esc(s.note)}" placeholder="optional reminder" data-supp="${i}" data-key="note"></label>
      <div class="row">
        <label class="check-label"><input type="checkbox" ${s.separate ? 'checked' : ''} data-supp="${i}" data-key="separate"> Keep apart from others</label>
        <span class="spacer"></span>
        ${s.separate ? `<input type="number" style="width:70px" min="0.5" step="0.5" value="${s.gapHours || 2}" data-supp="${i}" data-key="gapHours" aria-label="Hours apart"><span class="muted small">hrs</span>` : ''}
      </div>
      <div class="row" style="margin-top:6px">
        <button class="btn small" data-action="supp-move" data-i="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn small" data-action="supp-move" data-i="${i}" data-dir="1" ${i === S.supplements.length - 1 ? 'disabled' : ''}>↓</button>
        <span class="spacer"></span>
        <button class="btn small danger" data-action="supp-delete" data-i="${i}">Delete</button>
      </div>
    </div>`).join('');

  return `
  <section class="card">
    <h2>Water</h2>
    <div class="grid2">
      <label class="field"><span>Daily goal (oz)</span><input type="number" inputmode="numeric" value="${st.waterGoal}" data-setting="waterGoal"></label>
      <label class="field"><span>Quick-add sizes (oz)</span><input type="text" value="${st.bottles.join(', ')}" data-setting="bottles"></label>
    </div>
  </section>

  <section class="card">
    <h2>Supplements</h2>
    <p class="muted small" style="margin-top:0">"Keep apart" items (like bentonite clay) warn you if anything else is taken too close to them.</p>
    ${supps}
    <button class="btn block" data-action="supp-add">+ Add supplement</button>
  </section>

  <section class="card">
    <h2>Workouts & days</h2>
    <div class="grid2">
      <label class="field"><span>Rest timer (seconds)</span><input type="number" inputmode="numeric" value="${st.restSeconds}" data-setting="restSeconds"></label>
      <label class="field"><span>New day starts at (hour)</span><input type="number" inputmode="numeric" min="0" max="11" value="${st.dayStartHour}" data-setting="dayStartHour"></label>
    </div>
    <p class="muted small" style="margin:0">A dose taken after midnight but before this hour counts for the night before.</p>
  </section>

  <section class="card">
    <h2>Your data</h2>
    <p class="muted small" style="margin-top:0">Everything is stored on this phone only. Export a backup now and then, or to move to a new phone.</p>
    <div class="row wrap">
      <button class="btn" data-action="export">Export backup</button>
      <label class="btn" style="display:inline-flex;align-items:center">Import backup<input type="file" accept="application/json,.json" data-action="import" hidden></label>
      <span class="spacer"></span>
      <button class="btn danger" data-action="reset">Erase all</button>
    </div>
  </section>`;
}

/* ---------- Actions ---------- */

function addWater(oz) {
  const day = getDay(ui.viewDay);
  day.water.push({ t: ui.viewDay === dayKey() ? Date.now() : keyToDate(ui.viewDay).getTime(), oz });
  save();
  render();
  const goal = S.settings.waterGoal;
  const total = day.water.reduce((a, w) => a + w.oz, 0);
  if (total >= goal && total - oz < goal) toast('Water goal hit 💧');
}

function toggleSupp(id) {
  const supp = suppById(id);
  const day = getDay(ui.viewDay);
  if (day.taken[id]) {
    delete day.taken[id];
  } else {
    const isToday = ui.viewDay === dayKey();
    const now = Date.now();
    if (isToday) {
      const c = findConflict(supp, now);
      if (c) {
        const msg = supp.separate
          ? `You took ${c.other.name} at ${fmtTime(c.t)}. ${supp.name} should be ${supp.gapHours || 2} h apart, so it's clear at ${fmtTime(c.clearAt)}.\n\nMark it taken anyway?`
          : `${c.other.name} was taken at ${fmtTime(c.t)}. Keep other supplements apart until ${fmtTime(c.clearAt)}.\n\nMark ${supp.name} taken anyway?`;
        if (!confirm(msg)) return;
      }
    }
    day.taken[id] = isToday ? now : keyToDate(ui.viewDay).getTime();
    if (supp.separate && isToday) {
      toast(`Others clear at ${fmtTime(now + (supp.gapHours || 2) * HOUR)}. Drink some water!`);
    }
  }
  save();
  render();
}

function startWorkout(template) {
  if (activeWorkout()) { ui.tab = 'lifts'; render(); return; }
  const w = { id: uid(), start: Date.now(), end: null, exercises: [] };
  if (template) {
    w.exercises = template.exercises.map((e) => ({
      name: e.name,
      sets: doneSets(e).map((s) => ({ w: num(s.w), r: num(s.r), done: false })),
    }));
  }
  S.workouts.push(w);
  S.activeWorkoutId = w.id;
  save();
  ui.tab = 'lifts';
  render();
}

function addExercise(name) {
  const w = activeWorkout();
  name = name.trim();
  if (!w || !name) return;
  const known = exerciseNames().concat(COMMON_LIFTS).find((n) => sameName(n, name));
  if (known) name = known;
  const last = lastSession(name, w.start);
  const sets = last
    ? doneSets(last.ex).map((s) => ({ w: num(s.w), r: num(s.r), done: false }))
    : [{ w: '', r: '', done: false }];
  w.exercises.push({ name, sets });
  save();
  render();
}

function finishWorkout() {
  const w = activeWorkout();
  if (!w) return;
  w.exercises.forEach((ex) => { ex.sets = ex.sets.filter((s) => s.done); });
  w.exercises = w.exercises.filter((ex) => ex.sets.length);
  if (!w.exercises.length) {
    if (!confirm('No sets are marked done. Discard this workout?')) return;
    S.workouts = S.workouts.filter((x) => x.id !== w.id);
  } else {
    w.end = Date.now();
  }
  S.activeWorkoutId = null;
  stopRest();
  save();
  render();
  if (w.end) toast('Workout saved 💪');
}

/* Rest timer */
let restEnd = null, restTick = null;
function startRest() {
  restEnd = Date.now() + (S.settings.restSeconds || 90) * 1000;
  $('#rest-bar').hidden = false;
  $('#rest-bar').classList.remove('over');
  clearInterval(restTick);
  restTick = setInterval(updateRest, 250);
  updateRest();
}
function updateRest() {
  const left = Math.round((restEnd - Date.now()) / 1000);
  const bar = $('#rest-bar');
  if (left <= 0) {
    if (!bar.classList.contains('over')) {
      bar.classList.add('over');
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
    $('#rest-time').textContent = 'Go!';
    if (left < -30) stopRest();
    return;
  }
  $('#rest-time').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
function stopRest() {
  clearInterval(restTick);
  restEnd = null;
  $('#rest-bar').hidden = true;
}

function exportData() {
  const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `tracker-backup-${dayKey()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || !Array.isArray(data.supplements) || typeof data.days !== 'object') throw new Error('bad file');
      if (!confirm('Replace everything on this phone with this backup?')) return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      S = load();
      render();
      toast('Backup restored');
    } catch (e) {
      alert("That file doesn't look like a tracker backup.");
    }
  };
  reader.readAsText(file);
}

/* ---------- Event wiring ---------- */

document.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    ui.tab = tabBtn.dataset.tab;
    if (ui.tab === 'today') ui.viewDay = dayKey();
    render();
    window.scrollTo(0, 0);
    return;
  }
  const go = e.target.closest('[data-tab-go]');
  if (go) { ui.tab = go.dataset.tabGo; render(); window.scrollTo(0, 0); return; }

  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
  const a = el.dataset.action;
  const w = activeWorkout();
  const ex = el.dataset.ex !== undefined && w ? w.exercises[+el.dataset.ex] : null;

  switch (a) {
    case 'day-prev': ui.viewDay = shiftKey(ui.viewDay, -1); render(); break;
    case 'day-next': if (ui.viewDay < dayKey()) { ui.viewDay = shiftKey(ui.viewDay, 1); render(); } break;
    case 'water-add': addWater(+el.dataset.oz); break;
    case 'water-custom': {
      const v = num(prompt('How many ounces?', ''));
      if (v) addWater(v);
      break;
    }
    case 'water-undo': getDay(ui.viewDay).water.pop(); save(); render(); break;
    case 'supp-toggle': toggleSupp(el.dataset.id); break;
    case 'workout-start': startWorkout(); break;
    case 'workout-repeat': startWorkout(S.workouts.find((x) => x.id === el.dataset.id)); break;
    case 'workout-finish': finishWorkout(); break;
    case 'workout-discard':
      if (confirm('Discard this workout? Nothing from it will be saved.')) {
        S.workouts = S.workouts.filter((x) => x.id !== S.activeWorkoutId);
        S.activeWorkoutId = null;
        stopRest(); save(); render();
      }
      break;
    case 'workout-delete':
      if (confirm('Delete this workout from your history?')) {
        S.workouts = S.workouts.filter((x) => x.id !== el.dataset.id);
        save(); render();
      }
      break;
    case 'set-add': {
      const prev = ex.sets[ex.sets.length - 1];
      ex.sets.push({ w: prev ? prev.w : '', r: prev ? prev.r : '', done: false });
      save(); render();
      break;
    }
    case 'set-done': {
      const s = ex.sets[+el.dataset.set];
      if (!s.done && (num(s.w) === null || !num(s.r))) { toast('Enter weight and reps first'); break; }
      s.done = !s.done;
      save(); render();
      if (s.done) startRest();
      break;
    }
    case 'set-del': ex.sets.splice(+el.dataset.set, 1); save(); render(); break;
    case 'ex-del':
      if (confirm(`Remove ${ex.name} from this workout?`)) { w.exercises.splice(+el.dataset.ex, 1); save(); render(); }
      break;
    case 'rest-add': restEnd += +el.dataset.sec * 1000; $('#rest-bar').classList.remove('over'); updateRest(); break;
    case 'rest-skip': stopRest(); break;
    case 'supp-add':
      S.supplements.push({ id: uid(), name: 'New supplement', dose: '', slot: 'morning', separate: false, gapHours: 2, note: '' });
      save(); render();
      break;
    case 'supp-delete': {
      const s = S.supplements[+el.dataset.i];
      if (confirm(`Delete ${s.name}? Past check-offs stay in your history.`)) { S.supplements.splice(+el.dataset.i, 1); save(); render(); }
      break;
    }
    case 'supp-move': {
      const i = +el.dataset.i, j = i + +el.dataset.dir;
      [S.supplements[i], S.supplements[j]] = [S.supplements[j], S.supplements[i]];
      save(); render();
      break;
    }
    case 'export': exportData(); break;
    case 'reset':
      if (confirm('Erase ALL data on this phone? Export a backup first if you want to keep it.') && confirm('Really erase everything?')) {
        S = defaultState(); save(); render(); toast('All data erased');
      }
      break;
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  // Set inputs in the active workout
  if (t.dataset.field) {
    const w = activeWorkout();
    if (!w) return;
    const s = w.exercises[+t.dataset.ex].sets[+t.dataset.set];
    s[t.dataset.field] = num(t.value) ?? '';
    save();
    return;
  }
  if (t.dataset.action === 'progress-exercise') { ui.progressExercise = t.value; render(); return; }
  if (t.dataset.action === 'import') { if (t.files[0]) importData(t.files[0]); t.value = ''; return; }
  if (t.dataset.supp !== undefined) {
    const s = S.supplements[+t.dataset.supp];
    const k = t.dataset.key;
    if (k === 'separate') s.separate = t.checked;
    else if (k === 'gapHours') s.gapHours = num(t.value) || 2;
    else s[k] = t.value.trim();
    save();
    if (k === 'separate') render();
    return;
  }
  if (t.dataset.setting) {
    const k = t.dataset.setting;
    if (k === 'bottles') {
      const list = t.value.split(/[,\s]+/).map(num).filter((n) => n && n > 0).slice(0, 4);
      if (list.length) S.settings.bottles = list;
    } else {
      const v = num(t.value);
      if (v !== null && v >= 0) S.settings[k] = k === 'dayStartHour' ? Math.min(11, Math.round(v)) : v;
    }
    save();
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.form === 'weight') {
    const v = num(form.elements.namedItem('weight').value);
    if (!v) return;
    getDay(ui.viewDay).weight = round1(v);
    save(); render();
    toast('Weight saved');
  } else if (form.dataset.form === 'add-exercise') {
    addExercise(form.elements.namedItem('exname').value);
  }
});

// Keep "today" fresh if the app stays open past the day boundary.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ui.tab === 'today') {
    if (ui.viewDay === ui.lastToday) ui.viewDay = dayKey();
    render();
  }
});

render();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
