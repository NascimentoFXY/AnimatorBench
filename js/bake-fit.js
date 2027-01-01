// Ajuste das curvas do bake (conta pura, sem three.js nem interface: roda também no bake-worker.js)

// Bake enxuto: poucos keyframes "catmullrom" (a curva suave do Blockbench) que reproduzem o resultado
// dentro da tolerância (graus, ângulo real da rotação), conferido em todas as amostras (inclusive
// entre os quadros). Decimação: começa com um keyframe por quadro e testa, um a um, se o movimento
// daquele trecho pode ser feito SEM ele: os valores dos keyframes vizinhos são reotimizados (mínimos
// quadrados) para a curva suave cobrir o trecho; se todas as amostras ficam dentro da tolerância, o
// keyframe sai. Assim um movimento que 2 ou 3 keyframes suaves fazem fica com 2 ou 3 keyframes.
function catmullWeights(a) {
	const a2 = a * a, a3 = a2 * a;
	return [0.5 * (-a + 2 * a2 - a3), 0.5 * (2 - 5 * a2 + 3 * a3), 0.5 * (a + 4 * a2 - 3 * a3), 0.5 * (-a2 + a3)];
}
// Resolve M·X = B (M simétrica; B com C colunas por linha), pulando os zeros: M só tem valores perto da
// diagonal (cada keyframe conversa com os vizinhos) e, no loop, nos cantos. Muda M e B.
function solveSparse(M, B, C) {
	const K = M.length;
	const last = M.map(row => { let j = K - 1; while (j > 0 && row[j] === 0) j--; return j; }); // última coluna usada
	for (let c = 0; c < K; c++) {
		let p = c;
		for (let r = c + 1; r < K; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
		if (p !== c) { [M[c], M[p]] = [M[p], M[c]]; [B[c], B[p]] = [B[p], B[c]]; [last[c], last[p]] = [last[p], last[c]]; }
		const mc = M[c], bc = B[c], d = mc[c], end = last[c];
		if (Math.abs(d) < 1e-12) return null;
		for (let r = c + 1; r < K; r++) {
			const mr = M[r];
			if (mr[c] === 0) continue;
			const k = mr[c] / d, br = B[r];
			for (let j = c; j <= end; j++) mr[j] -= k * mc[j];
			if (end > last[r]) last[r] = end;
			for (let j = 0; j < C; j++) br[j] -= k * bc[j];
		}
	}
	const X = Array.from({ length: K }, () => new Float64Array(C));
	for (let r = K - 1; r >= 0; r--) {
		const mr = M[r], x = X[r], b = B[r];
		for (let j = 0; j < C; j++) x[j] = b[j];
		for (let c = r + 1; c <= last[r]; c++) { const m = mr[c]; if (m !== 0) { const xc = X[c]; for (let j = 0; j < C; j++) x[j] -= m * xc[j]; } }
		for (let j = 0; j < C; j++) x[j] /= mr[r];
	}
	return X;
}
// Mesma conta de rotationToQuat (animation.js), sem three.js: roda também no worker
const DEG = Math.PI / 180;
function toQuat(x, y, z, base, inv, out, o) {
	const ex = (base.x + inv * x * DEG) / 2, ey = (base.y + inv * y * DEG) / 2, ez = (base.z + z * DEG) / 2;
	const c1 = Math.cos(ex), c2 = Math.cos(ey), c3 = Math.cos(ez), s1 = Math.sin(ex), s2 = Math.sin(ey), s3 = Math.sin(ez);
	out[o] = s1 * c2 * c3 - c1 * s2 * s3;
	out[o + 1] = c1 * s2 * c3 + s1 * c2 * s3;
	out[o + 2] = c1 * c2 * s3 - s1 * s2 * c3;
	out[o + 3] = c1 * c2 * c3 + s1 * s2 * s3;
}
// Ajuste de VÁRIOS bones juntos, em uma GRADE REGULAR de keyframes compartilhada (tracks:
// [{ points, base, inv }], todos amostrados nos mesmos tempos). Keyframes desencontrados ou amontoados
// (um por quadro num trecho, longe no outro) fazem a curva suave (catmull-rom) oscilar entre eles: o
// movimento treme. Aqui:
// 1. keyframes a cada N quadros, iguais em todos os bones do grupo (colunas alinhadas na timeline);
// 2. os valores de todos são ajustados juntos (mínimos quadrados) com uma leve penalidade de
//    curvatura, que tira o vai-e-volta sem afastar a curva do resultado;
// 3. só o trecho que passa da tolerância ganha um keyframe no meio (e é reajustado);
// 4. testa vários N e fica com o que dá menos keyframes (empate: o espaçamento maior).
// loop: a curva suave emenda o fim no começo (como no Blockbench).
// springy (física): o balanço é o movimento, não ruído. Sem suavizar a amostra nem fixar cantos, com
// espaçamento sempre igual (mudar o espaçamento muda a velocidade da curva no keyframe: dá um tranco) e
// conferindo também a VELOCIDADE, não só o ângulo: é ela que deixa o movimento "duro" quando se perde.
// Faixas com position: true são de posição (px): 1° de precisão vale 0,2 px.
const PX_TO_DEG = 5;
export function fitRotationCurves(tracksIn, tolerance, { loop = false, springy = false, sync = null } = {}) {
	if (sync) return fitSyncedCurves(tracksIn, tolerance, sync, loop);
	const n = tracksIn[0].points.length;
	const keyIdx0 = tracksIn[0].points.map((p, i) => i).filter(i => tracksIn[0].points[i].key !== false || i === 0 || i === n - 1);
	const perFrame = keyIdx0.length > 1 ? Math.max(1, Math.round((n - 1) / (keyIdx0.length - 1))) : 1;
	// Cantos: quadros onde a velocidade muda de repente em algum bone do grupo (ex.: o joelho chega no
	// limite e para; o pé encosta no chão). Viram keyframes fixos ("âncoras") e a suavização não passa por
	// eles: o canto continua seco, sem a curva passar do ponto
	const anchorSet = new Set([0, n - 1]);
	if (!springy) {
		const acc = keyIdx0.map(() => 0);
		for (const tr of tracksIn) for (let x = 1; x < keyIdx0.length - 1; x++) {
			const p0 = tr.points[keyIdx0[x - 1]].v, p1 = tr.points[keyIdx0[x]].v, p2 = tr.points[keyIdx0[x + 1]].v;
			for (let c = 0; c < 3; c++) acc[x] = Math.max(acc[x], Math.abs(p2[c] - 2 * p1[c] + p0[c]) * (tr.position ? PX_TO_DEG : 1));
		}
		const thr = Math.max(3, tolerance * 3);
		for (let x = 1; x < keyIdx0.length - 1; x++) if (acc[x] > thr && acc[x] >= acc[x - 1] && acc[x] >= acc[x + 1]) anchorSet.add(keyIdx0[x]);
	}
	const anchorsSorted = [...anchorSet].sort((p, q2) => p - q2);
	const spanOf = new Array(n); { let sp = 0; for (let i = 0; i < n; i++) { while (sp < anchorsSorted.length - 1 && i > anchorsSorted[sp + 1]) sp++; spanOf[i] = sp; } }
	// Alvo levemente suavizado (gaussiana de ~1 quadro, dentro de cada trecho entre âncoras): tremidas de um
	// quadro do resultado (IK preso num Limit Rotation, física) não viram keyframe por quadro
	const sigma = perFrame, radius = Math.ceil(sigma * 2.5);
	const kern = []; for (let d = -radius; d <= radius; d++) kern.push(Math.exp(-(d * d) / (2 * sigma * sigma)));
	const tracks = springy ? tracksIn : tracksIn.map(tr => ({ ...tr, points: tr.points.map((p, i) => {
		if (anchorSet.has(i)) return p;
		const lo = anchorsSorted[spanOf[i]], hi = anchorsSorted[Math.min(anchorsSorted.length - 1, spanOf[i] + 1)];
		const v = [0, 0, 0]; let ws = 0;
		for (let d = -radius; d <= radius; d++) {
			const j = i + d;
			if (j < lo || j > hi) continue;
			const w = kern[d + radius];
			ws += w; for (let c = 0; c < 3; c++) v[c] += w * tr.points[j].v[c];
		}
		return { t: p.t, key: p.key, v: v.map(x => x / ws) };
	}) }));
	const pts = tracks[0].points;
	const keyIdx = pts.map((p, i) => i).filter(i => pts[i].key !== false || i === 0 || i === n - 1);
	const out = (idx, vals, interpolation) => tracks.map((tr, ti) => idx.map((i, x) => ({ t: pts[i].t, v: vals[ti][x], interpolation })));
	if (keyIdx.length <= 2) return out(keyIdx, tracks.map(tr => keyIdx.map(i => tr.points[i].v.slice())), 'linear');
	const targets = tracks.map(tr => {
		if (tr.position) return null;
		const list = new Float64Array(n * 4);
		tr.points.forEach((p, i) => toQuat(p.v[0], p.v[1], p.v[2], tr.base, tr.inv, list, i * 4));
		return list;
	});
	const tol = tolerance * Math.PI / 180;
	const q = new Float64Array(4);
	// Contas que só dependem de ONDE estão os keyframes (as mesmas para todas as suavizações)
	const layout = (idx) => {
		const K = idx.length, F = K - 2, wrap = loop && K >= 3, C = tracks.length * 3;
		// pesos catmull de cada amostra (iguais para todos os bones)
		const segs = new Int32Array(n), id4 = new Int32Array(n * 4), w4 = new Float64Array(n * 4);
		let seg = 0;
		for (let k = 0; k < n; k++) {
			while (seg < K - 2 && idx[seg + 1] <= k) seg++;
			const t0 = pts[idx[seg]].t, t1 = pts[idx[seg + 1]].t, o = k * 4;
			const w = catmullWeights(Math.min(1, Math.max(0, (pts[k].t - t0) / Math.max(t1 - t0, 1e-9))));
			segs[k] = seg;
			id4[o] = seg > 0 ? seg - 1 : wrap ? K - 2 : seg; id4[o + 1] = seg; id4[o + 2] = seg + 1; id4[o + 3] = seg + 2 < K ? seg + 2 : wrap ? 1 : seg + 1;
			for (let m = 0; m < 4; m++) w4[o + m] = w[m];
		}
		return { idx, K, F, C, segs, id4, w4, system: null };
	};
	// Soma uma linha (p: keyframes, c: pesos) ao sistema dos mínimos quadrados
	const ids = [0, 0, 0, 0], cs = [0, 0, 0, 0];
	const addRow = (L, M, B, count, k, weight) => { // k: amostra de destino, ou -1 (zero)
		const { K, C, idx } = L;
		for (let a = 0; a < count; a++) {
			if (ids[a] <= 0 || ids[a] >= K - 1) continue;
			const row = M[ids[a] - 1], wc = weight * cs[a];
			for (let b = 0; b < count; b++) if (ids[b] > 0 && ids[b] < K - 1) row[ids[b] - 1] += wc * cs[b];
		}
		for (let j = 0; j < C; j++) {
			const points = tracks[(j / 3) | 0].points, d = j % 3;
			let fixed = 0;
			for (let a = 0; a < count; a++) if (ids[a] <= 0 || ids[a] >= K - 1) fixed += cs[a] * points[ids[a] === 0 ? idx[0] : idx[K - 1]].v[d];
			const rhs = (k < 0 ? 0 : points[k].v[d]) - fixed;
			for (let a = 0; a < count; a++) if (ids[a] > 0 && ids[a] < K - 1) B[ids[a] - 1][j] += weight * cs[a] * rhs;
		}
	};
	const dataSystem = (L) => {
		if (L.system) return L.system;
		const M = Array.from({ length: L.F }, () => new Float64Array(L.F)), B = Array.from({ length: L.F }, () => new Float64Array(L.C));
		for (let k = 0; k < n; k++) {
			let count = 0;
			for (let m = 0; m < 4; m++) {
				const p = L.id4[k * 4 + m], w = L.w4[k * 4 + m];
				let a = 0;
				while (a < count && ids[a] !== p) a++;
				if (a < count) cs[a] += w; else { ids[count] = p; cs[count++] = w; }
			}
			addRow(L, M, B, count, k, 1);
		}
		return L.system = { M, B };
	};
	// Ajusta os valores (pontas fixas nas amostras) e mede o erro de cada trecho entre keyframes.
	// ready: valores prontos (só mede). stop: erro a partir do qual o resultado já não serve; devolve null
	// assim que ele aparece, sem medir o resto
	const fit = (L, smooth = 1, { ready = null, stop = Infinity } = {}) => {
		const { idx, K, F, C, segs, id4, w4 } = L;
		const segMax = new Array(K - 1).fill(0), segSq = new Array(K - 1).fill(0), segN = new Array(K - 1).fill(0);
		let X = null;
		if (F > 0 && !ready) {
			const base = dataSystem(L);
			const M = base.M.map(row => row.slice()), B = base.B.map(row => row.slice());
			// suavização: penalidade na 2ª diferença dos valores (proporcional às amostras por trecho)
			const lambda = smooth * 0.08 * n / Math.max(1, K);
			for (let p = 1; p < K - 1; p++) { ids[0] = p - 1; ids[1] = p; ids[2] = p + 1; cs[0] = 1; cs[1] = -2; cs[2] = 1; addRow(L, M, B, 3, -1, lambda); }
			for (let p = 0; p < F; p++) M[p][p] += 1e-6;
			X = solveSparse(M, B, C);
		}
		const vals = ready || tracks.map((tr, ti) => idx.map((i, p) => p === 0 || p === K - 1 || !X ? tr.points[i].v.slice() : [X[p - 1][ti * 3], X[p - 1][ti * 3 + 1], X[p - 1][ti * 3 + 2]]));
		for (let ti = 0; ti < tracks.length; ti++) {
			const V = vals[ti], tr = tracks[ti], target = targets[ti];
			for (let k = 0; k < n; k++) {
				const o = k * 4, sg = segs[k], w0 = w4[o], w1 = w4[o + 1], w2 = w4[o + 2], w3 = w4[o + 3];
				const a = V[id4[o]], b = V[id4[o + 1]], c = V[id4[o + 2]], d = V[id4[o + 3]];
				const x = w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0], y = w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1], z = w0 * a[2] + w1 * b[2] + w2 * c[2] + w3 * d[2];
				let e;
				if (tr.position) { const v = tr.points[k].v; e = Math.hypot(x - v[0], y - v[1], z - v[2]) * PX_TO_DEG * Math.PI / 180; }
				else {
					toQuat(x, y, z, tr.base, tr.inv, q, 0);
					const dot = q[0] * target[o] + q[1] * target[o + 1] + q[2] * target[o + 2] + q[3] * target[o + 3];
					e = 2 * Math.acos(Math.abs(Math.max(-1, Math.min(1, dot))));
				}
				if (e / 2 > stop) return null;
				if (e > segMax[sg]) segMax[sg] = e;
				segSq[sg] += e * e; segN[sg]++;
				// amostra exatamente num keyframe pertence aos dois trechos
				if (sg > 0 && k === idx[sg] && e > segMax[sg - 1]) segMax[sg - 1] = e;
			}
		}
		// Erro do trecho (em "tolerâncias"): a média quadrática conta inteira; o pico pode ir a 2× (um canto
		// entre dois quadros nunca é seguido exatamente, e um pico isolado não aparece no movimento)
		const segErr = segMax.map((m, sg) => Math.max(segN[sg] ? Math.sqrt(segSq[sg] / segN[sg] / tracks.length) : 0, m / 2));
		if (stop < Infinity && Math.max(...segErr) > stop) return null;
		return { vals, segErr, velErr: springy ? velocityError(L, vals) : 0 };
	};
	// Erro da velocidade (quadro a quadro) em relação à velocidade do próprio movimento: 0 = igual, 1 = parado.
	// Abaixo de ~1 décimo da precisão por quadro ninguém vê: conta como zero (pano quase parado não ganha keyframes)
	const velocityError = ({ id4, w4 }, vals) => {
		let diff = 0, total = 0, count = 0;
		for (let ti = 0; ti < tracks.length; ti++) {
			const V = vals[ti], P = tracks[ti].points, unit = tracks[ti].position ? PX_TO_DEG : 1;
			let last = null;
			for (const i of keyIdx) {
				const o = i * 4;
				const v = [0, 1, 2].map(d => w4[o] * V[id4[o]][d] + w4[o + 1] * V[id4[o + 1]][d] + w4[o + 2] * V[id4[o + 2]][d] + w4[o + 3] * V[id4[o + 3]][d]);
				if (last) for (let d = 0; d < 3; d++) {
					const real = (P[i].v[d] - P[last.i].v[d]) * unit;
					diff += ((v[d] - last.v[d]) * unit - real) ** 2; total += real * real; count++;
				}
				last = { i, v };
			}
		}
		return Math.sqrt(diff * 3 / Math.max(count, 1)) <= tolerance * 0.2 ? 0 : Math.sqrt(diff / Math.max(total, 1e-9));
	};
	// Grade a cada `step` keyframes possíveis, subdividindo só os trechos que passam da tolerância
	const pos = new Map(keyIdx.map((i, x) => [i, x]));
	// max: desiste ao chegar nesse número de keyframes (já há opção melhor; a grade só cresce)
	const build = (step, max = Infinity) => {
		// cada trecho entre âncoras é dividido em partes iguais de ~step quadros
		let idx = [];
		const anch = anchorsSorted.filter(i => pos.has(i));
		for (let a = 0; a < anch.length - 1; a++) {
			const x0 = pos.get(anch[a]), x1 = pos.get(anch[a + 1]);
			const parts = Math.max(1, Math.round((x1 - x0) / step));
			for (let p = 0; p < parts; p++) idx.push(keyIdx[x0 + Math.round((x1 - x0) * p / parts)]);
		}
		idx.push(keyIdx[keyIdx.length - 1]);
		idx = [...new Set(idx)].sort((p1, p2) => p1 - p2);
		// a suavização cede antes de ganhar keyframes: forte, fraca, nenhuma
		const fitSoft = (list) => {
			const L = layout(list);
			for (const sm of [1, 0.25, 0.05]) { const r = fit(L, sm, { stop: tol }); if (r) return r; }
			return fit(L, 0);
		};
		if (idx.length >= max) return null;
		let r = fitSoft(idx);
		for (let it = 0; it < 12; it++) {
			const add = [];
			r.segErr.forEach((e, sg) => {
				if (e <= tol) return;
				const x0 = pos.get(idx[sg]), x1 = pos.get(idx[sg + 1]);
				if (x1 - x0 >= 4) add.push(keyIdx[Math.round((x0 + x1) / 2)]); // nunca mais perto que 2 quadros
			});
			if (!add.length) break;
			idx = [...idx, ...add].sort((p1, p2) => p1 - p2);
			if (idx.length >= max) return null;
			r = fitSoft(idx);
		}
		return { idx, vals: r.vals, err: Math.max(...r.segErr) };
	};
	if (springy) {
		const frames = keyIdx.length - 1;
		const grid = (parts, stop) => {
			const idx = Array.from({ length: parts + 1 }, (_, p) => keyIdx[Math.round(frames * p / parts)]);
			const r = fit(layout(idx), 0.02, { stop });
			return r && { idx, ...r };
		};
		const err = (r) => Math.max(...r.segErr);
		const velTol = 0.1 + 0.2 * Math.min(1, tolerance);
		const finest = grid(Math.max(2, Math.floor(frames / 2))); // nunca mais perto que 2 quadros
		const limit = Math.max(tol, err(finest) * 2) + 1e-9, velLimit = Math.max(velTol, finest.velErr * 1.5) + 1e-9;
		let best = finest;
		for (let parts = 2; parts < frames / 2; parts++) {
			const r = grid(parts, limit);
			if (r && r.velErr <= velLimit) { best = r; break; }
		}
		// A grade adaptada (a mesma dos outros modificadores) serve se ficar com menos keyframes e o mesmo movimento
		const at = new Map(pts.map((p, i) => [p.t, i]));
		const lean = fitRotationCurves(tracksIn, tolerance, { loop });
		if (lean[0].length > 2 && lean[0].length < best.idx.length) {
			const r = { idx: lean[0].map(p => at.get(p.t)), vals: lean.map(l => l.map(p => p.v)) };
			Object.assign(r, fit(layout(r.idx), 0, { ready: r.vals }));
			if (err(r) <= limit * 1.3 && r.velErr <= Math.max(velLimit, best.velErr * 1.4)) best = r;
		}
		return out(best.idx, best.vals, 'catmullrom');
	}
	// Trechos que nem um keyframe por quadro acompanham (ex.: um estalo do IK) ficam com um por quadro
	// em todas as opções; fora deles vale a tolerância. Fica a opção com menos keyframes.
	const minStep = keyIdx.length > 5 ? 2 : 1;
	const finest = build(minStep), floor = finest.err;
	const limit = Math.max(tol, floor * 1.5) + 1e-9; // onde nem a grade mais fina chega na precisão, aceita até 50% a mais que ela
	let best = null;
	const maxStep = Math.max(1, Math.min(Math.floor((keyIdx.length - 1) / 2), 16));
	for (let step = maxStep; step >= minStep; step--) {
		const r = step === minStep ? finest : build(step, best ? best.idx.length : Infinity);
		if (!r || r.err > limit) continue;
		if (!best || r.idx.length < best.idx.length) best = r;
		if (best.idx.length <= 3) break;
	}
	if (!best) best = finest;
	return out(best.idx, best.vals, 'catmullrom');
}

