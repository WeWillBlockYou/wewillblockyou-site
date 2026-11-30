/**
 * seller-feedback.js — Netlify Function
 * Fetches live seller feedback from BrickLink (scrape), BrickOwl (API),
 * and eBay (scrape) and returns combined stats for the WWBY landing page.
 *
 * Responses are cached for 1 hour (Cache-Control public, max-age=3600).
 *
 * Environment variables:
 *   BRICKOWL_API_KEY  — BrickOwl API key (set in Netlify env vars)
 *
 * Endpoint: GET /.netlify/functions/seller-feedback
 * Returns:
 *   {
 *     bricklink: { count: number, positive_pct: string, score: string },
 *     brickowl:  { count: number, positive_pct: string, score: string },
 *     ebay:      { count: number, positive_pct: string, score: string },
 *   }
 * Any platform that fails returns its last-known fallback value.
 */

// Fallback values (used if live fetch fails) — updated 2026-11-30
const FALLBACK = {
  bricklink: { count: 352, positive_pct: '98.73%', score: '98.73' },
  brickowl:  { count: 10,  positive_pct: '100%',   score: '100'   },
  ebay:      { count: 157, positive_pct: '100%',   score: '100'   },
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/* ── BrickLink scrape ─────────────────────────────────────────────────────── */
async function fetchBrickLink() {
  const url = 'https://store.bricklink.com/wewillblockyou';
  const resp = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-AU,en;q=0.9' },
    signal: AbortSignal.timeout(7000),
  });
  if (!resp.ok) throw new Error('BrickLink HTTP ' + resp.status);
  const html = await resp.text();

  // BrickLink store page includes text like "Feedback: 210  (98.6%  Positive)"
  let count = null;
  let pct   = null;

  // Count — look for numeric value near the word "Feedback"
  const countMatch = html.match(/Feedback[^<]*?[\s:\(](\d{1,6})[\s\)]/i);
  if (countMatch) count = parseInt(countMatch[1], 10);

  // Percentage — look for 2-3 digit number with optional decimal followed by %
  const pctMatch = html.match(/(\d{2,3}(?:\.\d{1,2})?)\s*%\s*Positive/i);
  if (pctMatch) pct = pctMatch[1];

  // Fallback: try looking in JSON-LD or data attributes
  if (!count || !pct) {
    const ratingMatch = html.match(/"ratingValue"\s*:\s*"?([\d.]+)"?/);
    const ratingCount = html.match(/"ratingCount"\s*:\s*"?(\d+)"?/);
    if (ratingMatch && !pct) pct = (parseFloat(ratingMatch[1]) * 20).toFixed(1); // 0-5 → %
    if (ratingCount && !count) count = parseInt(ratingCount[1], 10);
  }

  if (!count && !pct) throw new Error('BrickLink parse failed');

  return {
    count:        count ?? FALLBACK.bricklink.count,
    positive_pct: pct ? pct + '%' : FALLBACK.bricklink.positive_pct,
    score:        pct ?? FALLBACK.bricklink.score,
  };
}

/* ── BrickOwl scrape ──────────────────────────────────────────────────────── */
async function fetchBrickOwl() {
  // Scrape the public store page — BrickOwl deleted all API keys on 2024-11-12
  // The store nav shows "Hello <username> <count>" which gives total feedback count
  // Also try the feedback listing page for a more precise count
  const url = 'https://wewillblockyou.brickowl.com/';
  const resp = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-AU,en;q=0.9' },
    signal: AbortSignal.timeout(9000),
  });
  if (!resp.ok) throw new Error('BrickOwl HTTP ' + resp.status);
  const html = await resp.text();

  // Nav contains: "Hello wewillblockyou <count>" — grab that number
  const navMatch = html.match(/Hello\s+wewillblockyou\s+(\d+)/i);
  const count = navMatch ? parseInt(navMatch[1], 10) : null;

  // Look for a percentage score near "positive" or "feedback"
  const pctMatch = html.match(/(\d{2,3}(?:\.\d{1,2})?)\s*%\s*[Pp]ositive/);
  const pct = pctMatch ? pctMatch[1] : null;

  if (count == null) throw new Error('BrickOwl parse failed');

  return {
    count:        count,
    positive_pct: pct ? pct + '%' : FALLBACK.brickowl.positive_pct,
    score:        pct ?? FALLBACK.brickowl.score,
  };
}

/* ── eBay scrape ──────────────────────────────────────────────────────────── */
async function fetchEbay() {
  const url = 'https://www.ebay.com.au/fdbk/feedback_profile/wewillblockyou';
  const resp = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-AU,en;q=0.9',
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!resp.ok) throw new Error('eBay HTTP ' + resp.status);
  const html = await resp.text();

  let count = null;
  let pct   = null;

  // eBay feedback profile page — try multiple patterns in priority order

  // "Feedback score is 157" — the real cumulative score
  const scoreIs = html.match(/[Ff]eedback\s+score\s+is\s+(\d+)/i);
  if (scoreIs) count = parseInt(scoreIs[1], 10);

  // "168 feedback received (viewing 1-25)" — total including automated
  if (!count) {
    const received = html.match(/(\d+)\s+feedback\s+received/i);
    if (received) count = parseInt(received[1], 10);
  }

  // Percentage — "100% Positive" or "Positive Feedback (last 12 months): 100%"
  const pctMatch = html.match(/(\d{2,3}(?:\.\d{1,2})?)\s*%\s*[Pp]ositive/i)
                ?? html.match(/[Pp]ositive\s+[Ff]eedback[^<\d]*(\d{2,3}(?:\.\d{1,2})?)\s*%/i);
  if (pctMatch) pct = pctMatch[1];

  // Sanity check: if count looks like it's just the automated count (small number ≤20
  // while we know the store has many more), treat the scrape as failed and use fallback
  if (count !== null && count <= 20) {
    console.warn('eBay count suspiciously low (' + count + '), likely bot-detected page — using fallback');
    count = null;
    pct = null;
  }

  if (!count && !pct) throw new Error('eBay parse failed or bot-detected');

  return {
    count:        count ?? FALLBACK.ebay.count,
    positive_pct: pct ? pct + '%' : FALLBACK.ebay.positive_pct,
    score:        pct ?? FALLBACK.ebay.score,
  };
}

/* ── Handler ──────────────────────────────────────────────────────────────── */
export const handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=3600, stale-while-revalidate=7200',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  const [blResult, boResult, ebResult] = await Promise.allSettled([
    fetchBrickLink(),
    fetchBrickOwl(),
    fetchEbay(),
  ]);

  const bricklink = blResult.status === 'fulfilled' ? blResult.value : FALLBACK.bricklink;
  const brickowl  = boResult.status === 'fulfilled' ? boResult.value : FALLBACK.brickowl;
  const ebay      = ebResult.status === 'fulfilled' ? ebResult.value : FALLBACK.ebay;

  // Log any scrape failures for debugging
  if (blResult.status === 'rejected') console.warn('BrickLink scrape failed:', blResult.reason?.message);
  if (boResult.status === 'rejected') console.warn('BrickOwl fetch failed:',  boResult.reason?.message);
  if (ebResult.status === 'rejected') console.warn('eBay scrape failed:',     ebResult.reason?.message);

  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({ bricklink, brickowl, ebay }),
  };
};
