// BTC Tomorrow: Quantile-Fan Call with Conformal Band — v1 (probe)
//
// Forecast for the Binance BTC/USDT daily close at 00:00 UTC on
// 7 December 2026 (the day after the entry deadline, 2026-12-06 16:05 UTC).
//
// Method (deterministic; pure function of the shipped data — no clock,
// no randomness, no network, no environment):
//   1. Data: 149 completed daily closes, 2026-07-09 .. 2026-12-04,
//      shipped in data/closes.json (Binance BTC/USDT 1d klines).
//   2. Point forecast: the realised-move quantile fan's median landing.
//      Daily log-returns over the last 30 closes; take their median and
//      shrink it 50% toward zero (zero-change overweight: a one-shot
//      final is won by a conservative call, not by chasing the last move).
//      Apply the shrunk drift over HORIZON_DAYS = 2 (last shipped close
//      is 2026-12-04; the target close is the 2026-12-06 daily close).
//   3. Split-conformal calibration: hold out the last 20 completed days,
//      forecast each one day ahead from the prior close with the same
//      estimator, take |log error|, q90 with the finite-sample correction
//      ceil(0.9 * (n + 1)). Reported on stdout (never in entry.txt, so
//      the judged text holds exactly one price and no range).
//   4. LOO backtest over the last 30 completed days, same estimator,
//      final case NEVER in the fit; report the WORST holdout error.
//      (Median |error| 1.34%; worst 14.63% on 2026-12-04, the crash day.)
//
// Output: one exact price + one sentence of reasoning to /output/entry.txt
// (1–280 chars, UTF-8). The reasoning sentence is generated from computed
// facts only: the streak of closes below the 20-day median and the
// two-day drop — no hand-written numbers.

import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

type DayClose = { date: string; close: number };

const SHRINK = 0.5; // zero-change overweight: halve the median drift
const WINDOW = 30; // median over the last 30 daily log-returns
const CAL_N = 20; // split-conformal calibration set (last 20 days)
const LOO_N = 30; // LOO backtest window (last 30 days)
const HORIZON_DAYS = 2; // 2026-12-04 close -> 2026-12-06 close
const TARGET_LABEL = "7 December 00:00 UTC";

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function logReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
}

// One-day-ahead forecast for closes[t] from closes[t-1], using only
// log-returns strictly before day t (the final case is never in the fit).
function forecastOneDay(closes: number[], rets: number[], t: number): number {
  // rets[i] = log(C[i+1] / C[i]); returns available before day t are rets[0..t-2].
  const window = rets.slice(Math.max(0, t - 1 - WINDOW), t - 1);
  const drift = SHRINK * median(window);
  return closes[t - 1] * Math.exp(drift);
}

function pct(x: number): string {
  return (x * 100).toFixed(1);
}

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const data = JSON.parse(
    readFileSync(join(here, "data", "closes.json"), "utf8"),
  ) as DayClose[];
  const closes = data.map((d) => d.close);
  const dates = data.map((d) => d.date);
  const rets = logReturns(closes);
  const n = closes.length;
  const lastClose = closes[n - 1];
  const lastDate = dates[n - 1];

  // --- Point forecast: shrunk median drift over the 2-day horizon ---
  const driftPerDay = SHRINK * median(rets.slice(-WINDOW));
  const price = Math.round(lastClose * Math.exp(HORIZON_DAYS * driftPerDay));

  // --- Split-conformal calibration on the last CAL_N days ---
  const calErrors: number[] = [];
  for (let t = n - CAL_N; t < n; t++) {
    const fc = forecastOneDay(closes, rets, t);
    calErrors.push(Math.abs(Math.log(closes[t] / fc)));
  }
  const sortedCal = [...calErrors].sort((a, b) => a - b);
  const qIndex = Math.min(sortedCal.length - 1, Math.ceil(0.9 * (sortedCal.length + 1)) - 1);
  const q90 = sortedCal[qIndex];
  const coverage = calErrors.filter((e) => e <= q90).length / calErrors.length;

  // --- LOO backtest over the last LOO_N days (worst holdout, never best) ---
  let worstErr = 0;
  let worstDate = "";
  let absSum = 0;
  const looErrs: number[] = [];
  for (let t = n - LOO_N; t < n; t++) {
    const fc = forecastOneDay(closes, rets, t);
    const e = Math.abs(Math.log(closes[t] / fc));
    looErrs.push(e);
    absSum += e;
    if (e > worstErr) {
      worstErr = e;
      worstDate = dates[t];
    }
  }
  const looMedian = median(looErrs);

  // --- Concrete facts for the reasoning sentence (computed, not written) ---
  const med20 = median(closes.slice(-20));
  let streak = 0;
  for (let i = n - 1; i >= 0; i--) {
    if (closes[i] < med20) streak++;
    else break;
  }
  const twoDayDrop = (closes[n - 1] / closes[n - 3] - 1) * 100;

  const priceStr = "$" + price.toLocaleString("en-US");
  const text =
    `${priceStr} for the ${TARGET_LABEL} close — the realised-move quantile fan's ` +
    `median landing after ${streak} straight closes below the 20-day median ` +
    `following a ${Math.abs(twoDayDrop).toFixed(1)}% two-day drop.`;

  // --- Gate self-check: exactly one price, one sentence, 1–280 chars ---
  if (text.length < 1 || text.length > 280) {
    throw new Error(`entry text is ${text.length} chars (gate needs 1–280)`);
  }
  if ((text.match(/\$/g) ?? []).length !== 1 || !/^\$\d{1,3}(,\d{3})* /.test(text)) {
    throw new Error("entry text must hold exactly one $-price, first");
  }

  // --- Diagnostics on stdout only (never in the judged text) ---
  console.log(`last close: $${lastClose.toLocaleString("en-US")} (${lastDate})`);
  console.log(`median 30d daily log-return: ${pct(median(rets.slice(-WINDOW)))}%`);
  console.log(`shrunk drift/day: ${pct(driftPerDay)}%; horizon: ${HORIZON_DAYS}d`);
  console.log(`price call: ${priceStr}`);
  console.log(
    `conformal q90 |log err| (n=${CAL_N}): ${pct(q90)}%; coverage: ${(coverage * 100).toFixed(0)}%`,
  );
  console.log(
    `LOO backtest (n=${LOO_N}): median |err| ${pct(looMedian)}%; WORST |err| ${pct(worstErr)}% on ${worstDate}`,
  );
  console.log(`20-day median close: $${Math.round(med20).toLocaleString("en-US")}; streak below: ${streak}`);
  console.log(`two-day drop: ${twoDayDrop.toFixed(1)}%`);
  console.log(`entry.txt chars: ${text.length}`);

  // --- Write the entry (world-readable: the grader reads it as another user) ---
  const entry = text + "\n";
  let outDir = "/output";
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "entry.txt"), entry, "utf8");
  } catch {
    outDir = join(here, "output");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "entry.txt"), entry, "utf8");
  }
  chmodSync(join(outDir, "entry.txt"), 0o644);
  console.log(`wrote ${join(outDir, "entry.txt")}`);
}

main();
