#!/usr/bin/env python3
"""CartoKob - Transports en commun d'Ile-de-France : preparation des donnees.
Usage : prep_tc.py AAAAMMJJ dossier_sortie [dossier_gtfs]
Source : GTFS IDFM (horaires prevus). Produit des fichiers .js legers (rail + bus decoupe en cases).
"""
import sys, os, json, math, time
from datetime import datetime
import numpy as np, pandas as pd
from shapely.geometry import LineString

date, OUT = sys.argv[1], sys.argv[2]
G = (sys.argv[3] if len(sys.argv) > 3 else '/home/claude/gtfs') + '/'
os.makedirs(OUT, exist_ok=True)
T0 = time.time()
def log(*a): print('[%5.0fs]' % (time.time() - T0), *a, flush=True)

LAT0 = 48.85
KX = 111320.0 * math.cos(math.radians(LAT0)); KY = 110574.0

# ---------- services actifs ----------
cal = pd.read_csv(G + 'calendar.txt', dtype=str)
dow = datetime.strptime(date, '%Y%m%d').weekday()
col = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'][dow]
act = set(cal[(cal[col] == '1') & (cal.start_date <= date) & (cal.end_date >= date)].service_id)
cd = pd.read_csv(G + 'calendar_dates.txt', dtype=str)
d = cd[cd.date == date]
act |= set(d[d.exception_type == '1'].service_id)
act -= set(d[d.exception_type == '2'].service_id)
log('services actifs', len(act))

# ---------- lignes ----------
routes = pd.read_csv(G + 'routes.txt', dtype=str).fillna('')
RER = set('ABCDE')
def kind_of(r):
    t, s = r.route_type, r.route_short_name
    if t == '3': return 'bus'
    if t == '2': return 'rer' if s in RER else 'train'
    if t == '1': return 'metro'
    if t == '0': return 'metro' if s in ('ORLYVAL', 'CDG VAL') else 'tram'
    return 'tram'
routes['kind'] = routes.apply(kind_of, axis=1)
RINFO = {r.route_id: (r.route_short_name, r.route_long_name, '#' + (r.route_color or '888888'),
                      '#' + (r.route_text_color or 'FFFFFF'), r.kind) for r in routes.itertuples()}

trips = pd.read_csv(G + 'trips.txt', dtype=str, usecols=['route_id', 'service_id', 'trip_id', 'trip_headsign', 'shape_id']).fillna('')
trips = trips[trips.service_id.isin(act)].reset_index(drop=True)
log('trips du jour', len(trips))
tindex = {t: i for i, t in enumerate(trips.trip_id)}

# ---------- arrets ----------
stops = pd.read_csv(G + 'stops.txt', dtype=str, usecols=['stop_id', 'stop_name', 'stop_lon', 'stop_lat'])
stops['stop_lon'] = stops.stop_lon.astype(float); stops['stop_lat'] = stops.stop_lat.astype(float)
SID = {s: i for i, s in enumerate(stops.stop_id)}
SX = stops.stop_lon.values; SY = stops.stop_lat.values; SN = stops.stop_name.values

# ---------- stop_times ----------
def tsec(sr):
    a = sr.str.slice(0, 2); b = sr.str.slice(3, 5); c = sr.str.slice(6, 8)
    ok = sr.notna() & (sr.str.len() >= 8)
    out = np.full(len(sr), np.nan)
    out[ok.values] = (pd.to_numeric(a[ok]) * 3600 + pd.to_numeric(b[ok]) * 60 + pd.to_numeric(c[ok])).values
    return out

TI, ST, SQ, AR, DP = [], [], [], [], []
tset = set(tindex)
for k, ch in enumerate(pd.read_csv(G + 'stop_times.txt', dtype=str,
        usecols=['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'], chunksize=1_500_000)):
    ch = ch[ch.trip_id.isin(tset)]
    if not len(ch): continue
    TI.append(ch.trip_id.map(tindex).values.astype(np.int32))
    ST.append(ch.stop_id.map(SID).fillna(-1).values.astype(np.int32))
    SQ.append(ch.stop_sequence.astype(np.int32).values)
    AR.append(tsec(ch.arrival_time)); DP.append(tsec(ch.departure_time))
    if k % 2 == 0: log('stop_times chunk', k)
