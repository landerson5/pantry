'use strict';
/* Pantry front end. No secrets in this file: the server address and household key come from the link you open. */

/* ---------- small helpers ---------- */
const $ = id => document.getElementById(id);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter(x => x != null && x !== false));
  return el;
}
const PATHS = {
  eat: 'M4 12h16a8 8 0 0 1-5 7v1H9v-1a8 8 0 0 1-5-7ZM9 8c0-2 2-2 2-4M14 8c0-2 2-2 2-4',
  shelf: 'M4 4h16v16H4zM4 12h16M8 7v2M8 15v2',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  scan: 'M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z',
  mic: 'M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15ZM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3',
  x: 'M6 6l12 12M18 6L6 18',
  tick: 'M5 12.5l4.5 4.5L19 7.5',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM9 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
};
function icon(name, size = 24) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', PATHS[name]); s.append(p);
  return s;
}
const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');
const wide = matchMedia('(min-width: 900px)');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode: the link still works */ } },
};

/* ---------- connection ---------- */
let link = null;
function readLink(hash) {
  const p = new URLSearchParams(String(hash).replace(/^[^#]*#/, ''));
  const s = p.get('s'), k = p.get('k');
  if (!/^[\w-]{20,}$/.test(s || '') || !/^\w{20,}$/.test(k || '')) return null;
  return { s, k, u: Number(p.get('u')) || 0 };
}
async function api(action, data) {
  const url = window.PANTRY_API || 'https://script.google.com/macros/s/' + link.s + '/exec';
  const slow = action === 'say' || action === 'ideas' || action === 'scan' || action === 'picks';
  const stop = new AbortController();
  const clock = setTimeout(() => stop.abort(), slow ? 200000 : 45000);
  let out;
  try {
    // A plain string body keeps this a "simple" request, which is the only kind Apps Script answers across sites.
    const res = await fetch(url, { method: 'POST', signal: stop.signal, body: JSON.stringify(Object.assign({ key: link.k, who: link.u, action }, data)) });
    out = await res.json();
  } catch (e) {
    throw new Error(navigator.onLine === false ? 'You are offline.' : stop.signal.aborted ? 'That took too long. Try again.' : 'Could not reach the server. Try again.');
  } finally { clearTimeout(clock); }
  if (!out.ok) { const e = new Error(out.error || 'Something went wrong.'); e.code = out.code; throw e; }
  return out;
}

/* ---------- state ---------- */
let S = { rev: '', items: [], people: [], places: ['Fridge', 'Freezer', 'Pantry'], categories: [], ideas: null, picks: { at: '', list: [] }, tonight: null };
const ui = { tab: 'eat', place: 'All', q: '', kind: 'meal', only: 'both', ask: '', open: -1, thinking: false, ideaError: '', loaded: false, hidden: '', picking: false, passed: [], pickError: '' };
const byId = id => S.items.find(i => i.id === id);
const inStock = () => S.items.filter(i => i.status !== 'out');
/* Food past its usual time stays on the list but out of every suggestion. */
const daysHere = i => Math.floor((Date.now() - Date.parse(i.added)) / 864e5);
const isOld = i => i.limit > 0 && daysHere(i) >= i.limit;
const usable = i => i.status !== 'out' && !i.check && !isOld(i);
const byName = (a, b) => a.name.localeCompare(b.name);
function take(state) {
  if (!state) return;
  S = state; ui.loaded = true;
  store.set('pantry.state', JSON.stringify(state));
  draw();
}
let pending = 0;
async function refresh() {
  if (document.hidden || pending || !link) return;
  try {
    const r = await api('state', { rev: S.rev });
    if (!r.same && !pending) take(r.state);
    if (ui.day !== foodDay(Date.now())) draw(); // an iPad left on the counter overnight
    prepPicks();
  } catch (e) {
    if (e.code === 'key') return connect(e.message);
    if (!ui.loaded) { ui.loaded = true; draw(); }
    toast(e.message);
  }
}

/* Show the change at once, then let the server confirm it. */
async function change(ops, opts = {}) {
  for (const o of ops) {
    const it = byId(o.id);
    if (!it) continue;
    const to = { gone: 'out', low: 'low', have: 'have', add: o.status || 'have' }[o.op];
    if (to) {
      if (o.op === 'add' || (it.status === 'out' && to !== 'out')) it.added = new Date().toISOString();
      it.status = to; it.check = '';
      it.buy = to !== 'have' && (it.staple || it.buy);
    }
    if (o.op === 'fresh') { it.added = new Date().toISOString(); it.check = ''; }
    if (o.op === 'keep') it.check = '';
    if (o.op === 'buy') it.buy = true;
    if (o.op === 'unbuy') it.buy = false;
  }
  draw();
  pending++;
  try {
    const r = await api('apply', { ops, source: opts.source || 'tap' });
    pending--;
    take(r.state);
    if (r.summary && !opts.quiet) done(r, ops);
    return r;
  } catch (e) {
    pending--;
    toast(e.message);
    S.rev = '';
    refresh();
    return null;
  }
}
function done(r, ops) {
  const acts = [];
  const gone = (ops || []).filter(o => o.op === 'gone').map(o => byId(o.id)).filter(i => i && !i.buy);
  if (gone.length === 1) acts.push(['Add to list', () => change([{ op: 'buy', id: gone[0].id }], { quiet: true }).then(ok => ok && toast(gone[0].name + ' is on the list.'))]);
  if (r.batch) acts.push(['Undo', async () => {
    try { take((await api('undo', { batch: r.batch })).state); toast('Undone.'); } catch (e) { toast(e.message); }
  }]);
  toast(r.summary, acts);
}

ui.hidden = store.get('pantry.hidden') || '';

let toastTimer;
function toast(text, acts = []) {
  clearTimeout(toastTimer);
  const close = () => $('toast').replaceChildren();
  $('toast').replaceChildren(h('div', {}, h('p', {}, text), acts.map(([name, fn]) => h('button', { onclick: () => { close(); fn(); } }, name))));
  toastTimer = setTimeout(close, acts.length ? 9000 : 4500);
}

/* ---------- sheets ---------- */
let closing = null;
function sheet(title, body, opts = {}) {
  shut();
  $('toast').replaceChildren();
  document.body.classList.add('sheeted');
  const from = document.activeElement;
  const el = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('div', { class: 'top' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => shut() }, icon('x'))), body);
  const veil = h('div', { class: 'veil', onclick: e => { if (e.target === veil && !opts.sticky) shut(); } }, el);
  $('layer').replaceChildren(veil);
  document.body.style.overflow = 'hidden';
  $('app').inert = true;
  closing = () => { $('app').inert = false; if (opts.onclose) opts.onclose(); if (from && from.isConnected) from.focus({ preventScroll: true }); };
  el.focus({ preventScroll: true });
  return el;
}
function shut() {
  $('layer').replaceChildren();
  document.body.classList.remove('sheeted');
  document.body.style.overflow = '';
  const fn = closing; closing = null;
  if (fn) fn();
}
addEventListener('keydown', e => { if (e.key === 'Escape' && closing) shut(); });
const seg = (label, options, value, pick) => h('div', { class: 'seg', role: 'group', 'aria-label': label },
  options.map(([v, text]) => h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: () => pick(v) }, text)));
