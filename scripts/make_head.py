#!/usr/bin/env python3
"""실제 크기 머리 윤곽(assets/head/head.txt)을 만든다.

  python3 scripts/make_head.py mhr_face_mask.ply     새로 만들기
  python3 scripts/make_head.py --measure             머리와 입술이 두 손에서 얼마나 떨어져 있는지 재기

mhr_face_mask.ply: https://github.com/facebookresearch/MHR 의 tools/mhr_smpl_conversion/assets/ (커밋 eaa6b64, Apache 2.0)
필요한 것: numpy, scipy, node 22 이상. 재기에는 gpytoolbox도 필요하다.
입술 모양은 anatomy.mjs에서 읽는다. 입술을 고치면 머리도 다시 만들어야 이음새가 맞는다.
좌표: mm. 부는 구멍의 한가운데가 원점, +x 연주자의 오른쪽, +y 위, +z 연주자 쪽(얼굴 속).
"""
import base64, gzip, json, os, subprocess, sys, tempfile
from pathlib import Path
from collections import Counter, defaultdict, deque
import numpy as np, scipy.sparse as sp, scipy.sparse.linalg as sl, scipy.sparse.csgraph as cg

APP = Path(__file__).resolve().parent.parent
HEAD = APP / 'assets/head/head.txt'

# --- 자리와 모양을 정하는 값 -------------------------------------------------
SLIT, FRONT = 155.42, 14.30   # 다문 입술 틈의 높이와 입술 맨 앞 (cm, 몸 메시 좌표)
RAISE = 5.0                   # 다문 입술 틈이 구멍 한가운데보다 이만큼 위에 온다 (입은 주로 턱이 내려가며 열린다)
INSERT = 6.5                  # 다문 입술 맨 앞이 마우스피스 앞면을 지나 하모니카 쪽으로 나온 길이
JAW, SLIDE = 9.0, 4.0         # 턱이 돌아간 각도(도)와 앞으로 미끄러진 길이
JOINT = (50.0, 92.0)          # 턱관절의 높이와 깊이
REACH = 46.0                  # 입 둘레에서 이 거리까지만 살이 따라 움직인다
STEP = 0.02                   # 저장 간격


def read_ply(path):
    head, body = open(path, 'rb').read().split(b'end_header\n', 1)
    lines = head.decode().split('\n')
    count = lambda what: int(next(l for l in lines if l.startswith('element ' + what)).split()[-1])
    n, m = count('vertex'), count('face')
    v = np.frombuffer(body, np.dtype([('p', '<f4', 3), ('c', 'u1', 4)]), n)
    f = np.frombuffer(body, np.dtype([('n', 'u1'), ('i', '<i4', 3)]), m, v.nbytes)
    assert (f['n'] == 3).all()
    return v['p'].astype(float), f['i'].astype(int)


def neighbours(F, keep=None):
    A = defaultdict(set)
    for f in F:
        for a, b in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])):
            if keep is None or (keep[a] and keep[b]): A[a].add(b); A[b].add(a)
    return A


def cut_head(P, F, floor=146.0):
    """목 아래를 잘라 내고, 다문 입 속의 막을 떼어 입을 연다. 입 둘레 고리 번호도 돌려준다."""
    G = F[(P[:, 1] > floor)[F].all(1)]
    used = np.unique(G); new = -np.ones(len(P), int); new[used] = np.arange(len(used))
    P, F = P[used], new[G]
    c = P[F].mean(1); n = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]); n /= np.linalg.norm(n, axis=1, keepdims=True)
    film = (abs(c[:, 1] - 155.4) < .75) & (abs(c[:, 0]) < 2.8) & (c[:, 2] < 13.4 - .16 * c[:, 0] ** 2) & (c[:, 2] > 11) & (n[:, 2] > .3)
    F, film = F[~film], F[film]
    edge = Counter(tuple(sorted(e)) for f in F for e in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])))
    rim = {v for e, k in edge.items() if k == 1 for v in e if abs(P[v, 1] - 155.4) < 1.5 and P[v, 2] > 11}
    near = neighbours(F); ring = -np.ones(len(P), int); ring[list(rim)] = 0; q = deque(sorted(rim))
    while q:
        a = q.popleft()
        for b in near[a]:
            if ring[b] < 0: ring[b] = ring[a] + 1; q.append(b)
    X = np.c_[-10 * P[:, 0], 10 * (P[:, 1] - SLIT) + RAISE, -10 * (P[:, 2] - FRONT) - INSERT]
    return X, F, film, ring


