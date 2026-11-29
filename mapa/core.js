/*
 * Núcleo de cálculo del mapa de manzanas y lotes (sin DOM, se puede probar aparte).
 * - Lee mosaicos vectoriales (Mapbox Vector Tiles) de OpenStreetMap.
 * - Calcula manzanas restando al terreno las calles (cada una con su ancho) usando Clipper.
 * - Lotes/construcciones, numeración, UTM y lectura de coordenadas escritas.
 * Requiere ClipperLib (vendor/clipper.min.js).
 */
(function (root) {
'use strict';
var EXT = 4096, TZ = 14, N = Math.pow(2, TZ) * EXT;      // "unidades globales": píxeles de mosaico z14 con extensión 4096
var SCALE = 4;                                             // precisión para Clipper (≈15 cm)
var D2R = Math.PI / 180, MPU0 = 2 * Math.PI * 6378137 / N;

function llToG(lat, lng) { var s = Math.sin(lat * D2R); return [(lng + 180) / 360 * N, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N]; }
function gToLL(x, y) { var n = Math.PI - 2 * Math.PI * y / N; return [Math.atan(Math.sinh(n)) / D2R, x / N * 360 - 180]; }
function mpuAt(gy) { return MPU0 * Math.cos(gToLL(0, gy)[0] * D2R); }   // metros reales por unidad global
function tileOf(lat, lng, z) { var g = llToG(lat, lng), f = EXT * Math.pow(2, TZ - z); return [Math.floor(g[0] / f), Math.floor(g[1] / f)]; }

/* ---------- geometría plana ---------- */
/* área con signo; se calcula respecto al primer vértice para no perder precisión con coordenadas grandes */
function area(p) { var s = 0, n = p.length, ox = n ? p[0][0] : 0, oy = n ? p[0][1] : 0; for (var i = 0; i < n; i++) { var a = p[i], b = p[(i + 1) % n]; s += (a[0] - ox) * (b[1] - oy) - (b[0] - ox) * (a[1] - oy); } return s / 2; }
function perim(p) { var s = 0, n = p.length; for (var i = 0; i < n; i++) { var a = p[i], b = p[(i + 1) % n]; s += Math.hypot(a[0] - b[0], a[1] - b[1]); } return s; }
function pip(x, y, p) {
  var ins = false;
  for (var i = 0, j = p.length - 1; i < p.length; j = i++) {
    var xi = p[i][0], yi = p[i][1], xj = p[j][0], yj = p[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function labelPoint(p0) {
  if (!p0.length) return [0, 0];
  var ox = p0[0][0], oy = p0[0][1], p = p0.map(function (q) { return [q[0] - ox, q[1] - oy]; }), r = labelPointLocal(p);
  return [r[0] + ox, r[1] + oy];
}
function labelPointLocal(p) {
  var A = area(p), cx = 0, cy = 0, n = p.length;
  for (var i = 0; i < n; i++) { var a = p[i], b = p[(i + 1) % n], f = a[0] * b[1] - b[0] * a[1]; cx += (a[0] + b[0]) * f; cy += (a[1] + b[1]) * f; }
  var c = A ? [cx / (6 * A), cy / (6 * A)] : p[0];
  if (pip(c[0], c[1], p)) return c;
  var xs = [];
  for (var j = 0; j < n; j++) {
    var u = p[j], v = p[(j + 1) % n];
    if ((u[1] > c[1]) !== (v[1] > c[1])) xs.push(u[0] + (c[1] - u[1]) * (v[0] - u[0]) / (v[1] - u[1]));
  }
  xs.sort(function (x, y) { return x - y; });
  var best = null, bw = -1;
  for (var k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > bw) { bw = xs[k + 1] - xs[k]; best = [(xs[k] + xs[k + 1]) / 2, c[1]]; }
  return best || c;
}
function segDist(px, py, ax, ay, bx, by) {
  var vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy, t = L ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / L)) : 0;
  return Math.hypot(px - ax - t * vx, py - ay - t * vy);
}

/* ---------- lector de Mapbox Vector Tiles (protobuf) ---------- */
var TD = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
function Pbf(b) { this.b = b; this.pos = 0; }
Pbf.prototype.varint = function () { var b = this.b, r = 0, s = 1, c; do { c = b[this.pos++]; r += (c & 0x7f) * s; s *= 128; } while (c >= 0x80); return r; };
Pbf.prototype.svarint = function () { var n = this.varint(); return n % 2 === 1 ? (n + 1) / -2 : n / 2; };
Pbf.prototype.str = function () { var n = this.varint(), s = TD.decode(this.b.subarray(this.pos, this.pos + n)); this.pos += n; return s; };
Pbf.prototype.skip = function (wt) { if (wt === 0) this.varint(); else if (wt === 1) this.pos += 8; else if (wt === 2) this.pos += this.varint(); else if (wt === 5) this.pos += 4; else throw new Error('protobuf inválido'); };
function readValue(p, end) {
  var v = null;
  while (p.pos < end) {
    var t = p.varint(), f = t >> 3;
    if (f === 1) v = p.str();
    else if (f === 2) { v = new DataView(p.b.buffer, p.b.byteOffset + p.pos, 4).getFloat32(0, true); p.pos += 4; }
    else if (f === 3) { v = new DataView(p.b.buffer, p.b.byteOffset + p.pos, 8).getFloat64(0, true); p.pos += 8; }
    else if (f === 4 || f === 5) v = p.varint();
    else if (f === 6) v = p.svarint();
    else if (f === 7) v = !!p.varint();
    else p.skip(t & 7);
  }
  p.pos = end; return v;
}
/* devuelve { nombreCapa: {extent, features:[{type, tags, rings:[[[x,y]...]]}]} } solo para las capas pedidas */
function decodeMVT(u8, want) {
  var p = new Pbf(u8), out = {};
  while (p.pos < u8.length) {
    var t = p.varint();
    if ((t >> 3) === 3 && (t & 7) === 2) { var len = p.varint(), end = p.pos + len, L = readLayer(p, end, want); if (L) out[L.name] = L; p.pos = end; }
    else p.skip(t & 7);
  }
  return out;
}
function readLayer(p, end, want) {
  var name = null, extent = 4096, keys = [], vals = [], franges = [];
  while (p.pos < end) {
    var t = p.varint(), f = t >> 3;
    if (f === 1) { name = p.str(); if (want && !want[name]) return null; }
    else if (f === 2) { var fl = p.varint(); franges.push(p.pos, p.pos + fl); p.pos += fl; }
    else if (f === 3) keys.push(p.str());
    else if (f === 4) { var vl = p.varint(); vals.push(readValue(p, p.pos + vl)); }
    else if (f === 5) extent = p.varint();
    else p.skip(t & 7);
  }
  if (name == null || (want && !want[name])) return null;
  var feats = [];
  for (var i = 0; i < franges.length; i += 2) {
    p.pos = franges[i]; var fend = franges[i + 1], type = 0, tags = {}, g0 = -1, g1 = -1;
    while (p.pos < fend) {
      var ft = p.varint(), ff = ft >> 3;
      if (ff === 2) { var te = p.varint() + p.pos; while (p.pos < te) { var k = p.varint(), v = p.varint(); tags[keys[k]] = vals[v]; } }
      else if (ff === 3) type = p.varint();
      else if (ff === 4) { var gl = p.varint(); g0 = p.pos; g1 = p.pos + gl; p.pos = g1; }
      else p.skip(ft & 7);
    }
    if (g0 < 0) continue;
    p.pos = g0; var x = 0, y = 0, rings = [], ring = null, cmd = 0, cnt = 0;
    while (p.pos < g1) {
      if (!cnt) { var ci = p.varint(); cmd = ci & 7; cnt = ci >> 3; if (!cnt) continue; }
      cnt--;
      if (cmd === 1 || cmd === 2) { x += p.svarint(); y += p.svarint(); if (cmd === 1 || !ring) { ring = []; rings.push(ring); } ring.push([x, y]); }
      else if (cmd === 7) { if (ring && ring.length) ring.push([ring[0][0], ring[0][1]]); }
    }
    feats.push({ type: type, tags: tags, rings: rings });
  }
  return { name: name, extent: extent, features: feats };
}

/* ---------- ancho de cada vía: distancia del eje al borde de la manzana (vereda incluida), en metros ---------- */
function hwKind(kind, oneway, link) {
  if (link) return 5;
  switch (kind) {
    case 'motorway': case 'trunk': return oneway ? 9 : 15;
    case 'primary': return oneway ? 8 : 12;
    case 'secondary': return oneway ? 7 : 10;
    case 'tertiary': return oneway ? 6 : 8;
    case 'residential': return 6;
    case 'service': return 3.5;
    case 'pedestrian': return 3;
    case 'footway': return 1.5;
    case 'rail': return 5;
    case 'river': return 10;
    case 'canal': return 4;
  }
  return 0;
}
var MAJOR_RE = /^(motorway|trunk|primary|secondary|tertiary)$/;
/* esquema OpenMapTiles (OpenFreeMap) */
function kindOMT(t) {
  if (t.brunnel === 'tunnel') return null;
  var c = t['class'], s = t.subclass;
  if (MAJOR_RE.test(c)) return c;
  if (c === 'minor' || c === 'busway') return 'residential';
  if (c === 'path' && s === 'pedestrian') return 'pedestrian';
  if (c === 'path' && /^(footway|path|steps)$/.test(s || '')) return 'footway';
  if (c === 'service' && !/^(driveway|parking_aisle|drive-through)$/.test(t.service || '')) return 'service';
  if (c === 'rail' && /^(rail|light_rail|tram|narrow_gauge)$/.test(s || 'rail')) return 'rail';
  return null;
}
/* esquema Shortbread (VersaTiles) */
function kindSB(t) {
  if (t.tunnel === true || t.tunnel === 1 || t.tunnel === 'yes') return null;
  var k = t.kind;
  if (MAJOR_RE.test(k)) return k;
  if (/^(unclassified|residential|living_street|road|busway)$/.test(k)) return 'residential';
  if (k === 'pedestrian') return 'pedestrian';
  if (/^(footway|path|steps)$/.test(k)) return 'footway';
  if (k === 'service' && !/^(driveway|parking_aisle|drive-through)$/.test(t.service || '')) return 'service';
  if (/^(rail|light_rail|tram|narrow_gauge)$/.test(k)) return 'rail';
  return null;
}
function truthy(v) { return v === true || v === 1 || v === '1' || v === 'yes' || v === 'true' || v === -1; }

/* Convierte un mosaico vectorial z14 en datos normalizados (coordenadas globales). */
function extractTile(layers, tx, ty) {
  var out = { roads: [], minor: [], names: [], water: [], bld: [], nums: [], rect: [tx * EXT, ty * EXT, (tx + 1) * EXT, (ty + 1) * EXT] };
  var omt = !!(layers.transportation || layers.building || layers.water);
  function G(L) { var f = EXT / (L.extent || 4096), ox = tx * EXT, oy = ty * EXT; return function (pt) { return [ox + pt[0] * f, oy + pt[1] * f]; }; }
  var Lr = layers[omt ? 'transportation' : 'streets'];
  if (Lr) { var g = G(Lr); Lr.features.forEach(function (ft) {
    if (ft.type !== 2) return;
    var t = ft.tags, kind = omt ? kindOMT(t) : kindSB(t); if (!kind) return;
    var hw = hwKind(kind, truthy(t.oneway), omt ? t.ramp === 1 : truthy(t.link));
    var dest = (kind === 'footway' || kind === 'service') ? out.minor : out.roads;   // pasajes y vías de servicio: solo si dividen bien
    ft.rings.forEach(function (r) { if (r.length > 1) dest.push({ p: r.map(g), hw: hw, major1: MAJOR_RE.test(kind) && truthy(t.oneway) }); });
  }); }
  var Ln = layers[omt ? 'transportation_name' : 'street_labels'];
  if (Ln) { var gn = G(Ln); Ln.features.forEach(function (ft) {
    var t = ft.tags, nm = t['name:es'] || t.name || t['name:latin']; if (ft.type !== 2 || !nm) return;
    var kind = omt ? (MAJOR_RE.test(t['class']) ? t['class'] : 'residential') : (MAJOR_RE.test(t.kind) ? t.kind : 'residential');
    ft.rings.forEach(function (r) { if (r.length > 1) out.names.push({ p: r.map(gn), name: nm, hw: hwKind(kind, false, false) }); });
  }); }
  var Lw = layers[omt ? 'waterway' : 'water_lines'];
  if (Lw) { var gw = G(Lw); Lw.features.forEach(function (ft) {
    var t = ft.tags, k = omt ? t['class'] : t.kind; if (ft.type !== 2 || !/^(river|canal)$/.test(k) || t.brunnel === 'tunnel' || truthy(t.tunnel)) return;
    ft.rings.forEach(function (r) { if (r.length > 1) out.roads.push({ p: r.map(gw), hw: hwKind(k), major1: false }); });
  }); }
  var Lwp = layers[omt ? 'water' : 'water_polygons'];
  if (Lwp) { var gp = G(Lwp); Lwp.features.forEach(function (ft) { if (ft.type === 3) ft.rings.forEach(function (r) { if (r.length > 3) out.water.push(r.map(gp)); }); }); }
  var Lb = layers[omt ? 'building' : 'buildings'];
  if (Lb) { var gb = G(Lb); Lb.features.forEach(function (ft) {
    if (ft.type !== 3) return;
    var poly = null;
    ft.rings.forEach(function (r) {
      if (r.length < 4) return;
      var a = area(r);
      if (a > 0) { poly = [r.map(gb)]; out.bld.push(poly); } else if (poly) poly.push(r.map(gb));
    });
  }); }
  var La = layers[omt ? 'housenumber' : 'addresses'];
  if (La) { var ga = G(La); La.features.forEach(function (ft) {
    var n = ft.tags.housenumber; if (ft.type !== 1 || n == null || n === '') return;
    ft.rings.forEach(function (r) { r.forEach(function (pt) { var q = ga(pt); out.nums.push({ g: q, num: String(n) }); }); });
  }); }
  return out;
}
var VT_LAYERS = { transportation: 1, transportation_name: 1, building: 1, housenumber: 1, waterway: 1, water: 1,
  streets: 1, street_labels: 1, buildings: 1, addresses: 1, water_lines: 1, water_polygons: 1 };

/* ---------- reglas para datos de Overpass (etiquetas OSM) ---------- */
function acceptWay(t) {
  if (!t) return false;
  if (t.area === 'yes') return false;
  if (t.tunnel && t.tunnel !== 'no') return false;
  if (t.covered === 'yes' || t.indoor === 'yes') return false;
  var h = t.highway;
  if (h) {
    if (/^(proposed|construction|platform|bus_stop|corridor|elevator|raceway|abandoned|disused|razed|rest_area|services)$/.test(h)) return false;
    if (h === 'service' && (!t.name || /^(driveway|parking_aisle|drive-through|emergency_access)$/.test(t.service || ''))) return false;
    if (/^(footway|path|steps|cycleway|bridleway|track)$/.test(h)) {
      if (/^(sidewalk|crossing|access_aisle|traffic_island)$/.test(t.footway || '')) return false;
      return !!t.name;
    }
    return true;
  }
  if (t.railway) return /^(rail|light_rail|tram|narrow_gauge)$/.test(t.railway);
  if (t.waterway) return /^(river|canal)$/.test(t.waterway);
  return false;
}
function halfWidth(t) {
  var w = parseFloat(String(t.width || '').replace(',', '.'));
  if (w > 2 && w < 80) return Math.min(25, w / 2 + 2);
  if (t.railway) return 5;
  if (t.waterway) return hwKind(t.waterway);
  var h = t.highway || '', ow = t.oneway === 'yes' || t.oneway === '1' || t.oneway === '-1' || t.junction === 'roundabout';
  if (/_link$/.test(h)) return 5;
  if (MAJOR_RE.test(h)) return hwKind(h, ow, false);
  if (/^(residential|unclassified|road|living_street)$/.test(h)) return 6;
  if (h === 'service') return 4;
  if (h === 'pedestrian') return 3;
  return 1.5;
}
/* datos Overpass (elementos ya compactados) de un área -> mismos datos normalizados que un mosaico vectorial */
function extractOverpass(els, rect) {
  var out = { roads: [], names: [], water: [], bld: [], nums: [], lots: null, rect: rect }, nodes = new Map();
  els.forEach(function (e) { if (e.type === 'node' && !e.tags) nodes.set(e.id, e); });
  els.forEach(function (e) {
    if (e.type !== 'way' || !e.nodes || !acceptWay(e.tags)) return;
    var p = []; e.nodes.forEach(function (id) { var n = nodes.get(id); if (n) p.push(llToG(n.lat, n.lon)); });
    if (p.length < 2) return;
    var t = e.tags, hw = halfWidth(t), nm = t.name || t['name:es'] || t.ref;
    out.roads.push({ p: p, hw: hw, major1: MAJOR_RE.test(t.highway || '') && /^(yes|1|-1)$/.test(t.oneway || '') });
    if (nm) out.names.push({ p: p, name: nm, hw: hw });
  });
  return out;
}

/* ---------- MANZANAS: terreno menos calles ---------- */
function buildBlocks(src, opt) {
  opt = opt || {};
  var CL = root.ClipperLib; if (!CL) throw new Error('Falta ClipperLib');
  var rects = src.rects || []; if (!rects.length) return [];
  var ox = Infinity, oy = Infinity, mxy = -Infinity;
  rects.forEach(function (r) { ox = Math.min(ox, r[0]); oy = Math.min(oy, r[1]); mxy = Math.max(mxy, r[3]); });
  var mpu = mpuAt((oy + mxy) / 2), upm = SCALE / mpu;                       // unidades de Clipper por metro
  function S(pt) { return { X: Math.round((pt[0] - ox) * SCALE), Y: Math.round((pt[1] - oy) * SCALE) }; }
  var PT = CL.PolyType, FT = CL.PolyFillType.pftNonZero;

  var cu = new CL.Clipper(), region = new CL.Paths();
  cu.AddPaths(rects.map(function (r) { return [S([r[0], r[1]]), S([r[2], r[1]]), S([r[2], r[3]]), S([r[0], r[3]])]; }), PT.ptSubject, true);
  cu.Execute(CL.ClipType.ctUnion, region, FT, FT);

  var c = new CL.Clipper(), groups = {};
  c.AddPaths(region, PT.ptSubject, true);
  (src.roads || []).forEach(function (r) { if (r.hw > 0 && r.p.length > 1) (groups[r.hw] = groups[r.hw] || []).push(r.p.map(S)); });
  Object.keys(groups).forEach(function (hw) {
    var co = new CL.ClipperOffset(2, 0.25 * upm), sol = new CL.Paths();
    co.AddPaths(groups[hw], CL.JoinType.jtRound, CL.EndType.etOpenRound);
    co.Execute(sol, +hw * upm);
    c.AddPaths(sol, PT.ptClip, true);
  });
  if (src.water && src.water.length) c.AddPaths(src.water.map(function (r) { return r.map(S); }), PT.ptClip, true);
  var tree = new CL.PolyTree();
  c.Execute(CL.ClipType.ctDifference, tree, FT, FT);
  var ex = CL.JS.PolyTreeToExPolygons(tree);

  // segmentos del borde de la zona cargada (las manzanas que lo tocan están incompletas)
  var edge = [];
  region.forEach(function (r) { for (var i = 0; i < r.length; i++) { var a = r[i], b = r[(i + 1) % r.length]; edge.push([a.X, a.Y, b.X, b.Y]); } });
  function touchesEdge(path) {
    for (var i = 0; i < path.length; i++) for (var j = 0; j < edge.length; j++) {
      var e = edge[j]; if (segDist(path[i].X, path[i].Y, e[0], e[1], e[2], e[3]) < 2) return true;
    }
    return false;
  }
  // índice de nombres de calles
  var cell = 60 * upm, grid = new Map();
  (src.names || []).forEach(function (n) {
    var q = n.p.map(S);
    for (var i = 1; i < q.length; i++) {
      var a = q[i - 1], b = q[i], s = [a.X, a.Y, b.X, b.Y, n.name, n.hw * upm];
      var x0 = Math.floor(Math.min(a.X, b.X) / cell), x1 = Math.floor(Math.max(a.X, b.X) / cell), y0 = Math.floor(Math.min(a.Y, b.Y) / cell), y1 = Math.floor(Math.max(a.Y, b.Y) / cell);
      for (var gx = x0; gx <= x1; gx++) for (var gy = y0; gy <= y1; gy++) { var k = gx + ',' + gy, l = grid.get(k); if (!l) grid.set(k, l = []); l.push(s); }
    }
  });
  function nearestName(x, y) {
    var gx = Math.floor(x / cell), gy = Math.floor(y / cell), best = null, bd = Infinity;
    for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
      var l = grid.get((gx + i) + ',' + (gy + j)); if (!l) continue;
      for (var k = 0; k < l.length; k++) { var s = l[k], d = segDist(x, y, s[0], s[1], s[2], s[3]); if (d < s[5] + 5 * upm && d < bd) { bd = d; best = s[4]; } }
    }
    return best;
  }

  var blocks = [], minA = opt.minArea || 40, maxA = opt.maxArea || 600000;
  ex.forEach(function (e) {
    var o = CL.JS.Lighten(e.outer, 0.3 * upm); if (!o || o.length < 3) return;
    if (touchesEdge(o)) return;
    var P = o.map(function (q) { return [q.X, q.Y]; });
    var holes = (e.holes || []).map(function (h) { return CL.JS.Lighten(h, 0.3 * upm); }).filter(function (h) { return h && h.length >= 3; })
      .map(function (h) { return h.map(function (q) { return [q.X, q.Y]; }); });
    var A = Math.abs(area(P)); holes.forEach(function (h) { A -= Math.abs(area(h)); });
    A /= upm * upm;
    var Pm = perim(P) / upm;
    if (A < minA || A > maxA || 2 * A / Pm < 4) return;
    var streets = new Map();
    for (var i = 0; i < P.length; i++) {
      var a = P[i], b = P[(i + 1) % P.length], L = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (L < 0.5 * upm) continue;
      var nm = nearestName((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      if (nm) streets.set(nm, (streets.get(nm) || 0) + L / upm);
    }
    var toLL = function (q) { return gToLL(q[0] / SCALE + ox, q[1] / SCALE + oy); };
    var ring = P.map(toLL), bb = [90, 180, -90, -180];
    ring.forEach(function (c2) { if (c2[0] < bb[0]) bb[0] = c2[0]; if (c2[1] < bb[1]) bb[1] = c2[1]; if (c2[0] > bb[2]) bb[2] = c2[0]; if (c2[1] > bb[3]) bb[3] = c2[1]; });
    var st = []; streets.forEach(function (len, name) { if (len >= 3) st.push({ name: name, len: len }); });
    st.sort(function (x, y) { return y.len - x.len; });
    blocks.push({ ring: ring, holes: holes.map(function (h) { return h.map(toLL); }), area: A, perimeter: Pm, streets: st, label: toLL(labelPoint(P)), bb: bb });
  });
  return blocks;
}


/* Divide una manzana con pasajes o vías de servicio SOLO si todos los pedazos parecen manzanas de verdad
   (evita pedacitos falsos por estacionamientos o caminos de parques). */
function refineBlocks(main, all, opt) {
  opt = opt || {};
  var minA = opt.minArea || 500, minT = opt.minThick || 9, cell = 0.002, grid = new Map(), subs = main.map(function () { return []; });
  main.forEach(function (b, i) {
    for (var a = Math.floor(b.bb[0] / cell); a <= Math.floor(b.bb[2] / cell); a++) for (var o = Math.floor(b.bb[1] / cell); o <= Math.floor(b.bb[3] / cell); o++) {
      var k = a + ',' + o, l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i);
    }
  });
  all.forEach(function (s) {
    var c = s.label, cand = grid.get(Math.floor(c[0] / cell) + ',' + Math.floor(c[1] / cell)) || [];
    for (var j = 0; j < cand.length; j++) {
      var b = main[cand[j]];
      if (c[0] < b.bb[0] || c[0] > b.bb[2] || c[1] < b.bb[1] || c[1] > b.bb[3] || !pointInRingLL(c[0], c[1], b.ring)) continue;
      subs[cand[j]].push(s); break;
    }
  });
  var out = [];
  main.forEach(function (b, i) {
    var ss = subs[i], sum = 0;
    ss.forEach(function (s) { sum += s.area; });
    var ok = ss.length >= 2 && sum >= 0.6 * b.area && ss.every(function (s) { return s.area >= minA && 2 * s.area / s.perimeter >= minT; });
    if (ok) out.push.apply(out, ss); else out.push(b);
  });
  return out;
}



/* ---------- MANZANAS DESDE LAS CASAS (donde las calles no están dibujadas) ----------
   Se juntan las construcciones que están a menos de 2·R metros (cierre morfológico: crecer R y encoger R);
   los espacios más anchos (calles y trochas sin dibujar) quedan como separación. Se respetan las calles dibujadas. */
function clusterBlocks(rings, src, opt) {
  opt = opt || {};
  var CL = root.ClipperLib; if (!CL || !rings || !rings.length) return [];
  var rects = src.rects || []; if (!rects.length) return [];
  var R = opt.radius || 3, ox = Infinity, oy = Infinity, mxy = -Infinity;
  rects.forEach(function (r) { ox = Math.min(ox, r[0]); oy = Math.min(oy, r[1]); mxy = Math.max(mxy, r[3]); });
  var mpu = mpuAt((oy + mxy) / 2), upm = SCALE / mpu;
  function S(pt) { return { X: Math.round((pt[0] - ox) * SCALE), Y: Math.round((pt[1] - oy) * SCALE) }; }
  var PT = CL.PolyType, FT = CL.PolyFillType.pftNonZero;
  var bp = rings.map(function (r) { return r.map(function (c) { return S(llToG(c[0], c[1])); }); }).filter(function (r) { return r.length >= 3; });
  var grown = new CL.Paths(), closed = new CL.Paths();
  var co = new CL.ClipperOffset(2, 0.25 * upm); co.AddPaths(bp, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); co.Execute(grown, R * upm);
  var co2 = new CL.ClipperOffset(2, 0.25 * upm); co2.AddPaths(grown, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); co2.Execute(closed, -R * upm);
  // región menos calles dibujadas (con su ancho) y agua
  var cu = new CL.Clipper(), region = new CL.Paths();
  cu.AddPaths(rects.map(function (r) { return [S([r[0], r[1]]), S([r[2], r[1]]), S([r[2], r[3]]), S([r[0], r[3]])]; }), PT.ptSubject, true);
  cu.Execute(CL.ClipType.ctUnion, region, FT, FT);
  var c = new CL.Clipper(); c.AddPaths(closed, PT.ptSubject, true);
  var groups = {};
  (src.roads || []).concat(src.minorRoads || []).forEach(function (r) { if (r.hw > 0 && r.p.length > 1) (groups[r.hw] = groups[r.hw] || []).push(r.p.map(S)); });
  Object.keys(groups).forEach(function (hw) {
    var o = new CL.ClipperOffset(2, 0.25 * upm), sol = new CL.Paths();
    o.AddPaths(groups[hw], CL.JoinType.jtRound, CL.EndType.etOpenRound); o.Execute(sol, +hw * upm); c.AddPaths(sol, PT.ptClip, true);
  });
  if (src.water && src.water.length) c.AddPaths(src.water.map(function (r) { return r.map(S); }), PT.ptClip, true);
  var land = new CL.Paths(); c.Execute(CL.ClipType.ctDifference, land, FT, FT);
  var c2 = new CL.Clipper(), tree = new CL.PolyTree();
  c2.AddPaths(land, PT.ptSubject, true); c2.AddPaths(region, PT.ptClip, true);
  c2.Execute(CL.ClipType.ctIntersection, tree, FT, FT);
  var ex = CL.JS.PolyTreeToExPolygons(tree), edge = [];
  region.forEach(function (r) { for (var i = 0; i < r.length; i++) { var a = r[i], b = r[(i + 1) % r.length]; edge.push([a.X, a.Y, b.X, b.Y]); } });
  var toLL = function (q) { return gToLL(q[0] / SCALE + ox, q[1] / SCALE + oy); }, out = [];
  // cuántas construcciones caen en cada grupo
  var centers = bp.map(function (r) { var sx = 0, sy = 0; r.forEach(function (q) { sx += q.X; sy += q.Y; }); return [sx / r.length, sy / r.length]; });
  ex.forEach(function (e) {
    var o = CL.JS.Lighten(e.outer, 1.3 * upm); if (!o || o.length < 3) return;          // bordes más rectos
    for (var i = 0; i < o.length; i++) for (var j = 0; j < edge.length; j++) { var g = edge[j]; if (segDist(o[i].X, o[i].Y, g[0], g[1], g[2], g[3]) < 2) return; }
    var P = o.map(function (q) { return [q.X, q.Y]; }), A = Math.abs(area(P)) / (upm * upm);
    var n = 0; centers.forEach(function (q) { if (pip(q[0], q[1], P)) n++; });
    if (A < (opt.minArea || 120) || (n < 2 && A < 300) || A > 300000) return;
    var ring = P.map(toLL), bb = [90, 180, -90, -180];
    ring.forEach(function (q) { if (q[0] < bb[0]) bb[0] = q[0]; if (q[1] < bb[1]) bb[1] = q[1]; if (q[0] > bb[2]) bb[2] = q[0]; if (q[1] > bb[3]) bb[3] = q[1]; });
    out.push({ ring: ring, holes: [], area: A, perimeter: perim(P) / upm, streets: [], label: toLL(labelPoint(P)), bb: bb, fromBld: true, nb: n });
  });
  return out;
}
/* Suma las manzanas hechas con casas donde las calles no forman manzana; si una manzana de calles es muy grande
   y contiene 3 o más grupos de casas, se reemplaza por esos grupos (calles sin dibujar). */
function mergeClusterBlocks(main, clusters) {
  var cell = 0.002, grid = new Map(), inside = main.map(function () { return []; }), extra = [];
  main.forEach(function (b, i) {
    for (var a = Math.floor(b.bb[0] / cell); a <= Math.floor(b.bb[2] / cell); a++) for (var o = Math.floor(b.bb[1] / cell); o <= Math.floor(b.bb[3] / cell); o++) {
      var k = a + ',' + o, l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i);
    }
  });
  clusters.forEach(function (c) {
    var p = c.label, cand = grid.get(Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell)) || [], hit = -1;
    for (var j = 0; j < cand.length; j++) { var b = main[cand[j]]; if (p[0] >= b.bb[0] && p[0] <= b.bb[2] && p[1] >= b.bb[1] && p[1] <= b.bb[3] && pointInRingLL(p[0], p[1], b.ring)) { hit = cand[j]; break; } }
    if (hit < 0) extra.push(c); else inside[hit].push(c);
  });
  var out = [];
  main.forEach(function (b, i) {
    var cs = inside[i].filter(function (c) { return c.area >= 300; });
    if (b.area > 12000 && cs.length >= 3) out.push.apply(out, cs); else out.push(b);
  });
  return out.concat(extra);
}

/* Trabajo de una zona (mosaico z14): manzanas con margen hacia las vecinas, refinadas con pasajes, y sus lotes estimados.
   Se usa desde el "worker" (segundo plano) o, si no hay worker, directamente. */
function computeTileJob(m) {
  var keep = m.keep;
  var inKeep = function (b) { var g = llToG(b.label[0], b.label[1]); return g[0] >= keep[0] && g[0] < keep[2] && g[1] >= keep[1] && g[1] < keep[3]; };
  var main = buildBlocks(m.src).filter(inKeep);
  if (m.minor && m.minor.length && main.length)
    main = refineBlocks(main, buildBlocks({ rects: m.src.rects, roads: m.src.roads.concat(m.minor), names: m.src.names, water: m.src.water }));
  if (m.bldRings && m.bldRings.length) {
    var cl = clusterBlocks(m.bldRings, { rects: m.src.rects, roads: m.src.roads, minorRoads: m.minor, water: m.src.water }).filter(inKeep);
    main = mergeClusterBlocks(main, cl);
  }
  var parcels = m.lots ? subdivideBlocks(main, m.bld || []) : [];
  main.forEach(function (b) { delete b.parcels; });          // evita referencias circulares al enviarlo
  parcels.forEach(function (p) { p.blkIdx = main.indexOf(p.blk); delete p.blk; });
  return { blocks: main, parcels: parcels };
}

/* ---------- LOTES desde mosaicos vectoriales ---------- */
function lotsFromTiles(list) {
  var seen = new Set(), lots = [], nums = [], nseen = new Set();
  list.forEach(function (d) {
    d.bld.forEach(function (poly) {
      var outer = poly[0], A = Math.abs(area(outer));
      if (A < 2) return;
      var c = labelPoint(outer), key = Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(A);
      if (seen.has(key)) return; seen.add(key);
      var mpu = mpuAt(c[1]), ring = outer.slice(0, -1).map(function (q) { return gToLL(q[0], q[1]); }), bb = [90, 180, -90, -180];
      ring.forEach(function (q) { if (q[0] < bb[0]) bb[0] = q[0]; if (q[1] < bb[1]) bb[1] = q[1]; if (q[0] > bb[2]) bb[2] = q[0]; if (q[1] > bb[3]) bb[3] = q[1]; });
      lots.push({ ring: ring, area: A * mpu * mpu, perimeter: perim(outer.slice(0, -1)) * mpu, tags: {}, bb: bb, center: gToLL(c[0], c[1]), g: outer });
    });
    d.nums.forEach(function (n) {
      var key = Math.round(n.g[0]) + ',' + Math.round(n.g[1]) + ',' + n.num; if (nseen.has(key)) return; nseen.add(key);
      var ll = gToLL(n.g[0], n.g[1]); nums.push({ lat: ll[0], lng: ll[1], num: n.num, g: n.g });
    });
  });
  // número de puerta dentro de cada construcción
  nums.forEach(function (n) {
    for (var i = 0; i < lots.length; i++) {
      var l = lots[i];
      if (n.lat < l.bb[0] || n.lat > l.bb[2] || n.lng < l.bb[1] || n.lng > l.bb[3]) continue;
      if (pip(n.g[0], n.g[1], l.g)) { l.tags['addr:housenumber'] = n.num; break; }
    }
  });
  lots.forEach(function (l) { delete l.g; });
  return { lots: lots, nums: nums };
}

/* ---------- LOTES desde Overpass ---------- */
function buildLots(osm) {
  var lots = [], nums = [], els = (osm && osm.elements) || [];
  for (var i = 0; i < els.length; i++) {
    var e = els[i], t = e.tags || {};
    if (e.type === 'node') {
      if (t['addr:housenumber']) nums.push({ lat: e.lat, lng: e.lon, num: t['addr:housenumber'], street: t['addr:street'] || '' });
      continue;
    }
    if (e.type !== 'way' || !e.geometry) continue;
    var gg = e.geometry.filter(Boolean);
    if (gg.length < 4) continue;
    var closed = gg[0].lat === gg[gg.length - 1].lat && gg[0].lon === gg[gg.length - 1].lon;
    if (!closed || !t.building) continue;
    var G = gg.slice(0, -1).map(function (c) { return llToG(c.lat, c.lon); }), A = Math.abs(area(G));
    var mpu = mpuAt(G[0][1]); if (A * mpu * mpu < 4) continue;
    var ring = gg.slice(0, -1).map(function (c) { return [c.lat, c.lon]; }), bb = [90, 180, -90, -180];
    ring.forEach(function (c) { if (c[0] < bb[0]) bb[0] = c[0]; if (c[1] < bb[1]) bb[1] = c[1]; if (c[0] > bb[2]) bb[2] = c[0]; if (c[1] > bb[3]) bb[3] = c[1]; });
    var lp = labelPoint(G), cen = gToLL(lp[0], lp[1]);
    lots.push({ ring: ring, area: A * mpu * mpu, perimeter: perim(G) * mpu, tags: t, bb: bb, center: cen, id: e.id });
    if (t['addr:housenumber']) nums.push({ lat: cen[0], lng: cen[1], num: t['addr:housenumber'], street: t['addr:street'] || '' });
  }
  return { lots: lots, nums: nums };
}


/* ---------- LOTES ESTIMADOS: dividir cada manzana en lotes rectos (como una lotización) ----------
   Una fila de lotes si la manzana es angosta, dos filas espalda con espalda si es ancha. La cantidad de lotes por
   fila sale de las construcciones que hay en ella. Es una ESTIMACIÓN: no son los linderos oficiales. */
function hull(P) {
  var p = P.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
  if (p.length < 3) return p;
  var cr = function (o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }, lo = [], up = [];
  p.forEach(function (q) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); });
  for (var i = p.length - 1; i >= 0; i--) { var q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function frameOf(P, ang) {
  var c = Math.cos(-ang), s = Math.sin(-ang), b = [Infinity, Infinity, -Infinity, -Infinity];
  P.forEach(function (q) { var x = q[0] * c - q[1] * s, y = q[0] * s + q[1] * c; if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; });
  return { ang: ang, x0: b[0], y0: b[1], x1: b[2], y1: b[3] };
}
function minRect(P) {                       // rectángulo de área mínima (eje largo = x)
  var h = hull(P), best = null;
  for (var i = 0; i < h.length; i++) {
    var a = h[i], b = h[(i + 1) % h.length], f = frameOf(h, Math.atan2(b[1] - a[1], b[0] - a[0]));
    if (!best || (f.x1 - f.x0) * (f.y1 - f.y0) < (best.x1 - best.x0) * (best.y1 - best.y0)) best = f;
  }
  if (best && best.x1 - best.x0 < best.y1 - best.y0) best = frameOf(h, best.ang + Math.PI / 2);
  return best;
}
function subdivideBlocks(blocks, buildings, opt) {
  opt = opt || {};
  var CL = root.ClipperLib; if (!CL || !blocks.length) return [];
  var out = [], cell = 0.002, grid = new Map();
  blocks.forEach(function (b, i) {
    for (var a = Math.floor(b.bb[0] / cell); a <= Math.floor(b.bb[2] / cell); a++) for (var o = Math.floor(b.bb[1] / cell); o <= Math.floor(b.bb[3] / cell); o++) {
      var k = a + ',' + o, l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i);
    }
  });
  var per = blocks.map(function () { return []; });
  (buildings || []).forEach(function (l) {
    var c = l.center, cand = grid.get(Math.floor(c[0] / cell) + ',' + Math.floor(c[1] / cell)) || [];
    for (var j = 0; j < cand.length; j++) {
      var b = blocks[cand[j]];
      if (c[0] < b.bb[0] || c[0] > b.bb[2] || c[1] < b.bb[1] || c[1] > b.bb[3] || !pointInRingLL(c[0], c[1], b.ring)) continue;
      per[cand[j]].push(l); break;
    }
  });
  blocks.forEach(function (b, bi) {
    b.parcels = [];
    var bl = per[bi], built = 0; bl.forEach(function (l) { built += l.area; });
    if (!bl.length || built / b.area < (opt.minCover || 0.08)) return;          // parque, terreno libre: no se divide
    var lat0 = b.label[0], lng0 = b.label[1], kx = Math.cos(lat0 * D2R) * 111320, ky = 110574;
    var toXY = function (c) { return [(c[1] - lng0) * kx, (c[0] - lat0) * ky]; }, toLL = function (q) { return [lat0 + q[1] / ky, lng0 + q[0] / kx]; };
    var ring = b.ring.map(toXY), F = minRect(ring); if (!F) return;
    var L = F.x1 - F.x0, Dp = F.y1 - F.y0, rows = Dp > 34 ? 2 : 1, cs = Math.cos(F.ang), sn = Math.sin(F.ang);
    var rot = function (q) { var c = Math.cos(-F.ang), s = Math.sin(-F.ang); return [q[0] * c - q[1] * s, q[0] * s + q[1] * c]; };
    var unrot = function (x, y) { return [x * cs - y * sn, x * sn + y * cs]; };
    var S = function (q) { return { X: Math.round(q[0] * 100), Y: Math.round(q[1] * 100) }; };
    var subj = [ring.map(S)].concat((b.holes || []).map(function (h) { return h.map(toXY).map(S); }));
    var rowCount = []; for (var r = 0; r < rows; r++) rowCount.push(0);
    bl.forEach(function (l) { if (l.area < 25) return; var q = rot(toXY(l.center)), r2 = Math.min(rows - 1, Math.max(0, Math.floor((q[1] - F.y0) / (Dp / rows)))); rowCount[r2]++; });
    var seq = [];
    for (var r3 = 0; r3 < rows; r3++) {
      var n = Math.max(rowCount[r3], Math.round(L / 14), 1); n = Math.min(n, Math.max(1, Math.floor(L / 5)));
      var ya = F.y0 + r3 * Dp / rows, yb = F.y0 + (r3 + 1) * Dp / rows, cells = [];
      for (var k = 0; k < n; k++) {
        var xa = F.x0 + k * L / n, xb = F.x0 + (k + 1) * L / n, rect = [unrot(xa, ya), unrot(xb, ya), unrot(xb, yb), unrot(xa, yb)].map(S);
        var c = new CL.Clipper(), sol = new CL.Paths();
        c.AddPaths(subj, CL.PolyType.ptSubject, true); c.AddPath(rect, CL.PolyType.ptClip, true);
        c.Execute(CL.ClipType.ctIntersection, sol, CL.PolyFillType.pftEvenOdd, CL.PolyFillType.pftNonZero);
        var big = null, ba = 0;
        sol.forEach(function (pth) { var A = Math.abs(CL.Clipper.Area(pth)) / 1e4; if (A > ba) { ba = A; big = pth; } });
        if (!big || ba < 8) continue;
        var pts = big.map(function (q) { return [q.X / 100, q.Y / 100]; });
        cells.push({ pts: pts, area: ba, front: (xb - xa), depth: (yb - ya) });
      }
      if (r3 === 1) cells.reverse();                 // numeración alrededor de la manzana
      seq = seq.concat(cells);
    }
    seq.forEach(function (cl, i) {
      var ll = cl.pts.map(toLL), bb = [90, 180, -90, -180];
      ll.forEach(function (q) { if (q[0] < bb[0]) bb[0] = q[0]; if (q[1] < bb[1]) bb[1] = q[1]; if (q[0] > bb[2]) bb[2] = q[0]; if (q[1] > bb[3]) bb[3] = q[1]; });
      var p = { ring: ll, area: cl.area, perimeter: perim(cl.pts), front: cl.front, depth: cl.depth, est: i + 1, of: seq.length, blk: b, bb: bb, center: toLL(labelPoint(cl.pts)), tags: {} };
      b.parcels.push(p); out.push(p);
    });
  });
  return out;
}

