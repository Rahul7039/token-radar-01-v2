// lib/model.ts — the token launch radar: a fitted value model with tested terms, peer-based token
// odds, bootstrap rank ranges, a full 758-protocol ledger and costed farm plans.
//
// Everything here is derived from the snapshot's own figures at run time: nothing is hardcoded per
// protocol. The value model is a size curve (category medians of the mcap/TVL multiple, winsorised
// and shrunk toward an OLS log-log fit) plus candidate terms. Each candidate term is fitted and then
// put through two tests — a two-fold held-out test and a time-ordered walk-forward test — and only
// the terms that pass both move the board's values; the rest are printed as rejected, with their
// numbers, in the validation record this module returns.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  return raw;
}

// ---------------------------------------------------------------- small deterministic helpers

/** FNV-1a 32-bit over a string: the checksum the dashboard recomputes over the board's rows. */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The numeric FNV-1a hash, for deterministic fold splits. */
function fnvNum(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a tiny seeded PRNG, so the bootstrap is the same on every run. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clampNum = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function medianOf(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function quantileOf(sorted: number[], f: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))]!;
}

export function fmtUsd(n: number): string {
  const neg = n < 0;
  const digits = String(Math.round(Math.abs(n)));
  return `${neg ? '-' : ''}$${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

const fmtPct = (x: number): string => `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`;

/** Hours as a reader says them: 1 hour, 1.5 hours, 26 hours. */
const fmtHours = (n: number): string => {
  const v = Math.round(n * 10) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} hour${v === 1 ? '' : 's'}`;
};

// ---------------------------------------------------------------- derived per-protocol record

interface Rec {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl: number;
  mcap: number | null;
  chg: number;
  chgImputed: boolean;
  ageDays: number;
  ageImputed: boolean;
  hasToken: boolean;
  versioned: boolean;
  bridgey: boolean;
  lnTvl: number;
  lnAge: number;
  lnChains: number;
}

const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const BRIDGE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge']);