const spin = text => h('div', { class: 'busy' }, h('span', { class: 'spin' }), h('span', {}, text));

function itemSheet(it) {
  const act = op => { shut(); change([{ op, id: it.id }]); };
  sheet(it.name, h('div', { class: 'stack' },
    isOld(it) && h('div', { class: 'check', style: 'margin:0' }, h('p', {}, keeps(it) + ' Pantry leaves it out of ideas.'),
      h('div', { class: 'line' }, oldButtons(it, shut))),
    h('div', { class: 'two' },
      h('button', { class: 'btn big low', onclick: () => act(it.status === 'low' ? 'have' : 'low') }, it.status === 'low' ? 'Plenty left' : 'Running low'),
      h('button', { class: 'btn big gone', onclick: () => act('gone') }, 'All gone')),
    h('div', { class: 'two' },
      h('button', { class: 'btn', onclick: () => act(it.buy ? 'unbuy' : 'buy') }, it.buy ? 'Take off list' : 'Add to list'),
      h('button', { class: 'btn', onclick: () => editSheet(it) }, 'Edit'))));
}
function toggle(text, on, set) {
  const b = h('button', { type: 'button', class: 'toggle', role: 'switch', 'aria-checked': String(!!on), onclick: () => { on = !on; b.setAttribute('aria-checked', String(on)); set(on); } }, h('span', {}, text), h('i'));
  return b;
}
const select = (options, value, set) => h('select', { onchange: e => set(e.target.value) }, options.map(o => h('option', { value: o, selected: o === value }, o)));
function editSheet(it) {
  const d = { id: it.id, op: it.id ? 'edit' : 'add', name: it.name, place: it.place, category: it.category, ready: it.ready, staple: it.staple };
  const save = () => { if (!d.name.trim()) return toast('Give it a name.'); shut(); ui.q = ''; change([d]); };
  sheet(it.id ? 'Edit' : 'Add food', h('form', { class: 'stack', onsubmit: e => { e.preventDefault(); save(); } },
    h('label', { class: 'field' }, 'Name', h('input', { value: d.name, maxlength: '60', oninput: e => { d.name = e.target.value; } })),
    h('div', { class: 'two' },
      h('label', { class: 'field' }, 'Place', select(S.places, d.place, v => { d.place = v; })),
      h('label', { class: 'field' }, 'Shelf', select(S.categories, d.category, v => { d.category = v; }))),
    toggle('Ready to eat with no prep', d.ready, v => { d.ready = v; }),
    toggle('Always keep stocked (goes on the list when low)', d.staple, v => { d.staple = v; }),
    h('button', { class: 'btn main wide', type: 'submit' }, it.id ? 'Save' : 'Add to kitchen'),
    it.id && h('button', { class: 'btn wide', type: 'button', onclick: () => { shut(); change([{ op: 'drop', id: it.id }]); } }, 'Delete (added by mistake)')));
}