/* ---------- utilidades lat/lng ---------- */
function labelPointLL(ring) {
  var G = ring.map(function (c) { return llToG(c[0], c[1]); }), lp = labelPoint(G);
  return gToLL(lp[0], lp[1]);
}
function pointInRingLL(lat, lng, ring) { return pip(lng, lat, ring.map(function (c) { return [c[1], c[0]]; })); }
function areaLL(ll) {
  if (ll.length < 3) return 0;
  var G = ll.map(function (c) { return llToG(c[0], c[1]); }), m = mpuAt(G[0][1]);
  return Math.abs(area(G)) * m * m;
}

/* ---------- UTM (WGS84) ---------- */
var UA = 6378137, UF = 1 / 298.257223563, E2 = UF * (2 - UF), EP2 = E2 / (1 - E2), K0 = 0.9996;
function toUTM(lat, lon) {
  var zone = Math.floor((lon + 180) / 6) + 1, lon0 = ((zone - 1) * 6 - 180 + 3) * D2R;
  var ph = lat * D2R, Nn = UA / Math.sqrt(1 - E2 * Math.sin(ph) * Math.sin(ph)), T = Math.tan(ph) * Math.tan(ph);
  var C = EP2 * Math.cos(ph) * Math.cos(ph), A = Math.cos(ph) * (lon * D2R - lon0);
  var M = UA * ((1 - E2 / 4 - 3 * E2 * E2 / 64 - 5 * E2 * E2 * E2 / 256) * ph - (3 * E2 / 8 + 3 * E2 * E2 / 32 + 45 * E2 * E2 * E2 / 1024) * Math.sin(2 * ph)
    + (15 * E2 * E2 / 256 + 45 * E2 * E2 * E2 / 1024) * Math.sin(4 * ph) - (35 * E2 * E2 * E2 / 3072) * Math.sin(6 * ph));
  var x = K0 * Nn * (A + (1 - T + C) * A * A * A / 6 + (5 - 18 * T + T * T + 72 * C - 58 * EP2) * Math.pow(A, 5) / 120) + 500000;
  var y = K0 * (M + Nn * Math.tan(ph) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 + (61 - 58 * T + T * T + 600 * C - 330 * EP2) * Math.pow(A, 6) / 720));
  if (lat < 0) y += 10000000;
  return { zone: zone, south: lat < 0, e: x, n: y };
}
function fromUTM(zone, south, x, y) {
  x -= 500000; if (south) y -= 10000000;
  var lon0 = ((zone - 1) * 6 - 180 + 3) * D2R, M = y / K0;
  var mu = M / (UA * (1 - E2 / 4 - 3 * E2 * E2 / 64 - 5 * E2 * E2 * E2 / 256));
  var e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  var p1 = mu + (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu)
    + (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu) + (1097 * Math.pow(e1, 4) / 512) * Math.sin(8 * mu);
  var s = Math.sin(p1), c = Math.cos(p1), N1 = UA / Math.sqrt(1 - E2 * s * s), T1 = Math.tan(p1) * Math.tan(p1), C1 = EP2 * c * c;
  var R1 = UA * (1 - E2) / Math.pow(1 - E2 * s * s, 1.5), D = x / (N1 * K0);
  var lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * Math.pow(D, 4) / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * Math.pow(D, 6) / 720);
  var lon = lon0 + (D - (1 + 2 * T1 + C1) * Math.pow(D, 3) / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * Math.pow(D, 5) / 120) / c;
  return [lat / D2R, lon / D2R];
}