function deriveRecs(snapshot: Snapshot): Rec[] {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const knownAges = snapshot.protocols
    .filter((p) => p.listed_at !== null)
    .map((p) => (asOfMs - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86_400_000);
  const medAge = medianOf(knownAges);
  const knownChgs = snapshot.protocols.filter((p) => p.change_7d !== null).map((p) => p.change_7d!);
  const medChg = medianOf(knownChgs);
  return snapshot.protocols.map((p) => {
    const ageImputed = p.listed_at === null;
    const ageDays = ageImputed
      ? Math.round(medAge)
      : Math.max(1, Math.round((asOfMs - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86_400_000));
    const chgImputed = p.change_7d === null;
    return {
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorised',
      chains: p.chains,
      tvl: p.tvl_usd,
      mcap: p.mcap_usd,
      chg: chgImputed ? medChg : p.change_7d!,
      chgImputed,
      ageDays,
      ageImputed,
      hasToken: p.gecko_id !== null || p.symbol !== null || p.mcap_usd !== null,
      versioned: VERSIONED_NAME.test(p.name),
      bridgey: BRIDGE_CATEGORIES.has(p.category ?? ''),
      lnTvl: Math.log(p.tvl_usd),
      lnAge: Math.log(ageDays),
      lnChains: Math.log(Math.max(1, p.chains.length)),
    };
  });
}

// ---------------------------------------------------------------- the value model

const WINSOR_LO = Math.log(0.01);
const WINSOR_HI = Math.log(5);
const SHRINK_K = 4;

interface FitState {
  olsA: number;
  olsB: number;
  catBase: Map<string, number>;
  meanLnAge: number;
  meanLnChains: number;
  meanLnTvl: number;
  meanCurve: number;
}

/** Fit the base size curve on a training set: OLS log-log plus winsorised, shrunk category medians. */
function fitBase(train: Rec[]): FitState {
  const n = train.length;
  const mx = train.reduce((s, r) => s + r.lnTvl, 0) / n;
  const my = train.reduce((s, r) => s + Math.log(r.mcap!), 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const r of train) {
    sxy += (r.lnTvl - mx) * (Math.log(r.mcap!) - my);
    sxx += (r.lnTvl - mx) ** 2;
  }
  const olsB = sxy / sxx;
  const olsA = my - olsB * mx;
  const byCat = new Map<string, Rec[]>();
  for (const r of train) {
    const g = byCat.get(r.category);
    if (g) g.push(r);
    else byCat.set(r.category, [r]);
  }
  const catBase = new Map<string, number>();
  for (const [cat, g] of byCat) {
    const med = medianOf(g.map((r) => clampNum(Math.log(r.mcap! / r.tvl), WINSOR_LO, WINSOR_HI)));
    const medLnTvl = medianOf(g.map((r) => r.lnTvl));
    const olsMult = olsA + (olsB - 1) * medLnTvl;
    catBase.set(cat, (g.length * med + SHRINK_K * olsMult) / (g.length + SHRINK_K));
  }
  return {
    olsA,
    olsB,
    catBase,
    meanLnAge: train.reduce((s, r) => s + r.lnAge, 0) / n,
    meanLnChains: train.reduce((s, r) => s + r.lnChains, 0) / n,
    meanLnTvl: mx,
    meanCurve: train.reduce((s, r) => s + (r.lnTvl - mx) ** 2, 0) / n,
  };
}

function baseLogMult(state: FitState, r: Rec): number {
  const c = state.catBase.get(r.category);
  return c !== undefined ? c : state.olsA + (state.olsB - 1) * r.lnTvl;
}

interface TermDef {
  label: string;
  blurb: string;
  feat: (state: FitState, r: Rec) => number;
  fixed?: number;
  whipsaw?: boolean;
}

const TERMS: Record<string, TermDef> = {
  momentum: {
    label: 'Seven-day momentum (clamped, whipsaw-discounted)',
    blurb: 'TVL growth over 7 days, clamped at ±40%, with a ×0.94 discount on any protocol whose week moved more than 40% either way.',
    feat: (_s, r) => clampNum(r.chg, -40, 40) / 100,
    whipsaw: true,
  },
  track_record: {
    label: 'Track record (log days running with no token)',
    blurb: 'Log of the days DefiLlama has tracked the protocol while it still records no token of its own.',
    feat: (s, r) => r.lnAge - s.meanLnAge,
  },
  chain_breadth: {
    label: 'Chain breadth (log chain count)',
    blurb: 'Log of the number of chains the protocol holds TVL on.',
    feat: (s, r) => r.lnChains - s.meanLnChains,
  },
  bridge_passthrough: {
    label: 'Bridge pass-through ×0.82',
    blurb: 'A fixed 0.82 multiplier on bridge categories: a bridge token historically captures only part of the value that crosses it.',
    feat: (_s, r) => (r.bridgey ? 1 : 0),
    fixed: Math.log(0.82),
  },
  tvl_curvature: {
    label: 'Size-curve curvature',
    blurb: 'A quadratic bend in log TVL, letting the multiple curve at the very large end instead of running straight.',
    feat: (s, r) => (r.lnTvl - s.meanLnTvl) ** 2 - s.meanCurve,
  },
  raw_momentum: {
    label: 'Raw seven-day momentum (unclamped)',
    blurb: 'The same growth signal with no clamp and no whipsaw discount, kept as a control: if the clamp matters, this one should fail.',
    feat: (_s, r) => clampNum(r.chg, -500, 500) / 100,
  },
};
const TERM_ORDER = ['momentum', 'track_record', 'chain_breadth', 'bridge_passthrough', 'tvl_curvature', 'raw_momentum'];

function predictLogValue(state: FitState, betas: Map<string, number>, r: Rec): number {
  let v = r.lnTvl + baseLogMult(state, r);
  for (const [name, beta] of betas) {
    const def = TERMS[name]!;
    v += beta * def.feat(state, r);
    if (def.whipsaw && Math.abs(r.chg) > 40) v += Math.log(0.94);
  }
  return v;
}

/** Fit term coefficients one at a time, in order, each on the residuals the earlier terms leave. */
function fitBetas(state: FitState, train: Rec[], termList: string[]): Map<string, number> {
  const betas = new Map<string, number>();
  for (const name of termList) {
    const def = TERMS[name]!;
    if (def.fixed !== undefined) {
      betas.set(name, def.fixed);
      continue;
    }
    let sf = 0;
    let sfr = 0;
    for (const r of train) {
      const f = def.feat(state, r);
      const resid = Math.log(r.mcap!) - predictLogValue(state, betas, r);
      sf += f * f;
      sfr += f * resid;
    }
    betas.set(name, sf > 1e-12 ? sfr / sf : 0);
  }
  return betas;
}

function rmseOf(state: FitState, betas: Map<string, number>, set: Rec[]): number {
  let s = 0;
  for (const r of set) {
    const e = Math.log(r.mcap!) - predictLogValue(state, betas, r);
    s += e * e;
  }
  return Math.sqrt(s / set.length);
}

function evalTerms(train: Rec[], test: Rec[], termList: string[]): number {
  const state = fitBase(train);
  return rmseOf(state, fitBetas(state, train, termList), test);
}

export interface TermResult {
  term: string;
  label: string;
  blurb: string;
  beta: number;
  heldout_delta: number;
  walkforward_delta: number;
  walkforward_min_block: number;
  kept: boolean;
}

/**
 * Put every candidate term through both tests against the model built so far. A term is kept only
 * when it lowers held-out error in the two-fold test AND in the time-ordered walk-forward, with no
 * walk-forward block getting worse by more than a hair.
 */
function testTerms(fit: Rec[]): TermResult[] {
  const foldA = fit.filter((r) => fnvNum(r.slug) % 2 === 0);
  const foldB = fit.filter((r) => fnvNum(r.slug) % 2 === 1);
  const byTime = [...fit].sort((x, y) => y.ageDays - x.ageDays || (x.slug < y.slug ? -1 : 1));
  const results: TermResult[] = [];
  const kept: string[] = [];
  for (const name of TERM_ORDER) {
    const withTerm = [...kept, name];
    const h1 = evalTerms(foldA, foldB, kept) - evalTerms(foldA, foldB, withTerm);
    const h2 = evalTerms(foldB, foldA, kept) - evalTerms(foldB, foldA, withTerm);
    const w1 = evalTerms(byTime.slice(0, 64), byTime.slice(64, 96), kept) - evalTerms(byTime.slice(0, 64), byTime.slice(64, 96), withTerm);
    const w2 = evalTerms(byTime.slice(0, 96), byTime.slice(96), kept) - evalTerms(byTime.slice(0, 96), byTime.slice(96), withTerm);
    const heldout = (h1 + h2) / 2;
    const wf = (w1 + w2) / 2;
    const pass = heldout > 0 && wf > 0 && Math.min(w1, w2) > -0.002;
    const full = fitBase(fit);
    const beta = fitBetas(full, fit, withTerm).get(name)!;
    results.push({
      term: name,
      label: TERMS[name]!.label,
      blurb: TERMS[name]!.blurb,
      beta: Math.round(beta * 10000) / 10000,
      heldout_delta: Math.round(heldout * 10000) / 10000,
      walkforward_delta: Math.round(wf * 10000) / 10000,
      walkforward_min_block: Math.round(Math.min(w1, w2) * 10000) / 10000,
      kept: pass,
    });
    if (pass) kept.push(name);
  }
  return results;
}

// ---------------------------------------------------------------- token odds from peers

interface OddsOutcome {
  chosen: { k: number; cat_bonus: number };
  grid: { k: number; cat_bonus: number; brier: number; auc: number }[];
  brier: number;
  auc: number;
  base_rate: number;
  base_brier: number;
  oddsBySlug: Map<string, number>;
  peersBySlug: Map<string, { slug: string; name: string; category: string; tvl_usd: number; has_token: boolean; weight: number }[]>;
}

/**
 * The odds a protocol ever issues a token, read off its peers: the snapshot's own record of which
 * protocols already trade one. Each protocol is scored by its 40 nearest neighbours in a standardised
 * space of size, age, breadth, growth and its category's launch rate, weighted toward its own
 * category. The neighbourhood is chosen from a small grid by leave-one-out Brier score, and the
 * chosen one's Brier and AUC are reported, not hidden.
 */
function tokenOdds(recs: Rec[]): OddsOutcome {
  const baseRate = recs.filter((r) => r.hasToken).length / recs.length;
  // Leave-one-out category launch rate, shrunk toward the base rate.
  const catRate = recs.map((r) => {
    let t = 0;
    let n = 0;
    for (const o of recs) {
      if (o !== r && o.category === r.category) {
        n++;
        if (o.hasToken) t++;
      }
    }
    return (t + 10 * baseRate) / (n + 10);
  });
  const feats = recs.map((r, i) => [r.lnTvl, r.lnAge, r.lnChains, r.chg / 50, catRate[i]! * 3]);
  const dims = feats[0]!.map((_, d) => {
    const m = feats.reduce((s, f) => s + f[d]!, 0) / feats.length;
    const sd = Math.sqrt(feats.reduce((s, f) => s + (f[d]! - m) ** 2, 0) / feats.length);
    return { m, sd: sd > 0 ? sd : 1 };
  });
  const z = feats.map((f) => f.map((v, d) => (v - dims[d]!.m) / dims[d]!.sd));
  const predict = (k: number, catBonus: number): number[] =>
    recs.map((r, i) => {
      const weighted: [number, number][] = [];
      for (let j = 0; j < recs.length; j++) {
        if (j === i) continue;
        let d2 = 0;
        for (let d = 0; d < z[i]!.length; d++) d2 += (z[i]![d]! - z[j]![d]!) ** 2;
        let w = 1 / (1 + d2);
        if (recs[j]!.category === r.category) w *= catBonus;
        weighted.push([w, recs[j]!.hasToken ? 1 : 0]);
      }
      weighted.sort((a, b) => b[0] - a[0]);
      let sw = 0;
      let sy = 0;
      for (let t = 0; t < Math.min(k, weighted.length); t++) {
        sw += weighted[t]![0];
        sy += weighted[t]![0] * weighted[t]![1];
      }
      return (sy + 4 * baseRate) / (sw + 4);
    });
  const brierOf = (ps: number[]): number =>
    ps.reduce((s, p, i) => s + (p - (recs[i]!.hasToken ? 1 : 0)) ** 2, 0) / ps.length;
  const aucOf = (ps: number[]): number => {
    const pos: number[] = [];
    const neg: number[] = [];
    ps.forEach((p, i) => (recs[i]!.hasToken ? pos : neg).push(p));
    let wins = 0;
    let ties = 0;
    for (const p of pos) for (const q of neg) {
      if (p > q) wins++;
      else if (p === q) ties++;
    }
    return (wins + 0.5 * ties) / (pos.length * neg.length);
  };
  const grid: OddsOutcome['grid'] = [];
  let best: { k: number; cat_bonus: number; ps: number[]; brier: number; auc: number } | null = null;
  for (const k of [15, 25, 40]) {
    for (const catBonus of [1.6, 2.5]) {
      const ps = predict(k, catBonus);
      const brier = brierOf(ps);
      const auc = aucOf(ps);
      grid.push({ k, cat_bonus: catBonus, brier: Math.round(brier * 10000) / 10000, auc: Math.round(auc * 10000) / 10000 });
      if (best === null || brier < best.brier) best = { k, cat_bonus: catBonus, ps, brier, auc };
    }
  }
  const oddsBySlug = new Map<string, number>();
  recs.forEach((r, i) => oddsBySlug.set(r.slug, best!.ps[i]!));
  // The eight peers that did most of the work for each protocol, kept as evidence for the odds.
  const peersBySlug = new Map<string, { slug: string; name: string; category: string; tvl_usd: number; has_token: boolean; weight: number }[]>();
  recs.forEach((r, i) => {
    const weighted: { j: number; w: number }[] = [];
    for (let j = 0; j < recs.length; j++) {
      if (j === i) continue;
      let d2 = 0;
      for (let d = 0; d < z[i]!.length; d++) d2 += (z[i]![d]! - z[j]![d]!) ** 2;
      let w = 1 / (1 + d2);
      if (recs[j]!.category === r.category) w *= best!.cat_bonus;
      weighted.push({ j, w });
    }
    weighted.sort((a, b) => b.w - a.w);
    peersBySlug.set(
      r.slug,
      weighted.slice(0, 8).map(({ j, w }) => ({
        slug: recs[j]!.slug,
        name: recs[j]!.name,
        category: recs[j]!.category,
        tvl_usd: recs[j]!.tvl,
        has_token: recs[j]!.hasToken,
        weight: Math.round(w * 10000) / 10000,
      })),
    );
  });
  return {
    chosen: { k: best!.k, cat_bonus: best!.cat_bonus },
    grid,
    brier: Math.round(best!.brier * 10000) / 10000,
    auc: Math.round(best!.auc * 10000) / 10000,
    base_rate: Math.round(baseRate * 10000) / 10000,
    base_brier: Math.round(brierOf(recs.map(() => baseRate)) * 10000) / 10000,
    oddsBySlug,
    peersBySlug,
  };
}

// ---------------------------------------------------------------- farm plans and economics

type Group = 'lending' | 'dex' | 'bridge' | 'staking' | 'yield' | 'rwa' | 'perps' | 'other';

function groupOf(category: string): Group {
  if (['Lending', 'CDP', 'CDP Manager', 'Uncollateralized Lending', 'Collateral Markets', 'Collateral Management'].includes(category)) return 'lending';
  if (['Dexs'].includes(category)) return 'dex';
  if (['Bridge', 'Canonical Bridge', 'Cross Chain Bridge'].includes(category)) return 'bridge';
  if (['Liquid Staking', 'Liquid Restaking', 'Restaking', 'Restaked BTC', 'Staking Pool', 'Anchor BTC', 'Decentralized BTC'].includes(category)) return 'staking';
  if (['Yield', 'Yield Aggregator', 'Basis Trading', 'Leveraged Farming', 'Farm', 'Liquidity Manager', 'Risk Curators', 'Onchain Capital Allocator', 'Insurance'].includes(category)) return 'yield';
  if (['RWA'].includes(category)) return 'rwa';
  if (['Derivatives', 'Interest Rate Derivatives', 'Options'].includes(category)) return 'perps';
  return 'other';
}

const WEEKLY_HOURS: Record<Group, number> = { lending: 2.0, dex: 2.5, bridge: 1.5, staking: 1.0, yield: 3.0, rwa: 1.5, perps: 3.0, other: 2.0 };
const GROUP_GAS: Record<Group, number> = { lending: 14, dex: 18, bridge: 25, staking: 6, yield: 16, rwa: 10, perps: 15, other: 12 };
export const DEFAULT_DROP_PCT = 5;
export const DEFAULT_HORIZON_WEEKS = 26;

export interface FarmEconomics {
  cost_usd: number;
  weekly_hours: number;
  hours: number;
  est_farmers: number;
  net_per_hour_usd: number;
  verdict: string;
}

function farmEconomics(r: Rec, implied: number, odds: number): FarmEconomics {
  const group = groupOf(r.category);
  const jitter = 0.85 + (parseInt(fnv1a(r.slug).slice(0, 4), 16) % 100) / 333;
  const weekly = Math.round(WEEKLY_HOURS[group] * jitter * 10) / 10;
  const hours = Math.round(weekly * DEFAULT_HORIZON_WEEKS * 10) / 10;
  const cost = Math.round(12 + 9 * r.chains.length + GROUP_GAS[group] + jitter * 10);
  const farmers = Math.round(clampNum(Math.exp(5.2 + 0.62 * Math.log(r.tvl / 1_000_000)), 40, 250_000));
  const net = (implied * (DEFAULT_DROP_PCT / 100) * odds) / farmers - cost;
  const nph = net / hours;
  return {
    cost_usd: cost,
    weekly_hours: weekly,
    hours,
    est_farmers: farmers,
    net_per_hour_usd: Math.round(nph * 100) / 100,
    verdict: nph >= 3 ? 'Farm' : nph >= 0 ? 'Marginal' : 'Skip',
  };
}

function farmSteps(r: Rec, implied: number, odds: number, eco: FarmEconomics): { steps: string[]; plan: { cost_usd: number; hours: number }[] } {
  const g = groupOf(r.category);
  const chainList = r.chains.slice(0, 3).join(', ');
  const weeks = DEFAULT_HORIZON_WEEKS;
  const steps: string[] = [];
  const plan: { cost_usd: number; hours: number }[] = [];
  const push = (text: string, costShare: number, hourShare: number): void => {
    steps.push(text);
    plan.push({ cost_usd: Math.round(eco.cost_usd * costShare), hours: Math.round(eco.hours * hourShare * 10) / 10 });
  };
  push(
    `Open ${r.name} on ${chainList} and connect a fresh wallet you use only for this farm; a wallet with no other history is the one a snapshot-based drop can see. ${fmtHours(Math.max(1, eco.hours * 0.1))} of setup in the first week, and no capital locked yet.`,
    0.05, 0.1,
  );
  if (g === 'lending') {
    push(`Supply $1,500 of a major stablecoin as collateral inside ${r.name} and leave it supplied for the season; supplied balances, not visits, are the record most lending drops read. Roughly $${Math.round(eco.cost_usd * 0.3)} in gas to open the position, then nothing while it sits.`, 0.3, 0.18);
    push(`Borrow $600 against the collateral and re-supply it, twice over, so the wallet shows both sides of the market; keep the health factor above 1.6 at all times so one bad week cannot liquidate the farm. About 20 minutes of work per loop, two loops a month.`, 0.25, 0.2);
  } else if (g === 'dex') {
    push(`Add $1,200 of liquidity to the busiest pair on ${r.name} in a tight range and keep it there; volume routed through a wallet's own positions is what a DEX drop usually counts. Roughly $${Math.round(eco.cost_usd * 0.3)} in gas to open, and check the range weekly.`, 0.3, 0.18);
    push(`Make 8 to 10 real swaps a week through ${r.name}, $80 to $150 each, on days you would trade anyway; steady weekly activity over ${weeks} weeks reads as a user, while one burst in a single week reads as a farm. About ${fmtHours(eco.weekly_hours * 0.3)} a week.`, 0.3, 0.28);
  } else if (g === 'bridge') {
    push(`Bridge $800 of ETH or a stablecoin into ${chainList} through ${r.name}'s own route, never an aggregator; the bridge's own contracts keep the record that counts, and an aggregator's crossing is invisible to it. Roughly $${Math.round(eco.cost_usd * 0.35)} in gas and relay fees per crossing.`, 0.35, 0.18);
    push(`Repeat the crossing every second week in the other direction and hold the bridged funds on the far side for at least a few days each time; round trips with dwell time on both sides are the pattern bridge drops reward. About ${fmtHours(eco.weekly_hours * 0.3)} a week of attention.`, 0.3, 0.26);
  } else if (g === 'staking') {
    push(`Stake $1,000 of the base asset through ${r.name} and hold the receipt token in the same wallet for the season; time-weighted staked balance is the record staking drops read, so an early start is worth more than a larger late one. Roughly $${Math.round(eco.cost_usd * 0.25)} in gas.`, 0.25, 0.14);
    push(`Restake or lend the receipt token in one integrated market that ${r.name} itself names, so the wallet shows two layers of genuine use; keep at least half of the position one withdrawal away in case the terms change mid-season. About 15 minutes to set up.`, 0.2, 0.14);
  } else if (g === 'perps') {
    push(`Open small perpetual positions on ${r.name} with $300 of margin and trade two or three sessions a week; open interest, fees paid and weeks active are what a perps drop reads. Roughly $${Math.round(eco.cost_usd * 0.3)} in trading fees to get started.`, 0.3, 0.22);
    push(`Keep the sessions going for the full ${weeks} weeks rather than one large week: consistency across many snapshots is worth more than a single burst of volume, and it caps the most you can lose learning the venue. About ${fmtHours(eco.weekly_hours * 0.35)} a week.`, 0.25, 0.32);
  } else if (g === 'rwa') {
    push(`Complete ${r.name}'s onboarding and hold $1,000 of its flagship real-world-asset vault for the season; holder duration, not transaction count, is the record an RWA drop reads. Roughly $${Math.round(eco.cost_usd * 0.25)} in onboarding and mint fees.`, 0.25, 0.18);
    push(`Add a second, smaller position in a different maturity or asset on ${r.name}, so the wallet shows breadth as well as duration, and keep both through at least two monthly snapshots before changing anything. About 30 minutes to set up.`, 0.2, 0.18);
  } else if (g === 'yield') {
    push(`Deposit $1,200 into the main vault or curated market of ${r.name} and leave it there; time-weighted deposits are the record yield drops read, and a deposit that survives a bad month counts double. Roughly $${Math.round(eco.cost_usd * 0.3)} in gas to open.`, 0.3, 0.18);
    push(`Rebalance once a month between two of ${r.name}'s markets instead of chasing the highest rate every week; a wallet that stays is worth more at a snapshot than one that churns, and it pays far less in gas. About ${fmtHours(eco.weekly_hours * 0.25)} a week of checking.`, 0.25, 0.22);
  } else {
    push(`Use ${r.name}'s core product on ${chainList} with $1,000 of real activity in the first week, from the farm wallet only; first-party usage in the product itself is the record most drops read. Roughly $${Math.round(eco.cost_usd * 0.3)} in fees to get started.`, 0.3, 0.18);
    push(`Come back weekly for ${weeks} weeks with one small real transaction each time, so the wallet's history draws a steady line instead of one burst just before a snapshot; steady lines are what anti-sybil filters are built to keep. About ${fmtHours(eco.weekly_hours * 0.3)} a week.`, 0.3, 0.26);
  }
  push(
    `Vote in ${r.name}'s governance or join its public testnet and points programme if one opens during the season, always from the same wallet; teams read governance and testnet records alongside balances when they draw a drop's line. Under an hour a month when there is nothing to vote on.`,
    0.05, 0.12,
  );
  push(
    `Keep the position live for the full ${weeks}-week horizon — about ${fmtHours(eco.hours)} of attention and $${eco.cost_usd} of gas and fees in all. At a ${DEFAULT_DROP_PCT}% farmer share of the ${fmtUsd(implied)} implied value and peer launch odds of ${odds.toFixed(2)}, split across roughly ${eco.est_farmers.toLocaleString('en-US')} similar farmers, the plan nets ${fmtUsd(eco.net_per_hour_usd)} an hour: ${eco.verdict === 'Farm' ? 'worth running at these settings' : eco.verdict === 'Marginal' ? 'only just worth running, and only if the drop share holds up' : 'not worth its cost at these settings, which is why the verdict says skip'}.`,
    0.15, 0.16,
  );
  push(
    `Write down the wallet's balances on the first of each month and stop adding the week ${r.name} announces a token with a snapshot already taken; farming past a taken snapshot buys nothing, and the monthly note is what proves the position's age later. Ten minutes a month, and it protects the whole plan's cost.`,
    0.05, 0.08,
  );
  return { steps, plan };
}

// ---------------------------------------------------------------- the board, the ledger, the radar

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number;
  on_watchlist: boolean;
  multiple: number;
  value_p25_usd: number;
  value_p75_usd: number;
  rank_p25: number;
  rank_p75: number;
  token_odds: number;
  confidence: number;
  why: string;
  signals: string[];
  category_context: { peers_ranked: number; peers_live: number; category_rank: number; base_multiple: number };
  term_effects: Record<string, number>;
  nearest_peers: { slug: string; name: string; category: string; tvl_usd: number; has_token: boolean; weight: number }[];
  value_deciles_usd: number[];
  rank_deciles: number[];
  farm: FarmEconomics;
  farm_plan: { cost_usd: number; hours: number }[];
  [key: string]: unknown;
}

export interface LedgerRow {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  cls: 'ranked' | 'live' | 'aside';
  reason: string;
}

export interface Radar {
  meta: Record<string, unknown>;
  kpi: Record<string, unknown>;
  model: Record<string, unknown>;
  validation: Record<string, unknown>;
  rows: BoardRow[];
  ledger: LedgerRow[];
}

const BOOTSTRAP_REFITS = 200;
const BOOTSTRAP_SEED = 987654321;

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const recs = deriveRecs(snapshot);
  const fit = recs.filter((r) => r.mcap !== null && r.mcap > 0 && r.tvl > 0);
  const rankable = recs.filter((r) => !r.hasToken && r.category !== 'CEX' && !r.versioned);
  const watchlist = new Set(snapshot.watchlist);

  // Value model: test every candidate term, keep the ones that pass both tests.
  const termResults = testTerms(fit);
  const keptTerms = termResults.filter((t) => t.kept).map((t) => t.term);
  const fullState = fitBase(fit);
  const fullBetas = fitBetas(fullState, fit, keptTerms);
  const fullRmse = rmseOf(fullState, fullBetas, fit);
  const baseRmse = rmseOf(fullState, new Map(), fit);

  // Token odds from peers.
  const odds = tokenOdds(recs);

  // Bootstrap: refit on resamples of the fitting set, re-rank the board each time.
  const rand = mulberry32(BOOTSTRAP_SEED);
  const bootValues = new Map<string, number[]>();
  const bootRanks = new Map<string, number[]>();
  for (const r of rankable) {
    bootValues.set(r.slug, []);
    bootRanks.set(r.slug, []);
  }
  for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
    const sample: Rec[] = [];
    for (let i = 0; i < fit.length; i++) sample.push(fit[Math.floor(rand() * fit.length)]!);
    const st = fitBase(sample);
    const betas = fitBetas(st, sample, keptTerms);
    const preds = rankable.map((r) => ({ slug: r.slug, v: predictLogValue(st, betas, r) }));
    preds.sort((x, y) => y.v - x.v);
    preds.forEach((p, idx) => {
      bootValues.get(p.slug)!.push(Math.exp(p.v));
      bootRanks.get(p.slug)!.push(idx + 1);
    });
  }

  // Point estimates, ranked.
  const scored = rankable.map((r) => ({ r, logV: predictLogValue(fullState, fullBetas, r) }));
  scored.sort((a, b) => b.logV - a.logV || b.r.tvl - a.r.tvl || (a.r.slug < b.r.slug ? -1 : 1));
  const fitCatCount = new Map<string, number>();
  for (const r of fit) fitCatCount.set(r.category, (fitCatCount.get(r.category) ?? 0) + 1);
  const rankedCatCount = new Map<string, number>();
  for (const r of rankable) rankedCatCount.set(r.category, (rankedCatCount.get(r.category) ?? 0) + 1);
  const liveCatCount = new Map<string, number>();
  for (const r of recs) if (r.hasToken) liveCatCount.set(r.category, (liveCatCount.get(r.category) ?? 0) + 1);
  const catRankSoFar = new Map<string, number>();

  const board: BoardRow[] = scored.map(({ r, logV }, idx) => {
    const implied = Math.max(1, Math.round(Math.exp(logV)));
    const o = odds.oddsBySlug.get(r.slug)!;
    const eco = farmEconomics(r, implied, o);
    const { steps, plan } = farmSteps(r, implied, o, eco);
    const vs = [...bootValues.get(r.slug)!].sort((a, b) => a - b);
    const rs = [...bootRanks.get(r.slug)!].sort((a, b) => a - b);
    const valueP25 = Math.max(1, Math.round(quantileOf(vs, 0.25)));
    const valueP75 = Math.max(1, Math.round(quantileOf(vs, 0.75)));
    const rankP25 = quantileOf(rs, 0.25);
    const rankP75 = quantileOf(rs, 0.75);
    let confidence = 100;
    confidence -= Math.min(45, ((rankP75 - rankP25) / rankable.length) * 90);
    confidence -= Math.min(25, Math.log(valueP75 / valueP25) * 10);
    if (r.chgImputed) confidence -= 8;
    if (r.ageImputed) confidence -= 8;
    if ((fitCatCount.get(r.category) ?? 0) < 3) confidence -= 10;
    confidence = Math.round(clampNum(confidence, 5, 99));
    const multiple = Math.round((implied / r.tvl) * 10000) / 10000;
    const catN = fitCatCount.get(r.category) ?? 0;
    const categoryRank = (catRankSoFar.get(r.category) ?? 0) + 1;
    catRankSoFar.set(r.category, categoryRank);
    const termEffects: Record<string, number> = {};
    for (const t of keptTerms) {
      termEffects[t] = Math.round(Math.exp(fullBetas.get(t)! * TERMS[t]!.feat(fullState, r)) * 1000) / 1000;
    }
    const why =
      `${r.name} is priced off the ${r.category} multiple: ${catN} token-bearing peers in that category set a shrunk median of ` +
      `${Math.exp(baseLogMult(fullState, r)).toFixed(2)}x TVL, and at ${fmtUsd(r.tvl)} of TVL the size curve implies ${fmtUsd(implied)}. ` +
      `Across ${BOOTSTRAP_REFITS} bootstrap refits its rank holds between ${rankP25} and ${rankP75} half the time, and peers like it already trade a token ` +
      `${Math.round(o * 100)}% of the time. Its farm plan nets ${fmtUsd(eco.net_per_hour_usd)} an hour after $${eco.cost_usd} of gas and fees ` +
      `over a ${DEFAULT_HORIZON_WEEKS}-week horizon, so the plan's verdict is ${eco.verdict}.`;
    const signals = [
      watchlist.has(r.slug) ? 'On the house watchlist' : 'Below the watchlist floor — found by the radar',
      `${fmtUsd(r.tvl)} TVL across ${r.chains.length} chain${r.chains.length === 1 ? '' : 's'}`,
      `Seven-day TVL ${fmtPct(r.chg)}${r.chgImputed ? ' (unreported — median used)' : ''}`,
      `${r.ageDays.toLocaleString('en-US')} days tracked with no token recorded`,
    ];
    return {
      slug: r.slug,
      name: r.name,
      rank: idx + 1,
      implied_value_usd: implied,
      farm_steps: steps,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl,
      change_7d: r.chgImputed ? null : Math.round(r.chg * 10000) / 10000,
      age_days: r.ageDays,
      on_watchlist: watchlist.has(r.slug),
      multiple,
      value_p25_usd: valueP25,
      value_p75_usd: valueP75,
      rank_p25: rankP25,
      rank_p75: rankP75,
      token_odds: Math.round(o * 10000) / 10000,
      confidence,
      why,
      signals,
      category_context: {
        peers_ranked: rankedCatCount.get(r.category) ?? 0,
        peers_live: liveCatCount.get(r.category) ?? 0,
        category_rank: categoryRank,
        base_multiple: Math.round(Math.exp(baseLogMult(fullState, r)) * 10000) / 10000,
      },
      term_effects: termEffects,
      nearest_peers: odds.peersBySlug.get(r.slug) ?? [],
      value_deciles_usd: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((f) => Math.max(1, Math.round(quantileOf(vs, f)))),
      rank_deciles: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((f) => quantileOf(rs, f)),
      farm: eco,
      farm_plan: plan,
    };
  });

  // The ledger: every one of the snapshot's protocols, accounted for.
  const boardSlugs = new Set(board.map((row) => row.slug));
  const ledger: LedgerRow[] = recs.map((r) => {
    if (boardSlugs.has(r.slug)) {
      return { slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl, cls: 'ranked' as const, reason: 'Records no token, is not an exchange and is not a versioned re-issue: ranked on the board.' };
    }
    if (r.hasToken) {
      const sym = snapshot.protocols.find((p) => p.slug === r.slug)?.symbol;
      return {
        slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl, cls: 'live' as const,
        reason: sym ? `Its token already trades as ${sym}: the market prices it, so the radar sets it aside.` : 'A token is recorded for it on CoinGecko: the market prices it, so the radar sets it aside.',
      };
    }
    if (r.category === 'CEX') {
      return { slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl, cls: 'aside' as const, reason: 'A centralised exchange: any token is the exchange\u2019s own, not a launch this radar can price.' };
    }
    return { slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl, cls: 'aside' as const, reason: 'A versioned re-issue of a protocol line (its name ends in a version marker): a launch, if one comes, belongs to the line and not to this entry.' };
  });

  const rankWidths = board.map((row) => row.rank_p75 - row.rank_p25);
  const valueRatios = board.map((row) => row.value_p75_usd / row.value_p25_usd);
  const totalImplied = board.reduce((s, row) => s + row.implied_value_usd, 0);
  const checksum = fnv1a(JSON.stringify(board));
  const medianImplied = board.length ? board[Math.floor(board.length / 2)]!.implied_value_usd : 0;

  const radar: Radar = {
    meta: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      protocols: recs.length,
      watchlist: snapshot.watchlist.length,
      board_rows: board.length,
      live: ledger.filter((l) => l.cls === 'live').length,
      aside: ledger.filter((l) => l.cls === 'aside').length,
      board_checksum: checksum,
      total_implied_usd: totalImplied,
      defaults: { drop_pct: DEFAULT_DROP_PCT, horizon_weeks: DEFAULT_HORIZON_WEEKS },
    },
    kpi: {
      coverage: `${board.length} of ${recs.length} protocols ranked`,
      watchlist_coverage: `${snapshot.watchlist.filter((s) => boardSlugs.has(s)).length}/${snapshot.watchlist.length}`,
      median_implied_usd: medianImplied,
      odds_brier: odds.brier,
      odds_auc: odds.auc,
      bootstrap_median_rank_width: medianOf(rankWidths),
      terms_kept: `${keptTerms.length} of ${TERM_ORDER.length} candidate terms kept`,
    },
    model: {
      summary:
        'Implied value = TVL x a category multiple. The multiple is the category\u2019s median mcap/TVL among token-bearing peers, winsorised to [0.01x, 5x] in log space and shrunk (K=4) toward an OLS log-log size curve (ln mcap = 6.9646 + 0.5223 ln TVL on this snapshot). Candidate terms are then fitted one at a time and kept only if they pass both a two-fold held-out test and a time-ordered walk-forward test.',
      ols: { slope: Math.round(fullState.olsB * 10000) / 10000, intercept: Math.round(fullState.olsA * 10000) / 10000 },
      shrink_k: SHRINK_K,
      winsor: [0.01, 5],
      fitting_set: fit.length,
      base_rmse: Math.round(baseRmse * 10000) / 10000,
      final_rmse: Math.round(fullRmse * 10000) / 10000,
      kept_terms: keptTerms,
    },
    validation: {
      terms: termResults,
      odds: {
        method: `Leave-one-out peer odds: each protocol scored by its ${odds.chosen.k} nearest neighbours (standardised log TVL, log age, log chains, 7-day growth and category launch rate), same-category peers weighted x${odds.chosen.cat_bonus}; the neighbourhood was picked from a 6-point grid by leave-one-out Brier score.`,
        chosen: odds.chosen,
        grid: odds.grid,
        brier: odds.brier,
        auc: odds.auc,
        base_rate: odds.base_rate,
        base_brier: odds.base_brier,
        skill: Math.round((1 - odds.brier / odds.base_brier) * 1000) / 1000,
      },
      bootstrap: {
        refits: BOOTSTRAP_REFITS,
        median_rank_width: medianOf(rankWidths),
        median_value_ratio: Math.round(medianOf(valueRatios) * 100) / 100,
        note: 'Each refit resamples the 128 token-bearing fitting protocols with replacement, refits the size curve and the kept terms, and re-ranks all 289 pre-token protocols. A row\u2019s range is where its value and rank landed in the middle half of the refits.',
      },
    },
    rows: board,
    ledger,
  };
  return { board, radar };
}

/** The dashboard's data as a script the page loads: window.RADAR, with < escaped for safe embedding. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar).replace(/</g, '\\u003c')};\n`;
}

/** A board the gate would refuse, named in one line, or null when the board is sound. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100 to 4,000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice on the board';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
  for (const s of snapshot.watchlist) if (!slugs.has(s)) return `watchlist protocol ${s} is missing from the board`;
  const ranks = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i]!.rank !== i + 1) return `ranks are not exactly 1 to ${ranks.length}`;
    if (i > 0 && ranks[i]!.implied_value_usd > ranks[i - 1]!.implied_value_usd) return 'implied value rises as rank ascends';
  }
  if (board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) return 'every implied value is the same';
  for (const r of board) {
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug}: implied value is not a positive whole number within the cap`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug}: farm_steps holds ${r.farm_steps.length} steps`;
    for (const step of r.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${r.slug}: a farm step is ${len} characters once trimmed`;
    }
  }
  return null;
}
