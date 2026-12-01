/**
 * Free, non-Google Postcode / Place -> 8-char Geohash resolver.
 *
 * Layered lookup order (100% free, zero Google APIs):
 * 1. Raw 5-8 char geohash or geohash.softeng.co URL -> normalized immediately (synchronous).
 * 2. UK postcode / outward code (e.g. "NW1 8AF", "E8 3RH", "SW1A", "M1"):
 *    a) Free open-data `postcodes.io` (ONS / Ordnance Survey Open Data, MIT, no API key)
 *    b) 100% offline built-in UK outcode & postcode area table fallback (works with zero internet)
 * 3. Place / street / international postcode (e.g. "Camden Lock", "Brighton", "10115 Berlin"):
 *    Free OpenStreetMap `Photon` geocoder (`photon.komoot.io`, no API key, no Google).
 */
import { encodeGeohash, decodeGeohashBounds, normalizeGeohash } from './localFirst.js'

const UK_FULL_POSTCODE_RE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/i
const UK_OUTCODE_RE = /^([A-Z]{1,2}\d[A-Z\d]?)$/i
const RAW_GEOHASH_RE = /^[0-9b-hjkmnp-z]{5,8}$/i

// Compact offline UK lookup table: [lat, lng, label]
// Covers every UK postcode area (AB-ZE) + all London districts (E/EC/N/NW/SE/SW/W/WC)
export const UK_OFFLINE_COORDS = {
  // Central & Inner London districts
  EC1: [51.5236, -0.1045, 'Clerkenwell / Islington'],
  EC2: [51.5194, -0.0856, 'Bishopsgate / Moorgate'],
  EC3: [51.5117, -0.0802, 'Fenchurch / Tower Hill'],
  EC4: [51.5136, -0.0983, 'St Paul’s / Fleet St'],
  WC1: [51.5229, -0.1235, 'Bloomsbury / Holborn'],
  WC2: [51.5129, -0.1243, 'Covent Garden / Strand'],
  W1: [51.5142, -0.1494, 'Soho / Mayfair / Fitzrovia'],
  W2: [51.5155, -0.1755, 'Paddington / Bayswater'],
  W3: [51.5094, -0.2683, 'Acton'],
  W4: [51.4915, -0.2649, 'Chiswick'],
  W5: [51.513, -0.3046, 'Ealing'],
  W6: [51.4927, -0.2248, 'Hammersmith'],
  W7: [51.5099, -0.3359, 'Hanwell'],
  W8: [51.501, -0.193, 'Kensington'],
  W9: [51.526, -0.189, 'Maida Vale'],
  W10: [51.5228, -0.2143, 'North Kensington'],
  W11: [51.5126, -0.2054, 'Notting Hill'],
  W12: [51.5064, -0.2286, 'Shepherd’s Bush'],
  W13: [51.5117, -0.3204, 'West Ealing'],
  W14: [51.4945, -0.209, 'West Kensington'],
  NW1: [51.5345, -0.1425, 'Camden / Regent’s Park'],
  NW2: [51.5596, -0.2185, 'Cricklewood / Willesden'],
  NW3: [51.5546, -0.1745, 'Hampstead / Belsize Park'],
  NW4: [51.5895, -0.227, 'Hendon'],
  NW5: [51.5529, -0.1456, 'Kentish Town'],
  NW6: [51.5449, -0.1965, 'Kilburn / West Hampstead'],
  NW7: [51.6152, -0.2442, 'Mill Hill'],
  NW8: [51.5326, -0.1726, 'St John’s Wood'],
  NW9: [51.5882, -0.2588, 'Colindale / Kingsbury'],
  NW10: [51.5382, -0.2462, 'Harlesden / Kensal Green'],
  NW11: [51.5764, -0.1972, 'Golders Green'],
  N1: [51.5387, -0.0996, 'Islington / King’s Cross'],
  N2: [51.5884, -0.1645, 'East Finchley'],
  N3: [51.6012, -0.1932, 'Finchley'],
  N4: [51.5681, -0.1072, 'Finsbury Park'],
  N5: [51.5544, -0.0987, 'Highbury'],
  N6: [51.5739, -0.1462, 'Highgate'],
  N7: [51.5545, -0.1167, 'Holloway'],
  N8: [51.5819, -0.1213, 'Crouch End / Hornsey'],
  N9: [51.6227, -0.0616, 'Lower Edmonton'],
  N10: [51.5917, -0.1445, 'Muswell Hill'],
  N11: [51.6149, -0.1394, 'New Southgate'],
  N12: [51.6156, -0.1753, 'North Finchley'],
  N13: [51.6186, -0.109, 'Palmers Green'],
  N14: [51.6352, -0.1304, 'Southgate'],
  N15: [51.5844, -0.0837, 'Seven Sisters'],
  N16: [51.5612, -0.0757, 'Stoke Newington'],
  N17: [51.5988, -0.0728, 'Tottenham'],
  N18: [51.6141, -0.0736, 'Upper Edmonton'],
  N19: [51.5656, -0.133, 'Archway / Upper Holloway'],
  N20: [51.6295, -0.1714, 'Whetstone'],
  N21: [51.6365, -0.0981, 'Winchmore Hill'],
  N22: [51.5993, -0.1112, 'Wood Green'],
  E1: [51.5177, -0.0645, 'Whitechapel / Shoreditch'],
  E2: [51.5293, -0.0628, 'Bethnal Green'],
  E3: [51.5284, -0.0258, 'Bow'],
  E4: [51.6258, -0.0046, 'Chingford'],
  E5: [51.5594, -0.0537, 'Clapton'],
  E6: [51.5312, 0.0535, 'East Ham'],
  E7: [51.5504, 0.0256, 'Forest Gate'],
  E8: [51.5453, -0.0621, 'Hackney / Dalston'],
  E9: [51.5449, -0.0405, 'Hackney Wick / Homerton'],
  E10: [51.5668, -0.0114, 'Leyton'],
  E11: [51.571, 0.0149, 'Leytonstone / Wanstead'],
  E12: [51.5542, 0.0528, 'Manor Park'],
  E13: [51.5281, 0.0247, 'Plaistow'],
  E14: [51.5067, -0.0155, 'Canary Wharf / Poplar'],
  E15: [51.5416, 0.0029, 'Stratford'],
  E16: [51.5091, 0.0329, 'Canning Town / Silvertown'],
  E17: [51.5882, -0.0199, 'Walthamstow'],
  E18: [51.5936, 0.0273, 'South Woodford'],
  E20: [51.5469, -0.0113, 'Olympic Park'],
  SE1: [51.5008, -0.0915, 'Southwark / Bermondsey / Waterloo'],
  SE2: [51.491, 0.1204, 'Abbey Wood'],
  SE3: [51.4718, 0.0185, 'Blackheath'],
  SE4: [51.4618, -0.0372, 'Brockley'],
  SE5: [51.4737, -0.0908, 'Camberwell'],
  SE6: [51.4414, -0.0165, 'Catford'],
  SE7: [51.4847, 0.0355, 'Charlton'],
  SE8: [51.4805, -0.0265, 'Deptford'],
  SE9: [51.446, 0.0563, 'Eltham'],
  SE10: [51.4826, -0.0077, 'Greenwich'],
  SE11: [51.4883, -0.1145, 'Kennington / Lambeth'],
  SE12: [51.4488, 0.0145, 'Lee / Grove Park'],
  SE13: [51.4622, -0.0116, 'Lewisham'],
  SE14: [51.4748, -0.0419, 'New Cross'],
  SE15: [51.4736, -0.0685, 'Peckham'],
  SE16: [51.4968, -0.0518, 'Rotherhithe / Surrey Quays'],
  SE17: [51.4887, -0.0928, 'Walworth'],
  SE18: [51.488, 0.0729, 'Woolwich'],
  SE19: [51.419, -0.0853, 'Crystal Palace'],
  SE20: [51.4126, -0.0574, 'Penge / Anerley'],
  SE21: [51.441, -0.0869, 'Dulwich'],
  SE22: [51.4547, -0.0749, 'East Dulwich'],
  SE23: [51.4408, -0.0537, 'Forest Hill'],
  SE24: [51.4533, -0.1009, 'Herne Hill'],
  SE25: [51.3999, -0.0751, 'South Norwood'],
  SE26: [51.427, -0.0533, 'Sydenham'],
  SE27: [51.4307, -0.1023, 'West Norwood'],
  SE28: [51.5008, 0.1112, 'Thamesmead'],
  SW1: [51.4975, -0.1357, 'Westminster / Pimlico / Belgravia'],
  SW2: [51.4526, -0.1204, 'Brixton'],
  SW3: [51.4892, -0.1656, 'Chelsea'],
  SW4: [51.4624, -0.1384, 'Clapham'],
  SW5: [51.4919, -0.1931, 'Earl’s Court'],
  SW6: [51.4763, -0.2007, 'Fulham'],
  SW7: [51.4946, -0.1759, 'South Kensington'],
  SW8: [51.4785, -0.1342, 'South Lambeth / Nine Elms'],
  SW9: [51.4682, -0.1135, 'Stockwell / Brixton'],
  SW10: [51.4835, -0.1835, 'West Brompton'],
  SW11: [51.468, -0.1683, 'Battersea'],
  SW12: [51.4437, -0.1518, 'Balham'],
  SW13: [51.4754, -0.2442, 'Barnes'],
  SW14: [51.4653, -0.2654, 'Mortlake / East Sheen'],
  SW15: [51.4613, -0.2248, 'Putney'],
  SW16: [51.4252, -0.128, 'Streatham'],
  SW17: [51.4288, -0.1669, 'Tooting'],
  SW18: [51.4545, -0.1935, 'Wandsworth'],
  SW19: [51.4214, -0.2064, 'Wimbledon'],
  SW20: [51.4094, -0.2286, 'Raynes Park'],

  // All UK Postcode Areas (AB - ZE) for 100% offline coverage nationwide
  AB: [57.1497, -2.0943, 'Aberdeen'],
  AL: [51.752, -0.336, 'St Albans'],
  B: [52.4862, -1.8904, 'Birmingham'],
  BA: [51.3758, -2.3599, 'Bath'],
  BB: [53.7488, -2.4822, 'Blackburn'],
  BD: [53.796, -1.7594, 'Bradford'],
  BH: [50.7192, -1.8808, 'Bournemouth'],
  BL: [53.578, -2.429, 'Bolton'],
  BN: [50.8225, -0.1372, 'Brighton'],
  BR: [51.406, 0.0152, 'Bromley'],
  BS: [51.4545, -2.5879, 'Bristol'],
  BT: [54.5973, -5.9301, 'Belfast'],
  CA: [54.8925, -2.9329, 'Carlisle'],
  CB: [52.2053, 0.1218, 'Cambridge'],
  CF: [51.4816, -3.1791, 'Cardiff'],
  CH: [53.193, -2.8931, 'Chester'],
  CM: [51.7356, 0.4685, 'Chelmsford'],
  CO: [51.8959, 0.8919, 'Colchester'],
  CR: [51.3762, -0.0982, 'Croydon'],
  CT: [51.2802, 1.0789, 'Canterbury'],
  CV: [52.4068, -1.5197, 'Coventry'],
  CW: [53.0997, -2.4419, 'Crewe'],
  DA: [51.4461, 0.2148, 'Dartford'],
  DD: [56.462, -2.9707, 'Dundee'],
  DE: [52.9225, -1.4746, 'Derby'],
  DG: [55.0709, -3.6051, 'Dumfries'],
  DH: [54.7753, -1.5849, 'Durham'],
  DL: [54.5236, -1.5597, 'Darlington'],
  DN: [53.5228, -1.1285, 'Doncaster'],
  DT: [50.7154, -2.4367, 'Dorchester'],
  DY: [52.5123, -2.0811, 'Dudley'],
  E: [51.5387, -0.03, 'East London'],
  EC: [51.517, -0.092, 'Central London'],
  EH: [55.9533, -3.1883, 'Edinburgh'],
  EN: [51.6522, -0.0808, 'Enfield'],
  EX: [50.7184, -3.5339, 'Exeter'],
  FK: [56.0019, -3.7839, 'Falkirk'],
  FY: [53.8175, -3.0357, 'Blackpool'],
  G: [55.8642, -4.2518, 'Glasgow'],
  GL: [51.8642, -2.2382, 'Gloucester'],
  GU: [51.2362, -0.5704, 'Guildford'],
  HA: [51.5806, -0.342, 'Harrow'],
  HD: [53.6458, -1.785, 'Huddersfield'],
  HG: [53.9921, -1.5418, 'Harrogate'],
  HP: [51.753, -0.469, 'Hemel Hempstead'],
  HR: [52.0565, -2.716, 'Hereford'],
  HS: [58.2094, -6.3849, 'Outer Hebrides'],
  HU: [53.7676, -0.3274, 'Hull'],
  HX: [53.7248, -1.8658, 'Halifax'],
  IG: [51.559, 0.0741, 'Ilford'],
  IP: [52.0567, 1.1482, 'Ipswich'],
  IV: [57.4778, -4.2247, 'Inverness'],
  KA: [55.6111, -4.4957, 'Kilmarnock'],
  KT: [51.4123, -0.3007, 'Kingston upon Thames'],
  KW: [58.4426, -3.0938, 'Kirkwall'],
  KY: [56.1107, -3.1674, 'Kirkcaldy'],
  L: [53.4084, -2.9916, 'Liverpool'],
  LA: [54.0466, -2.8007, 'Lancaster'],
  LD: [52.2414, -3.3792, 'Llandrindod Wells'],
  LE: [52.6369, -1.1398, 'Leicester'],
  LL: [53.3241, -3.8276, 'Llandudno'],
  LN: [53.2307, -0.5406, 'Lincoln'],
  LS: [53.8008, -1.5491, 'Leeds'],
  LU: [51.8787, -0.42, 'Luton'],
  M: [53.4808, -2.2426, 'Manchester'],
  ME: [51.3883, 0.5063, 'Medway'],
  MK: [52.0406, -0.7594, 'Milton Keynes'],
  ML: [55.7896, -3.9916, 'Motherwell'],
  N: [51.568, -0.11, 'North London'],
  NE: [54.9783, -1.6178, 'Newcastle upon Tyne'],
  NG: [52.9548, -1.1581, 'Nottingham'],
  NN: [52.2405, -0.9027, 'Northampton'],
  NP: [51.5842, -2.9977, 'Newport'],
  NR: [52.6309, 1.2974, 'Norwich'],
  NW: [51.55, -0.18, 'North West London'],
  OL: [53.5409, -2.1114, 'Oldham'],
  OX: [51.752, -1.2577, 'Oxford'],
  PA: [55.8456, -4.4239, 'Paisley'],
  PE: [52.5695, -0.2405, 'Peterborough'],
  PH: [56.395, -3.4308, 'Perth'],
  PL: [50.3755, -4.1427, 'Plymouth'],
  PO: [50.8198, -1.088, 'Portsmouth'],
  PR: [53.7632, -2.7031, 'Preston'],
  RG: [51.4543, -0.9781, 'Reading'],
  RH: [51.2405, -0.1684, 'Redhill / Reigate'],
  RM: [51.5768, 0.1801, 'Romford'],
  S: [53.3811, -1.4701, 'Sheffield'],
  SA: [51.6214, -3.9436, 'Swansea'],
  SE: [51.47, -0.05, 'South East London'],
  SG: [51.9022, -0.2026, 'Stevenage'],
  SK: [53.4106, -2.1575, 'Stockport'],
  SL: [51.5105, -0.595, 'Slough'],
  SM: [51.3618, -0.1945, 'Sutton'],
  SN: [51.5558, -1.7797, 'Swindon'],
  SO: [50.9097, -1.4044, 'Southampton'],
  SP: [51.0688, -1.7945, 'Salisbury'],
  SR: [54.9069, -1.3838, 'Sunderland'],
  SS: [51.5459, 0.7077, 'Southend-on-Sea'],
  ST: [53.0027, -2.1794, 'Stoke-on-Trent'],
  SW: [51.465, -0.165, 'South West London'],
  SY: [52.7073, -2.7553, 'Shrewsbury'],
  TA: [51.015, -3.1003, 'Taunton'],
  TD: [55.6177, -2.8058, 'Galashiels'],
  TF: [52.6784, -2.4453, 'Telford'],
  TN: [51.1324, 0.2637, 'Tunbridge Wells'],
  TQ: [50.4619, -3.5253, 'Torquay'],
  TR: [50.2632, -5.051, 'Truro'],
  TS: [54.5742, -1.235, 'Middlesbrough'],
  TW: [51.4461, -0.3315, 'Twickenham'],
  UB: [51.5465, -0.4787, 'Uxbridge'],
  W: [51.51, -0.2, 'West London'],
  WA: [53.39, -2.597, 'Warrington'],
  WC: [51.518, -0.124, 'Central London'],
  WD: [51.6565, -0.3903, 'Watford'],
  WF: [53.6833, -1.5059, 'Wakefield'],
  WN: [53.5451, -2.6325, 'Wigan'],
  WR: [52.1936, -2.2216, 'Worcester'],
  WS: [52.5862, -1.9829, 'Walsall'],
  WV: [52.587, -2.1288, 'Wolverhampton'],
  YO: [53.9591, -1.0815, 'York'],
  ZE: [60.1545, -1.1494, 'Lerwick']
}