def stiffness(P, F):
    n = len(P); I, J, W = [], [], []; A = np.zeros(n)
    for a, b, c in ((0, 1, 2), (1, 2, 0), (2, 0, 1)):
        u, v = P[F[:, a]] - P[F[:, c]], P[F[:, b]] - P[F[:, c]]
        k = np.linalg.norm(np.cross(u, v), axis=1); w = np.clip((u * v).sum(1) / np.maximum(k, 1e-9), -3, 8) / 2
        I += [F[:, a], F[:, b]]; J += [F[:, b], F[:, a]]; W += [w, w]; np.add.at(A, F[:, a], k / 6)
    w = sp.csr_matrix((np.concatenate(W), (np.concatenate(I), np.concatenate(J))), (n, n))
    return sp.diags(np.asarray(w.sum(1)).ravel()) - w, A


def blend(L, A, fixed, value, soft):
    """정해 준 점 사이를 가장 완만하게 잇는다."""
    Q = L @ sp.diags(1 / A) @ L + soft * L
    free = np.setdiff1d(np.arange(L.shape[0]), fixed); X = np.zeros((L.shape[0],) + value.shape[1:]); X[fixed] = value
    X[free] = sl.splu(Q[free][:, free].tocsc()).solve(np.asarray(-(Q[free][:, fixed] @ value)))
    return X


def loop(P, F, ring, r):
    """고리 r의 점을 연주자의 오른쪽 입꼬리부터 위로 돌아가며 늘어놓는다."""
    near = neighbours(F, ring == r); s = max(near, key=lambda i: P[i, 0]); out = [s]; nxt = max(near[s], key=lambda i: P[i, 1])
    while nxt != s:
        out.append(nxt); c = [q for q in near[nxt] if q not in out]
        if not c: break
        nxt = min(c, key=lambda i: np.linalg.norm(P[i] - P[out[-1]]))
    return np.array(out)


def share(P, ids):
    """입꼬리와 한가운데를 기준으로 네 토막을 고르게 나눈 자리(0~1)"""
    q = P[ids]; n = len(q); mid = np.median(q[:, 1])
    top, low = [np.argmin(abs(q[:, 0]) + 1e3 * wrong) for wrong in (q[:, 1] < mid, q[:, 1] > mid)]
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.vstack([q, q[:1]]), axis=0), axis=1))]; key = [0, top, q[:, 0].argmin(), low, n]; u = np.zeros(n)
    for a, (i, j) in enumerate(zip(key[:-1], key[1:])): u[i:j] = (a + (l[i:j] - l[i]) / (l[j] - l[i])) / 4
    return u


def along(C, u):
    n = len(C); D = np.vstack([C, C[:1]]); l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(D, axis=0), axis=1))]; out = np.zeros((len(u), 3))
    for a in range(4):
        i, j = a * n // 4, (a + 1) * n // 4; m = (u >= a / 4) & (u < (a + 1) / 4); s = l[i] + (u[m] * 4 - a) * (l[j] - l[i])
        out[m] = np.c_[[np.interp(s, l, D[:, k]) for k in range(3)]].T
    return out


def node(code):
    """앱의 모듈로 계산한 값을 숫자 배열로 받는다."""
    with tempfile.TemporaryDirectory() as d:
        js, out = os.path.join(d, 'run.mjs'), os.path.join(d, 'out.bin')
        open(js, 'w').write("import {readFileSync,writeFileSync} from 'node:fs'; import {gunzipSync} from 'node:zlib'; import {pathToFileURL} from 'node:url';\n"
                            f"const app=pathToFileURL({json.dumps(str(APP) + os.sep)}).href, put=a=>writeFileSync({json.dumps(out)},Buffer.from(Float64Array.from(a).buffer));\n" + code)
        subprocess.run(['node', js], check=True); return np.fromfile(out)


