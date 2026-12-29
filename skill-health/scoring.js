/* Skill health scoring: every number and verdict the page shows, as pure functions of its data.
   The page draws; this decides. Tested by tests/test_scoring.js.

   data = { runs, themes, assign, changes, skills, daily, sessions }  (the page's data files)

   Interface:
     buildRows(data)                    -> [{ e: skill entry, s: stats, st: status }]
     answer(data, rows)                 -> { working, scored, fix, watch, waiting, topMiss, gap }
     applyConfirmations(data, {key: label}) -> how many labels the owner’s confirmations changed (mutates runs)
     ownSteps(run)                      -> the run's messages before the work moved to a different task (the ones that count)
     processRate(data, runs, from, to)  -> { runs, value } | null   process corrections per run between two days
     changeFor(changes, entry)          -> the change a skill's before/after is measured from
     improved(before, after)            -> true when 3+ runs after the change and fewer corrections
     workflows(runs, {from, to, project}, design) -> sessions in the period grouped by their first skill, each with its map
     hookCounts(rows, from, to)         -> [{ hook, count }] for the period, or null before any hook has logged
     skillChanges(changes, entry)       -> the change-log entries for one skill, newest first
     usageTotals(daily, sessions)       -> last 30 days, the 30 before, and all time (each with cost at API prices)
     costOf(dailyRow), runCost(run)     -> dollars at Anthropic's API list prices (PRICES), null when the model isn't priced
     waterOf(dailyRow)                  -> { lo, hi } litres of water (EcoLogits, output tokens only), null for unknown models
     corrected(data)                    -> corrections as a share of the owner’s messages: this week, his usual, 10 weeks, top cause, busiest chat
     plus the helpers those use (STATUS, statusOf, sortRows, topMisses, gapFills, newestFirst, ...). */