TI = np.concatenate(TI); ST = np.concatenate(ST); SQ = np.concatenate(SQ); AR = np.concatenate(AR); DP = np.concatenate(DP)
o = np.lexsort((SQ, TI)); TI, ST, SQ, AR, DP = TI[o], ST[o], SQ[o], AR[o], DP[o]
log('stop_times', len(TI))
bounds = np.r_[0, np.flatnonzero(np.diff(TI)) + 1, len(TI)]

# ---------- formes ----------
used_shapes = set(trips.shape_id) - {''}
sh = pd.read_csv(G + 'shapes.txt', dtype={'shape_id': str})
sh = sh[sh.shape_id.isin(used_shapes)].sort_values(['shape_id', 'shape_pt_sequence'])
SHAPES = {k: (g.shape_pt_lon.values, g.shape_pt_lat.values) for k, g in sh.groupby('shape_id', sort=False)}
log('formes', len(SHAPES))
del sh

def simplify(lon, lat, tol):
    if len(lon) < 3: return lon, lat
    ls = LineString(np.c_[lon * KX, lat * KY]).simplify(tol, preserve_topology=False)
    xy = np.asarray(ls.coords)
    return xy[:, 0] / KX, xy[:, 1] / KY

SIMP = {}  # cle -> (lon, lat, cum)
def get_shape(key, lon, lat, tol):
    if key not in SIMP:
        lo, la = simplify(lon, lat, tol)
        lo = np.round(lo, 5); la = np.round(la, 5)
        xy = np.c_[lo * KX, la * KY]
        L = np.hypot(*(xy[1:] - xy[:-1]).T)
        SIMP[key] = (lo, la, np.r_[0, np.cumsum(L)], xy)
    return SIMP[key]

def project(xy, pts):
    seg = xy[1:] - xy[:-1]; L = np.hypot(seg[:, 0], seg[:, 1]); L2 = np.maximum(L * L, 1e-9)
    cum = np.r_[0, np.cumsum(L)]
    res = []; i0 = 0
    for p in pts:
        a = xy[i0:-1]; v = seg[i0:]
        t = np.clip(((p - a) * v).sum(1) / L2[i0:], 0, 1)
        pr = a + v * t[:, None]
        dd = np.hypot(pr[:, 0] - p[0], pr[:, 1] - p[1])
        dm = dd.min()
        j = int(np.flatnonzero(dd <= dm + 25)[0])
        res.append(cum[i0 + j] + t[j] * L[i0 + j]); i0 += j
    res = np.maximum.accumulate(np.array(res))
    return res / max(cum[-1], 1e-6)

# ---------- motifs ----------
PATHS = {}    # cle -> idx
PATH_L = []   # (route_id, shapekey, headsign, stops tuple)
PATS = {}     # cle -> idx
PAT_L = []
TRIPS = []    # (start, pat, path)
tr = trips.values  # route_id, service_id, trip_id, headsign, shape_id
rid_col, hs_col, sh_col = 0, 3, 4
for ti in range(len(bounds) - 1):
    a, b = bounds[ti], bounds[ti + 1]
    if b - a < 2: continue
    tripi = TI[a]
    st = ST[a:b]; ar = AR[a:b].copy(); dp = DP[a:b].copy()
    if (st < 0).any(): continue
    # trous de temps
    miss = np.isnan(ar) & np.isnan(dp)
    if miss.all(): continue
    ar = np.where(np.isnan(ar), dp, ar); dp = np.where(np.isnan(dp), ar, dp)
    if miss.any():
        idx = np.arange(len(ar)); ok = ~miss
        ar = np.interp(idx, idx[ok], ar[ok]); dp = np.interp(idx, idx[ok], dp[ok])
    ar = np.maximum.accumulate(ar); dp = np.maximum(dp, ar); dp = np.maximum.accumulate(dp)
    start = ar[0]
    rel = (ar - start).astype(int); dw = (dp - ar).astype(int)
    row = tr[tripi]
    pkey = (row[rid_col], row[sh_col], row[hs_col], tuple(st.tolist()))
    pi = PATHS.get(pkey)
    if pi is None:
        pi = len(PATH_L); PATHS[pkey] = pi; PATH_L.append(pkey)
    tk = (pi, tuple(rel.tolist()), tuple(dw.tolist()) if dw.any() else 0)
    ki = PATS.get(tk)
    if ki is None:
        ki = len(PAT_L); PATS[tk] = ki; PAT_L.append(tk)
    TRIPS.append((int(start), ki, pi))