def lips():
    v = node("const m=await import(app+'anatomy.mjs'); put([m.LIP_CURVES,m.LIP_BORDER,...m.lipGrid(144,66,10.04)]);")
    return v[2:].reshape(144, 66, 3), int(v[0]), int(v[1])


def fit(P, F, film, ring):
    L, A = stiffness(P, np.vstack([F, film])); x, y, z = P.T
    rows = {r: loop(P, F, ring, r) for r in range(3, 9)}
    # 1. 턱을 내린다: 아래턱은 1, 위턱과 머리와 목은 0, 그 사이는 완만하게
    low, up = np.zeros(len(P), bool), np.zeros(len(P), bool)
    for ids in rows.values():
        u, mid = share(P, ids), abs(P[ids][:, 0]) < 17; low[ids[mid & (u > .5)]] = 1; up[ids[mid & (u < .5)]] = 1
    low |= (z < 52) & (y < -9) & (y > -45) & (abs(x) < 30) & (ring > 8); low |= (y < -34) & (y > -52) & (z < 50) & (abs(x) < 34)
    up |= (y > 16) & (ring > 8); up |= z > 112; up |= (y < -66) & (z > 62); up &= ~low
    ids = np.nonzero(low | up)[0]; w = blend(L, A, ids, low[ids].astype(float), 1e-3).clip(0, 1)
    T = np.array([0, *JOINT]); a = np.radians(JAW) * w; c, s = np.cos(a), np.sin(a); q = P - T
    X = np.c_[q[:, 0], q[:, 1] * c + q[:, 2] * s, -q[:, 1] * s + q[:, 2] * c] + T; X[:, 2] -= SLIDE * w
    # 2. 입술 둘레를 앱의 입술에 붙이고 살이 따라오게 한다
    S, curves, border = lips(); row = S.shape[1] / curves; at = lambda k: S[:, int(round((border - k) * row)) % S.shape[1]]
    ids, val = [], []
    for r, k in ((8, 0), (7, .55), (6, 1.1), (5, 1.7)): ids.append(rows[r]); val.append(along(at(k), share(P, rows[r])) - X[rows[r]])
    far = np.setdiff1d(np.nonzero(np.linalg.norm((P - [0, P[ring == 0][:, 1].mean(), 8]) * [1, 1, .9], axis=1) > REACH)[0], np.concatenate(ids))
    ids.append(far); val.append(np.zeros((len(far), 3))); ids, val = np.concatenate(ids), np.vstack(val)
    keep = np.nonzero(ring >= 5)[0]; new = -np.ones(len(P), int); new[keep] = np.arange(len(keep))
    X[keep] += blend(*stiffness(X[keep], new[F[(ring[F] >= 5).all(1)]]), new[ids], val, 2e-3)
    return X, F[(ring[F] >= 8).all(1)]


def trim(X, F):
    """목은 앱 셰이더에서 흐려지는 곳까지만 남긴다 (scene.mjs의 얼굴 셰이더와 같은 식)."""
    t = X[:, 1] - .30 * np.maximum(0, abs(X[:, 0]) - 58) + 84; F = F[(t[F] > 0).any(1)]; n = len(X)
    part = cg.connected_components(sp.csr_matrix((np.ones(F.size), (F.ravel(), np.roll(F, 1, 1).ravel())), (n, n)), False)[1]
    k, c = np.unique(part[F[:, 0]], return_counts=True); return F[part[F[:, 0]] == k[c.argmax()]]