/* ---------- eat ---------- */
const GROUPS = [['now', 'Ready now', 'no prep'], ['quick', 'Under 10 minutes'], ['medium', '10 to 30 minutes'], ['long', 'Over 30 minutes']];
async function getIdeas(text) {
  if (ui.thinking) return;
  if (text != null) ui.ask = text;
  ui.thinking = true; ui.ideaError = ''; ui.open = -1; ui.allReady = false; draw();
  try {
    const r = await api('ideas', { kind: ui.kind, text: ui.ask, only: ui.only });
    S.ideas = r.result;
  } catch (e) { ui.ideaError = e.message; if (e.code === 'nofit') hideIdeas(); }
  ui.thinking = false; draw();
}
/* "Just pick": one dinner at a time, ready before anyone asks. The list is made in the background. */
const foodDay = t => new Date(new Date(t).getTime() - 4 * 36e5).toDateString(); // a day ends at 4 in the morning
const tonight = () => (S.tonight && foodDay(S.tonight.at) === foodDay(Date.now()) ? S.tonight : null);
const goodPicks = () => ((S.picks && S.picks.list) || []).filter(x => x.uses.every(u => { const it = byId(u.id); return it && usable(it); }));
function passed() {
  if (ui.passed.day !== foodDay(Date.now())) {
    let old = null;
    try { old = JSON.parse(store.get('pantry.passed') || 'null'); } catch (e) { old = null; }
    ui.passed = old && old.day === foodDay(Date.now()) ? old : { day: foodDay(Date.now()), titles: [] };
  }
  return ui.passed.titles;
}
const nextPick = () => goodPicks().find(x => !passed().includes(x.title));
let prepping = false, preppedAt = 0;
function prepPicks() {
  if (prepping || ui.picking || !S.rev || tonight() || Date.now() - preppedAt < 15 * 60000) return;
  const stock = inStock().filter(usable);
  const P = S.picks || { at: '', list: [] };
  const newFood = stock.filter(i => i.added > P.at).length;
  const recent = P.at && Date.now() - new Date(P.at) < 20 * 36e5;
  if (stock.length < 5 || (recent && goodPicks().length > 1 && newFood < 4)) return;
  getPicks(false);
}
async function getPicks(force) {
  if (prepping) return;
  prepping = true; preppedAt = Date.now(); ui.pickError = '';
  if (ui.picking) draw();
  try { take((await api('picks', { force, skip: passed() })).state); } catch (e) { ui.pickError = e.message; }
  prepping = false;
  if (ui.picking) draw();
}
function justPick() {
  ui.picking = true; ui.pickError = ''; draw();
  if (!nextPick() && !passed().length) getPicks(true);
}
async function choose(what, x) {
  const before = S.tonight;
  S.tonight = what.clear ? null : Object.assign({}, x, { at: new Date().toISOString(), by: (S.people[link.u] || {}).name });
  ui.picking = !!(what.clear && !what.eaten); draw();
  pending++;
  try { const r = await api('choose', what); pending--; take(r.state); } catch (e) { pending--; S.tonight = before; ui.picking = false; toast(e.message); draw(); }
}
function pickCard() {
  const T = tonight();
  const uses = x => h('p', { class: 'soft' }, 'Uses ' + x.uses.map(u => (byId(u.id) || u).name).join(', ') + '.');
  const steps = x => x.steps.length > 0 && h('ol', {}, x.steps.map(t => h('li', {}, t)));
  if (T) {
    return h('section', { class: 'pick' }, h('p', { class: 'soft small' }, 'Tonight' + (T.by ? ', picked by ' + T.by : '')),
      h('h2', {}, T.title, !T.order && h('span', {}, T.minutes + ' min')), !T.order && uses(T), steps(T),
      h('div', { class: 'two' }, T.order ? h('button', { class: 'btn', onclick: () => choose({ clear: true, eaten: true }) }, 'Done')
        : h('button', { class: 'btn main', onclick: () => madeSheet(T, () => choose({ clear: true, eaten: true })) }, 'We made this'),
      h('button', { class: 'btn', onclick: () => choose({ clear: true }) }, 'Change it')));
  }
  if (!ui.picking) {
    return h('button', { class: 'hero', onclick: justPick }, h('b', {}, 'Just pick'), h('span', {}, 'One easy dinner from what we have'));
  }
  const close = h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => { ui.picking = false; draw(); } }, icon('x'));
  const x = nextPick();
  if (x) {
    return h('section', { class: 'pick' }, h('div', { class: 'top' }, h('p', { class: 'soft small' }, x.favorite ? 'One of ' + x.favorite + '’s go-to meals' : 'How about'), close),
      h('h2', {}, x.title, h('span', {}, x.minutes + ' min')), uses(x),
      h('div', { class: 'two' }, h('button', { class: 'btn main big', onclick: () => choose({ id: x.id }, x) }, 'Let’s have this'),
        h('button', { class: 'btn big', onclick: () => { passed().push(x.title); store.set('pantry.passed', JSON.stringify(ui.passed)); draw(); } }, 'Not that')));
  }
  if (prepping) return h('section', { class: 'pick' }, h('div', { class: 'row' }, h('span', { class: 'spin' }), h('span', { class: 'grow' }, 'Picking. This usually takes about 10 seconds.'), close));
  return h('section', { class: 'pick' }, h('div', { class: 'top' }, h('p', { class: 'soft small' }, ui.pickError || 'No more easy ones from this list'), close),
    h('h2', {}, 'Order in tonight?'),
    h('div', { class: 'two' }, h('button', { class: 'btn main big', onclick: () => choose({ order: true }, { title: 'Order in', order: true, uses: [], steps: [], missing: [] }) }, 'Order in'),
      h('button', { class: 'btn big', onclick: () => getPicks(true) }, ui.pickError ? 'Try again' : 'Show more')));
}
/* Puts the current ideas away on this device. New ones show as usual. */
function hideIdeas() { if (S.ideas) { ui.hidden = S.ideas.at; store.set('pantry.hidden', ui.hidden); } }
function eatView() {
  const ready = inStock().filter(i => i.ready && usable(i)).sort(byName);
  const R = S.ideas && S.ideas.at !== ui.hidden ? S.ideas : null;
  // Hide ideas that need something you have since finished.
  const list = ((R && R.ideas) || []).map((x, i) => [x, i]).filter(([x]) => x.uses.every(u => { const it = byId(u.id); return it && it.status !== 'out' && !isOld(it); }));
  // Once they ask for something specific, only answers to that belong on the screen. The plain list of grab-and-go food does not.
  const asked = ui.thinking ? ui.ask.trim() : list.length > 0 && R.text;
  const hasRules = S.people.length > 1 && S.people.some(p => p.rules);
  return [
    pickCard(),
    h('form', { class: 'ask', onsubmit: e => { e.preventDefault(); document.activeElement.blur(); getIdeas(); } },
      seg('Kind', [['meal', 'Meal'], ['snack', 'Snack']], ui.kind, v => { ui.kind = v; draw(); }),
      h('input', { id: 'ask', value: ui.ask, maxlength: '300', enterkeyhint: 'go', 'aria-label': 'Anything specific?', placeholder: ui.kind === 'snack' ? 'Anything specific? Like savory' : 'Anything specific? Like no oven', oninput: e => { ui.ask = e.target.value; } }),
      hasRules && seg('Who is eating', [['both', 'Everyone'], ['me', 'Just me']], ui.only, v => { ui.only = v; draw(); }),
      h('button', { class: 'btn wide', type: 'submit', disabled: ui.thinking }, ui.thinking ? 'Thinking' : 'Get ideas')),
    ui.ideaError && h('div', { class: 'oops section', role: 'alert' }, ui.ideaError),
    ui.thinking && spin('Looking through ' + plural(inStock().length, 'item') + '. This usually takes about 10 seconds.'),
    !ui.thinking && list.length > 0 && h('div', { class: 'results' },
      h('p', {}, h('b', {}, (R.kind === 'snack' ? 'Snack' : 'Meal') + ' ideas' + (R.text ? ' for “' + R.text + '”' : '')), h('span', { class: 'soft small' }, when(R.at) + (R.by ? ' by ' + R.by : ''))),
      h('button', { class: 'btn mini', onclick: () => { hideIdeas(); ui.ask = ''; draw(); } }, 'Clear')),
    GROUPS.map(([g, title, sub]) => {
      const cards = ui.thinking ? [] : list.filter(([x]) => x.group === g);
      const grab = g === 'now' && ready.length > 0 && !asked;
      if (!cards.length && !grab) return null;
      return h('section', { class: 'section' }, h('h2', {}, title, sub && h('span', {}, sub)),
        cards.map(([x, i]) => ideaCard(x, i)), grab && grabChips(ready, list.length && !ui.thinking ? 5 : 12));
    }),
  ];
}
function grabChips(ready, cap) {
  const all = ui.allReady || ready.length <= cap + 1;
  return h('div', { class: 'items' }, (all ? ready : ready.slice(0, cap)).map(chip),
    !all && h('button', { class: 'item more', onclick: () => { ui.allReady = true; draw(); } }, (ready.length - cap) + ' more'));
}
function when(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 2 ? 'just now' : m < 60 ? m + ' min ago' : plural(Math.round(m / 60), 'hour') + ' ago';
}
function ideaCard(x, i) {
  const open = ui.open === i;
  return h('article', { class: 'idea' },
    h('button', { 'aria-expanded': String(open), onclick: () => { ui.open = open ? -1 : i; draw(); } },
      h('span', { class: 'head' }, h('h3', {}, x.title), x.group !== 'now' && h('span', { class: 'mins' }, x.minutes + ' min')),
      h('span', { class: 'soft small' }, x.uses.map(u => u.name).join(', ')),
      x.missing.length > 0 && h('span', { class: 'need' }, 'Need: ' + x.missing.join(', '))),
    open && h('div', { class: 'more' },
      x.steps.length > 0 && h('ol', {}, x.steps.map(s => h('li', {}, s))),
      h('div', { class: 'acts' },
        h('button', { class: 'btn mini main', onclick: () => madeSheet(x) }, x.group === 'now' ? 'We ate this' : 'We made this'),
        x.missing.length > 0 && h('button', { class: 'btn mini', onclick: () => change(x.missing.map(name => ({ op: 'buy', name }))) }, 'Add missing to list'))));
}
function madeSheet(x, after) {
  const pick = {};
  const rows = x.uses.map(u => byId(u.id)).filter(i => i && i.status !== 'out');
  if (!rows.length) { if (after) after(); return toast('Those items are already off the shelf.'); }
  rows.forEach(it => { pick[it.id] = x.uses.find(u => u.id === it.id).finishes ? 'gone' : it.status; });
  const box = h('div', { class: 'stack' });
  const paint = () => box.replaceChildren(...rows.map(it => h('div', { class: 'stack', style: 'gap:6px' }, h('h3', {}, it.name),
    seg(it.name, [['have', 'Plenty'], ['low', 'Low'], ['gone', 'Gone']], pick[it.id], v => { pick[it.id] = v; paint(); }))));
  paint();
  sheet('What is left?', h('div', { class: 'stack' }, box, h('button', {
    class: 'btn main wide', onclick: () => {
      const ops = rows.filter(it => pick[it.id] !== it.status).map(it => ({ op: pick[it.id], id: it.id }));
      shut();
      const saved = ops.length ? change(ops, { source: 'cooked' }) : (toast('Enjoy. Nothing changed.'), Promise.resolve(true));
      if (after) saved.then(ok => ok && after());
    },
  }, 'Save')));
}

