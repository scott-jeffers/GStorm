// Cloudflare Worker for GStorm.
// Static assets (the Vite build in client/dist) are served by Workers Static Assets.
// Only /api/* reaches this script (see run_worker_first in wrangler.jsonc).

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

const NOAA_TIMEOUT_MS = 15000;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

export async function handleNoaaPfds(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'GET') {
    return json(405, { error: 'Method Not Allowed' });
  }

  const params = new URL(request.url).searchParams;
  const lat = params.get('lat');
  const lon = params.get('lon');

  // A missing query string yields nulls here, so this returns 400 instead of throwing.
  if (!lat || !lon) {
    return json(400, { error: 'Latitude and Longitude are required query parameters.' });
  }

  const latitude = parseFloat(lat);
  const longitude = parseFloat(lon);
  if (
    Number.isNaN(latitude) || Number.isNaN(longitude) ||
    latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180
  ) {
    return json(400, { error: 'Invalid Latitude or Longitude values.' });
  }

  const noaaUrl =
    `https://hdsc.nws.noaa.gov/cgi-bin/hdsc/new/fe_text_mean.csv` +
    `?lat=${latitude}&lon=${longitude}&data=depth&units=english&series=pds`;

  let response;
  try {
    response = await fetch(noaaUrl, {
      headers: { 'User-Agent': 'GStorm-WebApp/1.0 (Cloudflare Worker Proxy)' },
      signal: AbortSignal.timeout(NOAA_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('Error fetching NOAA data:', err && err.message);
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return json(504, { error: 'Request to NOAA server timed out.' });
    }
    return json(503, { error: 'Could not connect to NOAA server. Please try again later.' });
  }

  if (!response.ok) {
    return json(response.status >= 400 ? response.status : 502, {
      error: `NOAA server responded with status ${response.status}.`,
    });
  }

  const text = await response.text();
  if (text.includes('Error') || text.includes('An error occurred') || text.trim() === '') {
    console.warn(`NOAA returned an error or empty data for lat=${latitude}, lon=${longitude}`);
    if (text.toLowerCase().includes('no data available')) {
      return json(404, { error: 'No NOAA data available for the selected location.' });
    }
    return json(502, { error: 'Received an error response or empty data from NOAA server.' });
  }

  return new Response(text, {
    status: 200,
    headers: { ...CORS_HEADERS, 'Content-Type': 'text/csv' },
  });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/noaa-pfds' || pathname === '/api/noaa-pfds/') {
      return handleNoaaPfds(request);
    }
    if (pathname.startsWith('/api/')) {
      return json(404, { error: 'Not Found' });
    }
    return env.ASSETS.fetch(request);
  },
};