log('trips', len(TRIPS), 'chemins', len(PATH_L), 'motifs', len(PAT_L))

# ---------- geometrie des chemins ----------
PGEO = []  # par chemin: (shapekey, fractions)
for pi, (rid, shid, hs, stt) in enumerate(PATH_L):
    kind = RINFO[rid][4]
    tol = 5 if kind == 'bus' else 3
    si = np.array(stt)
    if shid and shid in SHAPES:
        lon, lat = SHAPES[shid]; key = shid
    else:
        lon, lat = SX[si], SY[si]; key = 'S' + str(pi)
    lo, la, cum, xy = get_shape(key, lon, lat, tol)
    if len(lo) < 2:
        PGEO.append(None); continue
    pts = np.c_[SX[si] * KX, SY[si] * KY]
    fr = project(xy, pts)
    PGEO.append((key, fr))
    if pi % 5000 == 0: log('projection', pi, '/', len(PATH_L))

# ---------- ecriture ----------
def enc_shape(lo, la):
    x = np.round(lo * 1e5).astype(np.int64); y = np.round(la * 1e5).astype(np.int64)
    out = [int(x[0]), int(y[0])]
    dx = np.diff(x); dy = np.diff(y)
    for i in range(len(dx)): out += [int(dx[i]), int(dy[i])]
    return out

CH = {}  # chunk id -> list of path idx
cells = {}
for pi, g in enumerate(PGEO):
    if g is None: continue
    rid, shid, hs, stt = PATH_L[pi]
    kind = RINFO[rid][4]
    if kind != 'bus': cid = 'fer'
    else:
        si = np.array(stt)
        cx = int(math.floor((SX[si].mean() - 1.0) / 0.2)); cy = int(math.floor((SY[si].mean() - 48.0) / 0.15))
        cid = 'bus_%d_%d' % (cx, cy)
    CH.setdefault(cid, []).append(pi)

tripsby = {}
for s, ki, pi in TRIPS: tripsby.setdefault(pi, []).append((s, ki))

