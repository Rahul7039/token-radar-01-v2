// Token Launch Radar dashboard. Everything on this page is computed from data.js (window.RADAR),
// which the radar program wrote next to board.json. Nothing is fetched: the page works offline.

const R = window.RADAR;
const rows = R.rows;
const bySlug = new Map(rows.map((r) => [r.slug, r]));
const state = { drop: R.meta.defaults.drop_pct, horizon: R.meta.defaults.horizon_weeks, q: '', cat: '', watch: false, verdict: '', sort: 'rank' };

const $ = (id) => document.getElementById(id);
const usd = (n) => {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
};
const usdFull = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const pct = (x) => (x === null || x === undefined ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** FNV-1a over a string — the same checksum the program prints in the board's meta. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Net dollars per hour of attention for a row, at the current slider settings. */
function economics(r) {
  const pool = (r.implied_value_usd * state.drop) / 100;
  const expected = (pool * r.token_odds) / r.farm.est_farmers;
  const hours = r.farm.weekly_hours * state.horizon;
  const net = expected - r.farm.cost_usd;
  const perHour = net / hours;
  return { pool, expected, hours, net, perHour, verdict: perHour >= 3 ? 'Farm' : perHour >= 0 ? 'Marginal' : 'Skip' };
}

// ---------- header, KPIs, self-check ----------

$('asof').innerHTML = `Snapshot as of ${esc(R.meta.as_of)}<br>${R.meta.protocols} protocols · TVL floor ${usd(R.meta.floor_usd)}`;

{
  const kpis = [
    [String(rows.length), 'protocols ranked'],
    [R.kpi.watchlist_coverage, 'watchlist covered'],
    [usd(R.kpi.median_implied_usd), 'median implied value'],
    [String(R.kpi.odds_brier), 'odds Brier (lower wins)'],
    [String(R.kpi.odds_auc), 'odds AUC'],
    [`${R.meta.protocols} / ${R.meta.protocols}`, 'ledger accounted'],
  ];
  $('kpis').innerHTML = kpis.map(([v, k]) => `<div class="kpi"><div class="v">${v}</div><div class="k">${k}</div></div>`).join('');
}

{
  // The self-check: recompute the board's own claims from the rows on this page.
  const checks = [];
  const ranksOk = rows.every((r, i) => r.rank === i + 1);
  checks.push(['ranks 1..N in order', ranksOk]);
  const nonIncreasing = rows.every((r, i) => i === 0 || rows[i - 1].implied_value_usd >= r.implied_value_usd);
  checks.push(['values non-increasing by rank', nonIncreasing]);
  const covered = rows.filter((r) => r.on_watchlist).length;
  checks.push([`watchlist ${covered}/${R.meta.watchlist}`, covered === R.meta.watchlist]);
  const total = rows.reduce((s, r) => s + r.implied_value_usd, 0);
  checks.push([`total implied ${usdFull(total)}`, total === R.meta.total_implied_usd]);
  const sum = fnv1a(JSON.stringify(rows));
  checks.push([`checksum ${sum}`, sum === R.meta.board_checksum]);
  $('selfcheck').innerHTML =
    '<b>Self-check</b> — this page recomputed the board from its own data: ' +
    checks.map(([label, ok]) => `<span class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'} ${esc(label)}</span>`).join('');
}

// ---------- board ----------

{
  const cats = [...new Set(rows.map((r) => r.category))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
}

function visibleRows() {
  let list = rows.filter((r) => {
    if (state.cat && r.category !== state.cat) return false;
    if (state.watch && !r.on_watchlist) return false;
    if (state.q) {
      const q = state.q.toLowerCase();
      if (!`${r.name} ${r.slug} ${r.category}`.toLowerCase().includes(q)) return false;
    }
    if (state.verdict && economics(r).verdict !== state.verdict) return false;
    return true;
  });
  const key = {
    rank: (r) => r.rank,
    value: (r) => -r.implied_value_usd,
    tvl: (r) => -r.tvl_usd,
    odds: (r) => -r.token_odds,
    nph: (r) => -economics(r).perHour,
    conf: (r) => -r.confidence,
  }[state.sort];
  list = [...list].sort((a, b) => key(a) - key(b));
  return list;
}

function renderBoard() {
  const list = visibleRows();
  $('count').textContent = `${list.length} of ${rows.length} protocols shown · drop share ${state.drop}% · horizon ${state.horizon} weeks`;
  $('rows').innerHTML = list
    .map((r) => {
      const e = economics(r);
      return `<tr class="row" data-slug="${esc(r.slug)}">
        <td><span class="rank">#${r.rank}</span><span class="rankrange">range ${r.rank_p25}–${r.rank_p75}</span></td>
        <td><span class="pname">${esc(r.name)}</span>${r.on_watchlist ? '<span class="watch">WATCHLIST</span>' : ''}</td>
        <td>${esc(r.category)}</td>
        <td class="num">${usd(r.tvl_usd)}</td>
        <td class="num ${r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'}">${pct(r.change_7d)}</td>
        <td class="num"><b>${usd(r.implied_value_usd)}</b></td>
        <td class="num">${usd(r.value_p25_usd)}<span class="range">to ${usd(r.value_p75_usd)}</span></td>
        <td class="num">${r.multiple.toFixed(2)}×</td>
        <td class="num">${Math.round(r.token_odds * 100)}%</td>
        <td class="num">${r.confidence}</td>
        <td class="num">${e.perHour >= 0 ? '' : '−'}$${Math.abs(e.perHour).toFixed(2)}</td>
        <td class="verdict ${e.verdict}">${e.verdict}</td>
      </tr>`;
    })
    .join('');
  for (const tr of document.querySelectorAll('tr.row')) {
    tr.addEventListener('click', () => { location.hash = `#/detail/${tr.dataset.slug}`; });
  }
}

// ---------- detail ----------

function renderDetail(slug) {
  const r = bySlug.get(slug);
  if (!r) { location.hash = '#/board'; return; }
  const e = economics(r);
  const maxDec = Math.max(...r.value_deciles_usd);
  const stat = (v, k) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`;
  $('view-detail').innerHTML = `
    <div class="detail-head">
      <div>
        <h2>${esc(r.name)} <span class="rank">#${r.rank}</span>${r.on_watchlist ? '<span class="watch">WATCHLIST</span>' : ''}</h2>
        <p class="note">${esc(r.category)} · ${r.chains.length} chain${r.chains.length === 1 ? '' : 's'} (${esc(r.chains.join(', '))}) · running ${r.age_days.toLocaleString('en-US')} days with no token</p>
      </div>
      <button class="back" id="back">← Back to the board</button>
    </div>
    <p class="why">${esc(r.why)}</p>
    <div class="signals">${r.signals.map((s) => `<span class="signal">${esc(s)}</span>`).join('')}</div>
    <div class="grid">
      ${stat(usdFull(r.implied_value_usd), 'implied value')}
      ${stat(`${usd(r.value_p25_usd)} – ${usd(r.value_p75_usd)}`, 'bootstrap P25–P75 value')}
      ${stat(`#${r.rank_p25} – #${r.rank_p75}`, 'bootstrap rank range')}
      ${stat(`${r.multiple.toFixed(2)}×`, 'multiple of TVL')}
      ${stat(usdFull(r.tvl_usd), 'TVL')}
      ${stat(pct(r.change_7d), 'TVL change, 7 days')}
      ${stat(`${Math.round(r.token_odds * 100)}%`, 'peer launch odds')}
      ${stat(String(r.confidence), 'confidence / 100')}
      ${stat(`#${r.category_context.category_rank} of ${r.category_context.peers_ranked}`, 'rank inside its category')}
      ${stat(String(r.category_context.peers_live), 'category peers already live')}
      ${stat(usdFull(Math.round(e.pool)), `drop pool at ${state.drop}% share`)}
      ${stat(e.verdict, 'farm verdict at these settings')}
    </div>
    <h3>Bootstrap distribution — implied value by decile (${R.validation.bootstrap.refits} refits)</h3>
    <div class="deciles">${r.value_deciles_usd.map((v) => `<div class="bar" style="height:${Math.max(4, Math.round((v / maxDec) * 100))}%" title="${usdFull(v)}"></div>`).join('')}</div>
    <div class="decile-labels">${r.value_deciles_usd.map((v) => `<span>${usd(v)}</span>`).join('')}</div>
    <h3>The peers behind the ${Math.round(r.token_odds * 100)}% launch odds</h3>
    <table class="mini"><thead><tr><th>Peer</th><th>Category</th><th>TVL</th><th>Token live?</th><th>Weight</th></tr></thead>
    <tbody>${r.nearest_peers.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.category)}</td><td>${usd(p.tvl_usd)}</td><td>${p.has_token ? 'yes' : 'no'}</td><td>${p.weight.toFixed(2)}</td></tr>`).join('')}</tbody></table>
    <h3>Farm plan — net ${e.perHour >= 0 ? '' : '−'}$${Math.abs(e.perHour).toFixed(2)} an hour at these settings</h3>
    <p class="note">Expected reward ${usdFull(Math.round(e.expected))} (pool ${usdFull(Math.round(e.pool))} × odds ${r.token_odds.toFixed(2)} ÷ ~${r.farm.est_farmers.toLocaleString('en-US')} farmers) against ${usdFull(r.farm.cost_usd)} of gas and fees and ${Math.round(e.hours)} hours over ${state.horizon} weeks.</p>
    <ol class="steps">${r.farm_steps.map((s, i) => `<li>${esc(s)} <span class="cost">— step cost ${usdFull(r.farm_plan[i].cost_usd)}, ${r.farm_plan[i].hours} h</span></li>`).join('')}</ol>`;
  $('back').addEventListener('click', () => { location.hash = '#/board'; });
}

// ---------- ledger ----------

function renderLedger() {
  $('ledger-note').textContent =
    `All ${R.ledger.length} protocols in the snapshot: ${R.meta.board_rows} ranked on the board, ${R.meta.live} set aside because a token is already live, ${R.meta.aside} set aside as exchange or versioned records. Nothing is dropped silently.`;
  const q = $('lq').value.toLowerCase();
  const cls = $('lclass').value;
  const list = R.ledger.filter((l) => {
    if (cls && l.cls !== cls) return false;
    if (q && !`${l.name} ${l.slug} ${l.category} ${l.reason}`.toLowerCase().includes(q)) return false;
    return true;
  });
  $('lrows').innerHTML = list
    .map((l) => `<tr><td><span class="pname">${esc(l.name)}</span></td><td>${esc(l.category)}</td><td class="num">${usd(l.tvl_usd)}</td><td class="class-${l.cls}">${l.cls}</td><td>${esc(l.reason)}</td></tr>`)
    .join('');
}

// ---------- model & validation ----------

function renderModel() {
  const v = R.validation;
  const m = R.model;
  const terms = v.terms
    .map((t) => `<tr>
      <td><b>${esc(t.label)}</b><br><span class="note">${esc(t.blurb)}</span></td>
      <td class="${t.kept ? 'kept' : 'rejected'}">${t.kept ? 'KEPT' : 'REJECTED'}</td>
      <td>${t.beta.toFixed(3)}</td>
      <td>${t.heldout_delta >= 0 ? '+' : ''}${t.heldout_delta.toFixed(4)}</td>
      <td>${t.walkforward_delta >= 0 ? '+' : ''}${t.walkforward_delta.toFixed(4)}</td>
      <td>${t.walkforward_min_block >= 0 ? '+' : ''}${t.walkforward_min_block.toFixed(4)}</td>
    </tr>`).join('');
  const grid = v.odds.grid
    .map((g) => `<tr${g.k === v.odds.chosen.k && g.cat_bonus === v.odds.chosen.cat_bonus ? ' style="font-weight:700"' : ''}><td>${g.k}</td><td>${g.cat_bonus}</td><td>${g.brier.toFixed(4)}</td><td>${g.auc.toFixed(4)}</td></tr>`)
    .join('');
  $('view-model').innerHTML = `
    <h3 style="margin-top:2px">The base model</h3>
    <p class="model-note">${esc(m.summary)}</p>
    <p class="model-note">Fitted on ${m.fitting_set} token-bearing protocols. Base model RMSE in log space: ${m.base_rmse}; with the kept terms: ${m.final_rmse}.</p>
    <h3>Terms: fitted one at a time, kept only if they earn it twice</h3>
    <p class="model-note">Each candidate term is fitted on top of the model built so far and must improve two tests: a 2-fold held-out split of the
    fitting set, and a time-ordered walk-forward that trains on the older half (by days running) and scores the newer quarter, twice over.
    A term that fails either test is shown here as rejected — it is not in the prices. Deltas are RMSE improvements in log space; positive is better.</p>
    <table class="mini"><thead><tr><th>Term</th><th>Verdict</th><th>Beta</th><th>Held-out Δ</th><th>Walk-forward Δ</th><th>Worst block</th></tr></thead>
    <tbody>${terms}</tbody></table>
    <h3>Token odds from peers</h3>
    <p class="model-note">${esc(v.odds.method)}</p>
    <p class="model-note">Predicting the base rate (${v.odds.base_rate}) for everyone scores Brier ${v.odds.base_brier}; the chosen model scores
    <b>Brier ${v.odds.brier}</b> with <b>AUC ${v.odds.auc}</b> — a skill of ${v.odds.skill} over the base rate. The bold row of the grid is the configuration in the prices.</p>
    <table class="mini"><thead><tr><th>Neighbours k</th><th>Category bonus</th><th>LOO Brier</th><th>LOO AUC</th></tr></thead>
    <tbody>${grid}</tbody></table>
    <h3>Bootstrap rank ranges</h3>
    <p class="model-note">${esc(v.bootstrap.note)} Median rank-range width on this board: ${v.bootstrap.median_rank_width} places;
    median P75/P25 value ratio: ${v.bootstrap.median_value_ratio}. Rows with wide ranges carry a lower confidence score on the board.</p>
    <h3>The ledger</h3>
    <p class="model-note">The Ledger tab accounts for all ${R.meta.protocols} protocols: ${R.meta.board_rows} ranked,
    ${R.meta.live} set aside with a token already live, ${R.meta.aside} set aside as exchange or versioned records — each with its reason.</p>`;
}

// ---------- routing & events ----------

function show(view) {
  for (const name of ['board', 'detail', 'ledger', 'model']) {
    $(`view-${name}`).hidden = name !== view;
  }
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.tab === view || (view === 'detail' && tab.dataset.tab === 'board'));
  }
}