export function isUkFullPostcode(input) {
  return UK_FULL_POSTCODE_RE.test(String(input || '').trim())
}

export function isUkOutcode(input) {
  return UK_OUTCODE_RE.test(String(input || '').trim())
}

export function isRawGeohashInput(input) {
  const s = String(input || '').trim()
  if (!s) return false
  if (/geohash\.softeng\.co/i.test(s)) return true
  if (/\s/.test(s)) return false
  if (isUkFullPostcode(s) || isUkOutcode(s)) return false
  return RAW_GEOHASH_RE.test(s)
}

export function normalizeUkPostcodeDisplay(input) {
  const s = String(input || '').trim().toUpperCase()
  const m = s.match(UK_FULL_POSTCODE_RE)
  if (m) return `${m[1]} ${m[2]}`
  return s
}

/**
 * 100% offline UK postcode / outcode -> 8-char geohash lookup using UK_OFFLINE_COORDS.
 */
export function lookupOfflineUkPostcode(input) {
  const raw = String(input || '').trim().toUpperCase()
  if (!raw) return null
  const fullMatch = raw.match(UK_FULL_POSTCODE_RE)
  const outcodeMatch = fullMatch ? fullMatch[1] : raw.match(UK_OUTCODE_RE)?.[1] || ''
  if (!outcodeMatch) return null

  // Try exact outcode first (e.g. NW1, E8, SW1), then without trailing letter (SW1A -> SW1), then area letters (NW, M, EH)
  const trimmedOutcode = outcodeMatch.replace(/[A-Z]$/, '')
  const areaLetters = outcodeMatch.replace(/\d.*$/, '')
  const matchKey =
    (UK_OFFLINE_COORDS[outcodeMatch] && outcodeMatch) ||
    (UK_OFFLINE_COORDS[trimmedOutcode] && trimmedOutcode) ||
    (UK_OFFLINE_COORDS[areaLetters] && areaLetters) ||
    ''

  if (!matchKey) return null
  const [lat, lng, areaName] = UK_OFFLINE_COORDS[matchKey]
  const geohash = encodeGeohash(lat, lng, 8)
  const displayCode = fullMatch ? `${fullMatch[1]} ${fullMatch[2]}` : outcodeMatch
  return {
    geohash,
    lat,
    lng,
    postcode: displayCode,
    label: `${displayCode} · ${areaName} (approx.)`,
    source: 'offline-uk'
  }
}