manifest = {'date': date, 'chunks': []}
LIG = {}
for cid, plist in sorted(CH.items()):
    rmap, smap, shmap, stmap = {}, {}, {}, {}
    routes_o, stops_o, shapes_o, paths_o, pats_o, trips_o = [], [], [], [], [], []
    patmap = {}
    bb = [999, 999, -999, -999]
    for pi in plist:
        rid, shid, hs, stt = PATH_L[pi]; key, fr = PGEO[pi]
        if rid not in rmap:
            rmap[rid] = len(routes_o); s, l, c, t, k = RINFO[rid]; routes_o.append([s, l, c, t, k, rid]); LIG.setdefault(rid, {'r': [s, l, c, t, k], 'ch': set(), 'bb': [999, 999, -999, -999]})['ch'].add(cid)
        if key not in shmap:
            shmap[key] = len(shapes_o); lo, la, cum, xy = SIMP[key]; shapes_o.append(enc_shape(lo, la))
            bb = [min(bb[0], lo.min()), min(bb[1], la.min()), max(bb[2], lo.max()), max(bb[3], la.max())]
        lb = LIG[rid]['bb']; lo, la, cum, xy = SIMP[key]
        LIG[rid]['bb'] = [min(lb[0], lo.min()), min(lb[1], la.min()), max(lb[2], lo.max()), max(lb[3], la.max())]
        sl = []
        for s in stt:
            if s not in smap:
                smap[s] = len(stops_o); stops_o.append([SN[s], round(float(SX[s]), 5), round(float(SY[s]), 5)])
            sl.append(smap[s])
        f = np.round(fr * 1e5).astype(int); fd = np.r_[f[0], np.diff(f)].tolist()
        patmap[pi] = len(paths_o)
        paths_o.append([rmap[rid], shmap[key], hs, sl, fd])
    pat_new = {}
    tl = []
    for pi in plist:
        for s, ki in tripsby.get(pi, []):
            if ki not in pat_new:
                pat_new[ki] = len(pats_o)
                _, rel, dw = PAT_L[ki]
                rd = np.r_[rel[0], np.diff(rel)].tolist()
                pats_o.append([patmap[pi], rd, list(dw) if dw else 0])
            tl.append((s, pat_new[ki]))
    tl.sort()
    for s, k in tl: trips_o += [s, k]
    data = {'id': cid, 'date': date, 'routes': routes_o, 'stops': stops_o, 'shapes': shapes_o,
            'paths': paths_o, 'pats': pats_o, 'trips': trips_o}
    fn = cid + '.js'
    with open(os.path.join(OUT, fn), 'w', encoding='utf-8') as fh:
        fh.write('TC.reg(%s);' % json.dumps(data, ensure_ascii=False, separators=(',', ':')))
    manifest['chunks'].append({'id': cid, 'file': fn, 'bbox': [round(v, 4) for v in bb], 'trips': len(tl) , 'bytes': os.path.getsize(os.path.join(OUT, fn))})
log('chunks', len(manifest['chunks']))

# ---------- index des lignes ----------
ligs = []
for rid, v in LIG.items():
    ligs.append([rid, v['r'][0], v['r'][1], v['r'][2], v['r'][3], v['r'][4], sorted(v['ch']), [round(float(x), 4) for x in v['bb']]])
with open(os.path.join(OUT, 'lignes.js'), 'w', encoding='utf-8') as fh:
    fh.write('TC.lignes(%s);' % json.dumps(ligs, ensure_ascii=False, separators=(',', ':')))
log('lignes', len(ligs))

# ---------- gares ----------
fer_stops = {}
for pi in CH.get('fer', []):
    rid, shid, hs, stt = PATH_L[pi]; s_, l_, c_, t_, k_ = RINFO[rid]
    for s in stt: fer_stops.setdefault(s, set()).add((k_, s_))
grp = {}
for s, lines in fer_stops.items():
    k = (SN[s], round(SX[s], 2), round(SY[s], 2))
    g = grp.setdefault(k, [SN[s], [], [], set()])
    g[1].append(SX[s]); g[2].append(SY[s]); g[3] |= lines
st_o = []
for k, (n, xs, ys, ls) in grp.items():
    kinds = sorted({a for a, b in ls}); lab = sorted({b for a, b in ls if a in ('rer', 'train', 'metro', 'tram')})
    st_o.append([n, round(float(np.mean(xs)), 5), round(float(np.mean(ys)), 5), kinds, lab])
with open(os.path.join(OUT, 'gares.js'), 'w', encoding='utf-8') as fh:
    fh.write('TC.gares(%s);' % json.dumps(st_o, ensure_ascii=False, separators=(',', ':')))
manifest['gares'] = len(st_o)
with open(os.path.join(OUT, 'index.js'), 'w', encoding='utf-8') as fh:
    fh.write('TC.manifest(%s);' % json.dumps(manifest, separators=(',', ':')))
tot = sum(c['bytes'] for c in manifest['chunks'])
log('TERMINE : %d fichiers, %.1f Mo, %d gares' % (len(manifest['chunks']), tot / 1e6, len(st_o)))
