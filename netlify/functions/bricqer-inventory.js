/**
 * bricqer-inventory.js — Netlify Function
 * Fetches the latest inventory items from Bricqer, split into
 * parts/bricks and minifigures, for the WWBY landing page.
 *
 * Set BRICQER_API_KEY in Netlify site environment variables.
 */

const BRICQER_TENANT = 'wwby';
const ITEMS_LIMIT = 24; // fetch more so we have enough of each type after splitting

export const handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=300',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  const apiKey = process.env.BRICQER_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Server misconfigured' }) };
  }

  // Items live at /api/v1/inventory/item/ (the root returns a directory of sub-endpoints)
  const url = `https://${BRICQER_TENANT}.bricqer.com/api/v1/inventory/item/?limit=${ITEMS_LIMIT}&ordering=-created_at`;

  let response;
  try {
    response = await fetch(url, {
      headers: {
        'Authorization': `Api-Key ${apiKey}`,
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return { statusCode: 502, headers, body: JSON.stringify({ error: 'Bricqer unreachable', detail: err.message }) };
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    return { statusCode: 502, headers, body: JSON.stringify({ error: 'Bricqer unavailable', status: response.status, detail: text.substring(0, 200) }) };
  }

  const data = await response.json();
  const raw = data.results ?? data ?? [];

  if (!Array.isArray(raw)) {
    return { statusCode: 502, headers, body: JSON.stringify({ error: 'Bricqer unexpected response shape', detail: JSON.stringify(data).substring(0, 400) }) };
  }

  // Debug: explore API shape and find minifigs
  if (event.queryStringParameters?.debug === '1') {
    // Count by legoType across all fetched items
    const typeCounts = {};
    raw.forEach(i => { const t = i.definition?.legoType ?? 'unknown'; typeCounts[t] = (typeCounts[t]||0)+1; });

    // Try fetching with legoType filter
    let minifigTest = null;
    try {
      const mUrl = `https://${BRICQER_TENANT}.bricqer.com/api/v1/inventory/item/?limit=3&legoType=M`;
      const mr = await fetch(mUrl, { headers: { 'Authorization': `Api-Key ${apiKey}`, 'Accept': 'application/json' } });
      const mj = await mr.json();
      minifigTest = { status: mr.status, count: mj.count, results_len: mj.results?.length, sample: mj.results?.[0] };
    } catch(e) { minifigTest = { error: e.message }; }

    // Also try definitionTypeId for minifigs (try common values)
    let defTypeTest = null;
    try {
      const dUrl = `https://${BRICQER_TENANT}.bricqer.com/api/v1/inventory/item/?limit=3&definitionTypeId=52`;
      const dr = await fetch(dUrl, { headers: { 'Authorization': `Api-Key ${apiKey}`, 'Accept': 'application/json' } });
      const dj = await dr.json();
      defTypeTest = { status: dr.status, count: dj.count, sample_type: dj.results?.[0]?.definition?.legoType };
    } catch(e) { defTypeTest = { error: e.message }; }

    return { statusCode: 200, headers, body: JSON.stringify({ total_fetched: raw.length, typeCounts, minifigTest, defTypeTest, raw_sample: raw.slice(0, 1) }) };
  }

  const allItems = raw.map((item) => {
    const def = item.definition ?? {};

    // legoType: 'P' = part, 'M' = minifig, 'S' = set, etc.
    const legoType = (def.legoType ?? '').toUpperCase();
    const isMinifig = legoType === 'M';

    const img = def.picture ?? '';
    const itemNo = def.legoId ?? '';

    return {
      name:      def.description ?? (isMinifig ? 'Minifigure' : 'Part'),
      color:     def.color?.name ?? '',
      qty:       item.remainingQuantity ?? 0,
      price:     'AU $' + Number(def.price ?? 0).toFixed(2),
      condition: (def.condition ?? 'U') === 'N' ? 'New' : 'Used',
      img,
      part_no:   itemNo,
      isMinifig,
    };
  });

  const parts   = allItems.filter(i => !i.isMinifig).slice(0, 12);
  const minifigs = allItems.filter(i =>  i.isMinifig).slice(0, 12);

  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({ parts, minifigs }),
  };
};