/* ---------- kitchen ---------- */
const chip = it => h('button', { class: 'item' + (it.status === 'low' ? ' low' : ''), onclick: () => itemSheet(it) }, it.name, it.status === 'low' && h('small', {}, 'low'), isOld(it) && h('small', { class: 'aged' }, 'old?'));
const keeps = it => 'On the list ' + plural(daysHere(it), 'day') + '. Usually keeps ' + it.limit + '.';
function oldButtons(it, first) {
  const b = (text, o) => h('button', { class: 'btn mini', onclick: () => { if (first) first(); change([Object.assign({ id: it.id }, o)]); } }, text);
  return [b('Gone', { op: 'gone' }), it.risk ? b('It’s a new one', { op: 'add', status: it.status }) : b('Still good', { op: 'fresh' }),
    it.category === 'Meat & fish' && b('Froze it', { op: 'edit', place: 'Freezer' })];
}
function oldBox() {
  const over = i => daysHere(i) / i.limit;
  const list = inStock().filter(isOld).sort((a, b) => (b.risk - a.risk) || over(b) - over(a));
  if (!list.length) return null;
  return h('section', { class: 'check' }, h('h2', {}, 'Too old to use?'), h('p', { class: 'small' }, 'Pantry leaves these out of ideas until you say.'),
    list.slice(0, 3).map(it => h('div', { class: 'line' }, h('b', {}, it.name, h('span', {}, keeps(it))), oldButtons(it))),
    list.length > 3 && h('div', { class: 'rest' }, h('span', { class: 'small' }, (list.length - 3) + ' more after these')));
}
function shelves(items) {
  return S.categories.map(c => [c, items.filter(i => i.category === c).sort(byName)]).filter(x => x[1].length)
    .map(([c, list]) => h('section', { class: 'shelf' }, h('h3', {}, c), h('div', { class: 'items' }, list.map(chip))));
}
function checkBox() {
  const list = inStock().filter(i => i.check && !isOld(i)).sort(byName);
  if (!list.length) return null;
  const b = (text, op, it) => h('button', { class: 'btn mini', onclick: () => change([{ op, id: it.id }], { quiet: op === 'keep' }) }, text);
  return h('section', { class: 'check' }, h('h2', {}, 'Still have these?'), h('p', { class: 'small' }, 'They were not in the last photos.'),
    list.slice(0, 3).map(it => h('div', { class: 'line' }, h('b', {}, it.name), b('Yes', 'keep', it), b('Low', 'low', it), b('Gone', 'gone', it))),
    list.length > 3 && h('div', { class: 'rest' }, h('span', { class: 'small' }, (list.length - 3) + ' more after these'),
      h('button', { class: 'btn mini', onclick: () => change(list.map(it => ({ op: 'keep', id: it.id })), { quiet: true }).then(r => r && done({ batch: r.batch, summary: 'Kept all ' + list.length + '.' })) }, 'Have them all')));
}
function searchBox() {
  return h('input', { id: 'q', type: 'search', value: ui.q, placeholder: 'Find or add food', 'aria-label': 'Find or add food', oninput: e => { ui.q = e.target.value; draw(); } });
}
function emptyBox() {
  return h('div', { class: 'empty' }, h('h2', {}, 'Nothing here yet'), h('p', { class: 'soft' }, 'Photograph one shelf at a time and the list fills itself in.'),
    h('button', { class: 'btn main', onclick: scanSheet }, icon('scan', 20), 'Scan a shelf'));
}
function kitchenView() {
  const q = ui.q.trim().toLowerCase();
  const hit = i => !q || i.name.toLowerCase().includes(q);
  const all = inStock();
  const add = q && !all.some(i => i.name.toLowerCase() === q) && h('button', { class: 'btn', style: 'margin-bottom:18px', onclick: () => editSheet({ name: ui.q.trim(), place: ui.place === 'All' ? 'Pantry' : ui.place, category: 'Other' }) }, 'Add “' + ui.q.trim() + '”');
  const place = p => shelves(all.filter(i => i.place === p && hit(i)));
  if (wide.matches) {
    return [oldBox(), checkBox(), h('div', { class: 'section' }, searchBox()), add,
      all.length ? h('div', { class: 'columns' }, S.places.map(p => h('div', {}, h('h2', {}, p), place(p).length ? place(p) : h('p', { class: 'soft small' }, q ? 'No match' : 'Nothing yet')))) : emptyBox()];
  }
  const shown = S.places.filter(p => ui.place === 'All' || ui.place === p);
  return [oldBox(), checkBox(),
    h('div', { class: 'stack', style: 'margin-bottom:20px' }, searchBox(),
      seg('Place', [['All', 'All'], ...S.places.map(p => [p, p])], ui.place, v => { ui.place = v; draw(); })),
    add,
    !all.length ? emptyBox() : shown.map(p => {
      const s = place(p);
      return s.length ? h('div', { class: 'section' }, ui.place === 'All' && h('h2', { style: 'margin-bottom:12px' }, p), s)
        : ui.place === p && h('p', { class: 'soft' }, q ? 'No match in the ' + p.toLowerCase() + '.' : 'Nothing in the ' + p.toLowerCase() + ' yet.');
    })];
}

