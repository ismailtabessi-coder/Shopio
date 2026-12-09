// Shopio search endpoint (single file: ranking + SerpApi + AliExpress)

// Ranking: balances rating, review count, price, delivery info and match quality.
// Missing data is never invented: unknown values get a neutral score.

function scoreItems(items) {
  const prices = items.map((i) => i.price).filter((p) => typeof p === 'number' && p > 0);
  const min = prices.length ? Math.min(...prices) : null;
  const max = prices.length ? Math.max(...prices) : null;

  return items.map((i) => {
    const ratingPart = typeof i.rating === 'number' ? Math.min(i.rating / 5, 1) : 0.5;
    const reviewsPart =
      typeof i.reviews === 'number' ? Math.min(Math.log10(i.reviews + 1) / 4, 1) : 0;
    let pricePart = 0.3;
    if (typeof i.price === 'number' && min !== null) {
      pricePart = max === min ? 1 : 1 - (i.price - min) / (max - min);
    }
    const score =
      ratingPart * 0.45 +
      reviewsPart * 0.25 +
      pricePart * 0.2 +
      (i.delivery ? 0.05 : 0) +
      (i.matchType === 'Visual match' ? 0.05 : 0);
    return { ...i, score: Math.round(score * 1000) / 1000 };
  });
}

function rankTop(items, n = 4) {
  const scored = scoreItems(items);
  const withPrice = scored.filter((i) => typeof i.price === 'number').sort((a, b) => b.score - a.score);
  const noPrice = scored.filter((i) => typeof i.price !== 'number').sort((a, b) => b.score - a.score);
  return [...withPrice, ...noPrice].slice(0, n);
}

function pickBest(lists) {
  const all = lists.flat().filter((i) => typeof i.price === 'number');
  if (!all.length) return null;
  return all.reduce((a, b) => (b.score > a.score ? b : a));
}

// SerpApi helpers: Google Lens (search by image) and Google Shopping (local stores).

const BLOCKED_STORES = /aliexpress|temu|shein|alibaba|dhgate|\bwish\b|wish\.com/i;

