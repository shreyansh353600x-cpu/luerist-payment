// Free address lookup: OpenStreetMap Photon for search-as-you-type and India Post for PIN codes. No API keys, results cached.
import { one, q, bad } from '../db';

const UA = 'LUERIST-ERP/1.0 (contact@luerist.in)';
const hits = new Map<string, { n: number; t: number }>();

function limit(ip: string, max = 60) {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000) { hits.set(ip, { n: 1, t: now }); return; }
  h.n += 1;
  if (h.n > max) throw bad('Too many address searches — wait a minute');
}

async function cached<T>(key: string, days: number, fn: () => Promise<T>): Promise<T> {
  const hit = await one<any>(`select value from geo_cache where key = $1 and created_at > now() - ($2 || ' days')::interval`, [key, String(days)]).catch(() => null);
  if (hit) return hit.value;
  const v = await fn();
  await q(`insert into geo_cache(key, value) values ($1,$2) on conflict (key) do update set value = $2, created_at = now()`, [key, JSON.stringify(v)]).catch(() => null);
  return v;
}

async function getJson(url: string, ms = 6000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

const STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'];

function normState(s: string | undefined) {
  if (!s) return null;
  if (/delhi/i.test(s)) return 'Delhi';
  const m = STATES.find((x) => x.toLowerCase() === s.toLowerCase());
  return m || s;
}

export async function searchAddress(query: string, ip: string) {
  const qy = String(query || '').trim().replace(/\s+/g, ' ');
  if (qy.length < 3) return [];
  if (qy.length > 120) throw bad('Search text is too long');
  limit(ip);
  if (/^\d{6}$/.test(qy)) {
    const p = await pincode(qy, ip, true);
    return p.places.map((x: any) => ({ label: `${x.name}, ${x.district}, ${x.state} ${qy}`, line: x.name, city: x.district, state: x.state, pincode: qy, source: 'India Post' }));
  }
  return cached(`s:${qy.toLowerCase()}`, 30, async () => {
    // bounding box of India keeps results local
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(qy)}&limit=7&lang=en&bbox=68.1,6.5,97.4,35.7`;
    let j: any;
    try {
      j = await getJson(url);
    } catch {
      return [];
    }
    return (j.features || [])
      .filter((f: any) => !f.properties?.countrycode || f.properties.countrycode === 'IN')
      .map((f: any) => {
        const p = f.properties || {};
        const line = [p.housenumber, p.name !== p.street ? p.name : null, p.street, p.locality, p.district].filter(Boolean).filter((v: any, i: number, a: any[]) => a.indexOf(v) === i).join(', ');
        const city = p.city || p.county || p.district || null;
        const state = normState(p.state);
        return {
          label: [line || p.name, city, state, p.postcode].filter(Boolean).join(', '),
          line: line || p.name || '', city, state, pincode: p.postcode && /^\d{6}$/.test(String(p.postcode).replace(/\s/g, '')) ? String(p.postcode).replace(/\s/g, '') : null,
          lat: f.geometry?.coordinates?.[1], lon: f.geometry?.coordinates?.[0], source: 'OpenStreetMap',
        };
      });
  });
}

export async function pincode(pin: string, ip: string, skipLimit = false) {
  if (!/^\d{6}$/.test(String(pin))) throw bad('PIN code must be 6 digits');
  if (!skipLimit) limit(ip);
  return cached(`p:${pin}`, 180, async () => {
    let j: any;
    try {
      j = await getJson(`https://api.postalpincode.in/pincode/${pin}`);
    } catch {
      return { pincode: pin, found: false, places: [] };
    }
    const r = Array.isArray(j) ? j[0] : null;
    const offices = r?.Status === 'Success' ? r.PostOffice || [] : [];
    const places = offices.map((o: any) => ({ name: o.Name, district: o.District, state: normState(o.State), block: o.Block, type: o.BranchType }));
    return { pincode: pin, found: places.length > 0, city: places[0]?.district || null, state: places[0]?.state || null, places };
  });
}