/**
 * Synchronous resolution (never touches the network):
 * - Raw geohashes pass straight through.
 * - UK postcodes resolve immediately via the built-in offline table.
 */
export function resolveLocationSync(rawInput) {
  const s = String(rawInput || '').trim()
  if (!s) return ''
  if (isRawGeohashInput(s)) {
    return normalizeGeohash(s, 8)
  }
  const offlineUk = lookupOfflineUkPostcode(s)
  return offlineUk ? offlineUk.geohash : ''
}

async function fetchJsonWithTimeout(url, fetchImpl, timeoutMs = 4000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const res = await fetchImpl(url, {
      ...(controller ? { signal: controller.signal } : {}),
      headers: { Accept: 'application/json' }
    })
    if (!res || !res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Resolve any user location input (UK postcode, outward code, town/place name,
 * international postcode, or raw geohash) to an 8-character geohash without Google or paid APIs.
 */
export async function resolveLocationInput(rawInput, options = {}) {
  const s = String(rawInput || '').trim()
  if (!s) return null

  // 1. Raw geohash or geohash.softeng.co URL (immediate, backwards-compatible)
  if (isRawGeohashInput(s)) {
    const geohash = normalizeGeohash(s, 8)
    if (!geohash) return null
    const bounds = decodeGeohashBounds(geohash)
    const hint = formatGeohashAreaHint(geohash)
    return {
      geohash,
      lat: bounds?.lat ?? null,
      lng: bounds?.lng ?? null,
      label: hint ? `${hint} (${geohash})` : geohash,
      source: 'geohash'
    }
  }

  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null)
  const offlineOnly = Boolean(options.offlineOnly)
  const isFullUk = isUkFullPostcode(s)
  const isOutUk = !isFullUk && isUkOutcode(s)

  // 2. UK postcode / outward code -> free postcodes.io (ONS Open Data), with 100% offline UK fallback
  if (isFullUk || isOutUk) {
    if (fetchImpl && !offlineOnly) {
      const compact = s.replace(/\s+/g, '').toUpperCase()
      const endpoint = isFullUk
        ? `https://api.postcodes.io/postcodes/${encodeURIComponent(compact)}`
        : `https://api.postcodes.io/outcodes/${encodeURIComponent(compact)}`
      const data = await fetchJsonWithTimeout(endpoint, fetchImpl, options.timeoutMs || 4000)
      const r = data && data.status === 200 ? data.result : null
      if (r && Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude))) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        const geohash = encodeGeohash(lat, lng, 8)
        const area =
          (Array.isArray(r.admin_district) ? r.admin_district[0] : r.admin_district) ||
          r.parish ||
          r.region ||
          ''
        const postcode = r.postcode || r.outcode || normalizeUkPostcodeDisplay(s)
        return {
          geohash,
          lat,
          lng,
          postcode,
          label: area ? `${postcode} · ${area}` : postcode,
          source: 'postcodes.io'
        }
      }
    }
    return lookupOfflineUkPostcode(s)
  }

  // 3. Global town / street / non-UK postcode -> free OpenStreetMap Photon (no Google, no API key)
  if (fetchImpl && !offlineOnly) {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(s)}&limit=1`
    const data = await fetchJsonWithTimeout(url, fetchImpl, options.timeoutMs || 4000)
    const feat = data && Array.isArray(data.features) ? data.features[0] : null
    const coords = feat?.geometry?.coordinates
    if (
      Array.isArray(coords) &&
      coords.length >= 2 &&
      Number.isFinite(Number(coords[0])) &&
      Number.isFinite(Number(coords[1]))
    ) {
      const lng = Number(coords[0])
      const lat = Number(coords[1])
      const geohash = encodeGeohash(lat, lng, 8)
      const props = feat.properties || {}
      const parts = [props.name, props.postcode, props.city || props.county, props.country].filter(
        Boolean
      )
      return {
        geohash,
        lat,
        lng,
        label: parts.slice(0, 2).join(' · ') || s,
        source: 'photon'
      }
    }
  }

  return null
}

/**
 * Reverse-look up a friendly UK area/outcode hint for any stored geohash using the offline table.
 * Returns empty string if no UK area is within ~25 km.
 */
export function formatGeohashAreaHint(geohash) {
  const clean = normalizeGeohash(geohash, 8)
  if (clean.length < 4) return ''
  const b = decodeGeohashBounds(clean)
  if (!b) return ''
  let bestKey = ''
  let bestLabel = ''
  let bestDistSq = Infinity
  for (const [code, [lat, lng, name]] of Object.entries(UK_OFFLINE_COORDS)) {
    // Prefer specific outcodes (with digits) over broad area entries on close ties
    const dLat = b.lat - lat
    const dLng = (b.lng - lng) * Math.cos((b.lat * Math.PI) / 180)
    const distSq = dLat * dLat + dLng * dLng
    const weighted = /\d/.test(code) ? distSq * 0.85 : distSq
    if (weighted < bestDistSq) {
      bestDistSq = weighted
      bestKey = code
      bestLabel = name
    }
  }
  // ~0.22 degrees ≈ 25 km
  if (bestDistSq > 0.22 * 0.22 || !bestKey) return ''
  return `${bestKey} · ${bestLabel}`
}