// Bake do IK: as pernas recebem keyframes nos MESMOS tempos dos keyframes dos parentes que as carregam (corpo,
// quadril…), que não são regravados. O pé fica parado porque a perna desfaz, a cada instante, o movimento do
// parente; com os keyframes desencontrados os dois só combinam nos keyframes e o pé treme entre eles.
// Os valores são os exatos de cada tempo (sem suavizar) e o que se confere é a POSIÇÃO das articulações e
// da ponta da cadeia, em pixels: mais uma coluna de keyframes entra onde ela se afasta do resultado.
// sync: { nodes: [{ parent, pos, quat, scale, rot, loc }], checks: [{ node, p }], size: comprimento da cadeia }, com os parentes antes dos
// filhos. pos/quat/scale: valores por amostra (ou um só, se parado); rot/loc: faixa que os substitui, ou -1.
// Parente sem modificador não tem faixa (rot: -1): vale o movimento real dele, das amostras. Faixa com driver: true
// é de um parente que também está sendo cozinhado; amostras com fixed: true são keyframes de parentes e sempre ficam.
export function fitSyncedCurves(tracks, tolerance, { nodes, checks, size }, loop) {
	const pts = tracks[0].points, n = pts.length;
	// 1° de precisão vale 1 px numa perna de 100 px ou mais; nas menores, proporcional ao tamanho
	const tolPx = Math.max(0.02, tolerance * Math.min(1, size / 100)), tolDeg = Math.max(0.02, tolerance * 0.3);
	const at = (list, i) => list[list.length > 1 ? i : 0];
	const world = nodes.map(() => new Float64Array(12)), q = new Float64Array(4);
	// Posição dos pontos conferidos na amostra i, com os valores das faixas em vals
	const solve = (i, vals, out) => {
		nodes.forEach((nd, k) => {
			let p = at(nd.pos, i), r = at(nd.quat, i);
			const s = at(nd.scale, i), W = world[k];
			if (nd.loc >= 0) { const v = vals[nd.loc]; p = [nd.base[0] + tracks[nd.loc].inv * v[0], nd.base[1] + v[1], nd.base[2] + v[2]]; }
			if (nd.rot >= 0) { const v = vals[nd.rot], tr = tracks[nd.rot]; toQuat(v[0], v[1], v[2], tr.base, tr.inv, q, 0); r = q; }
			const [x, y, z, w] = r;
			const m = [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y - z * w) * s[1], 2 * (x * z + y * w) * s[2], p[0],
				2 * (x * y + z * w) * s[0], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z - x * w) * s[2], p[1],
				2 * (x * z - y * w) * s[0], 2 * (y * z + x * w) * s[1], (1 - 2 * (x * x + y * y)) * s[2], p[2]];
			if (nd.parent < 0) { W.set(m); return; }
			const P = world[nd.parent];
			for (let a = 0; a < 12; a += 4) for (let b = 0; b < 4; b++) W[a + b] = P[a] * m[b] + P[a + 1] * m[4 + b] + P[a + 2] * m[8 + b] + (b === 3 ? P[a + 3] : 0);
		});
		checks.forEach(({ node, p }, k) => {
			const W = world[node];
			for (let a = 0; a < 3; a++) out[k * 3 + a] = W[a * 4] * p[0] + W[a * 4 + 1] * p[1] + W[a * 4 + 2] * p[2] + W[a * 4 + 3];
		});
		return out;
	};
	const truth = pts.map((_, i) => solve(i, tracks.map(tr => tr.points[i].v), new Float64Array(checks.length * 3)));
	const got = new Float64Array(checks.length * 3), vals = tracks.map(() => [0, 0, 0]);
	// Erro (em tolerâncias) da amostra i, dentro do trecho sg
	const errorAt = (idx, sg, i) => {
		const K = idx.length, wrap = loop && K >= 3, t0 = pts[idx[sg]].t, u = (pts[i].t - t0) / Math.max(pts[idx[sg + 1]].t - t0, 1e-9);
		const w = catmullWeights(u);
		const id = [idx[sg > 0 ? sg - 1 : wrap ? K - 2 : sg], idx[sg], idx[sg + 1], idx[sg + 2 < K ? sg + 2 : wrap ? 1 : sg + 1]];
		let e = 0;
		tracks.forEach((tr, k) => {
			const P = tr.points, v = vals[k];
			let own = 0;
			for (let c = 0; c < 3; c++) { v[c] = w[0] * P[id[0]].v[c] + w[1] * P[id[1]].v[c] + w[2] * P[id[2]].v[c] + w[3] * P[id[3]].v[c]; own = Math.max(own, Math.abs(v[c] - P[i].v[c])); }
			if (tr.driver) e = Math.max(e, own / (tr.position ? tolPx : tolDeg)); // o que mais ele carrega também não pode mudar
		});
		solve(i, vals, got);
		for (let k = 0; k < got.length; k += 3) e = Math.max(e, Math.hypot(got[k] - truth[i][k], got[k + 1] - truth[i][k + 1], got[k + 2] - truth[i][k + 2]) / tolPx);
		return e;
	};
	const fixed = new Set([0, n - 1]);
	pts.forEach((p, i) => { if (p.fixed) fixed.add(i); });
	let idx = [...fixed].sort((x, y) => x - y);
	for (let grew = true; grew;) {
		grew = false;
		const next = [idx[0]];
		for (let sg = 0; sg < idx.length - 1; sg++) {
			const lo = idx[sg], hi = idx[sg + 1];
			let worst = 1, any = 0, pick = -1;
			for (let i = lo + 1; i < hi; i++) {
				const e = errorAt(idx, sg, i);
				any = Math.max(any, e);
				// fora dos quadros inteiros só quando nem um keyframe por quadro acompanha (um estalo do IK)
				if (pts[i].key !== false && e > worst) { worst = e; pick = i; }
			}
			if (pick < 0 && any > 1) {
				let mid = -1;
				for (let i = lo + 1; i < hi; i++) if (pts[i].key !== false && (mid < 0 || Math.abs(2 * i - lo - hi) < Math.abs(2 * mid - lo - hi))) mid = i;
				if (mid < 0 && any > 2) mid = (lo + hi) >> 1;
				pick = mid;
			}
			if (pick > lo) { next.push(pick); grew = true; }
			next.push(hi);
		}
		idx = next;
	}
	// Tira as colunas que deixaram de fazer falta
	for (let x = idx.length - 2; x > 0; x--) {
		if (fixed.has(idx[x])) continue;
		const less = idx.filter((_, k) => k !== x);
		let ok = true;
		for (let sg = Math.max(0, x - 2); ok && sg <= Math.min(less.length - 2, x + 1); sg++) for (let i = less[sg] + 1; ok && i < less[sg + 1]; i++) ok = errorAt(less, sg, i) <= 1;
		if (ok) idx = less;
	}
	return tracks.map(tr => idx.map(i => ({ t: pts[i].t, v: tr.points[i].v.slice(), interpolation: 'catmullrom' })));
}