def pack(X, F, path):
    """이웃한 점끼리 번호가 가깝게 늘어놓고 차이만 저장한다 (손 파일과 같은 그릇)."""
    at = defaultdict(list); [at[v].append(i) for i, t in enumerate(F) for v in t]
    new, done, T, q = {}, np.zeros(len(F), bool), [], [int(np.argmin(X[F].mean(1)[:, 1]))]
    while q or not done.all():
        i = q.pop() if q else int(np.nonzero(~done)[0][0])
        if done[i]: continue
        done[i] = 1; t = np.roll(F[i], -int(np.argmin([new.get(v, 1e9) for v in F[i]])))
        for v in t: new.setdefault(v, len(new))
        T.append([new[v] for v in t]); q += [j for v in t for j in at[v] if not done[j]]
    T, Q = np.array(T), np.round(X[list(new)] / STEP).astype(int); assert abs(Q).max() < 32767
    parts, meta, off = [], {}, 0
    for name, d, n, how in (('tri', np.diff(np.r_[0, T.ravel()]), T.size, dict(how='tri', type='uint16')), ('face', np.concatenate([np.diff(np.r_[0, Q[:, c]]) for c in range(3)]), Q.size, dict(how='pos'))):
        d = d.astype(np.int64) & 0xffff; b = np.concatenate([d & 255, d >> 8]).astype(np.uint8).tobytes(); meta[name] = dict(offset=off, bytes=len(b), count=n, **how); parts.append(b); off += len(b)
    head = json.dumps(dict(kind='face', step=STEP, verts=len(Q), tris=len(T), buffers=meta), separators=(',', ':')).encode()
    raw = (0x444e4848).to_bytes(4, 'little') + len(head).to_bytes(4, 'little') + head + b''.join(parts)
    text = base64.b64encode(gzip.compress(raw, 9, mtime=0)).decode(); open(path, 'w').write(text); print('점', len(Q), '삼각형', len(T), '파일', len(text), '바이트')


def measure():
    import gpytoolbox
    unzip = "const m=await import(app+'packed.mjs'), open=p=>m.unpack(new Uint8Array(gunzipSync(Buffer.from(readFileSync(p,'utf8').replace(/\\s+/g,''),'base64'))));\n"
    v = node(unzip + f"const f=open({json.dumps(str(HEAD))}).buffers; put([f.tri.length,...f.tri,...f.face]);"); n = int(v[0]); T, X = v[1:n + 1].astype(int).reshape(-1, 3), v[n + 1:].reshape(-1, 3)
    # 입과 목을 막아 안팎을 가린다
    nxt = {}; seen = {(a, b) for t in T for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}; [nxt.__setitem__(b, a) for a, b in seen if (b, a) not in seen]
    P, G, left = [X], [T], set(nxt); base = len(X)
    while left:
        l = [min(left)]
        while nxt[l[-1]] != l[0]: l.append(nxt[l[-1]])
        left -= set(l); P.append(X[l].mean(0)[None]); G.append(np.array([[l[i], l[(i + 1) % len(l)], base] for i in range(len(l))])); base += 1
    P, G = np.vstack(P), np.vstack(G).astype(int); S = lips()[0]; U, V = S.shape[:2]; i, j = [k.ravel() for k in np.meshgrid(range(U), range(V), indexing='ij')]
    a, b, c, d = i * V + j, (i + 1) % U * V + j, (i + 1) % U * V + (j + 1) % V, i * V + (j + 1) % V; LT = np.vstack([np.c_[a, b, c], np.c_[a, c, d]]); LP = S.reshape(-1, 3)
    if np.einsum('ij,ij->i', LP[LT[:, 0]], np.cross(LP[LT[:, 1]], LP[LT[:, 2]])).sum() < 0: LT = LT[:, ::-1]
    H = node(unzip + "const h=open(new URL(app+'assets/hands/hands-light.txt')).buffers; put([h.left.length,...h.left,...Array.from({length:9},(_,k)=>[...h['right'+k]]).flat()]);"); m = int(H[0]); H = H[1:].reshape(-1, m // 3, 3)
    holes = json.loads((APP / 'models/compact-study.json').read_text())['holes']; worst = 1e9
    for k, hole in enumerate(holes):
        o = [hole['x'] * 102 / 6.35, 0, 0]; row = [[min(float(np.min(gpytoolbox.signed_distance(h, Q + o, R)[0])) for h in hands) for Q, R in ((P, G), (LP, LT))] for hands in (H[:1], H[1:])]; worst = min(worst, *row[0], *row[1])
        print('구멍', 'ABCDEFGHIJ'[k], '왼손까지: 얼굴 %.1f, 입술 %.1f   오른손까지(컵 9단계 중 최소): 얼굴 %.1f, 입술 %.1f mm' % (*row[0], *row[1]))
    print('가장 가까운 곳 %.1f mm' % worst)


if __name__ == '__main__':
    if len(sys.argv) != 2: sys.exit(__doc__)
    if sys.argv[1] == '--measure': measure()
    else: X, F = fit(*cut_head(*read_ply(sys.argv[1]))); pack(X, trim(X, F), HEAD)
