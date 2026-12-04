// BTC Ledger bot: washout-dip mean reversion with a timed exit.
//
// Strategy in one paragraph: buy an asset when its close is at least 3.0%
// below its trailing 72-step (18h) high, size 80% of total holdings, hold
// exactly 36 steps (9h), then sell. There is no take-profit, no stop-loss
// and no trailing stop: the timed exit is the exit. The edge is the
// washout-recovery leg that follows a deep ratio dip; the practice window
// shows dips of this depth recovering +2% to +4% over the next day, and a
// 36-step hold captures the leg without riding the choppy top back down.
// A 1.5% rolling-peak drawdown gate blocks new entries while the book is
// recently underwater, and a 3.0% all-time drawdown flattens everything.
// No new entries in the last 8 steps, so no order is left unfilled.
//
// Money math is exact BigInt integer arithmetic in pBTC (1e-12 BTC), the
// same units the harness scores in. Prices are pBTC per whole unit, quantities
// are 1e-12 units, value(q, p) = floor(q * p / 1e12), fee 0.3% on every fill.

import * as readline from "node:readline";

// ---- constants (all tunable in one place) ----
const PBTC: bigint = 1000000000000n; // 1 BTC in pBTC
const FEE_NUM: bigint = 9970n; // keep 9970/10000 after the 0.3% fee
const FEE_DEN: bigint = 10000n;

const TRAIL_N: number = 72; // trailing-high window, in closes (18 hours)
const DIP_PCT: number = 3.0; // washout dip: percent below the trailing high
const SIZE_PCT: number = 80; // position size, percent of total holdings
const HOLD_STEPS: number = 36; // timed exit, in steps (9 hours)
const SHIELD_PCT: number = 1.5; // rolling-peak drawdown gate for new entries
const SHIELD_N: number = 48; // rolling-peak window, in equity samples (lines)
const HARD_PCT: number = 3.0; // all-time drawdown that flattens everything
const STOP_STEP: number = 280; // no new entries at or after this step
const MIN_PCT: number = 20; // harness minimum position size, percent

// ---- state ----
type Pending = { side: "buy" | "sell"; amount: bigint };
type Position = { entryStep: number };

let btc: bigint = PBTC;
const qty = new Map<string, bigint>();
const pending = new Map<string, Pending>();
const closes = new Map<string, bigint[]>();
const latest = new Map<string, bigint>();
const positions = new Map<string, Position>();
const eqHist: bigint[] = [];
let step: number = -1;
let lastT: bigint | null = null;

// Total holdings E: BTC balance plus every position valued at its latest
// close, with no fee, exactly as the harness defines it.
function equity(): bigint {
  let e: bigint = btc;
  for (const [a, q] of qty) {
    if (q > 0n) {
      const c: bigint = latest.get(a) ?? 0n;
      e += (q * c) / PBTC;
    }
  }
  return e;
}

// Percent of total holdings to sell to close a position: ceil(100 * value /
// E), clamped to the harness range. Asking for more than the position holds
// sells the whole position, so a shrunken position always closes.
function sellPct(asset: string): number {
  const q: bigint = qty.get(asset) ?? 0n;
  const c: bigint = latest.get(asset) ?? 0n;
  const v: bigint = (q * c) / PBTC;
  const e: bigint = equity();
  if (e <= 0n || v <= 0n) return MIN_PCT;
  let pct: bigint = (100n * v + e - 1n) / e;
  if (pct < 20n) pct = 20n;
  if (pct > 100n) pct = 100n;
  return Number(pct);
}

// Percent of a number, as a float, for gate comparisons only. All money
// decisions use the exact BigInt values; only the thresholds are floats.
function pctOf(numer: bigint, denom: bigint): number {
  if (denom <= 0n) return 0;
  return Number((numer * 10000n) / denom) / 100;
}

