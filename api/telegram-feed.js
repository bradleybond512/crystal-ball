// Retired Telegram feed endpoint: report unavailability without contacting any relay.

import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';

export const config = { runtime: 'edge' };

export default async function handler(req) {
  const cors = getCorsHeaders(req, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
 return new Response(null, { status: 204, headers: cors });
  }

  if (isDisallowedOrigin(req)) {
 return Response.json({ error: 'Origin not allowed' }, { status: 403, headers: cors });
  }

  // The retired integration must not contact an older relay or read its credentials.
  return Response.json({
 source: 'telegram',
 earlySignal: false,
 enabled: false,
 count: 0,
 updatedAt: null,
 items: [],
 unavailableReason: 'Telegram integration temporarily unavailable (dependency security).',
  }, {
 status: 200,
 headers: { 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store', ...cors },
  });
}