/* ---------- grocery list ---------- */
function listView() {
  const buy = S.items.filter(i => i.buy).sort(byName);
  const maybe = S.items.filter(i => !i.buy && (i.status === 'out' || i.status === 'low')).sort((a, b) => (b.updated > a.updated ? 1 : -1)).slice(0, 12);
  const add = e => {
    e.preventDefault();
    const name = $('new').value.trim();
    if (name) { $('new').value = ''; change(name.split(',').map(n => ({ op: 'buy', name: n.trim() })).filter(o => o.name), { quiet: true }); }
  };
  return [
    h('form', { class: 'row', style: 'margin-bottom:12px', onsubmit: add },
      h('input', { id: 'new', class: 'grow', placeholder: 'Add to the list', 'aria-label': 'Add to the list', enterkeyhint: 'done', maxlength: '200' }), h('button', { class: 'btn', type: 'submit' }, 'Add')),
    buy.length ? h('div', { class: 'section' }, buy.map(it => h('button', {
      class: 'list-line', 'aria-label': 'Got ' + it.name, onclick: e => { e.currentTarget.classList.add('on'); change([{ op: 'add', id: it.id }]); },
    }, h('span', { class: 'box' }, icon('tick', 18)), h('span', { class: 'grow' }, it.name), it.status === 'low' && h('span', { class: 'soft small' }, 'low'))))
      : h('p', { class: 'soft section' }, 'The list is empty. Anything marked “Always keep stocked” lands here when it runs low.'),
    maybe.length > 0 && h('section', { class: 'section' }, h('h2', {}, 'Low or finished'), h('div', { class: 'items' },
      maybe.map(it => h('button', { class: 'item', 'aria-label': 'Add ' + it.name + ' to the list', onclick: () => change([{ op: 'buy', id: it.id }], { quiet: true }) }, '+ ' + it.name)))),
  ];
}