// One decision per input line. Returns the exact JSON line to write.
function decide(line: string): string {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return '{"action":"hold"}';
  }
  const asset: string = typeof obj?.asset === "string" ? obj.asset : "";
  if (asset === "") return '{"action":"hold"}';
  let open: bigint;
  let close: bigint;
  let t: bigint;
  try {
    open = BigInt(obj.open);
    close = BigInt(obj.close);
    t = BigInt(obj.t);
  } catch {
    return '{"action":"hold"}';
  }

  // A new timestamp means a new 15-minute step.
  if (lastT === null || t !== lastT) {
    step += 1;
    lastT = t;
  }

  // A pending order for this asset fills at this line's open, before we
  // decide on this line: fills happen at the next step's opens, in decision
  // order, before that step's first line is sent.
  const p: Pending | undefined = pending.get(asset);
  if (p !== undefined) {
    pending.delete(asset);
    if (p.side === "buy") {
      const afterFee: bigint = (p.amount * FEE_NUM) / FEE_DEN;
      const q: bigint = (afterFee * PBTC) / open;
      if (q > 0n) {
        btc -= p.amount;
        qty.set(asset, (qty.get(asset) ?? 0n) + q);
      }
      // q == 0: the engine rejects the buy and takes no BTC, so we take none.
    } else {
      const gross: bigint = (p.amount * open) / PBTC;
      const proceeds: bigint = (gross * FEE_NUM) / FEE_DEN;
      btc += proceeds;
      qty.set(asset, (qty.get(asset) ?? 0n) - p.amount);
    }
  }

  // Record the close and the equity sample for this line.
  latest.set(asset, close);
  const hist: bigint[] = closes.get(asset) ?? [];
  hist.push(close);
  closes.set(asset, hist);
  const e: bigint = equity();
  eqHist.push(e);

  // Drawdowns. The rolling peak is over the last SHIELD_N equity samples
  // (one per line); it heals by itself once the book stops falling, so the
  // gate can never lock the bot out of a recovery the way an all-time-peak
  // gate would. The all-time peak drives only the hard flatten.
  let rollPeak: bigint = 0n;
  const rollStart: number = Math.max(0, eqHist.length - SHIELD_N);
  for (let i = rollStart; i < eqHist.length; i++) {
    if (eqHist[i] > rollPeak) rollPeak = eqHist[i];
  }
  let allPeak: bigint = 0n;
  for (const v of eqHist) {
    if (v > allPeak) allPeak = v;
  }
  const rollDD: number = pctOf(rollPeak - e, rollPeak);
  const allDD: number = pctOf(allPeak - e, allPeak);

  // ---- exit: a held position leaves on its timed exit, or on the hard
  // flatten if the all-time drawdown has reached the cap. ----
  const pos: Position | undefined = positions.get(asset);
  if (pos !== undefined) {
    const held: number = step - pos.entryStep;
    if (held >= HOLD_STEPS || allDD >= HARD_PCT) {
      positions.delete(asset);
      const pct: number = sellPct(asset);
      pending.set(asset, { side: "sell", amount: qty.get(asset) ?? 0n });
      return `{"action":"sell","pct":${pct}}`;
    }
    return '{"action":"hold"}';
  }

  // ---- entry: one rule, one size. ----
  if (step >= STOP_STEP) return '{"action":"hold"}';
  if (rollDD >= SHIELD_PCT) return '{"action":"hold"}';
  const win: bigint[] =
    hist.length >= TRAIL_N ? hist.slice(hist.length - TRAIL_N) : hist;
  let hi: bigint = 0n;
  for (const v of win) {
    if (v > hi) hi = v;
  }
  if (hi <= 0n) return '{"action":"hold"}';
  // Float dip, not the integer pctOf: BigInt division truncates toward zero,
  // which would understate a negative dip by up to 0.01% at the threshold.
  // Prices are far below 2^53, so these Number() conversions are exact.
  const dip: number = ((Number(close) - Number(hi)) / Number(hi)) * 100;
  if (dip > -DIP_PCT) return '{"action":"hold"}';

  // Affordability: never spend more than the BTC balance less the spends of
  // other buys still waiting to fill, so the engine never rejects the buy.
  let pendingBuys: bigint = 0n;
  for (const v of pending.values()) {
    if (v.side === "buy") pendingBuys += v.amount;
  }
  const avail: bigint = btc - pendingBuys;
  let pct: bigint = (100n * avail) / e;
  if (pct > BigInt(SIZE_PCT)) pct = BigInt(SIZE_PCT);
  if (pct < MIN_PCT) return '{"action":"hold"}';
  const spend: bigint = (e * pct) / 100n;
  pending.set(asset, { side: "buy", amount: spend });
  positions.set(asset, { entryStep: step });
  return `{"action":"buy","pct":${Number(pct)}}`;
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    process.stdout.write(decide(line) + "\n");
  }
}

main();
