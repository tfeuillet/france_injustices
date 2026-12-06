// ------------------------------------------------------------------
// Profils de territoires : typologie des territoires selon leurs rangs dans les dimensions cochées.
//
// Démarche de l'analyse des données « à la française » (Lebart, Morineau et Piron ; fonction HCPC de
// FactoMineR, Husson, Josse et Pagès, 2010) :
// 1. ACP normée des rangs des dimensions, chaque territoire pesant selon sa population (ou 1) ;
//    on garde les composantes qui réunissent 90 % de l'inertie, pour écarter le bruit ;
// 2. classification ascendante hiérarchique de Ward sur ces composantes. Au-delà de 3 000 territoires
//    (les communes), une partition préalable en 100 classes par k-means sert de point de départ, comme
//    le fait HCPC sur les grands tableaux ;
// 3. consolidation de la partition coupée en k groupes par k-means, à partir des centres des groupes.
// Le nombre de groupes suggéré est celui où réunir deux groupes de plus coûterait le plus d'inertie,
// relativement à la fusion suivante (critère de HCPC).
// Pour l'interprétation : moyenne des rangs de chaque groupe, valeurs-tests (catdes de FactoMineR) et
// part de variance expliquée par la partition pour chaque variable (η²).
// Fonctionne dans un Web Worker, dans la page, et dans Node pour les tests.
// ------------------------------------------------------------------