/* ---------- lectura de coordenadas escritas ---------- */
function okLL(lat, lng) { return isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180; }
function parseCoords(s) {
  s = String(s || '').trim(); if (!s) return null;
  var m = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/[?&](?:q|query|ll)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i);
  if (m) return { lat: +m[1], lng: +m[2] };
  var dms = [], re = /(\d{1,3})\s*[°º:\s]\s*(\d{1,2})?\s*['′:\s]?\s*(\d{1,2}(?:[.,]\d+)?)?\s*(?:"|″|'')?\s*([NSEWOnsewo])/g, d;
  while ((d = re.exec(s))) {
    var v = +d[1] + (d[2] ? +d[2] / 60 : 0) + (d[3] ? parseFloat(d[3].replace(',', '.')) / 3600 : 0), h = d[4].toUpperCase();
    dms.push({ v: (h === 'S' || h === 'W' || h === 'O') ? -v : v, lat: h === 'N' || h === 'S' });
  }
  if (dms.length === 2) {
    var la = dms[0].lat ? dms[0] : dms[1], lo = dms[0].lat ? dms[1] : dms[0];
    if (la !== lo && okLL(la.v, lo.v)) return { lat: la.v, lng: lo.v };
  }
  var u = s.replace(/\b(este|norte|e|n|x|y)\s*[:=]?\s*/gi, ' ').replace(/[,;]/g, ' ').trim();
  m = u.match(/^(?:(\d{1,2})\s*([C-HJ-NP-Xc-hj-np-x])?\s+)?(\d{6}(?:\.\d+)?)\s+(\d{7}(?:\.\d+)?)$/);
  if (m) {
    var zone = m[1] ? +m[1] : 18, band = (m[2] || '').toUpperCase(), south = band ? band < 'N' : true;
    if (/sur|south|\bs\b/i.test(s)) south = true;
    if (zone >= 1 && zone <= 60) { var r = fromUTM(zone, south, +m[3], +m[4]); if (okLL(r[0], r[1])) return { lat: r[0], lng: r[1] }; }
  }
  m = s.match(/^\s*(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (m) {
    var a = +m[1], b = +m[2];
    if (Math.abs(a) > 90 || (a < -60 && b > -25 && b < 15)) { var tmp = a; a = b; b = tmp; }
    if (okLL(a, b) && (String(m[1]).indexOf('.') > 0 || String(m[2]).indexOf('.') > 0)) return { lat: a, lng: b };
  }
  return null;
}

root.MZCore = {
  EXT: EXT, TZ: TZ, llToG: llToG, gToLL: gToLL, mpuAt: mpuAt, tileOf: tileOf,
  decodeMVT: decodeMVT, extractTile: extractTile, extractOverpass: extractOverpass, VT_LAYERS: VT_LAYERS,
  buildBlocks: buildBlocks, refineBlocks: refineBlocks, computeTileJob: computeTileJob, clusterBlocks: clusterBlocks, lotsFromTiles: lotsFromTiles, buildLots: buildLots, acceptWay: acceptWay, halfWidth: halfWidth,
  pointInRingLL: pointInRingLL, labelPointLL: labelPointLL, subdivideBlocks: subdivideBlocks, _minRect: minRect, areaLL: areaLL, toUTM: toUTM, fromUTM: fromUTM, parseCoords: parseCoords
};
})(typeof window !== 'undefined' ? window : globalThis);