/* ---------- photos ---------- */
function shrink(file) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = h('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const data = c.toDataURL('image/jpeg', 0.82);
      c.width = c.height = 0; // Safari keeps canvas memory until it is emptied
      ok(data);
    };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('One photo could not be opened.')); };
    img.src = url;
  });
}
/* One photo per request. Big batches ran past the time limit and started over on the next model. */
const nameKey = n => n.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().replace(/([^s])s$/, '$1');
function scanSheet() {
  let place = ui.place === 'All' ? 'Fridge' : ui.place;
  let shots = []; // { src, state: wait | reading | done | failed, n, why }
  let busy = '';
  let reading = false;
  let slow = false;
  let alive = true;
  let awake = null;
  const found = new Map();
  const body = h('div', { class: 'stack' });
  const add = async e => {
    const files = [...e.target.files];
    busy = 'Getting photos ready'; paint();
    for (const f of files) {
      if (shots.length >= 15) { toast('Fifteen photos at a time is the limit.'); break; }
      try { shots.push({ src: await shrink(f), state: 'wait', n: 0, why: '' }); } catch (x) { toast(x.message); }
    }
    busy = ''; paint();
  };
  const merge = list => list.forEach(x => {
    const k = x.id || nameKey(x.name);
    const had = found.get(k);
    if (!had) { found.set(k, x); return; }
    had.sure = had.sure || x.sure;
    if (x.status === 'have') had.status = 'have'; // a full one in another photo wins
  });
  const go = async () => {
    reading = true;
    try { awake = await navigator.wakeLock.request('screen'); } catch (x) { awake = null; } // keeps the phone from sleeping mid-scan
    for (const s of shots) {
      if (!alive) break;
      if (s.state === 'done') continue;
      s.state = 'reading'; s.why = ''; slow = false; paint();
      const timer = setTimeout(() => { slow = true; paint(); }, 14000);
      try {
        const r = await api('scan', { place, already: [...found.values()].map(x => x.name), images: [{ mime: 'image/jpeg', data: s.src.split(',')[1] }] });
        s.state = 'done'; s.n = r.found.length;
        merge(r.found);
      } catch (x) { s.state = 'failed'; s.why = x.message; }
      clearTimeout(timer);
      paint();
    }
    reading = false;
    if (awake) awake.release().catch(() => {});
    if (!alive) return;
    if (shots.every(s => s.state === 'done')) finish(); else paint();
  };
  const finish = () => {
    const all = [...found.values()];
    const ids = new Set(all.map(x => x.id));
    // With a photo unread, "did not spot" would be a guess, so it is left out.
    const missing = shots.every(s => s.state === 'done') ? inStock().filter(i => i.place === place && !ids.has(i.id)).map(i => ({ id: i.id, name: i.name })) : [];
    reviewSheet({ place, found: all, missing });
  };
  const badge = s => s.state === 'reading' ? h('span', { class: 'mark' }, h('span', { class: 'spin' }))
    : s.state === 'done' ? h('span', { class: 'mark ok' }, icon('tick', 22), String(s.n))
      : s.state === 'failed' ? h('span', { class: 'mark bad' }, 'Not read') : null;
  const say = { wait: 'waiting', reading: 'being read', done: 'read', failed: 'not read' };
  const paint = () => {
    if (!alive) return;
    const doneCount = shots.filter(s => s.state === 'done').length;
    const failed = shots.filter(s => s.state === 'failed');
    const started = reading || doneCount > 0 || failed.length > 0;
    const now = shots.findIndex(s => s.state === 'reading') + 1;
    const top = body.parentNode ? body.parentNode.scrollTop : 0;
    body.replaceChildren(...[
      !started && seg('Place', S.places.map(p => [p, p]), place, v => { if (!busy) { place = v; paint(); } }),
      shots.length > 0 && h('div', { class: 'thumbs' + (started ? ' live' : '') }, shots.map((s, i) => h('div', { class: s.state },
        h('img', { src: s.src, alt: 'Photo ' + (i + 1) + (started ? ', ' + say[s.state] : '') }), badge(s),
        !busy && !started && h('button', { 'aria-label': 'Remove photo ' + (i + 1), onclick: () => { shots.splice(i, 1); paint(); } }, h('span', {}, icon('x', 14)))))),
      busy && spin(busy),
      reading && now > 0 && h('div', { role: 'status' }, h('h3', {}, 'Reading photo ' + now + ' of ' + shots.length), h('p', { class: 'soft small' }, slow ? 'This one is slow. Switching to another Gemini model if needed.' : 'Usually 5 to 10 seconds each. Keep this open.')),
      started && found.size > 0 && h('div', { class: 'stack', style: 'gap:8px' }, h('p', { class: 'small soft' }, plural(found.size, 'item') + ' so far'),
        h('div', { class: 'items' }, [...found.values()].reverse().map(x => h('span', { class: 'item' }, x.name)))),
      !reading && failed.length > 0 && h('div', { class: 'oops', role: 'alert' }, plural(failed.length, 'photo') + ' could not be read. ' + failed[0].why),
      !reading && failed.length > 0 && h('div', { class: found.size ? 'two' : 'stack' }, h('button', { class: 'btn main', onclick: go }, 'Try again'),
        found.size > 0 && h('button', { class: 'btn', onclick: finish }, 'Use what it found')),
      !busy && !started && h('label', { class: 'drop' }, icon('scan', 32), shots.length ? 'Add more photos' : 'Take or choose photos',
        h('span', { class: 'soft small', style: 'font-weight:400' }, 'One photo per shelf, close enough to read labels. Open the drawers too.'),
        h('input', { type: 'file', accept: 'image/*', multiple: true, 'aria-label': 'Take or choose photos', onchange: add })),
      !busy && !started && shots.length > 0 && h('button', { class: 'btn main wide', onclick: go }, 'Read ' + plural(shots.length, 'photo')),
    ].filter(Boolean));
    if (body.parentNode) body.parentNode.scrollTop = top;
  };
  paint();
  sheet('Scan a shelf', body, { sticky: true, onclose: () => { alive = false; if (awake) awake.release().catch(() => {}); } });
}
function reviewSheet(r) {
  const fresh = r.found.filter(x => x.isNew);
  const seen = r.found.filter(x => !x.isNew);
  const keep = new Map(fresh.map(x => [x, x.sure]));
  const missing = new Map(r.missing.map(x => [x, 'flag']));
  // Seeing an old container again does not make it fresh, so ask.
  const aged = new Map(seen.filter(x => { const it = byId(x.id); return it && isOld(it); }).map(x => [x, 'same']));
  const body = h('div', { class: 'stack' });
  const line = x => h('button', { class: 'list-line' + (keep.get(x) ? ' on' : ''), role: 'checkbox', 'aria-checked': String(keep.get(x)), onclick: () => { keep.set(x, !keep.get(x)); paint(); } },
    h('span', { class: 'box' }, icon('tick', 18)), h('span', { class: 'grow' }, x.name), h('span', { class: 'soft small' }, !x.sure ? 'not sure' : x.status === 'low' ? 'low' : ''));
  const save = () => {
    const ops = fresh.filter(x => keep.get(x)).map(x => (x.id ? { op: x.status, id: x.id } : { op: 'add', name: x.name, category: x.category, place: r.place, status: x.status, ready: x.ready }));
    seen.forEach(x => { const was = byId(x.id); if (aged.get(x) === 'new') return ops.push({ op: 'add', id: x.id, status: x.status }); ops.push({ op: x.status === 'low' ? 'low' : was && was.status === 'low' ? 'keep' : 'have', id: x.id }); });
    missing.forEach((op, x) => ops.push({ op, id: x.id }));
    shut();
    if (!ops.length) return toast('Nothing to save.');
    const added = fresh.filter(x => keep.get(x)).length;
    change(ops, { source: 'photos', quiet: true }).then(x => {
      if (x) done({ batch: x.batch, summary: plural(added, 'new item') + ', ' + seen.length + ' confirmed' + (missing.size ? ', ' + missing.size + ' not spotted' : '') + '.' });
    });
    ui.tab = 'kitchen'; ui.place = 'All'; draw();
  };
  const paint = () => body.replaceChildren(...[
    !r.found.length && h('p', {}, 'No food found in those photos. Try closer, brighter shots.'),
    fresh.length > 0 && h('section', {}, h('h3', {}, 'New'), fresh.map(line)),
    seen.length > 0 && h('p', { class: 'soft' }, 'Already on the list: ' + seen.map(x => x.name + (x.status === 'low' ? ' (low)' : '')).join(', ') + '.'),
    aged.size > 0 && h('section', { class: 'stack' }, h('h3', {}, 'Is this a new one?'), h('p', { class: 'soft small' }, 'These have been on the list longer than they usually keep.'),
      [...aged].map(([x, v]) => h('div', { class: 'row' }, h('span', { class: 'grow' }, x.name),
        h('div', { style: 'width:168px' }, seg(x.name, [['same', 'Same one'], ['new', 'New']], v, n => { aged.set(x, n); paint(); }))))),
    missing.size > 0 && h('section', { class: 'stack' }, h('h3', {}, 'Did not spot these'), h('p', { class: 'soft small' }, 'They stay on the list unless you say they are gone.'),
      [...missing].map(([x, v]) => h('div', { class: 'row' }, h('span', { class: 'grow' }, x.name),
        h('div', { style: 'width:216px' }, seg(x.name, [['keep', 'Have it'], ['flag', 'Ask later'], ['gone', 'Gone']].map(([a, b]) => [a, b]), v, n => { missing.set(x, n); paint(); }))))),
    h('div', { class: 'foot' }, h('button', { class: 'btn main wide', onclick: save }, 'Save')),
  ].filter(Boolean));
  paint();
  sheet(r.place + ' scan', body, { sticky: true });
}