const PROFILS = (() => {
  const SEUIL_INERTIE = 0.9, MAX_DIRECT = 3000, CLASSES_PREALABLES = 100;

  // Générateur pseudo-aléatoire déterministe : la même carte donne toujours les mêmes groupes
  function hasard(graine) {
    let s = graine >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }

  // Valeurs et vecteurs propres d'une matrice symétrique (méthode de Jacobi), triés par valeur décroissante
  function jacobi(A0, p) {
    const A = A0.map(l => l.slice()), V = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => +(i === j)));
    for (let balayage = 0; balayage < 100; balayage++) {
      let hors = 0;
      for (let i = 0; i < p; i++) for (let j = i + 1; j < p; j++) hors += A[i][j] * A[i][j];
      if (hors < 1e-22) break;
      for (let i = 0; i < p; i++) for (let j = i + 1; j < p; j++) {
        if (Math.abs(A[i][j]) < 1e-300) continue;
        const th = (A[j][j] - A[i][i]) / (2 * A[i][j]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < p; k++) {
          const aki = A[k][i], akj = A[k][j];
          A[k][i] = c * aki - s * akj; A[k][j] = s * aki + c * akj;
        }
        for (let k = 0; k < p; k++) {
          const aik = A[i][k], ajk = A[j][k];
          A[i][k] = c * aik - s * ajk; A[j][k] = s * aik + c * ajk;
        }
        for (let k = 0; k < p; k++) {
          const vki = V[k][i], vkj = V[k][j];
          V[k][i] = c * vki - s * vkj; V[k][j] = s * vki + c * vkj;
        }
      }
    }
    const ordre = Array.from({ length: p }, (_, i) => i).sort((a, b) => A[b][b] - A[a][a]);
    return { valeurs: ordre.map(i => A[i][i]), vecteurs: ordre.map(i => V.map(l => l[i])) };
  }

  // ACP normée pondérée. X : tableau de p colonnes (Float64Array de longueur n), w : poids.
  function acp(X, w) {
    const p = X.length, n = X[0].length;
    let W = 0; for (let i = 0; i < n; i++) W += w[i];
    const m = X.map(x => { let s = 0; for (let i = 0; i < n; i++) s += w[i] * x[i]; return s / W; });
    const e = X.map((x, j) => { let s = 0; for (let i = 0; i < n; i++) s += w[i] * (x[i] - m[j]) ** 2; return Math.sqrt(s / W) || 1; });
    const Z = X.map((x, j) => Float64Array.from(x, v => (v - m[j]) / e[j]));
    const R = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => {
      let s = 0; for (let i = 0; i < n; i++) s += w[i] * Z[a][i] * Z[b][i]; return s / W;
    }));
    const { valeurs, vecteurs } = jacobi(R, p);
    const total = valeurs.reduce((s, v) => s + Math.max(0, v), 0);
    let q = 0, cumul = 0;
    while (q < p && (q < 2 || cumul < SEUIL_INERTIE * total)) cumul += Math.max(0, valeurs[q++]);
    const F = vecteurs.slice(0, q).map(v => { const f = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < p; j++) s += Z[j][i] * v[j]; f[i] = s; } return f; });
    return { F, q, valeurs, vecteurs, part: valeurs.map(v => Math.max(0, v) / total), cumul: cumul / total };
  }

  // Points en lignes (n x q) à partir des colonnes
  const lignes = (F, n) => Array.from({ length: n }, (_, i) => Float64Array.from(F, f => f[i]));
  const d2 = (a, b) => { let s = 0; for (let j = 0; j < a.length; j++) s += (a[j] - b[j]) ** 2; return s; };

  // k-means pondéré. P : points, w : poids, C : centres de départ. Renvoie l'affectation et les centres.
  function kmeans(P, w, C, iterMax = 100) {
    const n = P.length, k = C.length, q = P[0].length, aff = new Int32Array(n).fill(-1);
    C = C.map(c => Float64Array.from(c));
    for (let it = 0; it < iterMax; it++) {
      let change = 0;
      for (let i = 0; i < n; i++) {
        let best = 0, bd = Infinity;
        for (let g = 0; g < k; g++) { const d = d2(P[i], C[g]); if (d < bd) { bd = d; best = g; } }
        if (aff[i] !== best) { aff[i] = best; change++; }
      }
      const S = Array.from({ length: k }, () => new Float64Array(q)), Wg = new Float64Array(k);
      for (let i = 0; i < n; i++) { const g = aff[i]; Wg[g] += w[i]; for (let j = 0; j < q; j++) S[g][j] += w[i] * P[i][j]; }
      for (let g = 0; g < k; g++) if (Wg[g] > 0) for (let j = 0; j < q; j++) C[g][j] = S[g][j] / Wg[g];
      if (!change) break;
    }
    return { aff, C };
  }
  // Départ du k-means préalable : k-means++ déterministe
  function departPlusPlus(P, w, k, alea) {
    const n = P.length, D = new Float64Array(n).fill(Infinity), C = [];
    let W = 0; for (let i = 0; i < n; i++) W += w[i];
    let r = alea() * W, i0 = 0; while (i0 < n - 1 && (r -= w[i0]) > 0) i0++;
    C.push(P[i0]);
    while (C.length < k) {
      let S = 0;
      for (let i = 0; i < n; i++) { D[i] = Math.min(D[i], d2(P[i], C[C.length - 1])); S += w[i] * D[i]; }
      if (!(S > 0)) break;
      let t = alea() * S, j = 0; while (j < n - 1 && (t -= w[j] * D[j]) > 0) j++;
      C.push(P[j]);
    }
    return C;
  }

  // CAH de Ward pondérée, par l'algorithme de la chaîne des plus proches voisins (O(m²)).
  // Δ(a, b) = wa wb / (wa + wb) ||ca − cb||² : hausse de l'inertie intra-classes en réunissant a et b.
  // Renvoie les m − 1 fusions triées par Δ croissant : [a, b, Δ] avec a, b des indices de départ
  // (le groupe fusionné garde l'indice a).
  function ward(P, w) {
    const m = P.length, D = new Float64Array(m * m), poids = Float64Array.from(w), actif = new Uint8Array(m).fill(1);
    for (let a = 0; a < m; a++) for (let b = a + 1; b < m; b++) D[a * m + b] = D[b * m + a] = poids[a] * poids[b] / (poids[a] + poids[b]) * d2(P[a], P[b]);
    const fusions = [], chaine = [];
    let restants = m;
    while (restants > 1) {
      if (!chaine.length) { let a = 0; while (!actif[a]) a++; chaine.push(a); }
      const a = chaine[chaine.length - 1], prec = chaine.length > 1 ? chaine[chaine.length - 2] : -1;
      let b = -1, bd = Infinity;
      for (let c = 0; c < m; c++) if (actif[c] && c !== a) { const d = D[a * m + c]; if (d < bd || (d === bd && c === prec)) { bd = d; b = c; } }
      if (b === prec) {
        chaine.pop(); chaine.pop();
        const x = Math.min(a, b), y = Math.max(a, b), wx = poids[x], wy = poids[y], dxy = D[x * m + y];
        for (let c = 0; c < m; c++) if (actif[c] && c !== x && c !== y) {
          const wc = poids[c], v = ((wx + wc) * D[x * m + c] + (wy + wc) * D[y * m + c] - wc * dxy) / (wx + wy + wc);
          D[x * m + c] = D[c * m + x] = v;
        }
        poids[x] = wx + wy; actif[y] = 0; restants--;
        fusions.push([x, y, dxy]);
      } else chaine.push(b);
    }
    return fusions.sort((u, v) => u[2] - v[2]);
  }
  // Partition en k groupes à partir des fusions (les m − k premières)
  function couper(fusions, m, k) {
    const parent = Int32Array.from({ length: m }, (_, i) => i);
    const racine = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    for (let f = 0; f < m - k; f++) { const [a, b] = fusions[f]; parent[racine(b)] = racine(a); }
    const num = new Map(), aff = new Int32Array(m);
    for (let i = 0; i < m; i++) { const r = racine(i); if (!num.has(r)) num.set(r, num.size); aff[i] = num.get(r); }
    return aff;
  }

  // Critère du nombre de groupes : g(k) = hausse d'inertie pour passer de k à k − 1 groupes ;
  // on retient k qui maximise g(k) / g(k + 1), entre kMin et kMax.
  function suggerer(fusions, kMin = 3, kMax = 8) {
    const m = fusions.length + 1, g = k => fusions[m - k][2];
    let best = kMin, bv = -Infinity;
    for (let k = kMin; k <= Math.min(kMax, m - 1); k++) { const v = g(k) / g(k + 1); if (v > bv) { bv = v; best = k; } }
    return best;
  }

  // o = { X: [p colonnes de rangs 0..1, NaN si manquant], noms, Xsupp: [colonnes illustratives], p: poids (ou null), k: 0 = suggéré }
  function calculer(o) {
    const n0 = o.X[0].length, pdim = o.X.length;
    if (pdim < 2) return { erreur: "Il faut au moins deux dimensions cochées pour dresser des profils." };
    const garde = [];
    for (let i = 0; i < n0; i++) if (o.X.every(x => Number.isFinite(x[i])) && (!o.p || o.p[i] > 0)) garde.push(i);
    const n = garde.length;
    if (n < 20) return { erreur: "Trop peu de territoires renseignés pour toutes les dimensions cochées." };
    const X = o.X.map(x => Float64Array.from(garde, i => x[i])), w = Float64Array.from(garde, i => o.p ? o.p[i] : 1);
    const A = acp(X, w), P = lignes(A.F, n);
    let W = 0; for (let i = 0; i < n; i++) W += w[i];
    let inertieTotale = 0;
    { const c = new Float64Array(A.q); for (let i = 0; i < n; i++) for (let j = 0; j < A.q; j++) c[j] += w[i] * P[i][j] / W;
      for (let i = 0; i < n; i++) inertieTotale += w[i] * d2(P[i], c); }
    // classes de départ : chaque territoire, ou les classes d'un k-means préalable
    let base = P, wb = w, avant = null;
    if (n > MAX_DIRECT) {
      const r = kmeans(P, w, departPlusPlus(P, w, CLASSES_PREALABLES, hasard(12345)), 50);
      const Wg = new Float64Array(r.C.length); for (let i = 0; i < n; i++) Wg[r.aff[i]] += w[i];
      const vivantes = r.C.map((c, g) => g).filter(g => Wg[g] > 0), renum = new Int32Array(r.C.length).fill(-1);
      vivantes.forEach((g, k) => renum[g] = k);
      base = vivantes.map(g => r.C[g]); wb = Float64Array.from(vivantes, g => Wg[g]); avant = Int32Array.from(r.aff, g => renum[g]);
    }
    const fusions = ward(base, wb), m = base.length;
    const kMax = Math.min(8, m - 1), suggere = suggerer(fusions, 3, kMax);
    const k = o.k >= 2 && o.k <= kMax ? o.k : suggere;
    // coupure, puis consolidation par k-means à partir des centres des groupes
    const affBase = couper(fusions, m, k);
    let aff0 = avant ? Int32Array.from(avant, c => affBase[c]) : affBase;
    const centres = Array.from({ length: k }, () => new Float64Array(A.q)), Wg0 = new Float64Array(k);
    for (let i = 0; i < n; i++) { const g = aff0[i]; Wg0[g] += w[i]; for (let j = 0; j < A.q; j++) centres[g][j] += w[i] * P[i][j]; }
    centres.forEach((c, g) => { for (let j = 0; j < A.q; j++) c[j] /= Wg0[g]; });
    const cons = kmeans(P, w, centres);
    let aff = cons.aff;
    // groupes éventuellement vidés par la consolidation : on renumérote
    const Wg = new Float64Array(k); for (let i = 0; i < n; i++) Wg[aff[i]] += w[i];
    const vivants = Array.from({ length: k }, (_, g) => g).filter(g => Wg[g] > 0);
    // inertie intra après consolidation
    let intra = 0;
    for (let i = 0; i < n; i++) intra += w[i] * d2(P[i], cons.C[aff[i]]);
    // statistiques par groupe sur les rangs (0..100) des variables actives et illustratives
    const vars = o.X.concat(o.Xsupp || []);
    const stats = vars.map(x => {
      const v = Float64Array.from(garde, i => x[i]);
      let s = 0, ws = 0; for (let i = 0; i < n; i++) if (Number.isFinite(v[i])) { s += w[i] * v[i]; ws += w[i]; }
      const moy = s / ws; let var_ = 0, N = 0;
      for (let i = 0; i < n; i++) if (Number.isFinite(v[i])) { var_ += w[i] * (v[i] - moy) ** 2; N++; }
      var_ /= ws;
      const mg = new Float64Array(k), wgv = new Float64Array(k), ng = new Float64Array(k);
      for (let i = 0; i < n; i++) if (Number.isFinite(v[i])) { mg[aff[i]] += w[i] * v[i]; wgv[aff[i]] += w[i]; ng[aff[i]]++; }
      let entre = 0;
      for (let g = 0; g < k; g++) if (wgv[g] > 0) { mg[g] /= wgv[g]; entre += wgv[g] * (mg[g] - moy) ** 2; }
      const vtest = Array.from(mg, (m_, g) => ng[g] > 0 && N > ng[g] && var_ > 0 ? (m_ - moy) / Math.sqrt(var_ / ng[g] * (N - ng[g]) / (N - 1)) : 0);
      return { moy, moyennes: Array.from(mg), vtest, eta2: var_ > 0 ? entre / ws / var_ : 0 };
    });
    // ordre des groupes : du plus désavantagé au moins désavantagé (moyenne des rangs des dimensions)
    const niveauG = g => o.X.reduce((s, _, j) => s + stats[j].moyennes[g], 0) / pdim;
    const ordre = vivants.slice().sort((a, b) => niveauG(b) - niveauG(a)), rangG = new Int32Array(k).fill(-1);
    ordre.forEach((g, r) => rangG[g] = r);
    const groupe = new Int32Array(n0).fill(-1);
    garde.forEach((i, t) => groupe[i] = rangG[aff[t]]);
    const K = ordre.length, reordonner = a => ordre.map(g => a[g]);
    const effectif = new Array(K).fill(0), poidsG = new Array(K).fill(0);
    for (let t = 0; t < n; t++) { const r = rangG[aff[t]]; effectif[r]++; poidsG[r] += w[t]; }
    // gains d'inertie des dernières fusions (de 10 groupes à 1), pour le graphique du choix de k
    // (rapportés à l'inertie totale de l'ACP, comme dans HCPC)
    const inertieACP = W * A.valeurs.reduce((s, v) => s + Math.max(0, v), 0);
    const gains = []; for (let kk = 2; kk <= Math.min(10, m); kk++) gains.push({ k: kk, gain: fusions[m - kk][2] / inertieACP });
    return {
      n, k: K, suggere, groupe, effectif, part: poidsG.map(x => x / W),
      niveau: ordre.map(niveauG),
      variables: stats.map(s => ({ moy: s.moy, moyennes: reordonner(s.moyennes), vtest: reordonner(s.vtest), eta2: s.eta2 })),
      inertie: { expliquee: (inertieTotale - intra) / inertieACP },
      acp: { q: A.q, cumul: A.cumul, part: A.part },
      gains, prealable: !!avant
    };
  }

  return { calculer, acp, ward, couper, kmeans, suggerer, jacobi };
})();

// ---------- Dans un Web Worker ----------
if (typeof self !== "undefined" && typeof window === "undefined" && typeof importScripts === "function") {
  self.onmessage = e => {
    const { id, o } = e.data;
    try { self.postMessage({ id, res: PROFILS.calculer(o) }); }
    catch (err) { self.postMessage({ id, res: { erreur: String(err) } }); }
  };
}
if (typeof module !== "undefined") module.exports = PROFILS;