async function serp(params, key) {
  const u = new URL('https://serpapi.com/search.json');
  for (const [k, v] of Object.entries({ ...params, api_key: key })) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  const r = await fetch(u.toString());
  const data = await r.json().catch(() => ({}));
  if (data && data.error) {
    // "no results" is not a failure
    if (/hasn't returned any results|no results/i.test(data.error)) return {};
    const e = new Error(data.error);
    e.status = r.status;
    throw e;
  }
  if (!r.ok) {
    const e = new Error(`SerpApi HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return data;
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

function safeUrl(u) {
  return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null;
}

function normalizeLens(m) {
  const p = m.price || {};
  return {
    title: m.title || 'Untitled product',
    store: m.source || null,
    price: num(p.extracted_value),
    currency: p.currency || null,
    priceText: p.value || null,
    rating: num(m.rating),
    reviews: num(m.reviews),
    delivery: null,
    image: safeUrl(m.image) || safeUrl(m.thumbnail),
    thumb: safeUrl(m.thumbnail),
    url: safeUrl(m.link),
    matchType: 'Visual match',
  };
}

function normalizeShopping(s) {
  return {
    title: s.title || 'Untitled product',
    store: s.source || null,
    price: num(s.extracted_price),
    currency: null,
    priceText: s.price || null,
    rating: num(s.rating),
    reviews: num(s.reviews),
    delivery: s.delivery || null,
    image: safeUrl(s.thumbnail || s.serpapi_thumbnail),
    url: safeUrl(s.link || s.product_link),
    matchType: 'Similar product',
  };
}

function isLocal(item) {
  return item.url && !BLOCKED_STORES.test(`${item.store || ''} ${item.url}`);
}

function pickQuery(matches) {
  // Choose the title that best agrees with the others (the most common product words),
  // so one off-topic result (like a news page) cannot decide the search.
  const stop = new Set(['the','a','an','and','or','for','of','to','in','on','with','by','new','buy','sale','free','shipping']);
  const words = (t) => new Set(String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !stop.has(w)));
  const cands = matches.slice(0, 10).filter((m) => m.title).map((m) => ({ m, w: words(m.title) }));
  if (!cands.length) return '';
  let best = null, bestScore = -1;
  for (const c of cands) {
    let score = 0;
    for (const o of cands) { if (o === c) continue; for (const w of c.w) if (o.w.has(w)) score++; }
    if (c.m.price !== null && c.m.price !== undefined) score += 1; // slight preference for real products
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return cleanQuery(best.m.title);
}

function cleanQuery(title) {
  if (!title) return '';
  return title
    .split(/\s[-–|•]\s|\||:/)[0]
    .replace(/[^\p{L}\p{N}\s.&'+-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .join(' ');
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((i) => {
    const key = (i.url || i.title).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// AliExpress Affiliate API (aliexpress.affiliate.product.query).
// Needs ALI_APP_KEY, ALI_APP_SECRET, ALI_TRACKING_ID (available after AliExpress approves the account).

const GATEWAY = 'https://api-sg.aliexpress.com/sync';

async function sign(params, secret) {
  const base = Object.keys(params)
    .sort()
    .map((k) => k + params[k])
    .join('');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(base));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function aliConfigured(env) {
  return Boolean(env.ALI_APP_KEY && env.ALI_APP_SECRET && env.ALI_TRACKING_ID);
}

async function searchAliExpress(env, keywords, country) {
  const params = {
    app_key: env.ALI_APP_KEY,
    timestamp: String(Date.now()),
    sign_method: 'sha256',
    method: 'aliexpress.affiliate.product.query',
    keywords,
    target_currency: 'USD',
    target_language: 'EN',
    tracking_id: env.ALI_TRACKING_ID,
    ship_to_country: (country || 'US').toUpperCase(),
    page_size: '20',
    sort: 'LAST_VOLUME_DESC',
  };
  params.sign = await sign(params, env.ALI_APP_SECRET);
  const body = new URLSearchParams(params);
  const r = await fetch(GATEWAY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body,
  });
  const data = await r.json().catch(() => ({}));
  const result = data?.aliexpress_affiliate_product_query_response?.resp_result;
  if (!result || String(result.resp_code) !== '200') {
    const msg = result?.resp_msg || data?.error_response?.msg || `AliExpress HTTP ${r.status}`;
    throw new Error(msg);
  }
  const products = result?.result?.products?.product || [];
  return products.map(normalizeAli).filter((p) => p.url);
}

function normalizeAli(p) {
  const price = parseFloat(p.target_sale_price);
  const ratePct = parseFloat(String(p.evaluate_rate || '').replace('%', ''));
  const url = p.promotion_link || p.product_detail_url;
  const days = p.ship_to_days || p.delivery_days || null;
  return {
    title: p.product_title || 'AliExpress product',
    store: 'AliExpress',
    price: isFinite(price) ? price : null,
    currency: p.target_sale_price_currency || 'USD',
    priceText: isFinite(price) ? `${p.target_sale_price_currency === 'USD' || !p.target_sale_price_currency ? '$' : ''}${price.toFixed(2)}` : null,
    // evaluate_rate is a positive-feedback percent; map to a 5-star scale
    rating: isFinite(ratePct) ? Math.round((ratePct / 100) * 50) / 10 : null,
    reviews: typeof p.lastest_volume === 'number' ? p.lastest_volume : parseInt(p.lastest_volume, 10) || null,
    reviewsLabel: 'orders',
    delivery: days ? `${days} days` : null,
    image: p.product_main_image_url || null,
    url: /^https?:\/\//i.test(url || '') ? url : null,
    matchType: 'Budget alternative',
    ratePct: isFinite(ratePct) ? ratePct : null,
  };
}


const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const MAX_BYTES = 4 * 1024 * 1024;
const COUNTRIES = ['US','GB','CA','AU','DE','FR','IT','ES','NL','BE','CH','AT','SE','PL','AE','SA','IN','JP','BR','MX','TR'];

export async function onRequestPost({ request, env }) {
  try {
    if (!env.SERPAPI_KEY) {
      return json({ error: 'The search service is not set up yet (missing SERPAPI_KEY).' }, 500);
    }

    let form;
    try {
      form = await request.formData();
    } catch {
      return json({ error: 'Could not read your request. Please try again.' }, 400);
    }

    const file = form.get('image');
    const description = String(form.get('description') || '').trim().slice(0, 200);
    let country = String(form.get('country') || 'US').toUpperCase();
    if (!COUNTRIES.includes(country)) country = 'US';
    const gl = country.toLowerCase();

    const hasImage = file && typeof file === 'object' && file.size > 0;
    if (!hasImage && !description) {
      return json({ error: 'Please upload a photo of the product or type a description.' }, 400);
    }

    const notes = [];
    let lensMatches = [];
    let productQuery = description;

    if (hasImage) {
      if (file.size > MAX_BYTES) {
        return json({ error: 'The image is too large (max 4 MB). Please use a smaller photo.' }, 400);
      }
      if (!/^image\/(jpeg|png|webp)$/i.test(file.type || '')) {
        return json({ error: 'Unsupported image type. Please use JPG, PNG or WebP.' }, 400);
      }
      if (!env.SHOPIO_IMAGES) {
        return json({ error: 'Image storage is not set up yet (missing SHOPIO_IMAGES binding).' }, 500);
      }
      const id = crypto.randomUUID();
      await env.SHOPIO_IMAGES.put(id, await file.arrayBuffer(), { expirationTtl: 600 });
      const imageUrl = `${new URL(request.url).origin}/api/image/${id}`;

      const lens = await serp(
        { engine: 'google_lens', url: imageUrl, country: gl, hl: 'en', q: description || undefined },
        env.SERPAPI_KEY
      );
      lensMatches = (lens.visual_matches || []).map(normalizeLens);
      if (!productQuery) productQuery = pickQuery(lensMatches);
    }

    if (!productQuery) {
      return json({ error: 'We could not recognise this product. Try adding a short description.' }, 200);
    }

    // Once AliExpress is connected, the site shows AliExpress only (local stores are skipped, saving a search).
    const aliOnly = true; // the site shows AliExpress only
    const apiReady = aliConfigured(env);
    // Until the official AliExpress API is connected, AliExpress items come from Google (normal links, no commission).
    const isAli = (m) => m.url && /aliexpress/i.test(`${m.store || ''} ${m.url}`);
    let aliFound = [];
    if (!apiReady) {
      aliFound = lensMatches.filter(isAli);
      if (aliFound.length < 4) {
        try {
          const g = await serp(
            { engine: 'google', q: `${productQuery} site:aliexpress.com`, gl, hl: 'en', num: 10 },
            env.SERPAPI_KEY
          );
          const fromOrganic = (g.organic_results || []).filter((o) => /aliexpress\./i.test(o.link || '')).map((o) => {
            const ext = o.rich_snippet?.top?.detected_extensions || {};
            return {
              title: o.title || 'Untitled product',
              store: 'AliExpress',
              price: num(ext.price),
              currency: null,
              priceText: ext.price != null ? String(ext.price) : null,
              rating: num(ext.rating),
              reviews: num(ext.reviews),
              delivery: null,
              image: safeUrl(o.thumbnail),
              url: safeUrl(o.link),
              matchType: 'Search result',
            };
          });
          aliFound = dedupe([...aliFound, ...fromOrganic]);
        } catch (e) {
          notes.push('Product search is temporarily unavailable.');
        }
      }
    }

    // LOCAL: stores in the user's country (AliExpress & similar are removed)
        const local = [];

    // BUDGET: AliExpress official affiliate API
    let budget = [];
    let aliexpressStatus = 'pending';
    if (!apiReady) {
      budget = rankTop(aliFound, 4);
      aliexpressStatus = 'google';
    } else {
      try {
        const ali = await searchAliExpress(env, productQuery, country);
        const good = ali.filter((p) => p.ratePct === null || p.ratePct >= 90);
        budget = rankTop(good.length ? good : ali, 4);
        aliexpressStatus = 'ok';
        if (!budget.length) notes.push('No AliExpress products found for this search.');
      } catch (e) {
        aliexpressStatus = 'error';
        notes.push('AliExpress is temporarily unavailable.');
      }
    }

    budget.forEach((m) => { m.delivery = 'Click “View deal” to see full delivery details'; });
    const bestDeal = pickBest([local, budget]);
    

    return json({ query: productQuery, country, aliOnly, local, budget, aliexpressStatus, bestDeal, notes });
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (/run out of searches|plan|limit|quota/i.test(msg)) {
      return json({ error: 'We have reached today’s search limit. Please try again later.' }, 429);
    }
    if (/invalid api key|api_key/i.test(msg)) {
      return json({ error: 'The search service key is not valid. The site owner needs to check it.' }, 500);
    }
    return json({ error: 'Something went wrong while searching. Please try again.' }, 500);
  }
}