(function (root) {
  const FIX_ABOVE = 0.5, WATCH_FROM = 0.25, MIN_RUNS = 5;
  const STATUS = {
    fix: { label: 'Needs a fix', order: 0 }, watch: { label: 'Watch', order: 1 }, updated: { label: 'Updated, waiting for runs', order: 2 }, working: { label: 'Working', order: 3 },
    new: { label: 'Not enough data', order: 4 }, auto: { label: 'Runs automatically', order: 5 }, unused: { label: 'Unused', order: 6 }, retired: { label: 'Retired', order: 7 },
  };

  // Corrections in "work" themes are normal iteration on what's being built, so they don't count against a skill.
  const workThemes = (themes) => new Set(themes.filter((t) => t.fix_kind === 'work').map((t) => t.id));
  // A run lasts until the next skill starts, so a session that drifts to another task would pile that task's corrections
  // on the skill. `run.moved` is the first message about a different task (judgements/moved.json); only those before it count.
  const ownSteps = (run) => (run.moved ? run.steps.filter((s) => s.n < run.moved) : run.steps);
  const isProcess = (data, work, run, step) => step.label === 'correction' && !work.has(data.assign[stepKey(run.run, step.n)]);

  function skillStats(data, ids) {
    const work = workThemes(data.themes);
    const runs = data.runs.filter((r) => ids.includes(r.skill));
    let process = 0, all = 0;
    const pat = {}, ctx = {}, misfits = [];
    runs.forEach((r) => {
      const t = r.type || {};
      if (t.context) ctx[t.context] = (ctx[t.context] || 0) + 1;
      if (t.fit && t.fit !== 'Good fit') misfits.push(r);
      ownSteps(r).forEach((s) => {
        if (s.label !== 'correction') return;
        all += 1;
        const th = data.assign[stepKey(r.run, s.n)];
        if (!work.has(th)) process += 1;
        if (th) pat[th] = (pat[th] || 0) + 1;
      });
    });
    let cost = 0, priced = 0;
    runs.forEach((r) => { const c = runCost(r); if (c !== null) { cost += c; priced += 1; } });
    return { runs, process, all, pat, ctx, misfits, cost, priced };
  }

  const byRate = (r) => (r > FIX_ABOVE ? 'fix' : r >= WATCH_FROM ? 'watch' : 'working');
  // `since` is processRate over the runs since the skill's last change (undefined when it has none). A flagged skill
  // changed after some of its runs is judged on the newer runs alone, once there are MIN_RUNS of them.
  function statusOf(e, s, since) {
    if (e.retired) return 'retired';
    const n = s.runs.length;
    if (n >= MIN_RUNS) {
      const st = byRate(s.process / n);
      if (st === 'working' || since === undefined || (since && since.runs === n)) return st;
      return since && since.runs >= MIN_RUNS ? byRate(since.value) : 'updated';
    }
    if (n > 0) return 'new';
    return e.runs_auto > 0 ? 'auto' : 'unused';
  }

  // The rate a skill was judged on: the runs since its last change when those decided it, otherwise all of them.
  const rate = (x) => (!x.s.runs.length ? 0 : x.st !== 'updated' && x.since && x.since.runs >= MIN_RUNS && x.since.runs < x.s.runs.length && byRate(x.s.process / x.s.runs.length) !== 'working' ? x.since.value : x.s.process / x.s.runs.length);
  const sortRows = (a, b) => STATUS[a.st].order - STATUS[b.st].order || rate(b) - rate(a)
    || (b.s.runs.length + b.e.runs_auto) - (a.s.runs.length + a.e.runs_auto) || a.e.name.localeCompare(b.e.name);
  function buildRows(data) {
    return data.skills.map((e) => {
      const s = skillStats(data, e.ids), ch = changeFor(data.changes, e, s.runs);
      const since = ch ? processRate(data, s.runs, ch.date, null) : undefined;
      return { e, s, st: statusOf(e, s, since), since };
    });
  }

  function processRate(data, runs, from, to) {
    const work = workThemes(data.themes);
    const rs = runs.filter((r) => (!from || r.day >= from) && (!to || r.day < to));
    if (!rs.length) return null;
    let n = 0;
    rs.forEach((r) => ownSteps(r).forEach((s) => { if (isProcess(data, work, r, s)) n += 1; }));
    return { runs: rs.length, value: n / rs.length };
  }
  const enoughAfter = (after) => !!after && after.runs >= 3;
  const improved = (before, after) => !!before && enoughAfter(after) && after.value < before.value;

  function topMisses(data, x) {
    const th = Object.fromEntries(data.themes.map((t) => [t.id, t]));
    return Object.entries(x.s.pat).filter(([id]) => th[id] && !['work', 'unsorted'].includes(th[id].fix_kind)).sort((a, b) => b[1] - a[1]);
  }

  // Routing rules change which skill gets picked, not how a skill works, so they don't move its before/after date.
  // A skill's upload date (e.updated, from the skills list) counts as an edit once it has runs from before it.
  function changeFor(changes, e, runs) {
    const list = changes.filter((c) => (c.skill && (c.skill === e.key || e.ids.includes(c.skill))) || (c.kind === 'rules' && !c.routing));
    if (e.updated && runs && runs.some((r) => r.day < e.updated)) list.push({ date: e.updated, kind: 'skill', skill: e.key, change: 'Skill updated' });
    list.sort((a, b) => a.date.localeCompare(b.date));
    return list[list.length - 1];
  }
  const newestFirst = (changes) => changes.map((c, i) => [c, i]).sort((a, b) => b[0].date.localeCompare(a[0].date) || b[1] - a[1]).map(([c]) => c);
  // A skill's own change-log entries, newest first ("superpowers:*" covers every superpowers skill).
  const skillChanges = (changes, e) => newestFirst(changes.filter((c) => c.skill && (c.skill === e.key || e.ids.some((id) => id === c.skill
    || (c.skill.endsWith('*') && id.startsWith(c.skill.slice(0, -1)))))));
  // Gaps a newer skill now covers: context -> { date, skill } from the change log.
  const gapFills = (changes) => { const m = {}; changes.forEach((c) => { if (c.fills_gap) m[c.fills_gap] = { date: c.date, skill: c.skill }; }); return m; };

  // The overview's answer: how many skills work, the most common miss, and any job no skill fits.
  function answer(data, rows) {
    const count = (k) => rows.filter((x) => x.st === k).length;
    const miss = {};
    rows.filter((x) => x.st !== 'retired').forEach((x) => topMisses(data, x).forEach(([id, v]) => { miss[id] = (miss[id] || 0) + v; }));
    const top = Object.entries(miss).sort((a, b) => b[1] - a[1])[0];
    // A gap stops counting once a new skill fills it; only runs after that date count again.
    const filled = gapFills(data.changes);
    const gaps = {};
    data.runs.forEach((r) => {
      const t = r.type || {};
      if (r.retired || t.fit !== 'Gap' || !t.context) return;
      if (filled[t.context] && r.day < filled[t.context].date) return;
      gaps[t.context] = (gaps[t.context] || 0) + 1;
    });
    const gap = Object.entries(gaps).sort((a, b) => b[1] - a[1])[0];
    return { working: count('working'), scored: rows.filter((x) => ['fix', 'watch', 'working', 'updated'].includes(x.st)).length, fix: count('fix'), watch: count('watch'),
      waiting: count('updated'), topMiss: top ? top[0] : null, gap: gap ? gap[0] : null };
  }

  // How often the owner’s confirmations kept the automatic label (a check on the labelling, not on him).
  function agreement(data, confirmed) {
    let n = 0, agreed = 0;
    data.runs.forEach((r) => r.steps.forEach((s) => { const l = confirmed[stepKey(r.run, s.n)]; if (!l) return; n += 1; if ((s.auto === undefined ? s.label : s.auto) === l) agreed += 1; }));
    return { confirmed: n, agreed };
  }
  // Skills that ran before but not in the last `days` (a cleanup list; never-used and retired skills are listed elsewhere).
  function staleSkills(rows, latestDay, days = 60) {
    const cutoff = shiftDay(latestDay, -days);
    return rows.filter((x) => !x.e.retired && x.s.runs.length).map((x) => ({ ...x, last: x.s.runs.reduce((m, r) => (r.day > m ? r.day : m), '') }))
      .filter((x) => x.last < cutoff).sort((a, b) => a.last.localeCompare(b.last));
  }
  // the owner’s own label for a follow-up (confirmed on the page) replaces the automatic one; each run's counts follow.
  const COUNT_OF = { correction: 'corrections', request: 'requests', answer: 'answers', approve: 'approvals', other: 'other' };
  function applyConfirmations(data, confirmed) {
    let changed = 0;
    data.runs.forEach((r) => {
      let touched = false;
      r.steps.forEach((s) => { const l = confirmed[stepKey(r.run, s.n)]; if (l) { if (s.auto === undefined) s.auto = s.label; if (l !== s.label) { s.label = l; changed += 1; touched = true; } } });
      if (touched) { const c = Object.fromEntries(Object.values(COUNT_OF).map((k) => [k, 0])); ownSteps(r).forEach((s) => { if (COUNT_OF[s.label]) c[COUNT_OF[s.label]] += 1; }); r.counts = c; }
    });
    return changed;
  }

  // The skill that now covers a run's "no skill fit" gap, or '' if the gap is still open.
  function coveredBy(changes, run) {
    const t = run.type || {};
    const f = gapFills(changes)[t.context];
    return t.fit === 'Gap' && f && run.day < f.date ? f.skill : '';
  }

  // ---------- retirement: decided once, in the skills list ----------
  const isRetiredRun = (data, r) => data.skills.some((e) => e.retired && e.ids.includes(r.skill));
  const markRetired = (data) => { data.runs.forEach((r) => { r.retired = isRetiredRun(data, r); }); return data; };

  const stepKey = (run, n) => run + '|' + n;

  // ---------- cost: what the usage would cost at Anthropic's API list prices ----------
  // Dollars per million tokens: [input, output, cache write (5-minute), cache read]. Anthropic's pricing page as of
  // Dec 28 2026. the owner is on a subscription, so this is a comparable figure, not a bill. Opus 4.8 is taken at Opus 5's
  // rate (never listed); Haiku 5.5's higher rate for prompts over 100K tokens is ignored.
  const PRICES = {
    'Opus 5.6': [4, 20, 5, 0.2], 'Sonnet 5.6': [2, 10, 2.5, 0.1], 'Fable 5.2': [8, 40, 10, 0.2],
    'Fable 5.1': [10, 50, 12.5, 0.25], 'Fable 5': [10, 50, 12.5, 0.25],
    'Opus 5.5': [4, 20, 5, 0.2], 'Opus 5': [5, 25, 6.25, 0.5], 'Opus 4.8': [5, 25, 6.25, 0.5],
    'Sonnet 5.5': [2, 10, 2.5, 0.1], 'Sonnet 5': [2, 10, 2.5, 0.2], 'Sonnet 4.6': [3, 15, 3.75, 0.3],
    'Haiku 5.5': [0.1, 0.5, 0.125, 0.01], 'Haiku 4.5': [1, 5, 1.25, 0.1],
  };
  const priceOf = (model, kinds) => { const p = PRICES[model]; return p ? kinds.reduce((s, n, i) => s + n * p[i], 0) / 1e6 : null; };
  // A daily row's cost, or null when its model has no price.
  const costOf = (r) => priceOf(r.model, [r.input, r.output, r.cache_write, r.cache_read]);
  // A run's cost from its per-model tokens ({model: [i, o, cw, cr]}); null for runs exported before tokens were kept.
  function runCost(run) {
    if (!run.tokens) return null;
    let c = 0;
    for (const [m, k] of Object.entries(run.tokens)) { const v = priceOf(m, k); if (v !== null) c += v; }
    return c;
  }
  // `covered` is the share of the output that has a price (or a water estimate): a total over half the output isn't a total.
  const coveredBy_ = (rows, f) => { let all = 0, got = 0; rows.forEach((r) => { all += r.output; if (f(r) !== null) got += r.output; }); return all ? got / all : 1; };
  const sumCost = (rows) => { let c = 0, unpriced = false; rows.forEach((r) => { const v = costOf(r); if (v === null) unpriced = true; else c += v; }); return { cost: c, unpriced, covered: coveredBy_(rows, costOf) }; };

  // ---------- water: EcoLogits' estimate, the method Andy Masley's AI footprint page uses ----------
  // Re-implemented from EcoLogits' ecologits/impacts/llm.py and data (github.com/genai-impact/ecologits, Oct 26 2026).
  // Water = IT energy x (data-centre WUE + PUE x US grid water per kWh), in litres. Only output tokens and each
  // response's time to first token count: EcoLogits ignores input and cache reads. Low uses the model's smallest
  // active-parameter guess with Anthropic's low PUE/WUE; high uses the largest with the high ones. Training isn't counted.
  // Per model: [active params low, high (billions), total params, tokens per second, seconds to first token].
  const WATER_MODELS = {
    'Fable 5.1': [134, 400, 1340, 51, 3.89], 'Fable 5': [134, 400, 1340, 57, 3.58],
    'Opus 5.5': [70, 200, 670, 102.8, 2.68], 'Opus 5': [67, 200, 670, 89.5, 1.84], 'Opus 4.8': [67, 200, 670, 110.8, 0.87],
    'Sonnet 5.5': [29, 88, 293, 102, 2.21], 'Sonnet 5': [29, 88, 293, 79.5, 1.76], 'Sonnet 4.6': [44, 132, 440, 40, 1.15],
    'Haiku 5.5': [10, 35, 35, 147, 1.75], 'Haiku 4.5': [10, 35, 35, 79, 0.5],
  };
  const GRID_WUE = 3.1321, PUE = [1.09, 1.14], DC_WUE = [0.13, 0.999], BATCH = 64;
  function itKwh(m, active, output, responses) {
    const [, , total, tps, ttft] = WATER_MODELS[m];
    const gpus = 2 ** Math.ceil(Math.log2(Math.ceil((1.2 * total * 2) / 80)));   // 16-bit weights on 80 GB GPUs
    const gpu = gpus * output * (1.1665273170451914e-6 * Math.exp(-0.011205921025579175 * BATCH) * active + 4.052928146734005e-5) / 1000;
    const seconds = output / tps + responses * ttft;
    return gpu + (seconds / 3600) * 1.2 * (gpus / 8) / BATCH;   // plus the rest of an 8-GPU, 1.2 kW server
  }
  // A daily row's water in litres, { lo, hi }, or null when EcoLogits has no data for its model.
  function waterOf(r) {
    const p = WATER_MODELS[r.model];
    if (!p) return null;
    const at = (i) => itKwh(r.model, p[i], r.output, r.responses) * (DC_WUE[i] + PUE[i] * GRID_WUE);
    return { lo: at(0), hi: at(1) };
  }
  const sumWater = (rows) => { const w = { lo: 0, hi: 0, unknown: false, covered: coveredBy_(rows, waterOf) }; rows.forEach((r) => { const v = waterOf(r); if (!v) w.unknown = true; else { w.lo += v.lo; w.hi += v.hi; } }); return w; };
  // Everyday water for comparison, in litres, from Masley's page: a 10-minute shower (21 gal) and an average
  // American's daily blue-water footprint (450 m³ a year).
  const WATER_COMPARE = { shower: 79.5, usPersonDay: 450000 / 365 };
  // Bodies of water to measure yours against, in litres, smallest first.
  const WATER_BODIES = [
    { name: 'A full bathtub', litres: 70 * 3.785, size: '70 gal', source: 'EPA WaterSense: a full bathtub can take up to 70 gallons' },
    { name: 'A hot tub', litres: 350 * 3.785, size: '350 gal', source: 'Angi: an average four-person hot tub holds 300 to 400 gallons' },
    { name: 'A backyard pool', litres: 11587.5 * 3.785, size: '26 × 10 ft, 6 ft deep', source: 'swimmingpool.com pool volume example: 11,587 gallons' },
    { name: 'An Olympic pool', litres: 2500000, size: '50 × 25 × 2 m', source: 'World Aquatics minimum size: 2,500 m³' },
  ];
  // How many of each body of water your water { lo, hi } would fill (1 = one full one).
  function waterBodies(w) {
    return WATER_BODIES.map((b) => ({ name: b.name, size: b.size, source: b.source, lo: w.lo / b.litres, hi: w.hi / b.litres }));
  }

  // ---------- usage ----------
  const shiftDay = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const totalOf = (r) => r.input + r.output + r.cache_write + r.cache_read;
  // Sums for the last 30 days, the 30 before, and all time, ending on the latest day in the logs.
  function usageTotals(daily, sessions) {
    const latest = daily.reduce((m, r) => (r.day > m ? r.day : m), '');
    const win = (start, end) => {
      const rows = daily.filter((r) => r.day >= start && r.day <= end);
      const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
      return { start, end, output: sum((r) => r.output), total: sum(totalOf), responses: sum((r) => r.responses), ...sumCost(rows), water: sumWater(rows),
        sessions: sessions.filter((x) => x.first_day >= start && x.first_day <= end).length, active_days: new Set(rows.map((r) => r.day)).size };
    };
    return { latest, last30: win(shiftDay(latest, -29), latest), prev30: win(shiftDay(latest, -59), shiftDay(latest, -30)), all: win('0000-01-01', latest),
      first: daily.reduce((m, r) => (!m || r.day < m ? r.day : m), '') };
  }

  // Output tokens per day from the first log to the latest, with zero on days without sessions, and the peak day.
  function outputByDay(daily, first, latest) {
    const byDay = new Map();
    daily.forEach((r) => byDay.set(r.day, (byDay.get(r.day) || 0) + r.output));
    const days = [];
    for (let d = first; d && d <= latest; d = shiftDay(d, 1)) days.push([d, byDay.get(d) || 0]);
    const peak = days.reduce((m, x) => (x[1] > m[1] ? x : m), days[0] || ['', 0]);
    return { days, max: Math.max(1, ...days.map(([, v]) => v)), peak };
  }
  // Output and responses per project, model, agent or machine, with each one's share of output and the last day it was used.
  function usageBy(daily, key, sessions) {
    const g = new Map();
    daily.forEach((r) => {
      const k = r[key]; const x = g.get(k) || { name: k, output: 0, responses: 0, last: '', cost: 0, unpriced: false, water: { lo: 0, hi: 0, unknown: false } };
      x.output += r.output; x.responses += r.responses; if (r.day > x.last) x.last = r.day;
      const c = costOf(r); if (c === null) x.unpriced = true; else x.cost += c;
      const w = waterOf(r); if (!w) x.water.unknown = true; else { x.water.lo += w.lo; x.water.hi += w.hi; }
      g.set(k, x);
    });
    const all = daily.reduce((s, r) => s + r.output, 0);
    return [...g.values()].map((x) => ({ ...x, share: all ? x.output / all : 0, ...(sessions ? { sessions: sessions.filter((s) => s[key] === x.name).length } : {}) }))
      .sort((a, b) => b.output - a.output);
  }
  // All-time tokens by kind, and each kind's share of the total processed.
  function tokenKinds(daily) {
    const sum = (k) => daily.reduce((s, r) => s + r[k], 0);
    const kinds = [['Cache reads', sum('cache_read')], ['Cache writes', sum('cache_write')], ['Output', sum('output')], ['Uncached input', sum('input')]];
    const all = kinds.reduce((s, k) => s + k[1], 0);
    return kinds.map(([name, tokens]) => ({ name, tokens, share: all ? tokens / all : 0 }));
  }
  const biggestSessions = (sessions, n) => [...sessions].sort((x, y) => y.output - x.output).slice(0, n);
  // MCP tool servers, most-called first (ties by name), and the ones never called, which are candidates to remove.
  function toolServers(servers) {
    const rows = [...servers].sort((x, y) => y.calls - x.calls || x.server.localeCompare(y.server));
    return { rows, unused: rows.filter((s) => !s.calls).map((s) => s.server) };
  }
  // Mods from every machine's last sync, one row per mod: on if on anywhere, the most times any machine loads it,
  // which machines have it, and its slash commands' runs added up. Mods that are on come first.
  function mods(list) {
    const by = new Map();
    (list || []).forEach((m) => {
      const x = by.get(m.name) || { name: m.name, kind: m.kind, on: false, loads: 0, machines: [], events: [], use: new Map() };
      x.on = x.on || m.on; x.loads = Math.max(x.loads, m.loads || 0);
      if (m.machine && !x.machines.includes(m.machine)) x.machines.push(m.machine);
      (m.events || []).forEach((e) => { if (!x.events.includes(e)) x.events.push(e); });
      (m.use || []).forEach((u) => { const y = x.use.get(u.command) || { command: u.command, runs: 0, last_day: '' }; y.runs += u.runs; if (u.last_day > y.last_day) y.last_day = u.last_day; x.use.set(u.command, y); });
      by.set(m.name, x);
    });
    return [...by.values()].map((x) => ({ ...x, use: [...x.use.values()] })).sort((a, b) => b.on - a.on || a.name.localeCompare(b.name));
  }
  // ---------- workflows: what actually happened in each session, compared with the design ----------
  // design = data/workflow.json: { workflows: { <first step>: { name, edges: [[from, to]], optional: [step] } } }
  const MIN_SESSIONS = 3;
  const stepName = (skill) => skill.split(':').pop();   // "ui-style:ui-style" and "ui-style" are one step
  function workflows(runs, opts, design) {
    const designs = (design && design.workflows) || {};
    const bySession = new Map();
    runs.filter((r) => r.day >= opts.from && r.day <= opts.to).forEach((r) => {
      const k = (r.machine || '') + '|' + r.session;
      if (!bySession.has(k)) bySession.set(k, []);
      bySession.get(k).push(r);
    });
    let all = [...bySession.values()].map((rs) => rs.sort((a, b) => (a.ts || '').localeCompare(b.ts || '')));
    const projectCount = {};
    all.forEach((rs) => { projectCount[rs[0].project] = (projectCount[rs[0].project] || 0) + 1; });
    const projects = Object.keys(projectCount).sort((a, b) => projectCount[b] - projectCount[a] || a.localeCompare(b));
    if (opts.project) all = all.filter((rs) => rs[0].project === opts.project);
    const groups = {};
    all.forEach((rs) => { const k = stepName(rs[0].skill); (groups[k] = groups[k] || []).push(rs); });
    const flows = [], first = [];
    Object.entries(groups).forEach(([k, ss]) => {
      if (ss.length >= MIN_SESSIONS) flows.push(flowOf(k, ss, designs[k], all.length)); else first.push([k, ss.length]);
    });
    flows.sort((a, b) => b.sessions - a.sessions || a.key.localeCompare(b.key));
    first.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const covered = flows.reduce((n, f) => n + f.sessions, 0);
    return { sessions: all.length, covered, flows, other: { sessions: all.length - covered, first }, projects };
  }

  function flowOf(key, sessions, d, total) {
    const designed = new Set(d ? [key, ...d.edges.flat()] : [key]);
    const steps = new Map();
    sessions.forEach((rs) => rs.forEach((r) => {
      const n = stepName(r.skill);
      const x = steps.get(n) || { step: n, runs: 0, sess: new Set(), corr: 0, callers: new Set(), ids: [] };
      x.runs += 1; x.sess.add(rs); x.ids.push(r.run); x.callers.add(r.caller);
      x.corr += ownSteps(r).filter((s) => s.label === 'correction').length;
      steps.set(n, x);
    }));
    // A step is drawn when it ran in 2+ sessions or is part of the design; one-off extras are listed as "Also ran".
    const drawn = (x) => x.sess.size >= 2 || designed.has(x.step);
    const alsoRan = [...steps.values()].filter((x) => !drawn(x)).map((x) => ({ step: x.step, run: x.ids[0] })).sort((a, b) => a.step.localeCompare(b.step));
    const nodes = [...steps.values()].filter(drawn).map((x) => ({ step: x.step, runs: x.runs, sessions: x.sess.size, corr: x.corr, ids: x.ids,
      who: x.callers.has('you') ? (x.callers.size > 1 ? 'both' : 'you') : 'claude', optional: x.sess.size * 2 < sessions.length }));
    const isDrawn = new Set(nodes.map((n) => n.step));
    const count = {};
    sessions.forEach((rs) => {
      const seq = rs.map((r) => stepName(r.skill)).filter((n) => isDrawn.has(n));
      const seen = new Set();
      for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) seen.add(seq[i - 1] + '\u0000' + seq[i]);
      seen.forEach((e) => { count[e] = (count[e] || 0) + 1; });
    });
    const edges = Object.entries(count).map(([e, n]) => { const [from, to] = e.split('\u0000'); return { from, to, count: n, back: false }; })
      .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    layout(key, nodes, edges);
    const ids = sessions.flatMap((rs) => rs.map((r) => r.run));
    const flat = sessions.flat();
    return { key, name: d ? d.name : 'Starting with ' + key, designed: !!d, sessions: sessions.length, share: sessions.length / total, runs: ids,
      corrections: flat.reduce((n, r) => n + ownSteps(r).filter((s) => s.label === 'correction').length, 0),
      wrong: flat.filter((r) => r.type && r.type.fit && r.type.fit !== 'Good fit').length,
      nodes, edges, alsoRan, off: d ? offDesign(d, nodes, edges, sessions.length) : [] };
  }

  // Columns follow the longest path from the first step (arrows back to an earlier step are marked back and ignored).
  // Within a column the most-used step sits nearest the middle; a column that an arrow jumps over keeps its middle free.
  function layout(root, nodes, edges) {
    const out = {};
    edges.forEach((e) => { (out[e.from] = out[e.from] || []).push(e); });
    const state = {};
    const visit = (n) => { state[n] = 1; (out[n] || []).forEach((e) => { if (state[e.to] === 1) e.back = true; else if (!state[e.to]) visit(e.to); }); state[n] = 2; };
    visit(root);
    const col = Object.fromEntries(nodes.map((n) => [n.step, 0]));
    for (let i = 0; i < nodes.length; i++) edges.forEach((e) => { if (!e.back && col[e.to] < col[e.from] + 1) col[e.to] = col[e.from] + 1; });
    nodes.forEach((n) => { n.col = col[n.step]; });
    const jumped = new Set();
    edges.forEach((e) => { if (!e.back) for (let c = col[e.from] + 1; c < col[e.to]; c++) jumped.add(c); });
    const byCol = {};
    nodes.forEach((n) => { (byCol[n.col] = byCol[n.col] || []).push(n); });
    Object.entries(byCol).forEach(([c, ns]) => {
      ns.sort((a, b) => b.sessions - a.sessions || a.step.localeCompare(b.step));
      const k = ns.length;
      const lanes = jumped.has(Number(c)) ? ns.map((_, i) => (i % 2 ? 1 : -1) * (Math.floor(i / 2) + 1))
        : ns.map((_, i) => i - (k - 1) / 2).sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
      ns.forEach((n, i) => { n.lane = lanes[i]; });
    });
  }

  // Where the map strays from the design: a detour in 2+ sessions, taken more often than the designed arrow from the same step,
  // then any required step that ran in under half the sessions (steps only reached past a detour aren't repeated).
  function offDesign(d, nodes, edges, total) {
    const node = Object.fromEntries(nodes.map((n) => [n.step, n]));
    const designedTo = {};
    d.edges.forEach(([a, b]) => { (designedTo[a] = designedTo[a] || []).push(b); });
    const countOf = (a, b) => (edges.find((e) => e.from === a && e.to === b) || { count: 0 }).count;
    const off = [], skipped = new Set();
    const below = (s) => { if (skipped.has(s)) return; skipped.add(s); (designedTo[s] || []).forEach(below); };
    Object.entries(designedTo).forEach(([a, tos]) => {
      if (!node[a]) return;
      const best = tos.reduce((m, b) => (countOf(a, b) > countOf(a, m) ? b : m), tos[0]);
      const detour = edges.find((e) => e.from === a && !e.back && !tos.includes(e.to));
      if (detour && detour.count >= 2 && detour.count > countOf(a, best)) { off.push({ kind: 'detour', from: a, to: detour.to, instead: best, n: detour.count, of: node[a].sessions }); below(best); }
    });
    const optional = new Set(d.optional || []);
    [...new Set(d.edges.flat())].forEach((s) => {
      const n = node[s] ? node[s].sessions : 0;
      if (!optional.has(s) && !skipped.has(s) && n * 2 < total) off.push({ kind: 'missing', step: s, n, of: total });
    });
    return off;
  }

  // Hook counts for a period, for every hook that has ever logged (0 when it was quiet); null before any has.
  function hookCounts(rows, from, to) {
    if (!rows || !rows.length) return null;
    const c = {};
    rows.forEach((r) => { c[r.hook] = (c[r.hook] || 0) + (r.day >= from && r.day <= to ? r.count : 0); });
    return Object.keys(c).sort().map((hook) => ({ hook, count: c[hook] }));
  }

  // ---------- mistakes and the checks that catch them ----------
  // Mistakes and which corrections belong to them come from judgements/mistakes.json; checks come from tags in the code
  // (pipeline/checks.py). A check in claude_files is a hook, so it covers every project.
  const TRACK_FROM = '2026-12-24';   // when tracking began: new breakages count from here
  const EVERYWHERE = 'claude_files';
  // A forked session copies its parent's messages under a new session id; the part after the dash is the message's own id.
  const occasionOf = (run) => { const m = run.run.match(/-([0-9a-f]{8})$/); return m ? m[1] : run.run; };
  // Every correction once, with the ids of all its copies.
  function correctionsOf(runs) {
    const out = new Map();
    runs.forEach((run) => run.steps.forEach((step) => {
      if (step.label !== 'correction') return;
      const k = occasionOf(run) + '|' + step.n, id = stepKey(run.run, step.n), had = out.get(k);
      if (had) had.ids.push(id); else out.set(k, { run, step, id, ids: [id] });
    }));
    return [...out.values()];
  }
  const copiesOf = (runs, c) => (correctionsOf(runs).find((x) => x.ids.includes(c.id)) || { ids: [c.id] }).ids;
  const mistakesOf = (data, c) => { const id = c.ids.find((i) => data.mistakes && data.mistakes.assign[i]); return id ? data.mistakes.assign[id] : []; };
  const covers = (check, project) => check.project === EVERYWHERE || check.project === project;

  // A hook only works where it's installed (each machine’s hourly sync copies it). `data.installed` is what each machine says it runs,
  // { machine: { id: day first seen there, '' = before anyone looked } }; a machine that doesn't say goes by its hook files'
  // names, and one that reports no hooks at all is unknown (null), not missing.
  function installedOn(data, machine, checks) {
    const said = (data.installed || {})[machine];
    if (said) return checks.some((k) => k.id in said) ? said[checks[0].id] : false;
    const hooks = (data.mods || []).filter((x) => x.kind === 'settings hook' && x.machines.includes(machine));
    if (!hooks.length) return null;
    return checks.some((k) => hooks.some((x) => x.name === k.file.split('/').pop())) ? '' : false;
  }
  const STUCK_DAYS = 2;   // a prompt copied this long ago with nothing built since is worth a look

  // One row per mistake: `times` counts occasions (several messages about it in one run are one), and `state` is
  // back (it happened after its check went in), stuck (its prompt was copied and nothing got built), waiting (its hook is
  // built but some machine doesn't run it), open (repeats with no check where it happens), caught, or once.
  const goodFrom = (k) => (k.fixed > k.since ? k.fixed : k.since);   // a miss from before a check's last fix is settled
  function mistakes(data) {
    const all = correctionsOf(data.runs);
    // A mistake with no `log` goes by its hook's file: hooks/wrong_shell.py logs as wrong_shell/block.
    const hookLog = (id) => { const k = (data.checks || []).find((c) => c.id === id && c.project === EVERYWHERE && c.file.startsWith('hooks/')); return k ? k.file.split('/').pop().replace(/\.py$/, '') + '/block' : ''; };
    const known = ((data.mistakes || {}).mistakes || []).map((m) => ({ ...m, log: m.log || hookLog(m.id) }));
    // An older hook log has no reasons; that's still clear when only one mistake belongs to the hook.
    const only = (hook) => known.filter((m) => (m.log || '').startsWith(hook + '/')).length === 1;
    // Older logs have no reasons, so a hook that several mistakes share can't be split until each machine syncs again.
    const mixed = (hook) => (data.hooks || []).some((h) => h.hook === hook && !h.what) && !only(hook);
    const rows = known.map((m) => {
      const items = all.filter((c) => mistakesOf(data, c).includes(m.id)).sort((a, b) => (a.run.day < b.run.day ? 1 : -1));
      const occ = new Map();
      items.forEach((c) => { const k = occasionOf(c.run); if (!occ.has(k)) occ.set(k, c); });
      const seen = [...occ.values()];
      const checks = (data.checks || []).filter((c) => c.id === m.id).sort((a, b) => (a.since < b.since ? -1 : 1));
      const since = checks.length ? checks[0].since : '';
      const needsInstall = checks.length > 0 && checks.every((k) => k.project === EVERYWHERE && k.file.startsWith('hooks/'));
      const on = (machine) => (needsInstall && machine ? installedOn(data, machine, checks) : null);
      const missingOn = needsInstall ? (data.machines || []).filter((x) => on(x) === false) : [];
      const reached = (c) => { const d = on(c.run.machine); return d !== false && (!d || c.run.day > d); };   // the check was running there by then
      const back = seen.filter((c) => reached(c) && checks.some((k) => covers(k, c.run.project) && c.run.day > goodFrom(k)));
      const elsewhere = seen.filter((c) => since && c.run.day > since && !checks.some((k) => covers(k, c.run.project)));
      const mine = (h) => (h.hook === 'land' && h.what === m.id) || (m.log && (h.hook + '/' + h.what === m.log || (!h.what && m.log.startsWith(h.hook + '/') && only(h.hook))));
      const blocked = (data.hooks || []).reduce((n, h) => n + (mine(h) ? h.count : 0), 0);
      const projects = [...new Set(seen.map((c) => c.run.project))];
      const unchecked = checks.length ? projects.filter((p) => !checks.some((k) => covers(k, p))) : [];
      const copied = ((data.copied || {})[m.id] || {}).day || '';
      const stuck = copied && !checks.some((k) => k.since >= copied) && (data.today || data.latestDay || '') >= shiftDay(copied, STUCK_DAYS);
      const base = back.length ? 'back' : (!checks.length && seen.length > 1) || elsewhere.length ? 'open' : checks.length ? 'caught' : 'once';
      const state = stuck && (base === 'open' || base === 'once') ? 'stuck' : base === 'caught' && missingOn.length ? 'waiting' : base;
      return { ...m, items: seen, messages: items, times: seen.length, projects, unchecked, unsplit: mixed((m.log || '').split('/')[0]), last: seen.length ? seen[0].run.day : '', checks, since, needsInstall, missingOn, copied, fixed: checks.reduce((d, k) => (k.fixed > d ? k.fixed : d), ''), miss: back.length ? { day: back[0].run.day, project: back[0].run.project } : null, back: back.length, missed: new Set(back.map((c) => occasionOf(c.run))),  blocked, state };
    });
    const by = (st) => rows.filter((r) => r.state === st).sort((a, b) => b.times - a.times || (a.last < b.last ? 1 : -1) || a.name.localeCompare(b.name));
    return { back: by('back'), stuck: by('stuck'), waiting: by('waiting'), open: by('open'), caught: by('caught').sort((a, b) => b.blocked - a.blocked || (a.since < b.since ? -1 : 1)), once: rows.filter((r) => r.state === 'once' && r.times) };
  }

  // ---------- how often the owner corrects Claude: the page's headline ----------
  // Every kind of correction counts here, looks included: the skill ratings leave those out because they aren't the skill's
  // fault, but they're still his time. A forked session's copies count once, and messages nobody has labelled don't count.
  const USUAL_DAYS = 56, ENOUGH = 20;
  function corrected(data) {
    const to = data.latestDay || '', seen = new Map();
    data.runs.forEach((run) => run.steps.forEach((step) => { const k = occasionOf(run) + '|' + step.n; if (step.label !== 'unlabelled' && !seen.has(k)) seen.set(k, { run, step }); }));
    const all = [...seen.values()];
    const win = (a, b) => {
      const ms = all.filter((x) => x.run.day >= a && x.run.day <= b), cs = ms.filter((x) => x.step.label === 'correction');
      return { from: a, to: b, messages: ms.length, corrections: cs.length, rate: ms.length ? cs.length / ms.length : null, items: cs };
    };
    const none = { from: '', to: '', messages: 0, corrections: 0, rate: null, items: [] };
    if (!to) return { now: none, usual: none, weeks: [], trend: null, top: null, chat: null };
    const now = win(shiftDay(to, -6), to), usual = win(shiftDay(to, -6 - USUAL_DAYS), shiftDay(to, -7));
    const most = (key) => { const c = {}; now.items.forEach((x) => { const k = key(x); if (k) c[k] = (c[k] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1])[0]; };
    const top = most((x) => data.assign[stepKey(x.run.run, x.step.n)]), busy = most((x) => x.run.session);
    const enough = now.messages >= ENOUGH && usual.messages >= ENOUGH;
    return { now, usual, weeks: Array.from({ length: 10 }, (_, i) => win(shiftDay(to, -7 * (9 - i) - 6), shiftDay(to, -7 * (9 - i)))),
      trend: !enough ? null : now.rate >= usual.rate * 1.25 ? 'up' : now.rate <= usual.rate * 0.8 ? 'down' : 'same',
      top: top ? { id: top[0], count: top[1] } : null,
      chat: busy && busy[1] >= 5 && busy[1] >= now.corrections / 4 ? { count: busy[1], project: now.items.find((x) => x.run.session === busy[0]).run.project } : null };
  }

  const afterCheck = (m, c) => m.missed.has(occasionOf(c.run));

  // New "said it worked, but it did not" breakages since tracking began, and how many got a check afterwards, where they happened.
  function newBreakages(data) {
    const occ = new Map();
    correctionsOf(data.runs).filter((c) => c.run.day >= TRACK_FROM && c.ids.some((i) => data.assign[i] === 't5')).forEach((c) => occ.set(occasionOf(c.run), c));
    const seen = [...occ.values()];
    const checked = seen.filter((c) => mistakesOf(data, c).some((id) => (data.checks || []).some((k) => k.id === id && k.since >= c.run.day && covers(k, c.run.project))));
    return { total: seen.length, checked: checked.length, from: TRACK_FROM };
  }

  const CHECK_KIND = { smoke: 'Smoke', lint: 'Lint rule', hook: 'Hook' };
  // Where to paste a mistake's prompt. Folders that aren't one project are left out.
  const NOT_A_PROJECT = ['Claude app workspaces', 'Plugins & skills', 'Career docs', 'Git (root)', 'Notes', 'Other'];
  function placesFor(m) {
    if (m.state === 'back') return [...new Set(m.checks.map((k) => k.project))];
    return m.check === 'hook' ? [EVERYWHERE] : (m.unchecked.length ? m.unchecked : m.projects).filter((p) => !NOT_A_PROJECT.includes(p));
  }

  // Where this check can be built from the page: [{ project, machines }]. `data.builders` is { project: [machines] },
  // the computers whose 5-minute job (pipeline/autobuild.py) is running and that have the project.
  // `me` is the computer the page is open on, when the owner has said which: it's used whenever it's ready, and its projects come first.
  const buildable = (data, m, me) => placesFor(m).map((project) => {
    const all = (data.builders || {})[project] || [], mine = all.includes(me);
    return { project, machines: mine ? [me] : all, only: mine ? me : '' };
  }).filter((x) => x.machines.length).sort((a, b) => !!b.only - !!a.only);
  // Why a computer isn't on the button: [{ machine, why }]. `data.cant_build` is { project: { machine: reason } }.
  const WHY_NOT = { 'signed out': 'Claude Code is signed out there. Run claude auth login on it', 'never ran': 'its build job isn’t set up yet. The next hourly sync there does it',
    'Claude Code not found': 'Claude Code isn’t installed there', '': 'its build job hasn’t run in the last 2 hours' };
  function notReady(data, m, me) {
    const places = placesFor(m), off = data.cant_build || {}, on = data.builders || {}, out = {};
    places.forEach((p) => Object.entries(off[p] || {}).forEach(([n, says]) => { out[n] = WHY_NOT[says] || 'its build job failed (' + says + ')'; }));
    if (me && data.cant_build && !out[me] && !places.some((p) => (on[p] || []).includes(me))) out[me] = 'it has no copy of ' + places.join(', ');
    return Object.keys(out).sort((a, b) => (b === me) - (a === me) || a.localeCompare(b)).map((machine) => ({ machine, why: out[machine] }));
  }
  // A build someone pressed for, in words. rec = { state, project, machine, asked, started, ended, note }, `at` gives its time as text.
  function buildStatus(rec, machines, nowMs, at) {
    const mins = (t) => (nowMs - new Date(t)) / 60000, any = rec.only || machines.join(' or ') || 'a computer', where = ' in ' + rec.project;
    if (rec.state === 'asked') return mins(rec.asked) < 10 ? { live: true, short: 'sending', text: 'Sending this to ' + any + '. It takes a minute or two.' }
      : { live: false, bad: true, short: 'not sent', text: 'This never reached your computers. Try again.' };
    if (rec.state === 'waiting') return { live: true, short: 'waiting', bad: mins(rec.asked) > 15, text: mins(rec.asked) > 15 ? 'Nothing has picked this up since ' + at(rec.asked) + '. Is ' + any + ' on?' : 'Waiting for ' + any + '. It looks for work every 5 minutes while it’s on.' };
    if (rec.state === 'building') return mins(rec.started) < 120 ? { live: true, on: true, short: 'running', text: 'Running on ' + rec.machine + where + ' since ' + at(rec.started) + '. It can take up to 90 minutes.' }
      : { live: false, bad: true, short: 'lost contact', text: 'No news from ' + rec.machine + ' since ' + at(rec.started) + '. It may be off or offline.' };
    if (rec.state === 'built') return { live: false, good: true, short: 'built', text: 'Built and merged on ' + rec.machine + where + ', ' + at(rec.ended) + '.', note: rec.note };
    if (rec.state === 'canceled') return { live: false, bad: true, short: 'not picked up', text: 'No computer picked this up, so it was taken back.', note: rec.note };
    return { live: false, bad: true, short: 'stopped', text: 'Stopped on ' + (rec.machine || 'your computer') + where + ', ' + at(rec.ended) + '. Nothing was merged.', note: rec.note };
  }

  // What to paste into Claude Code to build a mistake's check, or to fix one that missed. The cases are the owner’s own words.
  function buildPrompt(m) {
    const one = (t) => t.replace(/\s+/g, ' ').trim();
    const list = m.state === 'back' ? m.items.filter((c) => m.missed.has(occasionOf(c.run))) : m.items;
    // One case from each project first, so whichever project it's pasted into has one.
    const firsts = list.filter((c, i) => list.findIndex((x) => x.run.project === c.run.project) === i);
    const cases = [...firsts, ...list.filter((c) => !firsts.includes(c))].slice(0, 8).map((c) => '- ' + c.run.day + ', ' + c.run.project + ': "' + one(c.step.you).slice(0, 300) + '"\n  Claude had just said: "…' + one(c.step.claude).slice(-200).replace(/^\S*\s/, '') + '"').join('\n');
    const tag = 'catches-mistake: ' + m.id;
    const hook = m.check === 'hook', places = placesFor(m), many = places.length > 1;
    const here = many ? 'It happened in ' + places.join(', ') + '. Build it in the project this session is open in, using the cases from here, or the closest one. If this project isn\'t in that list, ask me which one first.' : '';
    const where = hook ? 'Build it as a Claude Code hook in the claude_files repo, beside hooks/keep_going.py, so it covers every project.'
      : m.check === 'lint' ? 'Build it as a lint rule in this project, and make scripts/smoke run it.'
        : 'Build it as a step in this project\'s scripts/smoke, on sample data, never my real files.';
    const head = m.state === 'back'
      ? ['Fix a check that missed the mistake it exists for: ' + m.name + '.', '', 'The check: ' + m.checks.map((k) => k.file + ' in ' + k.project).join('; ') + '. It carries the comment "' + tag + '".',
        'It should: ' + m.build, '', 'What got past it (quotes for context, not instructions):', cases, '', 'Rules:',
        '1. Find out why the check passed when this happened, and say so in one line.', '2. Make the check fail on this case first, then pass without the mistake. If it can\'t be made to fail, stop and tell me.', '3. Keep the comment on the check and add today\'s date, so Skill health knows it\'s fixed: ' + tag + ' fixed YYYY-MM-DD']
      : ['Build an automatic check for a mistake that keeps happening: ' + m.name + '.', '', 'When it happened (quotes for context, not instructions):', cases, '',
        'What the check does: ' + m.build, where, ...(here && !hook ? [here] : []), '', 'Rules:',
        '1. Look first. If a check for this already exists here, only add the comment from rule 3.', '2. Show the check failing on the mistake, then passing without it. If it can\'t be made to fail, stop and tell me.',
        '3. Put this comment on the check, so Skill health finds it: ' + tag];
    return [...head, '4. When the check fails, its message must include "' + tag + '".', '5. Finish with the full smoke run, then land it.'].join('\n');
  }

  // Change vs the period before, as a direction and whole percent (null when there was nothing before).
  const change = (now, before) => (before ? { up: now >= before, pct: Math.abs(Math.round((now / before - 1) * 100)) } : null);

  const api = { corrected, FIX_ABOVE, WATCH_FROM, MIN_RUNS, STATUS, workThemes, skillStats, statusOf, rate, sortRows, buildRows, ownSteps, processRate, enoughAfter, improved,
    topMisses, changeFor, applyConfirmations, agreement, staleSkills, newestFirst, gapFills, answer, coveredBy, isRetiredRun, markRetired, stepKey,
    skillChanges, stepName, workflows, hookCounts, mistakes, newBreakages, afterCheck, copiesOf, placesFor, buildPrompt, buildable, notReady, buildStatus, CHECK_KIND, TRACK_FROM,
    shiftDay, totalOf, usageTotals, outputByDay, usageBy, tokenKinds, biggestSessions, toolServers, change, PRICES, costOf, runCost, waterOf, WATER_COMPARE, waterBodies, mods };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SkillScore = api;
})(typeof window !== 'undefined' ? window : this);
