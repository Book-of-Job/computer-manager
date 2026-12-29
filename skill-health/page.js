
  const TRIGGER_ID = 'refresh';
  const BUILD_TRIGGER_ID = 'build';   // "Build a check": it passes the build to one of your computers and reports back
  const LABEL_NAME = { approve: 'Approve', answer: 'Answer', correction: 'Correction', request: 'New ask', other: 'Other', unlabelled: 'Not labelled' };
  const state = { runs: [], themes: [], assign: {}, byId: {}, cards: [], changes: [], skills: [], rows: [], daily: [], sessions: [], servers: [], mods: [], machines: [], confirmed: {}, latestDay: '', synced: {},
    design: null, hooks: [], mistakes: null, checks: [], moves: {}, moved: {}, copied: {}, builds: {}, builders: {}, cant_build: null, installed: {}, today: '', mkOpen: new Set(), onceOpen: false, wf: { days: 7, project: '' }, flow: null };
  // Name the machine on a run only once there's more than one.
  const machineOf = (run) => (state.machines.length > 1 ? run.machine || '' : '');
  const typeLine = (run) => { const t = run.type || {}; return [t.intent, t.context, t.fit].filter(Boolean).join(' · '); };
  const S = window.SkillScore;   // every number and verdict comes from scoring.js; this file draws them

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const btnEl = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };
  const shortSkill = (s) => s.split(':').pop();
  // Two skills share the name "code-review": name the plugin for the one that has a prefix.
  const skillName = (s) => (s.startsWith('mattpocock-skills:') ? shortSkill(s) + ' (mattpocock)' : shortSkill(s));
  const fmtDay = (d) => { const t = new Date(d + 'T12:00:00Z'); return isNaN(t) ? d : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };
  const chip = (label) => el('span', 'chip l-' + label, LABEL_NAME[label] || label);
  const clip = (s, n) => (s && s.length > n ? '…' + s.slice(-n) : s || '');
  const firstSentence = (s) => { if (!s) return ''; const m = s.match(/^.*?[.!?](\s|$)/); return (m ? m[0] : s).trim(); };
  const themeById = () => Object.fromEntries(state.themes.map((t) => [t.id, t]));

  function msgBlock(who, text, extraCls, label) {
    const box = el('div', 'msg ' + extraCls);
    const head = el('div', 'who', who);
    if (label) head.append(chip(label));
    box.append(head, document.createTextNode(text));
    return box;
  }

  /* ---------- navigation: a back stack, so every drill-in returns you to where you were ---------- */
  const TITLE = { overview: 'Overview', workflows: 'Workflows', usage: 'Usage', skills: 'Skills', checks: 'Checkup', corrections: 'Corrections', runs: 'Runs' };
  const nav = { tab: 'overview', cur: { view: 'overview', param: null }, stack: [] };
  const titleOf = (v) => (v.view === 'skill' ? (v.param && v.param.name) || 'Skill' : v.view === 'mistake' ? 'Mistake' : TITLE[v.view]);
  function render() {
    const { view, param } = nav.cur;
    document.querySelectorAll('[data-view-panel]').forEach((p) => { p.hidden = p.dataset.viewPanel !== view; });
    const prev = nav.stack[nav.stack.length - 1];
    $('backbar').hidden = !prev;
    $('back-btn').textContent = '← ' + (prev ? titleOf(prev) : '');
    document.querySelectorAll('.tab').forEach((t) => { if (t.dataset.tab === nav.tab) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
    if (view === 'skill' && param) renderSkillPage(param.key);
    if (view === 'mistake' && param) renderMistake(param.id);
  }
  // Open at the named Skills group when there is one, otherwise at the top.
  function scrollToStart(param) {
    const g = param && param.group ? $('grp-' + param.group) : null;
    if (g) g.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0);
  }
  function go(view, param) {
    nav.stack.push({ ...nav.cur, y: window.scrollY });
    nav.cur = { view, param: param || null };
    render();
    scrollToStart(param);
  }
  // A tab starts fresh: no back stack, top of the page (or the named group on Skills).
  function setTab(tab, param) {
    nav.tab = tab; nav.stack = []; nav.cur = { view: tab, param: param || null };
    render();
    scrollToStart(param);
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  function back() {
    const prev = nav.stack.pop() || { view: 'overview', param: null, y: 0 };
    nav.cur = { view: prev.view, param: prev.param };
    render();
    requestAnimationFrame(() => window.scrollTo(0, prev.y || 0));
  }
  $('back-btn').addEventListener('click', back);

  /* ---------- scoring (bindings to scoring.js) ---------- */
  // Which CLAUDE.md working rule covers each kind of miss, by pattern id (rules added Nov 6).
  const RULE_FOR = {
    t5: '§4 Done means verified where I’ll see it',
    t8: '§4 Run tests, builds and logs yourself',
    t7: '§6 ADRs are constraints, and §10 subagent briefs carry settled decisions',
    t3: '§9 Decision format: at most 3 decisions, one line per option',
    t4: '§1 Restate the goal when a request is short',
    t6: '§1 Use only facts I’ve given',
  };
  const { STATUS, MIN_RUNS, rate, sortRows, enoughAfter, improved } = S;
  const sourceTag = (e) => {
    if (e.plugin) return e.plugin === 'mattpocock-skills' ? 'Matt Pocock' : e.plugin;
    if (e.sources.includes('Built in (Anthropic)')) return 'Built-in';
    if (e.sources.some((s) => s.includes('your skill') || s.includes('Your skill'))) return 'Yours';
    return '';
  };
  const fixRequest = (e) => 'Make a fixed version of my ' + e.name + ' skill from its misses on my Skill health page, as a ZIP I can upload.';
  const processRate = (runs, from, to) => S.processRate(state, runs, from, to);
  const topMisses = (x) => S.topMisses(state, x);
  const changeFor = (e, runs) => S.changeFor(state.changes, e, runs);
  const cardFor = (e) => state.cards.find((k) => k.skill === e.key || e.ids.includes(k.skill)) || {};
  const buildRows = () => S.buildRows(state);

  /* ---------- shared controls ---------- */
  function copyButton(text, idle, target) {
    const btn = btnEl('btn btn-copy', idle);
    btn.addEventListener('click', () => {
      const done = (msg) => { btn.textContent = msg; setTimeout(() => { btn.textContent = idle; }, 1800); };
      navigator.clipboard.writeText(text).then(() => done('Copied. Paste it to Claude'))
        .catch(() => { const r = document.createRange(); r.selectNodeContents(target); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); done('Selected. Press Ctrl+C'); });
    });
    return btn;
  }
  function downloadButton(zip) {
    const btn = btnEl('btn btn-copy', 'Download fixed skill');
    btn.addEventListener('click', async () => {
      const dl = await claude.use('downloads');
      if (!dl) { btn.textContent = 'Downloads work when this page is open in Claude'; return; }
      try {
        const z = new JSZip();
        for (const [src, dest] of zip.files) z.file(dest, await (await fetch(src, { cache: 'no-store' })).text());
        const blob = await z.generateAsync({ type: 'blob' });
        await dl.save({ filename: zip.name, data: blob });
        btn.textContent = 'Saved. Upload it in Customize → Skills';
      } catch (e) {
        btn.textContent = e && e.code === 'declined' ? 'Download fixed skill' : 'Couldn’t save the file (' + ((e && e.code) || 'error') + ')';
      }
    });
    return btn;
  }
  // before/after are { runs, value }; fmt turns a value into its label (corrections per run, or a share of runs).
  const perRun = (v) => v.toFixed(1) + ' per run';
  function compareBars(before, after, fmt) {
    const wrap = el('div', 'ba-bars');
    const max = Math.max(before.value, after.value, 0.1);
    [['Before', before], ['After', after]].forEach(([name, v]) => {
      const row = el('div', 'ba-row');
      const bar = el('span', 'ba-bar'); const fill = el('i'); fill.style.width = (v.value / max * 100) + '%';
      if (name === 'After') fill.className = after.value < before.value ? 'is-better' : 'is-worse';
      bar.append(fill);
      row.append(el('span', null, name), bar, el('span', null, fmt(v.value) + ' · ' + v.runs + ' runs'));
      wrap.append(row);
    });
    return wrap;
  }
  const changeKind = (c) => (c.kind === 'rules' ? 'working rules' : 'skill edit');

  /* ---------- overview ---------- */
  function renderOverview() {
    const rows = state.rows;
    const count = (k) => rows.filter((x) => x.st === k).length;
    const th = themeById();
    const a = S.answer(state, rows);

    const p = $('answer');
    p.replaceChildren();
    const b = (t) => el('b', null, t);
    // The answer is what the setup costs the owner: how often he corrects Claude. Skill ratings leave out looks, so they come second.
    const c = S.corrected(state), pct = (r) => Math.round(r * 100) + '%', more = $('answer-more');
    more.replaceChildren();
    if (!c.now.messages) p.append('No messages to judge in the last 7 days.');
    else {
      const share = b(pct(c.now.rate)); if (c.trend === 'up') share.className = 'bad'; else if (c.trend === 'down') share.className = 'good';
      p.append(share, ' of your messages corrected Claude in the last 7 days', c.trend === 'up' ? ', up from your usual ' : c.trend === 'down' ? ', down from your usual ' : c.trend === 'same' ? ', about your usual ' : '', c.trend ? pct(c.usual.rate) : '', '.');
      const top = c.top && th[c.top.id];
      if (top) p.append(' Mostly: ', b(top.name.charAt(0).toLowerCase() + top.name.slice(1)), '.');
      more.append(plural(c.now.corrections, 'correction') + ' in ' + c.now.messages.toLocaleString('en-US') + ' messages'
        + (top ? '; ' + c.top.count + (c.top.count === 1 ? ' is' : ' are') + ' that kind' : '') + (c.chat ? '. ' + c.chat.count + ' came from one chat in ' + c.chat.project : '') + '. ');
      if (c.now.corrections) more.append(btnEl('link', 'Read them →', () => {
        ['c-skill', 'c-context'].forEach((k) => { $(k).value = ''; }); $('c-theme').value = top ? c.top.id : ''; $('c-only').value = 'all';
        state.flow = { label: 'from the last 7 days', items: c.now.items }; renderCorrections(); go('corrections');
      }));
    }
    renderTrend(c);
    $('skills-label').textContent = 'The ' + a.scored + ' skills you use often' + (a.gap ? '. ' + a.gap + ' has no skill that fits' : '') + '. Looks and feel aren’t counted against a skill';

    const tiles = $('tiles');
    tiles.replaceChildren();
    ['fix', 'watch', 'working'].map((k) => [k, STATUS[k].label]).forEach(([k, label]) => {
      const t = btnEl('tile t-' + (count(k) ? k : 'none'), '', () => setTab('skills', { group: k }));
      t.append(el('b', null, String(count(k))), el('span', null, label));
      tiles.append(t);
    });

    const actions = $('actions');
    actions.replaceChildren();
    const todo = rows.filter((x) => x.st === 'fix' || x.st === 'watch').sort(sortRows).slice(0, 3);
    const waiting = count('updated');
    if (!todo.length && !S.mistakes(state).back.length && !S.mistakes(state).waiting.length) actions.append(el('div', 'empty', waiting ? 'No skill needs a fix. ' + waiting + ' updated ' + (waiting === 1 ? 'skill is' : 'skills are') + ' waiting for new runs.' : 'No skill needs a fix.'));
    todo.forEach((x) => actions.append(actionCard(x)));
    if (c.trend === 'up' && c.top && (th[c.top.id] || {}).fix_kind === 'work') actions.append(el('div', 'check-line', 'This week’s rise is mostly design back-and-forth, which the skill ratings leave out. Reading those messages is the way to find what to change.'));
    const open = toConfirm().length;
    if (open) {
      const line = el('div', 'check-line');
      line.append(open + ' new ' + (open === 1 ? 'correction' : 'corrections') + ' from the last ' + CONFIRM_DAYS + ' days ' + (open === 1 ? 'is' : 'are') + ' Claude’s reading, not yet yours.');
      line.append(btnEl('link', 'Check them →', () => { state.flow = null; $('c-skill').value = ''; $('c-theme').value = ''; $('c-context').value = ''; $('c-only').value = 'unconfirmed'; renderCorrections(); go('corrections'); }));
      actions.append(line);
    }

    const back = S.mistakes(state).back.length;
    if (back) {
      const line = el('div', 'check-line', plural(back, 'mistake') + ' came back after a check went in.');
      line.append(btnEl('link', 'See Checkup →', () => setTab('checks')));
      actions.append(line);
    }

    const idle = S.mistakes(state).waiting;
    if (idle.length) {
      const line = el('div', 'check-line', plural(idle.length, 'check') + (idle.length === 1 ? ' is' : ' are') + ' built but not installed on ' + [...new Set(idle.flatMap((m) => m.missingOn))].join(' or ') + '.');
      line.append(btnEl('link', 'See Checkup →', () => setTab('checks')));
      actions.append(line);
    }

    // Tab counts: things to act on, skills in use.
    const setN = (id, n, title, alert) => { const b = $(id); b.textContent = n ? String(n) : ''; b.title = title; b.classList.toggle('is-alert', !!alert && n > 0); };
    const act = count('fix') + count('watch');
    setN('n-overview', act, act + ' to act on', true);
    setN('n-skills', rows.filter((x) => !['unused', 'retired'].includes(x.st)).length, 'skills in use');
  }
  function actionCard(x) {
    const { e, s, st } = x;
    const c = cardFor(e);
    const card = el('article', 'action a-' + st);
    const head = el('div', 'action-head');
    head.append(el('b', null, e.name), el('span', 'pill pill-' + st, STATUS[st].label));
    card.append(head);
    const tm = topMisses(x)[0];
    if (tm) card.append(el('p', 'small', 'Most common miss: ' + themeById()[tm[0]].name.toLowerCase() + ' (' + tm[1] + (tm[1] === 1 ? ' time' : ' times') + ' in ' + s.runs.length + ' runs)'));
    const doRow = el('div', 'action-do');
    const ch = changeFor(e, s.runs);
    const before = ch ? processRate(s.runs, null, ch.date) : null, after = ch ? processRate(s.runs, ch.date, null) : null;
    if (c.zip) {
      doRow.append(downloadButton(c.zip));
    } else if (e.plugin && ch) {
      const note = before && enoughAfter(after)
        ? 'Since the ' + changeKind(ch) + ' on ' + fmtDay(ch.date) + ': ' + perRun(after.value) + ' over ' + after.runs + ' runs (was ' + perRun(before.value) + ').'
        : 'Covered by your CLAUDE.md working rules since ' + fmtDay(ch.date) + '. Waiting for new runs to compare.';
      doRow.append(el('span', 'note', note));
    } else if (!e.plugin) {
      const body = el('span', 'note', 'Your own skill: ask Claude for a fixed version.');
      doRow.append(copyButton(fixRequest(e), 'Copy request for Claude', body));
    }
    doRow.append(btnEl('link', 'Details →', () => go('skill', { key: e.key, name: e.name })));
    card.append(doRow);
    return card;
  }

  /* ---------- usage (ported from the Claude usage dashboard) ---------- */
  const dollars = (n) => (n >= 100 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2));
  const compact = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n));
  const pctTxt = (v) => (v > 0 && v < 0.005 ? '<1%' : Math.round(v * 100) + '%');
  const usageTotals = () => S.usageTotals(state.daily, state.sessions);
  // Usage going up or down is neither good nor bad, so the change stays neutral grey.
  // Litres as L or mL; a range as "530–1,270 L".
  const litres = (v) => (v < 1 ? Math.round(v * 1000) + ' mL' : v < 10 ? v.toFixed(1) + ' L' : Math.round(v).toLocaleString('en-US') + ' L');
  const litreRange = (w) => { const lo = litres(w.lo), hi = litres(w.hi); return lo.split(' ')[1] === hi.split(' ')[1] ? lo.split(' ')[0] + '–' + hi : lo + '–' + hi; };
  const perK = (w, output) => (output ? Math.round((w.lo / output) * 1e6) + '–' + Math.round((w.hi / output) * 1e6) + ' mL' : '—');
  const changeTxt = (now, before) => { const c = S.change(now, before); return c ? (c.up ? '▲ ' : '▼ ') + c.pct + '%' : 'new'; };
  function shareCell(v) {
    const td = el('td', 'n'); const w = el('span', 'share'); const bar = el('i'); bar.style.width = Math.max(2, Math.round(v * 64)) + 'px';
    w.append(bar, el('span', null, pctTxt(v))); td.append(w); return td;
  }
  // cols: [header, value fn, className]; rows past `limit` go behind "Show all".
  function usageTable(rows, cols, limit) {
    const make = (list, withHead) => {
      const t = el('table', 'utable');
      if (withHead) { const tr = el('tr'); cols.forEach(([h, , c]) => tr.append(el('th', c || '', h))); const th = el('thead'); th.append(tr); t.append(th); }
      const tb = el('tbody');
      list.forEach((r) => { const tr = el('tr'); cols.forEach(([, f, c]) => { const v = f(r); tr.append(v instanceof Node ? v : el('td', c || '', v)); }); tb.append(tr); });
      t.append(tb); return t;
    };
    const box = el('div');
    box.append(make(rows.slice(0, limit), true));
    if (rows.length > limit) {
      const d = el('details', 'umore');
      d.append(el('summary', null, 'Show ' + (rows.length - limit) + ' more'), make(rows.slice(limit), false));
      box.append(d);
    }
    return box;
  }
  // Ten weeks of the headline's number, this week in ink. A week with under 10 messages is a gap: 0% of two messages says nothing.
  function renderTrend(c) {
    const few = 10, shown = (w) => w.messages >= few, seen = c.weeks.filter(shown), max = Math.max(0.1, ...seen.map((w) => w.rate));
    $('trend').hidden = seen.length < 2;
    const box = el('div', 'tbars');
    c.weeks.forEach((w, i) => {
      const col = el('div', 'tbar' + (i === c.weeks.length - 1 ? ' now' : '')), bar = el('i');
      bar.style.height = !shown(w) ? '0' : Math.max(2, Math.round(w.rate / max * 72)) + 'px';
      col.append(el('b', null, !shown(w) ? '–' : Math.round(w.rate * 100) + '%'), bar, el('span', null, fmtDay(w.to)));
      col.title = fmtDay(w.from) + ' to ' + fmtDay(w.to) + ': ' + (w.messages ? plural(w.corrections, 'correction') + ' in ' + plural(w.messages, 'message') + (shown(w) ? '' : ', too few to show') : 'no messages');
      box.append(col);
    });
    $('trend-chart').replaceChildren(box);
  }
  function renderUsageLine() {
    const line = $('usage-line');
    line.replaceChildren();
    if (!state.daily.length) return;
    const t = usageTotals(), a = t.last30, b = t.prev30;
    line.append(el('span', null, 'Last 30 days:'));
    const item = (v, label, d) => { const s = el('span'); s.append(el('b', null, v), ' ' + label + (d ? ' (' + d + ')' : '')); line.append(s); };
    item(compact(a.output), 'output tokens', changeTxt(a.output, b.output));
    item(String(a.sessions), 'sessions');
    item(String(a.active_days), 'active days');
    line.append(btnEl('link', 'Usage →', () => setTab('usage')));
  }
  function renderUsage() {
    if (!state.daily.length) { $('u-stats').replaceChildren(el('div', 'empty', 'Usage data didn’t load.')); return; }
    const t = usageTotals(), a = t.last30, b = t.prev30;
    $('u-fresh').textContent = 'Data through ' + fmtDay(t.latest) + '. Refreshed each morning from your Claude Code logs.';
    // A total that leaves out much of the output says so, and isn't compared with one that doesn't.
    const whole = (x, y, what, change) => (x > 0.98 && y > 0.98 ? change : x > 0.98 ? 'some models had no ' + what + ' before' : 'Only ' + Math.round(x * 100) + '% of output has ' + (what === 'estimate' ? 'an ' : 'a ') + what);
    const stats = $('u-stats');
    stats.replaceChildren();
    [['At API prices', dollars(a.cost), whole(a.covered, b.covered, 'price', changeTxt(a.cost, b.cost))], ['Water, litres', Math.round(a.water.lo).toLocaleString('en-US') + '–' + Math.round(a.water.hi).toLocaleString('en-US'), whole(a.water.covered, b.water.covered, 'estimate', changeTxt(a.water.lo, b.water.lo))], ['Output tokens', compact(a.output), changeTxt(a.output, b.output)], ['Total processed', compact(a.total), changeTxt(a.total, b.total)],
     ['Sessions', String(a.sessions), changeTxt(a.sessions, b.sessions)], ['Active days', String(a.active_days), changeTxt(a.active_days, b.active_days)]]
      .forEach(([label, v, d]) => { const c = el('div', 'ustat'); c.append(el('span', null, label), el('b', null, v), el('small', null, d)); stats.append(c); });

    // Output per day, every day from the first log, with recent 30 days in ink.
    const { days, max, peak } = S.outputByDay(state.daily, t.first, t.latest);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    const W = days.length * 4, H = 100;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Output tokens per day; peak ' + compact(peak[1]) + ' on ' + fmtDay(peak[0]));
    days.forEach(([d, v], i) => {
      const h = Math.max(v ? 1 : 0, (v / max) * H);
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', i * 4); r.setAttribute('y', H - h); r.setAttribute('width', 3); r.setAttribute('height', h);
      if (d >= a.start) r.setAttribute('class', 'is-recent');
      const tt = document.createElementNS(NS, 'title'); tt.textContent = fmtDay(d) + ': ' + compact(v) + ' output tokens'; r.append(tt);
      svg.append(r);
    });
    const axis = el('div', 'axis');
    axis.append(el('span', null, fmtDay(t.first)), el('span', null, 'Peak ' + compact(peak[1]) + ' on ' + fmtDay(peak[0]) + ' · last 30 days highlighted'), el('span', null, fmtDay(t.latest)));
    $('u-chart').replaceChildren(svg, axis);

    $('u-alltime').textContent = 'All time since ' + fmtDay(t.first) + ': ' + dollars(t.all.cost) + ' at API prices' + (t.all.covered > 0.98 ? '' : ' (' + Math.round(t.all.covered * 100) + '% of output has a price)') + ', ' + compact(t.all.output) + ' output tokens, ' + t.all.sessions + ' sessions on ' + t.all.active_days + ' days';
    const projects = S.usageBy(state.daily, 'project', state.sessions);
    $('u-projects').replaceChildren(usageTable(projects, [['Project', (r) => r.name, 'name'], ['Output', (r) => compact(r.output), 'n'], ['Sessions', (r) => String(r.sessions), 'n hide-sm'], ['Share', (r) => shareCell(r.share), 'n']], 6));
    $('u-machines').replaceChildren(usageTable(S.usageBy(state.daily, 'machine', state.sessions), [['Machine', (r) => r.name, 'name'], ['Output', (r) => compact(r.output), 'n'], ['Last used', (r) => fmtDay(r.last), 'n'], ['Last synced', (r) => (state.synced[r.name] ? fmtDay(state.synced[r.name]) : '—'), 'n']], 6));
    $('u-models').replaceChildren(usageTable(S.usageBy(state.daily, 'model'), [['Model', (r) => r.name, 'name'], ['Output', (r) => compact(r.output), 'n'], ['Cost', (r) => (r.unpriced ? '—' : dollars(r.cost)), 'n'], ['Share', (r) => shareCell(r.share), 'n']], 6));
    const w = t.all.water, spanDays = days.length, C = S.WATER_COMPARE;
    const wHead = el('p'); wHead.append(el('b', null, perK(w, t.all.output)), ' per 1,000 output tokens, all time.');
    const wAll = el('p', 'small muted', litreRange(w) + ' since ' + fmtDay(t.first) + ': about ' + Math.max(1, Math.round(w.lo / C.shower)) + '–' + Math.round(w.hi / C.shower) + ' ten-minute showers, or '
      + (w.lo / (C.usPersonDay * spanDays) * 100).toFixed(1) + '–' + (w.hi / (C.usPersonDay * spanDays) * 100).toFixed(1) + '% of an average American’s water over the same ' + spanDays + ' days.'
      + (w.unknown ? ' Covers ' + Math.round(w.covered * 100) + '% of your output: EcoLogits has no data for the other models.' : ''));
    const share = (v) => { const p = v * 100; return p < 1 ? p.toFixed(2) : String(Math.round(p)); };
    const wBodies = el('div', 'wbody');
    S.waterBodies(w).forEach((b) => {
      const row = el('div', 'wbr'), name = el('span', 'wn');
      name.append(el('b', null, b.name), el('span', null, b.size));
      row.title = b.source;
      if (b.hi >= 1) {
        row.append(name, el('span', 'wv', b.lo.toFixed(1) + '–' + b.hi.toFixed(1) + ' full'));
        const cells = el('div', 'wcells');
        for (let i = 0; i < Math.min(Math.ceil(b.hi), 40); i++) cells.append(el('i', i + 1 <= b.lo ? '' : 'hi'));
        row.append(cells);
      } else {
        row.append(name, el('span', 'wv', share(b.lo) + '–' + share(b.hi) + '% full'));
        const tank = el('div', 'wtank'), lo = el('i'), hi = el('i', 'hi');
        lo.style.width = b.lo > 0 ? 'max(2px, ' + b.lo * 100 + '%)' : '0'; hi.style.width = b.hi * 100 + '%';
        tank.append(hi, lo); row.append(tank);
      }
      wBodies.append(row);
    });
    const wKey = el('p', 'small muted', 'All your water since ' + fmtDay(t.first) + ', poured into each. Dark: the low estimate. Faded: up to the high one. Sizes: EPA WaterSense (bathtub), Angi (hot tub), swimmingpool.com (backyard pool), World Aquatics (Olympic pool).');
    const wModels = S.usageBy(state.daily, 'model').filter((r) => !r.water.unknown);
    const wCredit = el('p', 'small muted', 'Inspired by ');
    const wLink = el('a', null, 'Andy Masley’s “What your chatbot use actually costs”'); wLink.href = 'https://andymasley.com/visuals/ai-prompt-footprint/'; wLink.target = '_blank'; wLink.rel = 'noopener';
    wCredit.append(wLink, ', using the same EcoLogits method.');
    $('u-water').replaceChildren(wHead, wAll, wBodies, wKey, usageTable(wModels, [['Model', (r) => r.name, 'name'], ['Per 1K output', (r) => perK(r.water, r.output), 'n'], ['Total', (r) => litreRange(r.water), 'n']], 6), wCredit);
    const priced = state.rows.filter((x) => x.s.priced >= 3 && !x.e.retired).map((x) => ({ name: x.e.name, per: x.s.cost / x.s.priced, runs: x.s.priced, total: x.s.cost })).sort((a, b) => b.per - a.per);
    $('u-skills').replaceChildren(priced.length ? usageTable(priced, [['Skill', (r) => r.name, 'name'], ['Per run', (r) => dollars(r.per), 'n'], ['Runs', (r) => String(r.runs), 'n hide-sm'], ['Total', (r) => dollars(r.total), 'n']], 6)
      : el('div', 'empty', 'Shows once skill runs carry token counts (after each machine’s next sync).'));
    $('u-agents').replaceChildren(usageTable(S.usageBy(state.daily, 'agent'), [['Who', (r) => r.name, 'name'], ['Output', (r) => compact(r.output), 'n'], ['Share', (r) => shareCell(r.share), 'n']], 6));
    $('u-kinds').replaceChildren(usageTable(S.tokenKinds(state.daily), [['Kind', (r) => r.name, 'name'], ['Tokens', (r) => compact(r.tokens), 'n'], ['Share', (r) => shareCell(r.share), 'n']], 6));
    const sv = S.toolServers(state.servers);
    sv.rows = sv.rows.filter((r) => r.calls);
    const neverCalled = (names) => { const d = el('details', 'umore'); d.append(el('summary', null, names.length + ' never called'), el('p', 'small muted', names.join(', '))); return d; };
    const KIND = { plugin: 'Plugin', 'settings folder': 'Loaded by your settings', 'chat folder': 'Made in a chat', 'mods folder': 'In your mods folder', 'settings hook': 'Settings hook' };
    const modStatus = (m) => { const td = el('td');
      if (m.loads > 1) td.append(el('span', 'mod-warn', 'Loads ' + m.loads + '×'));
      else td.textContent = m.on ? 'On' : m.kind === 'mods folder' ? 'Not loaded' : 'Off';
      return td; };
    const modUse = (m) => (!m.on ? '—' : m.kind === 'settings hook' ? 'Runs on ' + m.events.join(', ')
      : m.use.length ? m.use.map((u) => '/' + u.command + ': ' + (u.runs ? u.runs + (u.runs === 1 ? ' run' : ' runs') + ', last ' + fmtDay(u.last_day) : 'not run yet')).join('; ')
      : 'No commands; runs on its own');
    const modName = (m) => { const td = el('td', 'name'); td.append(el('span', null, m.name), el('span', 'mod-sub', (KIND[m.kind] || m.kind) + (state.machines.length > 1 ? ' · ' + m.machines.join(', ') : ''))); return td; };
    $('u-mods').replaceChildren(state.mods.length ? usageTable(state.mods, [['Mod', modName, 'name'], ['Status', modStatus, ''], ['Use', modUse, '']], 8)
      : el('p', 'small muted', 'No mods reported yet. Each machine lists its mods at its next hourly sync.'));
    $('u-servers').replaceChildren(...(sv.rows.length ? [usageTable(sv.rows, [['Server', (r) => r.server, 'name'], ['Calls', (r) => r.calls.toLocaleString('en-US'), 'n'], ['Sessions', (r) => String(r.sessions), 'n hide-sm'], ['Last used', (r) => (r.last_day ? fmtDay(r.last_day) : 'never'), 'n']], 8), ...(sv.unused.length ? [neverCalled(sv.unused)] : [])]
      : [el('div', 'empty', 'Shows after each machine’s next two syncs.')]));
    const top = S.biggestSessions(state.sessions, 10);
    $('u-top').replaceChildren(usageTable(top, [['Project', (r) => r.project, 'name'], ['Started', (r) => fmtDay(r.first_day), 'n hide-sm'], ['Responses', (r) => String(r.responses), 'n hide-sm'], ['Output', (r) => compact(r.output), 'n']], 5));
  }

  /* ---------- skills ---------- */
  function skillRow(x, rated) {
    const n = x.s.runs.length, total = n + x.e.runs_auto;
    const row = btnEl('sk-row', '', () => go('skill', { key: x.e.key, name: x.e.name }));
    const name = el('span', 'sk-name');
    name.append(el('b', null, x.e.name));
    if (sourceTag(x.e)) name.append(el('span', 'src', sourceTag(x.e)));
    const metric = el('span', 'sk-metric');
    if (rated) { metric.append(document.createTextNode(rate(x).toFixed(1) + ' ')); metric.append(el('small', null, 'per run')); }
    else if (x.st === 'auto') metric.append(el('small', null, 'automatic'));
    else if (x.st === 'new') metric.append(el('small', null, (MIN_RUNS - n) + ' more to rate'));
    else if (x.st === 'updated') metric.append(el('small', null, (MIN_RUNS - (x.since ? x.since.runs : 0)) + ' more to rate'));
    row.append(name, metric, el('span', 'sk-runs', total ? total + (total === 1 ? ' run' : ' runs') : ''), el('span', 'sk-caret', '›'));
    return row;
  }
  function renderSkills() {
    const rows = state.rows;
    const box = $('skill-groups');
    box.replaceChildren();
    ['fix', 'watch', 'updated', 'working'].map((k) => [k, STATUS[k].label]).forEach(([k, label]) => {
      const items = rows.filter((x) => x.st === k).sort(sortRows);
      if (!items.length) return;
      const g = el('section', 'group'); g.id = 'grp-' + k;
      const head = el('div', 'group-head');
      head.append(el('span', 'dot d-' + k), el('h3', 'label', label), el('span', 'n', String(items.length)));
      const list = el('div', 'skill-list');
      items.forEach((x) => list.append(skillRow(x, k !== 'updated')));
      g.append(head, list);
      box.append(g);
    });
    const tail = el('div');
    const stale = S.staleSkills(rows, state.latestDay), staleKeys = new Set(stale.map((x) => x.e.key));
    [['new', 'Not enough data yet', 'Used, but fewer than 5 runs you started, or only started by automations.', (x) => x.st === 'new' || x.st === 'auto'],
     ['stale', 'Not used in 60 days', 'Ran before, but not since ' + fmtDay(S.shiftDay(state.latestDay, -60)) + '. A cleanup list.', (x) => staleKeys.has(x.e.key)],
     ['unused', 'Unused', 'Installed but not seen in your logs.', (x) => x.st === 'unused']].forEach(([k, label, hint, pick]) => {
      const items = k === 'stale' ? stale : rows.filter(pick).sort(sortRows);
      if (!items.length) return;
      const d = el('details', 'more'); d.id = 'grp-' + k;
      const sum = el('summary');
      sum.append(el('b', null, label), el('span', null, items.length + ' · ' + hint));
      if (k === 'unused') {
        const bySrc = {};
        items.forEach((x) => { const src = sourceTag(x.e) || 'Other'; (bySrc[src] = bySrc[src] || []).push(x.e.name); });
        const box2 = el('div', 'unused');
        Object.entries(bySrc).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).forEach(([src, names]) => {
          const row = el('div', 'unused-row');
          const list2 = el('span', 'unused-names');
          names.sort().forEach((nm, i) => list2.append(el('span', 'nm', nm + (i < names.length - 1 ? ',' : '')), ' '));
          row.append(el('span', 'unused-src', src + ' · ' + names.length), list2);
          box2.append(row);
        });
        d.append(sum, box2);
      } else {
        const list = el('div', 'skill-list');
        items.forEach((x) => { const row = skillRow(x, false); if (k === 'stale') row.querySelector('.sk-metric').replaceChildren(el('small', null, 'last ' + fmtDay(x.last))); list.append(row); });
        d.append(sum, list);
      }
      tail.append(d);
    });
    box.append(tail);
  }

  /* ---------- one skill ---------- */
  function sec(title) { const s = el('section', 'sec'); s.append(el('h3', 'label', title)); return s; }
  function renderSkillPage(key) {
    const box = $('view-skill');
    box.replaceChildren();
    const x = state.rows.find((r) => r.e.key === key);
    if (!x) { box.append(el('div', 'empty', 'This skill isn’t in the latest data.')); return; }
    const { e, s, st } = x;
    const c = cardFor(e);
    const th = themeById();
    const n = s.runs.length;

    const head = el('div', 'skill-head');
    head.append(el('h2', 'page-title', e.name));
    const meta = el('div', 'skill-meta');
    meta.append(el('span', 'pill pill-' + st, STATUS[st].label));
    if (sourceTag(e)) meta.append(el('span', null, sourceTag(e)));
    if (n + e.runs_auto) meta.append(el('span', null, (n + e.runs_auto) + ' runs' + (e.runs_auto ? ' (' + e.runs_auto + ' automatic)' : '')));
    head.append(meta);
    if (e.description) head.append(el('p', 'skill-desc', firstSentence(e.description)));
    box.append(head);
    if (e.retired) {
      const note = el('p', 'retired-note');
      note.append(el('b', null, 'Retired ' + fmtDay(e.retired.on) + '. '), document.createTextNode(e.retired.reason));
      box.append(note);
    }

    // Status
    const status = sec('Status');
    if (n && n < MIN_RUNS && st !== 'retired') {
      const more = MIN_RUNS - n;
      status.append(el('p', 'small muted', 'Needs ' + more + ' more ' + (more === 1 ? 'run' : 'runs') + ' you start before it gets a rating. So far: ' + n + (n === 1 ? ' run' : ' runs') + ' you started' + (e.runs_auto ? ' and ' + e.runs_auto + ' automatic' : '') + ', with ' + s.process + ' process ' + (s.process === 1 ? 'correction' : 'corrections') + '.'));
    } else if (n) {
      const big = el('div', 'metric-main');
      big.append(el('b', null, rate(x).toFixed(1)), el('span', null, 'process corrections per run, over ' + n + (n === 1 ? ' run' : ' runs') + ' you started'));
      status.append(big);
      if (s.all - s.process > 0) status.append(el('p', 'small muted', 'Plus ' + (s.all - s.process) + ' design-iteration ' + (s.all - s.process === 1 ? 'correction' : 'corrections') + ' on what was being built, not counted.'));
      if (s.priced) status.append(el('p', 'small muted', 'About ' + dollars(s.cost / s.priced) + ' per run at API prices, over ' + s.priced + (s.priced === 1 ? ' run' : ' runs') + ' with token counts.'));
      const ch = st !== 'retired' ? changeFor(e, s.runs) : null;
      if (ch) {
        const ba = el('div', 'beforeafter');
        const before = processRate(s.runs, null, ch.date), after = processRate(s.runs, ch.date, null);
        const h = el('div', 'ba-head');
        h.append(el('span', 'small', 'Since the ' + changeKind(ch) + ' on ' + fmtDay(ch.date)));
        if (improved(before, after)) h.append(el('span', 'pill pill-working', '✓ Fewer corrections'));
        ba.append(h);
        if (before && after) ba.append(compareBars(before, after, perRun));
        else ba.append(el('span', 'small muted', after ? 'No runs before the change to compare.' : 'Waiting for runs after the change.'));
        status.append(ba);
      }
    } else if (e.runs_auto) {
      status.append(el('p', 'small', 'Only started by subagents or automations (' + e.runs_auto + ' runs), so there are no messages from you to judge it by.'));
    } else {
      status.append(el('p', 'small', 'Installed but not used in the logs so far.'));
    }
    box.append(status);

    // Where it misses
    const pats = topMisses(x);
    const cxs = Object.entries(s.ctx).sort((a, b) => b[1] - a[1]);
    if (c.why || pats.length || s.misfits.length || cxs.length) {
      const where = sec('Where it misses');
      if (c.why) where.append(el('p', null, c.why));
      if (pats.length) {
        const px = el('div', 'chips');
        px.append(el('span', 'chips-label', 'Misses'));
        pats.forEach(([id, v]) => px.append(btnEl('tag tag-btn', th[id].name + ' · ' + v, () => {
          state.flow = null; $('c-skill').value = e.ids[0]; $('c-theme').value = id; $('c-context').value = ''; $('c-only').value = 'all'; renderCorrections(); go('corrections');
        })));
        where.append(px);
      }
      if (cxs.length) {
        const cx = el('div', 'chips');
        cx.append(el('span', 'chips-label', 'Used for'));
        cxs.forEach(([k, v]) => cx.append(btnEl('tag tag-btn', k + ' · ' + v, () => {
          $('r-skill').value = e.ids[0]; $('r-context').value = k; $('r-only').value = 'all'; renderRuns(); go('runs');
        })));
        where.append(cx);
      }
      if (s.misfits.length) {
        const mf = el('div', 'misfits');
        mf.append(el('div', 'chips-label', 'Wrong skill for the job · ' + s.misfits.length + (s.misfits.length === 1 ? ' run' : ' runs')));
        s.misfits.slice(0, 2).forEach((r) => {
          const t = r.type;
          const cover = S.coveredBy(state.changes, r);
          const line = btnEl('misfit', '', () => openRun(r.run));
          line.append(el('span', 'tag', cover ? 'Covered now by ' + cover : t.fit + (t.better_skill ? ': ' + shortSkill(t.better_skill) : '')), el('span', null, (t.note || t.context) + ' · ' + fmtDay(r.day)), el('span', 'arrow', '→'));
          mf.append(line);
        });
        if (s.misfits.length > 2) mf.append(btnEl('link', 'See all ' + s.misfits.length, () => {
          $('r-skill').value = e.ids[0]; $('r-context').value = ''; $('r-only').value = 'misfit'; renderRuns(); go('runs');
        }));
        where.append(mf);
      }
      box.append(where);
    }

    // Fix
    if (st !== 'retired' && (st === 'fix' || st === 'watch' || st === 'updated' || c.zip || c.gap)) {
      const fx = sec('Fix');
      if (st === 'updated') {
        const left = MIN_RUNS - (x.since ? x.since.runs : 0);
        fx.append(el('p', 'small', 'Changed on ' + fmtDay(changeFor(e, s.runs).date) + '. Judged again after ' + left + ' more ' + (left === 1 ? 'run' : 'runs') + '.'));
      }
      if (c.zip) {
        fx.append(el('p', null, c.fix_note || 'A fixed version of this skill.'));
        if (c.installed) fx.append(el('p', 'small muted', 'Installed ' + fmtDay(c.installed) + '.'));
        if (st !== 'updated') fx.append(downloadButton(c.zip));
      } else if (e.plugin) {
        fx.append(el('p', 'small', 'Plugin skill: fixed through the working rules in your CLAUDE.md, so it stays in sync with the plugin and the skills that call it.'));
        const rules = [...new Set(pats.map(([id]) => RULE_FOR[id]).filter(Boolean))];
        rules.forEach((r) => { const p = el('p', 'fix-rule'); p.append(el('b', null, '✓ '), document.createTextNode(r)); fx.append(p); });
        if (!rules.length) fx.append(el('p', 'small muted', 'No single rule targets its misses yet.'));
      } else if (st === 'fix' || st === 'watch') {
        const body = el('p', 'small', 'Your own skill: ask Claude for a fixed version built from these misses, then upload it.');
        fx.append(body, copyButton(fixRequest(e), 'Copy request for Claude', body));
      }
      if (c.prompt_tip) { const p = el('p', 'suggest'); p.append(el('b', null, 'In your prompt: '), document.createTextNode(c.prompt_tip)); fx.append(p); }
      if (c.gap) { const p = el('p', 'suggest gap'); p.append(el('b', null, 'Missing skill: '), document.createTextNode(c.gap)); fx.append(p); }
      box.append(fx);
    }

    // Changes: this skill's entries in the change log
    const log = S.skillChanges(state.changes, e);
    if (log.length) {
      const cs = sec('Changes');
      const ul = el('ul', 'changes small');
      log.forEach((ch) => { const li = el('li'); li.append(el('span', 'cl-date', fmtDay(ch.date)), el('span', 'tag', CHANGE_KIND[ch.kind] || ch.kind), el('span', null, ch.change)); ul.append(li); });
      cs.append(ul);
      box.append(cs);
    }
  }

  /* ---------- foot of Skills: how the status works, retired skills ---------- */
  const CHANGE_KIND = { rules: 'Working rules', skill: 'Skill', retired: 'Retired', labels: 'Tracking', page: 'This page' };
  function renderRetired() {
    const li = $('howto-status'); li.replaceChildren();
    const b = (t) => el('b', null, t);
    li.append(b('Needs a fix'), ' above ' + S.FIX_ABOVE + ' per run, ', b('Watch'), ' from ' + S.WATCH_FROM + ', ', b('Working'), ' below. Fewer than ' + S.MIN_RUNS + ' runs you started: ', b('Not enough data'), '. A flagged skill you edit (or fix with working rules) shows ', b('Updated, waiting for runs'), ' until it has ' + S.MIN_RUNS + ' runs since the change, then is judged on those alone.');
    const list = $('retired-list');
    list.replaceChildren();
    const retired = state.rows.filter((x) => x.st === 'retired').sort((a, b) => (b.s.runs.length + b.e.runs_auto) - (a.s.runs.length + a.e.runs_auto));
    $('retired').hidden = !retired.length;
    $('retired-n').textContent = retired.length + ' · No longer installed, and not counted.';
    retired.forEach((x) => list.append(skillRow(x, false)));
  }

  /* ---------- workflows: sessions grouped by their first skill, each drawn as a map ---------- */
  const HOOK_NAME = { keep_going: 'keep going', vault_guard: 'vault guard', hand_off: 'hand-off check', wrong_shell: 'wrong-shell check', one_check: 'one check at a time', update_check: 'update check', land: 'land' };
  const wfFrom = () => S.shiftDay(state.latestDay, -(state.wf.days - 1));
  const wfPeriod = () => 'last ' + state.wf.days + ' days';
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); Object.entries(attrs || {}).forEach(([k, v]) => n.setAttribute(k, v)); if (text !== undefined) n.textContent = text; return n; };
  const measure = document.createElement('canvas').getContext('2d');
  // Cut a step name to fit its box, measured in the font it's drawn in.
  function fit(text, font, max) {
    measure.font = font + ' ' + getComputedStyle(document.body).fontFamily;
    if (measure.measureText(text).width <= max) return text;
    let t = text;
    while (t.length > 1 && measure.measureText(t + '…').width > max) t = t.slice(0, -1);
    return t + '…';
  }
  function openFlowCorrections(label, ids) {
    $('c-skill').value = ''; $('c-theme').value = ''; $('c-context').value = ''; $('c-only').value = 'all';
    state.flow = { label: label + ', ' + wfPeriod(), ids: new Set(ids) };
    renderCorrections(); go('corrections');
  }
  // One map, wide (steps in columns, left to right) or for a phone (steps in rows, top to bottom).
  function drawMap(f, vertical, uid) {
    const B = vertical ? { h: 62, step: 130, t: 25, m: 48, title: '600 16px' } : { w: 140, h: 48, gap: 50, row: 60, t: 20, m: 38, title: '600 13px' };
    const cols = Math.max(...f.nodes.map((n) => n.col)) + 1;
    if (!vertical && cols > 4) { B.w = 120; B.gap = 28; }   // a long workflow gets smaller boxes, not smaller text
    const byCol = {};
    f.nodes.forEach((n) => { (byCol[n.col] = byCol[n.col] || []).push(n); });
    Object.values(byCol).forEach((ns) => ns.sort((a, b) => a.lane - b.lane));
    const at = {};
    let W, H;
    if (vertical) {
      // Steps in one row share the width; one step that the wide map moved aside keeps to that side.
      const maxN = Math.max(2, ...Object.values(byCol).map((ns) => ns.length));
      const w = Math.min(148, (332 - 16 * (maxN - 1)) / maxN), step = (332 - w) / (maxN - 1);
      Object.values(byCol).forEach((ns) => ns.forEach((n, i) => {
        const k = ns.length === 1 && n.lane ? (n.lane < 0 ? -0.5 : 0.5) : i - (ns.length - 1) / 2;
        at[n.step] = { x: 170 + k * step - w / 2, y: 2 + n.col * B.step, w };
      }));
      W = 340; H = (cols - 1) * B.step + B.h + 4;
    } else {
      const lo = Math.min(...f.nodes.map((n) => n.lane)), hi = Math.max(...f.nodes.map((n) => n.lane));
      f.nodes.forEach((n) => { at[n.step] = { x: 10 + n.col * (B.w + B.gap), y: 10 + (n.lane - lo) * B.row, w: B.w }; });
      W = 20 + cols * B.w + (cols - 1) * B.gap; H = 20 + (hi - lo) * B.row + B.h;
    }
    const svg = svgEl('svg', { class: vertical ? 'flow-v' : 'flow', viewBox: '0 0 ' + W + ' ' + H, role: 'group', 'aria-label': f.name + ': ' + [...f.nodes].sort((a, b) => a.col - b.col || a.lane - b.lane).map((n) => n.step).join(', ') });
    if (!vertical) svg.setAttribute('width', W);
    const defs = svgEl('defs');
    const mk = svgEl('marker', { id: 'ah-' + uid, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, markerUnits: 'userSpaceOnUse', orient: 'auto' });
    mk.append(svgEl('path', { d: 'M0,0L10,5L0,10z', style: 'fill:var(--text-2)' }));
    const pat = svgEl('pattern', { id: 'mix-' + uid, width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
    pat.append(svgEl('rect', { width: 8, height: 8, style: 'fill:var(--card)' }), svgEl('rect', { width: 4, height: 8, style: 'fill:var(--ink)' }));
    defs.append(mk, pat); svg.append(defs);
    // Arrows: width by the share of sessions that went that way. An arrow that skips steps runs straight along its
    // own row (or column) and bends only in the last gap. Arrows back to an earlier step aren't drawn.
    f.edges.filter((e) => !e.back).forEach((e) => {
      const a = at[e.from], b = at[e.to];
      let d, lx, ly;
      if (vertical) {
        const sx = a.x + a.w / 2, sy = a.y + B.h, tx = b.x + b.w / 2, ty = b.y - 2, my = ty - (B.step - B.h), dy = (ty - my) / 2;
        d = 'M' + sx + ',' + sy + ' L' + sx + ',' + my + ' C' + sx + ',' + (my + dy) + ' ' + tx + ',' + (ty - dy) + ' ' + tx + ',' + ty;
        lx = (sx + (my > sy ? sx : tx)) / 2 + 9; ly = (sy + (my > sy ? my : ty)) / 2 + 5;
      } else {
        const sx = a.x + a.w, sy = a.y + B.h / 2, tx = b.x - 2, ty = b.y + B.h / 2, mx = tx - B.gap + 2, dx = (tx - mx) / 2;
        d = 'M' + sx + ',' + sy + ' L' + mx + ',' + sy + ' C' + (mx + dx) + ',' + sy + ' ' + (tx - dx) + ',' + ty + ' ' + tx + ',' + ty;
        lx = (mx > sx ? (sx + mx) / 2 : (sx + tx) / 2) - 8; ly = (mx > sx ? sy : Math.min(sy, ty) + Math.abs(ty - sy) / 2) - 7;
      }
      svg.append(svgEl('path', { class: 'edge', d, 'stroke-width': (1 + 4 * e.count / f.sessions).toFixed(1), 'marker-end': 'url(#ah-' + uid + ')' }), svgEl('text', { class: 'elabel', x: lx, y: ly }, e.count + '×'));
    });
    f.nodes.forEach((n) => {
      const p = at[n.step], band = n.who === 'both' ? 20 : 11;
      const g = svgEl('g', { class: 'node' + (n.who === 'claude' ? '' : ' ' + n.who) + (n.optional ? ' opt' : '') + (n.corr ? ' has-corr' : '') });
      g.append(svgEl('title', null, n.step + ': ' + n.runs + (n.runs === 1 ? ' run' : ' runs') + ' in ' + n.sessions + ' of ' + f.sessions + ' sessions' + (n.corr ? ', ' + n.corr + (n.corr === 1 ? ' correction' : ' corrections') : '')
        + '. ' + (n.who === 'you' ? 'You typed it.' : n.who === 'both' ? 'You and Claude ran it.' : 'Claude ran it.')));
      g.append(svgEl('rect', { x: p.x, y: p.y, width: p.w, height: B.h, rx: 8 }));
      if (n.who === 'both') g.append(svgEl('rect', { class: 'band', x: p.x + 1, y: p.y + 1, width: 12, height: B.h - 2, rx: 7, fill: 'url(#mix-' + uid + ')' }));
      g.append(svgEl('text', { class: 't', x: p.x + band, y: p.y + B.t }, fit((n.who === 'you' ? '/' : '') + n.step, B.title, p.w - band - 8)));
      g.append(svgEl('text', { class: n.corr ? 'r' : 'm', x: p.x + band, y: p.y + B.m }, n.runs + (n.runs === 1 ? ' run' : ' runs') + (n.corr ? ' · ' + n.corr + ' corr.' : '')));
      if (n.corr) {
        const open = () => openFlowCorrections(n.step + ' in ' + f.name, n.ids);
        g.setAttribute('role', 'button'); g.setAttribute('tabindex', '0'); g.setAttribute('aria-label', n.corr + ' corrections on ' + n.step + ': open them');
        g.addEventListener('click', open);
        g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
      }
      svg.append(g);
    });
    return svg;
  }
  function offText(o) {
    return o.kind === 'missing' ? o.step + ' ran in ' + o.n + ' of ' + o.of : o.n + ' of ' + o.of + ' went from ' + o.from + ' to ' + o.to + ', not ' + o.instead;
  }
  function renderWorkflows() {
    const from = wfFrom(), to = state.latestDay;
    const all = S.workflows(state.runs, { from, to, project: '' }, state.design);
    const sel = $('wf-project');
    if (!all.projects.includes(state.wf.project)) state.wf.project = '';
    fillSelect(sel, all.projects.map((p) => [p, p]), 'All projects');
    sel.value = state.wf.project;
    const w = state.wf.project ? S.workflows(state.runs, { from, to, project: state.wf.project }, state.design) : all;
    document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.days) === state.wf.days)));
    $('wf-answer').textContent = w.sessions + (w.sessions === 1 ? ' session' : ' sessions') + ' with a skill in the ' + wfPeriod() + (state.wf.project ? ' in ' + state.wf.project : '') + '. '
      + (w.flows.length ? w.flows.length + (w.flows.length === 1 ? ' workflow covers ' : ' workflows cover ') + w.covered + '.' : 'No workflow has 3 sessions yet.');
    const list = $('wf-list');
    list.replaceChildren();
    if (!w.sessions) list.append(el('div', 'empty', 'No sessions with a skill in this period.'));
    w.flows.forEach((f, i) => {
      const card = el('article', 'card wf');
      const head = el('div', 'wf-head');
      head.append(el('h3', null, f.name), el('span', null, f.sessions + ' sessions · ' + Math.round(f.share * 100) + '%'));
      const bar = el('div', 'wf-bar'); const fill = el('i'); fill.style.width = (f.share * 100) + '%'; bar.append(fill);
      card.append(head, bar, drawMap(f, false, i + 'w'), drawMap(f, true, i + 'v'));
      if (i === 0) {
        const key = el('div', 'key');
        [['you', 'You'], ['both', 'Both'], ['', 'Claude']].forEach(([k, label]) => { const s = el('span'); s.append(el('i', 'sw' + (k ? ' ' + k : '')), label); key.append(s); });
        key.append(el('span', null, 'Dashed: under half the sessions'));
        card.append(key);
      }
      const sum = el('p', 'wf-sum');
      if (f.designed) sum.append(f.off.length ? 'Off design: ' + f.off.map(offText).join('; ') + '. ' : 'Matches the design. ');
      if (f.corrections) sum.append(btnEl('link bad', f.corrections + (f.corrections === 1 ? ' correction ▸' : ' corrections ▸'), () => openFlowCorrections(f.name, f.runs)));
      if (f.alsoRan.length) {
        if (sum.childNodes.length) sum.append(' · ');
        sum.append('Also ran: ');
        f.alsoRan.forEach((a, j) => { if (j) sum.append(', '); sum.append(btnEl('link', a.step + ' ▸', () => openRun(a.run))); });
      }
      if (sum.childNodes.length) card.append(sum);
      if (f.wrong) card.append(el('p', 'wf-sum', 'Wrong skill picked in ' + f.wrong + (f.wrong === 1 ? ' run.' : ' runs.')));
      list.append(card);
    });
    const other = $('wf-other');
    other.hidden = !w.other.sessions;
    other.replaceChildren(el('summary', null, w.other.sessions + ' other ' + (w.other.sessions === 1 ? 'session' : 'sessions')),
      el('p', 'small muted', 'Started with ' + w.other.first.map(([k, n]) => k + ' ' + n).join(', ') + '. A first skill needs 3 sessions to get a card.'));
    const hooks = S.hookCounts(state.hooks, from, to);
    $('wf-hooks').textContent = hooks
      ? 'Hooks, ' + wfPeriod() + ': ' + hooks.map((h) => (HOOK_NAME[h.hook] || h.hook) + ' ' + h.count).join(' · ') + '. The rules reminder runs every turn and isn’t counted.'
      : 'Hooks: counts start after each machine’s next hourly sync. The rules reminder runs every turn and isn’t counted.';
  }
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => { state.wf.days = Number(b.dataset.days); renderWorkflows(); }));
  $('wf-project').addEventListener('change', () => { state.wf.project = $('wf-project').value; renderWorkflows(); });

  /* ---------- corrections ---------- */
  function corrections() {
    const out = [];
    state.runs.forEach((run) => S.ownSteps(run).forEach((step) => { if (step.label === 'correction') out.push({ run, step, id: S.stepKey(run.run, step.n) }); }));
    return out;
  }
  /* ---------- confirming labels: your reading replaces Claude's ---------- */
  // Confirmations live in the page's database (collection "labels", one doc per follow-up); the daily refresh reads
  // them and writes them into the judgements, so they also hold after the next rebuild.
  const CONFIRM_DAYS = 14;
  let dbRef = null;
  const nyDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const docId = (key) => key.replace('|', '~');
  const isRecent = (c) => c.run.day >= S.shiftDay(state.latestDay || c.run.day, -(CONFIRM_DAYS - 1));
  const toConfirm = () => corrections().filter((c) => isRecent(c) && !state.confirmed[c.id]);
  async function loadConfirmed() {
    try {
      dbRef = window.claude ? await claude.use('db') : null;
      if (!dbRef) return;
      const snap = await dbRef.collection('labels').limit(1000).get();
      snap.docs.forEach((d) => { const v = d.data(); if (v && v.key && v.label) state.confirmed[v.key] = v.label; });
      const moves = await dbRef.collection('mistakes').limit(1000).get();
      moves.docs.forEach((d) => { const v = d.data(); if (v && v.key && Array.isArray(v.mistakes)) state.moves[v.key] = v.mistakes; });
      const prompts = await dbRef.collection('prompts').limit(1000).get();
      prompts.docs.forEach((d) => { const v = d.data(); if (v && v.id) state.copied[v.id] = { day: v.at ? nyDay(v.at) : '', kind: v.kind }; });
    } catch (e) { dbRef = null; /* the page works without confirmations */ }
  }
  async function confirm(c, label) {
    if (!dbRef) return;
    try {
      await dbRef.collection('labels').doc(docId(c.id)).set({ key: c.id, label, at: new Date().toISOString() });
      state.confirmed[c.id] = label;
      if (S.applyConfirmations(state, { [c.id]: label })) { state.rows = buildRows(); renderOverview(); renderSkills(); renderWorkflows(); renderChecks(); if (nav.cur.view === 'mistake') renderMistake(nav.cur.param.id); }
      renderCorrections();
    } catch (e) { $('c-count').textContent = 'Couldn’t save that. Try again in a moment.'; }
  }
  function confirmBox(c) {
    if (!dbRef) return null;
    const box = el('div', 'confirm');
    const got = state.confirmed[c.id];
    if (got) { box.append(el('span', 'done', 'You confirmed: ' + LABEL_NAME[got] + '.')); return box; }
    box.append(el('span', 'muted', 'Claude read this as a correction.'));
    const yes = el('button', 'btn-sm', 'Agree'); yes.type = 'button'; yes.addEventListener('click', () => confirm(c, 'correction'));
    const sel = el('select'); sel.append(new Option('It’s actually…', ''), new Option('an answer', 'answer'), new Option('a new ask', 'request'), new Option('an approval', 'approve'), new Option('other', 'other'));
    sel.addEventListener('change', () => { if (sel.value) confirm(c, sel.value); });
    box.append(yes, sel);
    return box;
  }
  function renderCorrections() {
    const skill = $('c-skill').value, theme = $('c-theme').value, ctx = $('c-context').value, only = $('c-only').value;
    const flow = state.flow;
    const fl = $('c-flow');
    fl.hidden = !flow;
    if (flow) fl.replaceChildren(el('span', null, 'Only ' + flow.label), btnEl('link', 'Show all', () => { state.flow = null; renderCorrections(); }));
    // The headline's link names its messages itself: it counts those from after a chat moved to another task, this list doesn't.
    const items = (flow && flow.items ? flow.items.map((x) => ({ ...x, id: S.stepKey(x.run.run, x.step.n) })) : corrections()).filter((c) => (!flow || flow.items || flow.ids.has(c.run.run)) && (!skill || c.run.skill === skill) && (!theme || state.assign[c.id] === theme) && (!ctx || (c.run.type || {}).context === ctx)
      && (only !== 'unconfirmed' || isRecent(c) && !state.confirmed[c.id]));
    const ag = S.agreement(state, state.confirmed);
    $('c-count').textContent = items.length + (items.length === 1 ? ' correction' : ' corrections')
      + (ag.confirmed ? ' · you’ve confirmed ' + ag.confirmed + ', agreeing with Claude’s label on ' + Math.round(ag.agreed / ag.confirmed * 100) + '%' : '');
    const box = $('corrections-list');
    box.replaceChildren();
    if (!items.length) { box.append(el('div', 'empty', 'No corrections match these filters.')); return; }
    items.forEach((c) => box.append(correctionCard(c)));
  }
  function correctionCard(c, move) {
      const themeName = Object.fromEntries(state.themes.map((t) => [t.id, t.name]));
      const card = el('article', 'card');
      const head = el('div', 'card-head');
      head.append(el('span', 'title', skillName(c.run.skill)), el('span', 'small muted', [c.run.project, machineOf(c.run), fmtDay(c.run.day), themeName[state.assign[c.id]]].filter(Boolean).join(' · ')));
      card.append(head);
      if (typeLine(c.run)) card.append(el('div', 'typeline', typeLine(c.run)));
      card.append(msgBlock('Claude, just before', clip(c.step.claude, 420), 'msg-claude'));
      card.append(msgBlock('You', c.step.you, 'msg-you is-correction', 'correction'));
      const ask = move || confirmBox(c);
      if (ask) card.append(ask);
      if (!move && dbRef && state.mistakes) card.append(mistakeBox(c));
      const open = btnEl('link', 'Open the whole run', () => openRun(c.run.run));
      open.style.alignSelf = 'flex-start';
      card.append(open);
      return card;
  }

  /* ---------- starting cloud tasks (the Refresh and Build buttons) ---------- */
  let mcp = null;
  const timeOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  function callError(code, what, gone) {
    if (code === 'approval_required' || code === 'consent_required') return 'Claude needs your OK to start ' + what + '. Click again and choose Allow.';
    if (code === 'not_in_manifest') return 'Starting ' + what + ' is turned off for this page. Turn it back on in the page’s Permissions menu.';
    if (code === 'needs_reauth') return 'Reconnect Claude Code Remote in claude.ai Settings → Connectors, then try again.';
    if (code === 'server_not_connected' || code === 'selection_required') return 'Claude Code Remote isn’t available to this page. Add it in claude.ai Settings → Connectors.';
    if (code === 'tool_error') return gone;
    if (code === 'server_unavailable' || code === 'upstream_error') return 'Couldn’t confirm that ' + what + ' started. Wait a minute and reload before clicking again.';
    return 'Couldn’t start ' + what + ' (' + (code || 'unknown error') + ').';
  }

  /* ---------- checks: repeat mistakes, and which ones are caught automatically ---------- */
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const theirProjects = (m) => m.projects.join(', ');
  // Copying a prompt is remembered (database collection "prompts", one doc per mistake), so one that never led to a check shows up.
  async function savePrompt(m, at) {
    if (!dbRef) return false;
    const kind = m.state === 'back' ? 'fix' : 'build';
    try { await dbRef.collection('prompts').doc(m.id).set({ id: m.id, kind, at }); } catch (e) { return false; }
    state.copied[m.id] = { day: at ? nyDay(at) : '', kind };
    return true;
  }
  // Where a check has got to: prompt copied, built, installed, caught something.
  function stages(m) {
    const ul = el('ul', 'mk-stages'), copied = (state.copied[m.id] || {}).day, kind = (state.copied[m.id] || {}).kind;
    const add = (ok, text) => ul.append(el('li', ok === false ? 'no' : '', (ok ? '✓ ' : ok === false ? '✗ ' : '– ') + text));   // null: nothing to judge yet
    if (copied) add(true, (kind === 'fix' ? 'Fix prompt' : 'Prompt') + ' copied ' + fmtDay(copied));
    if (!m.checks.length) { if (copied) add(false, 'Not built yet'); return ul; }
    add(true, 'Built ' + fmtDay(m.since));
    if (m.miss) add(false, 'Missed it ' + fmtDay(m.miss.day) + ' in ' + m.miss.project);
    if (m.fixed) add(true, 'Fixed ' + fmtDay(m.fixed));
    if (m.needsInstall) add(!m.missingOn.length, m.missingOn.length ? 'Not installed on ' + m.missingOn.join(' or ') : 'Installed everywhere');
    if (m.blocked || !m.unsplit) add(m.blocked ? true : null, m.blocked ? 'Caught it ' + plural(m.blocked, 'time') : 'Hasn’t caught anything yet');
    else add(null, 'Catches not counted until your computers’ next sync');
    return ul;
  }
  async function copyPrompt(m, box, say) {
    const text = S.buildPrompt(m);
    try { await navigator.clipboard.writeText(text); const at = S.placesFor(m); say.textContent = 'Copied. Paste it into Claude Code in ' + (at.length > 1 ? 'one of the projects above.' : (at[0] || 'its project') + '.'); await copiedNow(m, box, say); return; } catch (e) { /* copying is blocked here: show it instead */ }
    let t = box.querySelector('textarea');
    if (!t) { t = el('textarea'); t.readOnly = true; t.setAttribute('aria-label', 'Build prompt'); box.append(t); }
    t.value = text; t.focus(); t.select(); t.scrollTop = 0;
    say.textContent = 'This browser blocked copying. The prompt is selected below: press Ctrl+C.';
    await copiedNow(m, box, say);
  }
  async function copiedNow(m, box, say) {
    if (!(await savePrompt(m, new Date().toISOString()))) { say.append(' The date didn’t save, so this page can’t follow it up.'); return; }
    box.querySelector('.mk-stages').replaceWith(stages(m));
  }
  // Building a check on one of your computers. The press goes to the "Build a check" cloud task, which passes it on and then
  // writes each change (waiting, building, built, stopped) back to collection "builds", so the page follows it live.
  const isComputer = matchMedia('(hover: hover) and (pointer: fine)').matches;   // a phone can follow a build but not start one
  const clock = (t) => (nyDay(t) === nyDay(new Date()) ? '' : fmtDay(nyDay(t)) + ', ') + new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  // A page can't tell which computer it's on, so the owner says once per browser (picker on the Checkup tab).
  const ME_KEY = 'skill-health-this-computer';
  let me = ''; try { me = localStorage.getItem(ME_KEY) || ''; } catch (e) { /* storage blocked: ask each visit */ }
  function computerPicker() {
    const l = el('label', 'mk-me', 'This computer is '), s = el('select');
    s.append(new Option('choose…', '')); Object.keys(state.synced).sort().forEach((n) => s.append(new Option(n, n)));
    s.value = state.synced[me] === undefined ? '' : me;
    s.addEventListener('change', () => { me = s.value; try { localStorage.setItem(ME_KEY, me); } catch (e) { /* kept until reload */ } renderChecks(); $('view-checks').querySelector('.mk-me select').focus(); });
    l.append(s); return l;
  }
  const buildOf = (m) => Object.values(state.builds).filter((b) => b.mistake === m.id).sort((a, b) => (a.asked < b.asked ? 1 : -1))[0];
  const statusOf = (b) => S.buildStatus(b, state.builders[b.project] || [], Date.now(), clock);
  function buildBox(m) {
    const box = el('div', 'mk-build'), b = buildOf(m);
    box.setAttribute('role', 'status');
    if (!b) return box;
    const s = statusOf(b), line = el('p', 'mk-state' + (s.good ? ' good' : s.bad ? ' warn' : ''));
    if (s.live) line.append(el('span', 'mk-dot' + (s.on ? ' on' : '')));
    line.append(s.text); box.append(line);
    if (s.note) box.append(el('p', 'mk-said', s.note));
    return box;
  }
  function buildButton(m, say) {
    const at = S.buildable(state, m, me), many = at.length > 1, b = btnEl('btn', ''), pick = many ? el('select') : null, cur = buildOf(m);
    const name = () => { const x = at[pick ? Number(pick.value) : 0]; b.textContent = (m.state === 'back' ? 'Fix it' : 'Build it') + ' on ' + x.machines.join(' or '); };
    if (pick) { pick.setAttribute('aria-label', 'Project to build it in'); at.forEach((x, i) => pick.append(new Option('in ' + x.project, i))); pick.addEventListener('change', name); }
    name();
    b.disabled = !mcp || !dbRef || (!!cur && statusOf(cur).live);
    b.addEventListener('click', async () => {
      const to = at[pick ? Number(pick.value) : 0], id = m.id + '~' + to.project, rec = { id, mistake: m.id, project: to.project, ...(to.only ? { only: to.only } : {}), state: 'asked', asked: new Date().toISOString() };
      b.disabled = true; say.textContent = 'Starting…';
      try { await mcp.callTool('Claude Code Remote', 'fire_trigger', { trigger_id: BUILD_TRIGGER_ID, text: 'Mistake: ' + m.id + '\nProject: ' + to.project + (to.only ? '\nComputer: ' + to.only : '') }); }
      catch (e) {
        const code = e && e.code;
        b.disabled = code === 'server_unavailable' || code === 'upstream_error';   // it may have started: a second press could start another
        say.textContent = callError(code, 'the build', 'The build task didn’t start. It may have been deleted or paused; ask Claude to check it.');
        return;
      }
      say.textContent = '';
      state.builds[id] = rec; renderChecks();
      try { await dbRef.collection('builds').doc(id).set(rec); } catch (e) { /* the task writes it too */ }
    });
    return pick ? [pick, b] : [b];
  }
  // Follow every build live. The timer keeps "waiting" and "lost contact" honest when nothing new arrives.
  function followBuilds() {
    if (!dbRef) return;
    dbRef.collection('builds').onSnapshot((snap) => {
      snap.docs.forEach((d) => { const v = d.data(); if (v && v.id && v.mistake) state.builds[v.id] = v; });
      renderChecks();
    }, () => { /* the page still shows what it loaded */ });
    setInterval(() => { if (Object.values(state.builds).some((b) => statusOf(b).live)) renderChecks(); }, 60000);
  }
  function mistakeRow(m) {
    const row = el('div', 'mk'), b = btnEl('mk-row'), more = el('div', 'mk-more'), mark = el('span', 'muted'), id = 'mk-' + m.id;
    const run = buildOf(m), live = run && (statusOf(run).live || (statusOf(run).bad && m.state !== 'caught')) ? statusOf(run) : null;
    const side = live ? live.short + (live.on ? ' on ' + run.machine : '') : m.state === 'back' ? 'Came back' + (m.back > 1 ? ' ' + m.back + '×' : '') : m.state === 'stuck' ? 'copied ' + fmtDay(m.copied) : m.state === 'waiting' ? 'not on ' + (m.missingOn.length > 1 ? plural(m.missingOn.length, 'computer') : m.missingOn[0]) : m.state === 'caught' ? (m.unchecked.length ? (m.projects.length - m.unchecked.length) + ' of ' + m.projects.length + ' projects' : m.blocked || !m.unsplit ? plural(m.blocked, 'block') : 'since ' + fmtDay(m.since)) : plural(m.times, 'time');
    mark.setAttribute('aria-hidden', 'true');
    b.append(mark, el('span', null, m.name), el('span', 'mk-side' + (m.state === 'back' ? ' bad' : ''), side), el('span', 'mk-side', S.CHECK_KIND[m.check] || m.check));
    b.setAttribute('aria-controls', id); more.id = id;
    if (m.times) more.append(el('p', null, plural(m.times, 'time') + ' in ' + theirProjects(m) + '. Last on ' + fmtDay(m.last) + '.'));
    if (m.checks.length) more.append(el('p', null, 'Covers ' + (m.checks.some((c) => c.project === 'claude_files') ? 'every project' : m.checks.map((c) => c.project).join(', ')) + '. ' + m.build));
    more.append(buildBox(m));
    more.append(stages(m));
    if (m.missingOn.length) more.append(el('p', null, 'It installs by itself on ' + m.missingOn.join(' and ') + ' within about an hour of being on. This page sees it after a refresh.'));
    if (m.state === 'stuck') more.append(el('p', null, 'You copied this prompt on ' + fmtDay(m.copied) + ', but no check for it is on main in any project your computers have scanned. The chat may have stopped early, left it unmerged, or missed the tag.'));
    if (m.unchecked.length) more.append(el('p', null, 'No check yet in ' + m.unchecked.join(', ') + ', where it also happened.'));
    if (m.state !== 'caught' && m.state !== 'waiting') more.append(el('p', null, (m.state === 'back' ? 'This check exists, but the mistake got past it on ' + fmtDay(m.miss.day) + ' in ' + m.miss.project + '. “Fix it” repairs the check.' : 'Check to build: ' + m.build)));
    const act = el('div', 'mk-act'), say = el('span', 'muted'); say.setAttribute('aria-live', 'polite');
    if ((m.state !== 'caught' && m.state !== 'waiting') || m.unchecked.length) {
      const can = S.buildable(state, m, me), not = S.placesFor(m).filter((p) => !can.some((x) => x.project === p));
      if (!isComputer) more.append(el('p', null, 'To have Claude build it, open this page on your PC or laptop.'));
      else if (can.length && state.synced[me] === undefined) more.append(el('p', null, 'To have Claude ' + (m.state === 'back' ? 'fix' : 'build') + ' it, first choose this computer at the top of the page.'));
      else if (can.length) { more.append(el('p', null, 'Claude builds it on that computer, tests it, and merges it only if everything passes.')); act.append(...buildButton(m, say)); }
      if (isComputer && state.synced[me] !== undefined && not.length) more.append(el('p', null, 'No computer that’s ready to build has ' + not.join(' or ') + ', so copy the prompt for ' + (not.length === 1 ? 'it' : 'them') + ' instead.'));
      if (isComputer && state.synced[me] !== undefined) S.notReady(state, m, me).forEach((x) => more.append(el('p', 'small muted', 'Not on ' + x.machine + ': ' + x.why + '.')));
      act.append(btnEl('btn-quiet', m.state === 'back' ? 'Copy fix prompt' : 'Copy build prompt', () => copyPrompt(m, more, say)));
    }
    if (m.state === 'stuck') act.append(btnEl('link', 'I didn’t use it', async () => { if (await savePrompt(m, '')) renderChecks(); else say.textContent = 'Couldn’t save that. Try again in a moment.'; }));
    if (m.times) act.append(btnEl('link', 'See what I said', () => { state.moved = {}; go('mistake', { id: m.id, all: m.messages }); }));
    act.append(say);
    if (act.childNodes.length > 1) more.append(act);
    const show = () => { const open = state.mkOpen.has(m.id); more.hidden = !open; mark.textContent = open ? '▾' : '▸'; b.setAttribute('aria-expanded', String(open)); };
    b.addEventListener('click', () => { if (!state.mkOpen.delete(m.id)) state.mkOpen.add(m.id); show(); });
    show();
    row.append(b, more);
    return row;
  }
  function mistakeBlock(title, rows, empty) {
    const box = el('section', 'block');
    box.append(el('h2', 'label', title));
    if (rows.length) { const l = el('div', 'mk-list'); rows.forEach((m) => l.append(mistakeRow(m))); box.append(l); } else box.append(el('div', 'empty', empty));
    return box;
  }
  function renderChecks() {
    const v = $('view-checks'), head = el('div', 'page-head');
    v.replaceChildren(head);
    if (!state.mistakes || !state.mistakes.mistakes.length) { $('n-checks').textContent = ''; head.append(el('h2', 'page-title', 'Checkup')); v.append(el('div', 'empty', 'The list of mistakes is missing or didn’t load, so this page can’t say what’s covered. The daily refresh makes it at 8:15 AM.')); return; }
    const r = S.mistakes(state), todo = r.open.length + r.stuck.length, n = $('n-checks'), fresh = S.newBreakages(state);
    const partly = r.caught.filter((m) => m.unchecked.length), full = r.caught.filter((m) => !m.unchecked.length);
    n.textContent = String(todo + r.back.length + r.waiting.length || ''); n.classList.toggle('is-alert', r.back.length + r.waiting.length > 0);
    head.append(el('h2', 'page-title', (r.waiting.length ? plural(r.waiting.length, 'check') + (r.waiting.length === 1 ? ' is' : ' are') + ' built but not installed' + (r.back.length ? ', and ' + plural(r.back.length, 'mistake') + ' came back' : todo ? ', and ' + plural(todo, 'repeat mistake') + (todo === 1 ? ' has' : ' have') + ' no check' : '') : r.back.length ? plural(r.back.length, 'mistake') + ' came back after a check' + (todo ? ', and ' + todo + (todo === 1 ? ' has' : ' have') + ' none' : '') : todo ? plural(todo, 'repeat mistake') + (todo === 1 ? ' has' : ' have') + ' no check yet' : partly.length ? plural(partly.length, 'repeat mistake') + (partly.length === 1 ? ' isn’t' : ' aren’t') + ' caught in every project' : 'Every repeat mistake is caught')),
      el('p', 'muted', full.length + ' ' + (full.length === 1 ? 'is' : 'are') + ' caught everywhere ' + (full.length === 1 ? 'it has' : 'they’ve') + ' happened.' + (fresh.total ? ' Of ' + plural(fresh.total, 'new breakage') + ' since ' + fmtDay(fresh.from) + ', ' + (fresh.checked ? fresh.checked + ' got a check.' : 'none has a check yet.') : ' Counting new breakages from ' + fmtDay(fresh.from) + ': none yet.')));
    if (isComputer) head.append(computerPicker());
    if (r.waiting.length) v.append(mistakeBlock('Built but not installed', r.waiting));
    if (r.back.length) v.append(mistakeBlock('Came back', r.back));
    if (r.stuck.length) v.append(mistakeBlock('Copied, not built', r.stuck));
    if (partly.length) v.append(mistakeBlock('Check missing in some projects where it happened', partly));
    v.append(mistakeBlock('Build next, most repeated first', r.open, 'Nothing to build. A mistake shows here the second time it happens.'));
    v.append(el('p', 'small muted mk-key', 'Smoke runs the real app before a feature is merged. A lint rule reads the code. A hook watches Claude while it works.'));
    v.append(mistakeBlock('Caught automatically', full, 'No checks found yet. They show here after your computers’ next sync.'));
    if (r.caught.some((m) => m.unsplit && !m.blocked)) v.append(el('p', 'small muted mk-key', 'Rows with a date get their block counts at your computers’ next sync.'));
    if (r.once.length) {
      const d = el('details', 'wf-other'); d.append(el('summary', null, 'Seen once: ' + r.once.length + '. Once more and it moves up to “Build next”.'));
      const l = el('div', 'mk-list'); r.once.forEach((m) => l.append(mistakeRow(m))); l.style.marginTop = '10px'; d.append(l); d.open = state.onceOpen; d.addEventListener('toggle', () => { state.onceOpen = d.open; });
      v.append(d);
    }
    const by = (id) => Object.values(state.byId).filter((x) => x.step.label === 'correction' && state.assign[S.stepKey(x.run.run, x.step.n)] === id).length;
    const eye = el('section', 'block'); eye.append(el('h2', 'label', 'Needs your eye'), el('p', 'small', 'Looks and feel, ' + plural(by('t1'), 'correction') + '. Misread requests, ' + by('t4') + '. No check can settle most of these.'));
    v.append(eye);
  }
  function renderMistake(id) {
    const r = S.mistakes(state), m = [...r.back, ...r.stuck, ...r.waiting, ...r.open, ...r.caught, ...r.once].find((x) => x.id === id);
    const v = $('view-mistake'), head = el('div', 'page-head'), known = (state.mistakes || { mistakes: [] }).mistakes.find((x) => x.id === id);
    head.append(el('h2', 'page-title', known ? known.name : 'Mistake'));
    v.replaceChildren(head);
    if (m) head.append(el('p', 'muted', plural(m.times, 'time') + ', in ' + plural(m.messages.length, 'message') + '.' + (m.times < m.messages.length ? ' Several messages in one run count as one time.' : '')));
    // The page keeps the list it opened with, so a moved card leaves its note and Undo where it was.
    const all = (nav.cur.param || {}).all || (m ? m.messages : []), here = new Set(m ? m.messages.map((c) => c.id) : []);
    if (!all.length) { v.append(el('div', 'empty', 'No corrections here yet.')); return; }
    const list = el('div', 'list');
    all.forEach((c) => {
      const mv = state.moved[c.id], note = el('p', 'small mk-note');
      note.setAttribute('role', 'status');
      if (mv) { note.append(mv.text + ' '); if (mv.undo && !here.has(c.id)) note.append(btnEl('link', 'Undo', mv.undo)); }
      if (!here.has(c.id)) { if (mv) list.append(note); return; }
      const card = correctionCard(c, dbRef ? moveBox(c, id) : el('span'));
      if (S.afterCheck(m, c)) card.prepend(el('p', 'small mk-side bad', 'After the check went in'));
      if (mv) card.append(note);
      list.append(card);
    });
    v.append(list);
  }
  // Moving a correction is the owner’s call and wins over the refresh's match; the refresh copies it into the judgements.
  function moveBox(c, id) {
    const box = el('label', 'confirm', 'Wrong mistake? '), sel = el('select');
    sel.append(new Option('Move it to…', ''), new Option('None of these', '-'));
    state.mistakes.mistakes.filter((x) => x.id !== id).forEach((x) => sel.append(new Option(x.name, x.id)));
    sel.addEventListener('change', () => {
      if (!sel.value) return;
      const was = c.ids.map((i) => state.mistakes.assign[i]).find(Boolean) || [], to = sel.value;
      const next = [...new Set(was.map((x) => (x === id ? to : x)).filter((x) => x !== '-'))];
      sel.disabled = true;
      saveMove(c, next, was, to === '-' ? 'Taken off this mistake.' : 'Moved to “' + sel.options[sel.selectedIndex].text + '”.');
    });
    box.append(sel);
    return box;
  }
  // On the Corrections page: which mistake a correction belongs to, so an unmatched one can be added and "none" reversed.
  function mistakeBox(c) {
    const now = (c.ids || [c.id]).map((i) => state.mistakes.assign[i]).find(Boolean) || [];
    const box = el('label', 'confirm', 'Mistake: '), sel = el('select');
    sel.append(new Option('None', ''));
    state.mistakes.mistakes.forEach((x) => sel.append(new Option(x.name, x.id)));
    if (now.length > 1) sel.append(new Option(now.length + ' mistakes', 'many'));
    sel.value = now.length > 1 ? 'many' : now[0] || '';
    const said = el('span', 'muted'); said.setAttribute('role', 'status');
    sel.addEventListener('change', async () => { if (sel.value === 'many') return; await saveMove(c, sel.value ? [sel.value] : [], null, 'Saved.'); said.textContent = state.moved[c.id].text; });
    box.append(sel, said);
    return box;
  }
  async function saveMove(c, next, was, text) {   // every copy of a forked message moves together
    try {
      const ids = S.copiesOf(state.runs, c);
      await Promise.all(ids.map((key) => dbRef.collection('mistakes').doc(docId(key)).set({ key, mistakes: next, at: new Date().toISOString() })));
      ids.forEach((key) => { state.mistakes.assign[key] = next; });
      state.moved[c.id] = { text, undo: was ? () => saveMove(c, was, null, 'Put back.') : null };
    } catch (e) { state.moved[c.id] = { text: 'Couldn’t save that. Try again in a moment.' }; }
    renderChecks();
    if (nav.cur.view === 'mistake') { const y = window.scrollY; renderMistake(nav.cur.param.id); window.scrollTo(0, y); }
  }

  /* ---------- runs ---------- */
  function renderRuns() {
    const skill = $('r-skill').value, only = $('r-only').value, ctx = $('r-context').value, machine = $('r-machine').value, since = $('r-since').value;
    const from = since ? S.shiftDay(state.latestDay, -(Number(since) - 1)) : '';
    const items = state.runs.filter((r) => (!skill || r.skill === skill)
      && (!ctx || (r.type || {}).context === ctx)
      && (!machine || r.machine === machine) && (!from || r.day >= from)
      && (only !== 'corrected' || r.counts.corrections > 0)
      && (only !== 'misfit' || ((r.type || {}).fit && r.type.fit !== 'Good fit')));
    $('r-count').textContent = items.length + (items.length === 1 ? ' run' : ' runs');
    const box = $('runs-list');
    box.replaceChildren();
    if (!items.length) { box.append(el('div', 'empty', 'No runs match these filters.')); return; }
    items.forEach((run) => {
      const d = el('details', 'run');
      d.id = 'run-' + run.run;
      const sum = el('summary');
      sum.append(el('span', 'title', skillName(run.skill)), el('span', 'small muted', [run.project, machineOf(run), fmtDay(run.day)].filter(Boolean).join(' · ')));
      if (typeLine(run)) sum.append(el('span', 'typeline', typeLine(run)));
      const tally = el('span', 'tally');
      [['corrections', 'correction'], ['requests', 'request'], ['answers', 'answer'], ['approvals', 'approve'], ['other', 'other']].forEach(([k, label]) => {
        if (run.counts[k]) { const c = chip(label); c.textContent = run.counts[k] + ' ' + LABEL_NAME[label]; tally.append(c); }
      });
      const after = run.steps.length - S.ownSteps(run).length;
      if (after) tally.append(el('span', 'small muted', after + (after === 1 ? ' message' : ' messages') + ' on a different task, not counted'));
      if (!run.steps.length) tally.append(el('span', 'small muted', 'No follow-ups'));
      sum.append(tally);
      d.append(sum);
      d.addEventListener('toggle', () => { if (d.open && !d.dataset.built) { d.append(timeline(run)); d.dataset.built = '1'; } });
      box.append(d);
    });
  }
  function timeline(run) {
    const t = el('div', 'timeline');
    const isSummary = (run.opening || '').startsWith('This session is being continued');
    if (run.opening) t.append(msgBlock(isSummary ? 'Session summary (written by Claude when the chat got long)' : 'You started with', isSummary ? clip(run.opening, 600) : run.opening, 'msg-you msg-start'));
    if (run.last && run.last.trim() !== (run.opening || '').trim()) t.append(msgBlock('Right before the skill', run.last, 'msg-you'));
    t.append(el('div', 'step-skill', 'Skill called: ' + run.skill));
    if (run.type && run.type.note) t.append(el('p', 'small muted', 'Fit: ' + run.type.fit + (run.type.better_skill ? ' (' + shortSkill(run.type.better_skill) + ')' : '') + '. ' + run.type.note));
    run.steps.forEach((s) => {
      if (s.n === run.moved) t.append(el('div', 'step-moved', 'The work moved to a different task here. Messages below don’t count for ' + shortSkill(run.skill) + '.'));
      if (s.claude) t.append(msgBlock('Claude', clip(s.claude, 500), 'msg-claude'));
      t.append(msgBlock('You', s.you, 'msg-you' + (s.label === 'correction' ? ' is-correction' : ''), s.label));
    });
    if (!run.steps.length) t.append(el('p', 'small muted', 'You didn’t send anything after this skill ran before the session moved on.'));
    return t;
  }
  function openRun(runId) {
    const run = state.runs.find((r) => r.run === runId);
    if (!run) return;
    $('r-skill').value = run.skill; $('r-only').value = 'all'; $('r-context').value = '';
    renderRuns();
    go('runs');
    const d = document.getElementById('run-' + runId);
    if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); }
  }

  /* ---------- filters ---------- */
  function fillSelect(sel, options, allLabel) {
    sel.replaceChildren(new Option(allLabel, ''));
    options.forEach(([value, label]) => sel.append(new Option(label, value)));
  }
  function setupFilters() {
    const skills = [...new Set(state.runs.map((r) => r.skill))].sort((a, b) => shortSkill(a).localeCompare(shortSkill(b)));
    const corrSkills = [...new Set(corrections().map((c) => c.run.skill))].sort((a, b) => shortSkill(a).localeCompare(shortSkill(b)));
    fillSelect($('r-skill'), skills.map((s) => [s, skillName(s)]), 'All skills');
    fillSelect($('c-skill'), corrSkills.map((s) => [s, skillName(s)]), 'All skills');
    fillSelect($('c-theme'), state.themes.map((t) => [t.id, t.name]), 'All patterns');
    const contexts = [...new Set(state.runs.map((r) => (r.type || {}).context).filter(Boolean))].sort();
    fillSelect($('c-context'), contexts.map((c) => [c, c]), 'All contexts');
    fillSelect($('r-context'), contexts.map((c) => [c, c]), 'All contexts');
    ['c-skill', 'c-theme', 'c-context', 'c-only'].forEach((id) => $(id).addEventListener('change', renderCorrections));
    if (state.machines.length > 1) { fillSelect($('r-machine'), state.machines.map((m) => [m, m]), 'All machines'); $('r-machine-label').hidden = false; }
    ['r-skill', 'r-only', 'r-context', 'r-machine', 'r-since'].forEach((id) => $(id).addEventListener('change', renderRuns));
  }

  /* ---------- data ---------- */
  async function load() {
    try {
      const res = await fetch('data/runs.json', { cache: 'no-store' });
      const data = await res.json();
      state.runs = data.runs;
      state.machines = data.meta.machines || [];
      state.latestDay = data.meta.latest_day || '';
      state.synced = data.meta.synced || {};
      state.mods = S.mods(data.meta.mods);
      state.installed = data.meta.installed || {};
      state.builders = data.meta.builders || {};
      state.cant_build = data.meta.cant_build;
      state.runs.forEach((run) => run.steps.forEach((step) => { state.byId[S.stepKey(run.run, step.n)] = { run, step }; }));
      const gen = new Date(data.meta.generated);
      $('data-line').textContent = data.meta.runs + ' runs and ' + data.meta.follow_ups.toLocaleString('en-US') + ' messages through ' + fmtDay(data.meta.latest_day) + '. Updated ' + gen.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + '.';
    } catch (e) {
      $('data-line').textContent = 'Your runs didn’t load. Reload the page; if it keeps failing, ask Claude to republish the page.';
    }
    try {
      const res = await fetch('data/themes.json', { cache: 'no-store' });
      if (res.ok) { const t = await res.json(); state.themes = t.themes || []; state.assign = t.assign || {}; }
    } catch (e) { /* patterns show their own empty state */ }
    try {
      const [dr, ss, sv] = await Promise.all([fetch('data/daily.json', { cache: 'no-store' }), fetch('data/sessions.json', { cache: 'no-store' }), fetch('data/servers.json', { cache: 'no-store' })]);
      if (dr.ok) state.daily = await dr.json();
      if (ss.ok) state.sessions = await ss.json();
      if (sv.ok) state.servers = await sv.json();
    } catch (e) { /* the Usage tab shows its own empty state */ }
    try {
      const [cr, chr, sr] = await Promise.all([fetch('data/cards.json', { cache: 'no-store' }), fetch('data/changes.json', { cache: 'no-store' }), fetch('data/skills.json', { cache: 'no-store' })]);
      if (cr.ok) state.cards = (await cr.json()).cards || [];
      if (chr.ok) state.changes = (await chr.json()).changes || [];
      if (sr.ok) state.skills = (await sr.json()).skills || [];
    } catch (e) { /* sections show their own empty state */ }
    try {
      const [wr, hr] = await Promise.all([fetch('data/workflow.json', { cache: 'no-store' }), fetch('data/hooks.json', { cache: 'no-store' })]);
      if (wr.ok) state.design = await wr.json();
      if (hr.ok) state.hooks = await hr.json();
    } catch (e) { /* workflows show without design notes, and hooks without counts */ }
    try {
      const [mr, kr] = await Promise.all([fetch('data/mistakes.json', { cache: 'no-store' }), fetch('data/checks.json', { cache: 'no-store' })]);
      if (mr.ok) { const m = await mr.json(); state.mistakes = { mistakes: m.mistakes || [], assign: m.assign || {} }; }
      if (kr.ok) state.checks = await kr.json();
    } catch (e) { /* the Checkup tab says so */ }
    state.today = nyDay(new Date());
    await loadConfirmed();
    if (state.mistakes) Object.assign(state.mistakes.assign, state.moves);   // your moves win over Claude's match
    S.applyConfirmations(state, state.confirmed);   // your confirmed labels win over Claude's
    S.markRetired(state);   // a run is retired when the skills list says its skill is
    state.rows = buildRows();
    setupFilters();
    renderOverview(); renderUsageLine(); renderUsage(); renderSkills(); renderRetired(); renderWorkflows(); renderCorrections(); renderRuns(); renderChecks();
    render();
    followBuilds();
  }
  render();
  load();

  /* ---------- refresh ---------- */
  const btn = $('refresh-btn'), status = $('refresh-status');
  // One refresh at a time: the button stays off until the last one should have finished. The start time is kept in the
  // page's database (doc state/refresh), so a refresh started on the phone shows on the PC too; localStorage is the
  // fallback for this device. The task itself also stops early when nothing is new.
  const LOCK_MS = 5 * 60 * 1000, LOCK_KEY = 'refresh-started';
  let started = 0;   // kept in memory too, for when storage is blocked
  const startedAt = () => { try { return Math.max(started, Number(localStorage.getItem(LOCK_KEY)) || 0); } catch (e) { return started; } };
  async function sharedStart(write) {
    try {
      const db = window.claude ? await claude.use('db') : null;
      if (!db) return;
      const ref = db.doc('state/refresh');
      if (write) { await ref.set({ started, by: 'page' }); return; }
      const snap = await ref.get();
      const v = snap.exists ? snap.data() : null;
      if (v && Number(v.started) > started) started = Number(v.started);
    } catch (e) { /* no shared lock: the device's own lock still applies */ }
  }
  function lockUntilDone() {
    const left = startedAt() + LOCK_MS - Date.now();
    if (left <= 0) { btn.disabled = !mcp; return false; }
    btn.disabled = true;
    status.textContent = 'Refreshing since ' + timeOf(startedAt()) + '. Reload after ' + timeOf(startedAt() + LOCK_MS) + '.';
    setTimeout(() => { btn.disabled = !mcp; status.textContent = 'Refresh finished. Reload to see the new data.'; }, left);
    return true;
  }
  (window.claude ? claude.use('mcp') : Promise.resolve(null)).then(async (m) => {
    mcp = m;
    if (!m) { status.textContent = 'Refresh works in the Claude app.'; return; }
    renderChecks();   // the build buttons need it
    await sharedStart(false);
    if (!lockUntilDone()) btn.disabled = false;
  });
  btn.addEventListener('click', async () => {
    if (!mcp || startedAt() + LOCK_MS > Date.now()) return;
    btn.disabled = true;
    status.textContent = 'Starting the refresh…';
    try {
      await mcp.callTool('Claude Code Remote', 'fire_trigger', { trigger_id: TRIGGER_ID });
      started = Date.now();
      try { localStorage.setItem(LOCK_KEY, String(started)); } catch (e) { /* storage blocked: the in-memory lock still holds until reload */ }
      lockUntilDone();
      sharedStart(true);
    } catch (e) {
      btn.disabled = false;
      status.textContent = callError(e && e.code, 'the refresh', 'The refresh task didn’t start. It may have been deleted or paused; ask Claude to check it.');
    }
  });
