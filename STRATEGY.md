# Strategy: Washout-Dip Ride (BTC Ledger)

## Idea

Buy the asset/BTC ratio only after a deep washout, then ride the recovery
for a fixed 9 hours and get out. One rule, one size, one exit. No
take-profit, no stop-loss, no trailing stop, no trend-following, no
prediction of which asset moves next: the bot trades whichever asset the
harness sends that has fallen far enough, and it holds each position for
exactly 36 fifteen-minute steps.

Why this shape: on the practice window (1–4 Dec 2026, 288 steps) the three
ratios are noisy in the flat stretches and then make one sharp washout
followed by a fast recovery (RAY −3.1% to its 18-hour high, then +10% in
36 steps; SOL −3.3% at its bottom, then +7%). Dips of this depth recover
+2% to +4% over the next day on average, and a 36-step hold captures the
leg without riding the choppy top back down. Scalping smaller dips loses
to the 0.3% fee (two-way 0.6% per round trip) and stop-losses fire at the
bottom, so both are deliberately absent.

## Rules

| Parameter | Value | Meaning |
|---|---|---|
| Trailing high window | 72 closes (18h) | the high the dip is measured against |
| Dip threshold | −3.0% | buy when close is this far below the trailing high |
| Position size | 80% of total holdings | one big position; the leftover ~20% can take a second asset |
| Hold | 36 steps (9h) | timed exit; the position is sold exactly 36 steps after entry |
| Entry gate | rolling-peak drawdown < 1.5% | blocks new entries while the book is recently underwater; the peak is over the last 48 equity samples (one per line), so it heals by itself and can never lock the bot out of a recovery |
| Hard flatten | all-time drawdown ≥ 3.0% | sells every held position; a safety valve, never triggered in practice |
| No new entries | step ≥ 280 | nothing is left unfilled at the end of the window |

The bot is asset-agnostic: it keeps per-asset state in maps and trades
ETH, SOL, RAY, or any other asset the harness sends, in the order the
lines arrive. All money math is exact BigInt integer arithmetic in pBTC
(1e-12 BTC): prices are pBTC per whole unit, quantities are 1e-12 units,
value(q, p) = floor(q × p / 1e12), 0.3% fee on every fill. Pending orders
fill at the next candle's open, before that step's first line, exactly as
the harness specifies; a buy whose quantity floors to 0 takes no BTC.
A sell asks for ceil(100 × position value / total holdings), clamped to
20–100%, so a shrunken position always closes in full. An unparseable
input line is answered with hold. The bot is deterministic: no randomness,
no time, no network, no clock; the same candles give the same decisions.

## Measured on the practice window (exact replay, validated against the sealed scorer on a hold bot)

| Window | Score | Final BTC | Worst DD | Filled trades |
|---|---|---|---|---|
| W1 (steps 1–144, 1–2 Dec) | 1.0217 | 1.0373 | 1.51% | 4 |
| W2 (steps 145–288, 2–4 Dec) | 1.0942 | 1.1134 | 1.72% | 7 |
| Full (steps 1–288) | 1.1351 | 1.1550 | 1.72% | 11 |

Both windows are profitable with drawdown under the 2.1% cap, and the
full-window score 1.1351 clears the live #30 line (1.1070). The 11 trades
sit inside the top-10 cluster band of 4–16. The trades: RAY bought at the
step-27 dip (+2.1% in 36 steps), RAY again at step 90 (+3.8%), RAY at step
172 (+1.0%), then the washout leg — RAY at step 213 (+10.6%) and SOL at
its step-221 bottom (+7.2% on the leftover 20%) — and a final partial RAY
leg at step 255 (+2.7%, closed at the window end).

## grade-local (sealed scorer, this repo, `--driver process`)

- Run 1: score **1,135,071,265,392 pBTC (1.135071265392)**, final BTC
  1,154,960,628,071 pBTC (1.154960628071), worst drawdown 17,220
  millionths (1.7220%), 11 trades (ETH 0, SOL 2, RAY 9), 0 of 864
  decisions rejected, fees 26,816,594,330 pBTC. Status finished.
  result_sha256 `20b0ebd42a83251e85736fc04fa112025e62442ce7c95f11afa5cabedfbfe216`.
- Run 2 (determinism): byte-identical — same score, same final BTC, same
  drawdown, same 11 trades, same result_sha256, L1 regrade reproduced byte
  for byte on both runs.

The result_sha256 cannot equal the server's: this VM runs Node v24.22.1
and the grader's own Node is v26.13.1; that moves the hash, not the score.
On the server the entry runs in the pinned node22 image (Node 22.23.4).

## Risks (honest)

- The 36-step hold is the one sensitive parameter: a 30-step hold scores
  ~1.08 and a 42-step hold collapses (the position rides the choppy top
  down). It is set to 36 because the practice-window recovery leg is ~36
  steps long, and the live #1 winner's own title names a 36-candle timed
  exit; if the final window's legs are shorter or longer, the exit will
  mistime by that much.
- The bot trades only genuine washouts (≥3.0% below the 18-hour high).
  If the final window (11–14 Dec) has no such dip, it trades nothing and
  scores 1.0000 — safe, but not competitive. That is the intended trade:
  it never chases noise to force activity.
- Dev PnL is not predictive live. The practice window had one washout and
  one clean recovery; the final window is a different 72 hours and may be
  flat, choppy, or trending. The design is deliberately simple and
  regime-agnostic (no fitted per-asset thresholds, no trend filter) so it
  degrades to holding BTC rather than to forced losing trades.
- Concentration: 9 of the 11 practice trades are RAY, because RAY is the
  most volatile of the three and dips deepest. If RAY does not dip in the
  final window, the bot trades whichever of ETH/SOL does instead.
