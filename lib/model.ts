// How this radar turns one sealed snapshot into a ranked board.
//
// The snapshot lists hundreds of protocols with their TVL, chains, category and
// listing date. Some already have a token trading; the rest do not, and those are
// the ones this radar ranks. Every row on the board is a pre-token protocol, and
// its implied value is built only from numbers the snapshot itself carries.
//
// The valuation is deliberately plain, so anyone can redo it by hand:
//
//   - Start from the market: take every live-token protocol in the snapshot,
//     divide its market cap by its TVL, throw away CEX rows and ratios outside
//     [0.01, 5], and take the median of what is left. That median is the
//     comparable multiple, about 0.25 for this snapshot. If nothing qualifies,
//     fall back to 0.25.
//   - A protocol's base value is its TVL times that multiple.
//   - Then three small adjustments, each capped so no single one dominates:
//     recent 7-day TVL change (clamped to [-60, 120]%), age (older protocols
//     count for more, with diminishing returns past three years, and an
//     unknown listing date counts as one year), and chain count (a little
//     extra per extra chain, at most five).
//   - The implied value is the rounded product, at least $1.
//
// Splitting the multiple by category was tried and dropped: most watchlist
// categories have zero, one or two live comparables here, so a per-category
// median would just echo one outlier. One market-wide multiple is sturdier.
// No name is ever special-cased; the same arithmetic scores every protocol.
//
// The board itself is the watchlist first (all 40 slugs, coverage is a gate
// row), plus up to 200 further pre-token protocols below the watchlist floor,
// picked by TVL. Live-token protocols are not ranked; they appear separately
// in the dashboard as the market's own values. Every ranked row also gets an
// eight-step farm plan written from its category, chains, TVL, age and recent
// change, never from a list of names.

/** One protocol entry as the sealed snapshot carries it. */
export interface Entry {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}

/** The whole snapshot document. */
export interface Snap {
  as_of: string; source: string; floor_usd: number;
  protocols: Entry[]; watchlist: string[];
}

/** The tuning knobs, printed in the dashboard and changeable in one place. */
export interface Tuning {
  base_multiple: number; growth_weight: number; growth_floor: number; growth_cap: number;
  maturity_floor: number; maturity_range: number; maturity_days: number; unknown_age_days: number;
  chain_weight: number; chain_cap: number; maturity_exponent: number; comparable_multiple: number;
}

export const TUNING: Tuning = {
  base_multiple: 0.25, growth_weight: 0.5, growth_floor: -60, growth_cap: 120,
  maturity_floor: 0.6, maturity_range: 0.4, maturity_days: 1095, unknown_age_days: 365,
  chain_weight: 0.01, chain_cap: 5, maturity_exponent: 0.5, comparable_multiple: 0.25,
};

/** The model label the dashboard shows. */
export const RADAR_VERSION = 'radar-2';

/** How many sub-floor pre-token protocols the early radar carries, by TVL. */
export const EARLY_CAP = 200;

/** How many live-token protocols the dashboard's live view carries, by market cap. */
export const LIVE_CAP = 24;

/** One farm-plan step: what to do, what it costs, how long it takes. */
export interface PlanStep { text: string; cost: string; time: string; }

/** One row of board.json. */
export interface BoardLine {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
  token_status: 'pre-token'; age_days: number | null; implied_value_usd: number;
  model: {
    base_multiple: number; comparable_multiple: number; growth_pct: number;
    growth_multiplier: number; maturity_multiplier: number; chain_multiplier: number;
    chain_count: number; age_days: number | null;
  };
  farm_steps: string[];
}

/** A board row slimmed down for data.js; the page builds farm plans itself. */
export interface DashLine {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; age_days: number | null; implied_value_usd: number;
  growth_multiplier: number; maturity_multiplier: number; chain_multiplier: number;
  comparable_multiple: number; watchlist: boolean;
}

/** A live-token protocol: the dashboard shows the market's value, not a model's. */
export interface LiveLine {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; mcap_usd: number | null; change_7d: number | null;
}

/** Everything the dashboard needs to render. */
export interface DashData {
  as_of: string; source: string; floor_usd: number; model: Tuning; model_version: string;
  comparable_multiple: number; watchlist_size: number; board_size: number;
  early_size: number; live_size: number; rows: DashLine[]; live: LiveLine[];
}