/* ---------- voice ---------- */
async function listen(onLevel, onStop) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('none');
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx(); // made inside the tap, or iPhones keep it silent
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (ctx.state !== 'running') await ctx.resume();
  } catch (e) { ctx.close(); throw e; }
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const chunks = [];
  let spoke = false, quiet = 0, total = 0, floor = 0.01, over = false;
  const stop = () => {
    if (over) return;
    over = true;
    node.onaudioprocess = null; src.disconnect(); node.disconnect(); mute.disconnect();
    stream.getTracks().forEach(t => t.stop());
    const rate = ctx.sampleRate;
    ctx.close();
    onStop(spoke ? wav(chunks, rate) : null);
  };
  node.onaudioprocess = e => {
    const d = e.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(d));
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
    const level = Math.sqrt(sum / d.length), dt = d.length / ctx.sampleRate;
    total += dt;
    const talking = level > Math.max(0.012, floor * 2.5);
    if (talking) { spoke = true; quiet = 0; } else { quiet += dt; floor = floor * 0.9 + level * 0.1; }
    onLevel(Math.min(1, level * 9), spoke);
    if ((spoke && quiet > 1.8) || (!spoke && total > 9) || total > 40) stop();
  };
  src.connect(node); node.connect(mute); mute.connect(ctx.destination);
  return stop;
}
/* 16 kHz mono WAV: small, and every Gemini model reads it. */
function wav(chunks, rate) {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(len);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  const step = rate / 16000, n = Math.floor(len / step);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const text = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let j = Math.floor(i * step), end = Math.max(j + 1, Math.floor((i + 1) * step)); j < end && j < len; j++) { s += all[j]; c++; }
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, c ? s / c : 0)) * 32767, true);
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(bin);
}
function voiceSheet() {
  let stop = null, alive = true, mode = 'starting', error = '', typed = '';
  const body = h('div', { class: 'stack' });
  const send = async data => {
    mode = 'working'; paint();
    try {
      const r = await api('say', data);
      take(r.state);
      if (!alive) { if (r.summary) done(r); return; }
      if (r.pick) { shut(); ui.tab = 'eat'; if (r.summary) done(r); return justPick(); }
      if (r.ideas) { shut(); ui.tab = 'eat'; if (/snack/i.test(r.ideas)) ui.kind = 'snack'; else if (/meal|dinner|lunch|breakfast/i.test(r.ideas)) ui.kind = 'meal'; draw(); if (r.summary) done(r); return getIdeas(r.ideas); }
      if (r.summary && !r.reply) { shut(); return done(r); }
      if (r.summary) done(r);
      error = r.reply || 'I heard “' + r.heard + '” and found nothing to change.';
    } catch (e) { error = e.message; }
    mode = 'type'; paint();
  };
  const start = async () => {
    mode = 'starting'; error = ''; paint();
    try {
      stop = await listen((level, spoke) => {
        const ear = $('ear');
        if (ear) ear.style.setProperty('--loud', level.toFixed(2));
        if (spoke && mode === 'listening') { mode = 'hearing'; if ($('earText')) $('earText').textContent = 'Listening. Tap when you are done.'; }
      }, data => {
        stop = null;
        if (!alive) return;
        if (data) send({ audio: { data } }); else { mode = 'type'; error = 'I did not hear anything.'; paint(); }
      });
      if (!alive) return stop();
      mode = 'listening'; paint();
    } catch (e) {
      mode = 'type';
      error = e.name === 'NotAllowedError' ? 'The microphone is turned off for this page. Type here, or use the microphone key on your keyboard.' : 'The microphone is not available here. Type, or use the microphone key on your keyboard.';
      paint();
    }
  };
  const paint = () => {
    if (!alive) return;
    const live = mode === 'listening' || mode === 'hearing';
    body.replaceChildren(...[
      error && h('div', { class: 'check', style: 'margin:0', role: 'alert' }, error),
      (live || mode === 'starting') && h('button', { id: 'ear', class: 'ear', 'aria-label': 'Stop and send', disabled: mode === 'starting', onclick: () => stop && stop() }, icon('mic', 52)),
      (live || mode === 'starting') && h('p', { id: 'earText', style: 'text-align:center;font-weight:600' }, mode === 'starting' ? 'Turning on the microphone' : 'Go ahead, I am listening.'),
      mode === 'working' && spin('Updating the list'),
      mode !== 'working' && h('p', { class: 'soft small', style: 'text-align:center' }, '“We finished the milk and we are low on rice.” “I bought eggs.” “What are we eating?”'),
      mode === 'type' && h('form', { class: 'stack', onsubmit: e => { e.preventDefault(); if (typed.trim()) { error = ''; send({ text: typed.trim() }); } } },
        h('textarea', { 'aria-label': 'What changed?', placeholder: 'What changed?', oninput: e => { typed = e.target.value; } }, typed),
        h('div', { class: 'two' }, h('button', { class: 'btn', type: 'button', onclick: start }, icon('mic', 20), 'Talk'), h('button', { class: 'btn main', type: 'submit' }, 'Send'))),
      live && h('button', { class: 'btn', onclick: () => { const s = stop; stop = null; mode = 'type'; alive = false; if (s) s(); alive = true; paint(); } }, 'Type instead'),
    ].filter(Boolean));
  };
  sheet('Tell Pantry', body, { onclose: () => { alive = false; if (stop) stop(); } });
  start();
}