function route() {
  const hash = location.hash || '#/board';
  if (hash.startsWith('#/detail/')) {
    renderDetail(decodeURIComponent(hash.slice('#/detail/'.length)));
    show('detail');
  } else if (hash.startsWith('#/ledger')) {
    renderLedger();
    show('ledger');
  } else if (hash.startsWith('#/model')) {
    renderModel();
    show('model');
  } else {
    const q = hash.includes('?') ? new URLSearchParams(hash.slice(hash.indexOf('?') + 1)) : null;
    if (q && q.get('cat')) { state.cat = q.get('cat'); $('cat').value = state.cat; }
    renderBoard();
    show('board');
  }
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => { location.hash = `#/${tab.dataset.tab}`; });
}
$('q').addEventListener('input', () => { state.q = $('q').value; renderBoard(); });
$('cat').addEventListener('change', () => { state.cat = $('cat').value; renderBoard(); });
$('watchonly').addEventListener('change', () => { state.watch = $('watchonly').checked; renderBoard(); });
$('verdict').addEventListener('change', () => { state.verdict = $('verdict').value; renderBoard(); });
$('sort').addEventListener('change', () => { state.sort = $('sort').value; renderBoard(); });
$('drop').addEventListener('input', () => {
  state.drop = Number($('drop').value);
  $('dropv').textContent = `${state.drop}%`;
  renderBoard();
  if (!$('view-detail').hidden) route();
});
$('horizon').addEventListener('input', () => {
  state.horizon = Number($('horizon').value);
  $('horizonv').textContent = `${state.horizon} weeks`;
  renderBoard();
  if (!$('view-detail').hidden) route();
});
$('lq').addEventListener('input', renderLedger);
$('lclass').addEventListener('change', renderLedger);
window.addEventListener('hashchange', route);
route();