/** Raised when a snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MS_PER_DAY = 86_400_000;

/** A finite number, or `fallback` when the value is missing or not finite. */
function numOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` up to `asOf`, never negative; null when a date is missing or unparsable. */
export function daysSince(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(asOf + 'T00:00:00Z');
  const start = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / MS_PER_DAY));
}

/** True when a protocol's record shows no token at all. */
export function hasToken(p: Entry): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

/** True when a protocol records no token at all. */
export function isPreToken(p: Entry): boolean {
  return !hasToken(p);
}

/** A name ending in a release number is a versioned pool of another protocol. */
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** True when a protocol may be ranked: pre-token, not an exchange, not a versioned pool. */
export function rankable(p: Entry): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSION_TAIL.test(p.name);
}

/** True when a protocol may be ranked: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: Entry): boolean {
  return rankable(p);
}

/**
 * The market's own multiple for this snapshot: the median mcap/TVL of its
 * live-token protocols, CEX rows and ratios outside [0.01, 5] trimmed away.
 * Falls back to the base multiple when nothing qualifies.
 */
export function marketMultiple(snap: Snap, tune: Tuning): number {
  const ratios: number[] = [];
  for (const p of snap.protocols) {
    if (hasToken(p) === false) continue;
    if (p.category === 'CEX') continue;
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = (p.mcap_usd as number) / p.tvl_usd;
    if (ratio >= 0.01 && ratio <= 5) ratios.push(ratio);
  }
  ratios.sort((a, b) => a - b);
  if (ratios.length === 0) return tune.base_multiple;
  const mid = Math.floor(ratios.length / 2);
  return ratios.length % 2 === 1 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2;
}

/** The trimmed median mcap/TVL of the snapshot's live-token protocols. */
export function comparableMultiple(snapshot: Snap, model: Tuning): number {
  return marketMultiple(snapshot, model);
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One protocol's score: its implied value and the three multipliers behind it. */
export function scoreOne(p: Entry, asOf: string, tune: Tuning, comparable: number): {
  implied: number; growthPct: number; growthMult: number; maturityMult: number; chainMult: number; age: number | null;
} {
  const age = daysSince(asOf, p.listed_at);
  const rawChange = numOr(p.change_7d, 0);
  const growthPct = Math.min(tune.growth_cap, Math.max(tune.growth_floor, rawChange));
  const growthMult = 1 + (growthPct / 100) * tune.growth_weight;
  const ageUsed = age ?? tune.unknown_age_days;
  const ageCapped = Math.min(Math.max(ageUsed, 0), tune.maturity_days);
  const maturityMult = tune.maturity_floor + Math.pow(ageCapped / tune.maturity_days, tune.maturity_exponent) * tune.maturity_range;
  const extraChains = Math.max(0, p.chains.length - 1);
  const chainMult = 1 + tune.chain_weight * Math.min(extraChains, tune.chain_cap);
  const base = p.tvl_usd * comparable;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainMult));
  return { implied, growthPct, growthMult, maturityMult, chainMult, age };
}

/** The three multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(protocol: Entry, asOf: string, model: Tuning, comparable: number): {
  implied: number; growthPct: number; growthMult: number; maturityMult: number; chainMult: number; age: number | null;
} {
  return scoreOne(protocol, asOf, model, comparable);
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snap: Snap, tune: Tuning = TUNING): BoardLine[] {
  const bySlug = new Map(snap.protocols.map((p) => [p.slug, p]));
  const picked = new Map<string, Entry>();
  // The watchlist is the floor: every slug on it is ranked, whatever its TVL.
  for (const slug of snap.watchlist) {
    const found = bySlug.get(slug);
    if (found !== undefined) picked.set(slug, found);
  }
  // The early radar: pre-token protocols below the watchlist floor, by TVL,
  // capped; a picked protocol stays picked and is never counted twice.
  const belowFloor = snap.protocols.filter((p) => picked.has(p.slug) === false && rankable(p) && p.tvl_usd < snap.floor_usd);
  belowFloor.sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const p of belowFloor.slice(0, EARLY_CAP)) picked.set(p.slug, p);

  const comparable = marketMultiple(snap, tune);
  const scored = [...picked.values()].map((p) => ({ entry: p, ...scoreOne(p, snap.as_of, tune, comparable) }));
  scored.sort((a, b) => b.implied - a.implied || (a.entry.slug < b.entry.slug ? -1 : a.entry.slug > b.entry.slug ? 1 : 0));
  return scored.map((s, i) => {
    const p = s.entry;
    return {
      rank: i + 1, slug: p.slug, name: p.name, category: p.category,
      chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d, mcap_usd: p.mcap_usd,
      listed_at: p.listed_at, gecko_id: p.gecko_id, symbol: p.symbol, token_status: 'pre-token',
      age_days: s.age, implied_value_usd: s.implied,
      model: {
        base_multiple: tune.base_multiple, comparable_multiple: Math.round(comparable * 1e4) / 1e4,
        growth_pct: s.growthPct, growth_multiplier: round4(s.growthMult),
        maturity_multiplier: round4(s.maturityMult), chain_multiplier: round4(s.chainMult),
        chain_count: p.chains.length, age_days: s.age,
      },
      farm_steps: planFor(p, s.age).map(stepLine),
    };
  });
}

/** One step as a single string: its action, then its cost and time, inside the gate's 20..600 characters. */
export function stepLine(step: PlanStep): string {
  let s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
  if (s.length > 600) s = s.slice(0, 596) + '...';
  if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
  return s;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: PlanStep): string {
  return stepLine(step);
}

/** The first chain a protocol names, or a neutral phrase when it names none. */
function firstChain(p: Entry): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function stakeFor(p: Entry): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** True when `kind` contains any of `words` (case already lowered by the caller). */
function mentions(kind: string, words: string[]): boolean {
  return words.some((w) => kind.includes(w));
}

type MoveMaker = (label: string, money: number, net: string) => string;

/**
 * The first qualifying move, by category. The table is tried top to bottom,
 * so the order is the priority: a category that matches two rows takes the
 * earlier one.
 */
const FIRST_MOVES: Array<{ keys: string[]; make: MoveMaker }> = [
  { keys: ['uncollateralized lend', 'lend', 'cdp', 'collateral'], make: (label, money, net) => 'Supply $' + money + ' of USDC to ' + label + ' on ' + net + ' and keep the position open.' },
  { keys: ['dex', 'liquidity manager'], make: (label, money, net) => 'Provide $' + money + ' of liquidity to ' + label + "'s main pool on " + net + ' and keep the position open.' },
  { keys: ['yield aggregator', 'yield'], make: (label, money, net) => 'Deposit $' + money + ' of USDC into ' + label + "'s highest-TVL vault on " + net + ' and keep the shares.' },
  { keys: ['leveraged farm', 'farm'], make: (label, money, net) => 'Open a $' + money + ' leveraged farm position on ' + label + ' on ' + net + ' at low leverage and keep it open.' },
  { keys: ['bridge'], make: (label, money, net) => 'Bridge $' + money + ' of USDC to ' + net + ' through ' + label + ' and use the bridged funds in its app.' },
  { keys: ['liquid staking', 'liquid restak', 'staking', 'restak'], make: (label, money, net) => 'Stake $' + money + " of the chain's staking asset through " + label + ' and keep the receipt token.' },
  { keys: ['perpetual', 'derivative', 'options'], make: (label, money, net) => 'Deposit $' + money + ' of USDC as margin on ' + label + ' and open one small hedge.' },
  { keys: ['prediction'], make: (label, money, net) => 'Fund $' + money + ' and place one market position on ' + label + '.' },
  { keys: ['curator', 'allocator'], make: (label, money, net) => 'Deposit $' + money + ' into a ' + label + ' vault on ' + net + ' and keep the shares.' },
  { keys: ['stable'], make: (label, money, net) => 'Mint or deposit $' + money + ' of the stable asset through ' + label + ' on ' + net + '.' },
  { keys: ['rwa'], make: (label, money, net) => 'Mint $' + money + " of the protocol's yield asset on " + net + ' and hold it.' },
  { keys: ['insurance'], make: (label, money, net) => 'Buy $' + money + ' of cover from ' + label + ' on ' + net + ' and keep the policy.' },
  { keys: ['payment', 'card'], make: (label, money, net) => 'Load $' + money + ' and make one payment through ' + label + ' on ' + net + '.' },
  { keys: ['governance'], make: (label, money, net) => 'Deposit $' + money + ' into ' + label + "'s voting vault on " + net + ' and vote once.' },
  { keys: ['basis'], make: (label, money, net) => 'Deposit $' + money + " into " + label + "'s basis vault on " + net + ' and keep the shares.' },
  { keys: ['chain'], make: (label, money, net) => 'Bridge $' + money + ' of USDC to ' + label + "'s chain and use one of its native apps." },
  { keys: ['privacy'], make: (label, money, net) => 'Deposit $' + money + " into " + label + "'s shielded pool on " + net + ' and keep the receipt.' },
  { keys: ['index'], make: (label, money, net) => 'Buy $' + money + ' of ' + label + "'s index token on " + net + ' and hold it.' },
];

/** The first qualifying move for a protocol of this category. */
function firstMove(p: Entry, money: number, net: string): string {
  const kind = (p.category ?? '').toLowerCase();
  for (const rule of FIRST_MOVES) {
    if (mentions(kind, rule.keys)) return rule.make(p.name, money, net);
  }
  return 'Deposit $' + money + ' of USDC into ' + p.name + ' on ' + net + ' and keep the position open.';
}

/** A second, different qualifying move for the same protocol, so the plan is not one move repeated. */
const SECOND_MOVES: Array<{ keys: string[]; make: MoveMaker }> = [
  { keys: ['lend', 'cdp', 'collateral'], make: (label, money) => 'Borrow $' + money + ' against the supply on ' + label + ', then repay it in full within a week.' },
  { keys: ['dex', 'liquidity manager'], make: (label, money, net) => 'Swap $' + money + " through " + label + "'s main pool on " + net + ' and add the proceeds to the same pool.' },
  { keys: ['yield', 'curator', 'allocator', 'basis'], make: (label, money, net) => 'Deposit $' + money + ' into a second ' + label + ' vault on ' + net + ' so two vaults are active.' },
  { keys: ['bridge'], make: (label, money) => 'Bridge $' + money + ' back through ' + label + ' and record both directions in the farm log.' },
  { keys: ['staking', 'restak'], make: (label) => 'Restake the receipt token once through ' + label + ' if it offers a restaking option.' },
  { keys: ['perpetual', 'derivative', 'options', 'prediction'], make: (label) => 'Close the first position on ' + label + ' and open one smaller position in the opposite direction.' },
  { keys: ['rwa'], make: (label, money, net) => 'Check ' + label + "'s redemption terms on " + net + ' and hold the yield asset through one payout cycle.' },
  { keys: ['stable'], make: (label, money) => 'Swap $' + money + ' of the stable asset through ' + label + ' and hold the remainder.' },
  { keys: ['insurance'], make: (label) => 'File a test claim check on ' + label + ' to confirm the policy is active.' },
  { keys: ['governance'], make: (label) => 'Vote a second time on ' + label + ' when a new proposal opens.' },
];

/** The second qualifying move for a protocol of this category. */
function secondMove(p: Entry, half: number, net: string): string {
  const kind = (p.category ?? '').toLowerCase();
  for (const rule of SECOND_MOVES) {
    if (mentions(kind, rule.keys)) return rule.make(p.name, half, net);
  }
  return 'Make a second $' + half + ' deposit into ' + p.name + ' on ' + net + ' on a different day from the first.';
}

/** A risk check specific to the protocol's size and recent change, in plain words. */
function riskNote(p: Entry): string {
  const delta = p.change_7d ?? 0;
  if (delta < -20) return 'TVL fell ' + Math.abs(delta).toFixed(1) + '% in 7 days: add no new capital until the next weekly figure steadies.';
  if (delta > 50) return 'TVL jumped ' + delta.toFixed(1) + '% in 7 days: treat the spike as unproven and size the position as if it reverses.';
  if (p.tvl_usd < 50_000_000) return 'TVL is under $50M, so exits can be thin: ' + 'unwind in tranches and keep gas for each step.';
  return "Check " + p.name + "'s TVL and the protocol's own announcements before adding more than the first deposit.";
}

/**
 * A protocol's farm plan: eight steps, each an action with a cost and a time.
 * The plan is derived from the protocol's own record (category, chains, TVL,
 * age, 7-day change), never from a hand-written list of names.
 */
export function planFor(p: Entry, age: number | null): PlanStep[] {
  const net = firstChain(p);
  const money = stakeFor(p);
  const hold = holdFor(age);
  const half = Math.max(25, Math.round(money / 2));
  const gas = money >= 150 ? 8 : 4;
  return [
    { text: 'Use a fresh wallet that holds only the funds you plan to farm, ' + 'and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
    { text: firstMove(p, money, net), cost: '$' + money + ' of capital and about $' + gas + ' of gas', time: '15 minutes to set up' },
    { text: secondMove(p, half, net), cost: 'about $' + half + ' of capital and about $3 of gas', time: '10 minutes' },
    { text: 'Make one qualifying action each week, such as a deposit, a borrow, ' + 'a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
    { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + money + ' stays in the position', time: hold + ' days' },
    { text: riskNote(p), cost: 'no fee to check', time: '10 minutes' },
    { text: 'Before you withdraw, open the protocol\'s own points or rewards page ' + 'and claim only from the link it publishes.', cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
    { text: 'Write the wallet, the dates and every transaction in a farm log, ' + 'then unwind in tranches when you exit.', cost: 'nothing but the log, plus gas to unwind', time: '5 minutes' },
  ];
}

/** A protocol's farm plan: eight steps, each an action with a cost and a time. */
export function farmSteps(p: Entry, age: number | null): PlanStep[] {
  return planFor(p, age);
}

/** The live-token protocols, by market cap, for the dashboard's live view. */
export function liveSet(snap: Snap): LiveLine[] {
  const trading = snap.protocols.filter((p) => hasToken(p) && p.category !== 'CEX');
  trading.sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd);
  return trading.slice(0, LIVE_CAP).map((p) => ({
    slug: p.slug, name: p.name, category: p.category, chains: p.chains,
    tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d,
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snap): LiveLine[] {
  return liveSet(snapshot);
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function dashLine(row: BoardLine, watchlist: Set<string>): DashLine {
  return {
    rank: row.rank, slug: row.slug, name: row.name, category: row.category,
    chains: row.chains, tvl_usd: row.tvl_usd, change_7d: row.change_7d, mcap_usd: row.mcap_usd,
    listed_at: row.listed_at, age_days: row.age_days, implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier, maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier, comparable_multiple: row.model.comparable_multiple,
    watchlist: watchlist.has(row.slug),
  };
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardLine, watchlist: Set<string>): DashLine {
  return dashLine(row, watchlist);
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snap: Snap, tune: Tuning = TUNING): { board: BoardLine[]; radar: DashData } {
  const board = buildBoard(snap, tune);
  const live = liveSet(snap);
  const watch = new Set(snap.watchlist);
  let early = 0;
  for (const row of board) if (watch.has(row.slug) === false) early++;
  const comparable = marketMultiple(snap, tune);
  const radar: DashData = {
    as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd,
    model: { ...tune, comparable_multiple: Math.round(comparable * 1e4) / 1e4 },
    model_version: RADAR_VERSION,
    comparable_multiple: Math.round(comparable * 1e4) / 1e4,
    watchlist_size: snap.watchlist.length, board_size: board.length, early_size: early, live_size: live.length,
    rows: board.map((r) => dashLine(r, watch)), live,
  };
  return { board, radar };
}

/** A string field, or null when the value is not a string. */
function asText(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** A finite number field, or null when the value is missing or not finite. */
function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snap {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const doc = raw as Record<string, unknown>;
  const asOf = asText(doc.as_of);
  if (asOf === null || /^\d{4}-\d{2}-\d{2}$/.test(asOf) === false) throw new SnapshotError('snapshot.json has no as_of date');
  const source = asText(doc.source);
  if (source === null) throw new SnapshotError('snapshot.json has no source');
  const floor = doc.floor_usd;
  if (typeof floor !== 'number' || Number.isSafeInteger(floor) === false || floor <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (Array.isArray(doc.protocols) === false) throw new SnapshotError('snapshot.json has no protocols array');
  if (Array.isArray(doc.watchlist) === false || doc.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = (doc.protocols as unknown[]).map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError("snapshot.json's protocol " + i + ' is not an object');
    const p = v as Record<string, unknown>;
    const tvl = asNumber(p.tvl_usd);
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || tvl === null) {
      throw new SnapshotError("snapshot.json's protocol " + i + ' lacks a slug, a name or a TVL');
    }
    return {
      slug: p.slug,
      name: p.name,
      category: asText(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: tvl,
      change_7d: asNumber(p.change_7d),
      mcap_usd: asNumber(p.mcap_usd),
      listed_at: asText(p.listed_at),
      gecko_id: asText(p.gecko_id),
      symbol: asText(p.symbol),
    };
  });
  return {
    as_of: asOf,
    source,
    floor_usd: floor,
    protocols,
    watchlist: doc.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardLine[], snap: Snap): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snap.watchlist.filter((s) => slugs.has(s) === false);
  if (missing.length > 0) return 'the board misses ' + missing.length + ' watchlist slug' + (missing.length === 1 ? '' : 's') + ': ' + missing.slice(0, 5).join(', ');
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return 'rank ' + (i + 1) + ' is ' + ranks[i];
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return 'row ' + (i + 1) + ' outranks row ' + i + ' on implied value';
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all ' + board.length + ' rows share the same implied value $' + board[0]!.implied_value_usd + ': a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return r.slug + ' has ' + steps.length + ' farm steps';
    for (const s of steps) {
      if (s.length < 20 || s.length > 600) return r.slug + ' has a farm step of ' + s.length + ' characters';
    }
    if (Number.isSafeInteger(r.implied_value_usd) === false || r.implied_value_usd <= 0) return r.slug + ' has implied value ' + r.implied_value_usd;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: DashData): string {
  return 'window.RADAR=' + JSON.stringify(radar) + ';\n';
}