/* ---------- settings ---------- */
function settingsSheet() {
  const people = S.people.map(p => Object.assign({}, p, { favorites: (p.favorites || []).join('\n') }));
  const linkBox = h('div', { class: 'stack' });
  const fill = () => linkBox.replaceChildren(h('button', { class: 'btn', onclick: show }, 'Set up another device'));
  const show = async () => {
    linkBox.replaceChildren(spin('Getting links'));
    try {
      const { links } = await api('links');
      await loadScript('qrcode.js').catch(() => {});
      linkBox.replaceChildren(h('p', { class: 'soft small' }, 'Scan with that phone’s camera, then tap Share and Add to Home Screen. Anyone with a link can see and change the list.'),
        ...links.map(l => h('div', { class: 'stack', style: 'justify-items:start' }, h('h3', {}, l.name), qr(l.url),
          h('button', { class: 'btn mini', onclick: () => navigator.clipboard.writeText(l.url).then(() => toast('Link copied.'), () => toast('Could not copy.')) }, 'Copy link'))));
    } catch (e) { fill(); toast(e.message); }
  };
  fill();
  sheet('Settings', h('div', { class: 'stack' },
    people.map((p, i) => h('div', { class: 'stack' },
      h('label', { class: 'field' }, 'Name', h('input', { value: p.name, maxlength: '24', oninput: e => { p.name = e.target.value; } })),
      h('label', { class: 'field' }, 'Foods to avoid and other food rules', h('textarea', { maxlength: '400', placeholder: 'For example: no peanuts, vegetarian on weekdays', oninput: e => { p.rules = e.target.value; } }, p.rules)),
      h('label', { class: 'field' }, 'Go-to meals, one per line', h('textarea', { rows: '4', maxlength: '600', placeholder: 'Five to eight dinners you already like', oninput: e => { p.favorites = e.target.value; } }, p.favorites)))),
    h('button', { class: 'btn main wide', onclick: async () => { try { take((await api('people', { people })).state); shut(); toast('Saved.'); preppedAt = 0; prepPicks(); } catch (e) { toast(e.message); } } }, 'Save'),
    linkBox,
    S.lastModel && h('p', { class: 'soft small' }, 'Last answer came from ' + S.lastModel + '.')));
}
const loadScript = src => new Promise((ok, no) => {
  if (window.qrcode) return ok();
  document.head.append(h('script', { src, onload: () => ok(), onerror: () => no(new Error(src)) }));
});
function qr(text) {
  if (!window.qrcode) return null;
  const q = window.qrcode(0, 'M');
  q.addData(text); q.make();
  return h('div', { class: 'qr' }, h('img', { src: q.createDataURL(6, 24), alt: 'QR code with the app link' }));
}

/* ---------- frame ---------- */
function draw() {
  const active = document.activeElement;
  const keep = active && active.id && $('app').contains(active) && 'selectionStart' in active ? [active.id, active.value, active.selectionStart, active.selectionEnd] : null;
  const buyCount = S.items.filter(i => i.buy).length;
  const oldCount = inStock().filter(isOld).length;
  ui.day = foodDay(Date.now());
  const big = wide.matches;
  const tab = (id, ic, text, fn) => h('button', { 'aria-current': ui.tab === id && !big ? 'page' : null, onclick: fn || (() => { ui.tab = id; scrollTo(0, 0); draw(); }) }, icon(ic), text, id === 'list' && buyCount > 0 && h('span', { class: 'count' }, buyCount), id === 'kitchen' && oldCount > 0 && h('span', { class: 'count', 'aria-label': oldCount + ' to check' }, oldCount));
  const gear = h('button', { class: 'icon-btn', 'aria-label': 'Settings', onclick: settingsSheet }, icon('gear'));
  const head = t => h('header', { class: 'top' }, h('h1', {}, t), gear);
  const wait = !ui.loaded && spin('Opening the kitchen');
  let main;
  if (big) {
    main = h('div', { class: 'split' },
      h('div', { class: 'board' }, h('header', { class: 'top' }, h('h1', {}, 'Kitchen')), wait || kitchenView()),
      h('div', { class: 'side' }, head('What sounds good?'), !wait && eatView(), !wait && h('section', { class: 'section', id: 'groceries' }, h('h1', { style: 'margin:8px 0 14px' }, 'Groceries'), listView())));
  } else {
    main = [head({ eat: 'What sounds good?', kitchen: 'Kitchen', list: 'Groceries' }[ui.tab]), wait || { eat: eatView, kitchen: kitchenView, list: listView }[ui.tab]()];
  }
  const mic = h('button', { class: 'mic', 'aria-label': 'Say what changed', onclick: voiceSheet }, icon('mic', 30));
  const bar = big ? h('nav', { class: 'bar', 'aria-label': 'Main' }, tab('scan', 'scan', 'Scan', scanSheet), mic, tab('list', 'list', 'List', () => $('groceries').scrollIntoView({ block: 'start' })))
    : h('nav', { class: 'bar', 'aria-label': 'Main' }, tab('eat', 'eat', 'Eat'), tab('kitchen', 'shelf', 'Kitchen'), mic, tab('list', 'list', 'List'), tab('scan', 'scan', 'Scan', scanSheet));
  $('app').replaceChildren(h('main', { class: 'page' }, main), bar);
  if (keep && $(keep[0])) {
    const el = $(keep[0]);
    el.value = keep[1]; el.focus({ preventScroll: true });
    try { el.setSelectionRange(keep[2], keep[3]); } catch (e) { /* not a text field */ }
  }
}
function connect(msg) {
  link = null;
  let v = '';
  $('app').replaceChildren(h('main', { class: 'page' }, h('form', {
    class: 'stack', onsubmit: e => {
      e.preventDefault();
      if (!readLink(v)) return toast('That is not a Pantry link.');
      location.hash = v.replace(/^[^#]*#/, ''); start();
    },
  }, h('h1', {}, 'Connect this device'), h('p', { class: 'soft' }, msg || 'Open your household link, or paste it here.'),
  h('label', { class: 'field' }, 'Household link', h('input', { autocomplete: 'off', oninput: e => { v = e.target.value; } })), h('button', { class: 'btn main wide', type: 'submit' }, 'Connect'))));
}
let timer;
function start() {
  link = readLink(location.hash) || readLink(store.get('pantry.link') || '');
  if (!link) return connect();
  // The link stays in the address, because a home-screen app gets its own empty storage.
  const hash = '#s=' + link.s + '&k=' + link.k + '&u=' + link.u;
  store.set('pantry.link', hash);
  if (location.hash !== hash) history.replaceState(null, '', hash);
  try { const old = JSON.parse(store.get('pantry.state') || 'null'); if (old && old.items) { S = Object.assign(S, old, { rev: '' }); ui.loaded = true; } } catch (e) { /* start fresh */ }
  draw(); refresh();
  clearInterval(timer);
  timer = setInterval(refresh, 45000);
}
document.addEventListener('visibilitychange', refresh);
addEventListener('hashchange', start);
wide.addEventListener('change', draw);
start();
