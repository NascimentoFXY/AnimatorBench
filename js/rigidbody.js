// Corpo rígido: simulação de uma cadeia de bones como segmentos rígidos (juntas livres, como um
// ragdoll), com gravidade, quique, atrito e colisão com o chão, com as hitboxes dos outros bones
// do modelo e entre os próprios segmentos.
//
// Hitbox: cada bone tem uma cápsula (segmento + raio) no espaço local dele. O tamanho automático vem
// dos cubos do próprio bone; o projeto guarda só o que o usuário mudou (project.hitboxes[uuid]).
//
// Como a física, a simulação é calculada para a animação inteira (quadro a quadro) e aplicada pelo
// applyPhysics; depois pode ser cozinhada (bake) em keyframes.
import * as THREE from 'three';
import { uuid } from './formats.js';
import { physicsTree, buildParticles, particlePoints, paramAt } from './modifiers.js';

const V3 = (...a) => new THREE.Vector3(...a);
const isBone = (o) => !!(o && o.userData && o.userData.node && o.userData.node.kind === 'group');
const round2 = (v) => Math.round(v * 100) / 100;
const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

export function createRigidBody(endBone, startBone, name) {
	return {
		uuid: uuid(),
		type: 'rigidbody',
		name,
		enabled: true,
		bone: startBone, // bone do modificador: a cadeia começa nele (preso ao parente, ou solto)
		chainRoot: startBone,
		chainLength: 1, // níveis de bones a partir dele (1 = só ele); 0 = todos os filhos
		free: false, // solto: o primeiro bone também se solta e o conjunto cai inteiro
		start: 0, // segundos: antes disso o corpo segue a animação (e herda a velocidade dela)
		gravity: 1, // 1 = gravidade normal (~9,8 m/s²; 16 px = 1 bloco = 1 m)
		stiffness: 0, // 0 = juntas soltas (ragdoll); 1 = segue a forma da animação
		bounce: 0.25,
		friction: 0.6,
		drag: 0.02, // resistência do ar
		collideGround: true,
		groundY: 0,
		collideBones: true,
		selfCollide: true,
		influence: 1,
	};
}

// ---------------------------------------------------------------------------
// Hitboxes
// ---------------------------------------------------------------------------

// Cápsula automática: caixa dos cubos do próprio bone (espaço local), no eixo mais comprido
export function autoHitbox(obj) {
	if (obj.userData.hitboxAuto) return obj.userData.hitboxAuto;
	obj.updateMatrixWorld(true);
	const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
	const box = new THREE.Box3(), v = V3(), m = new THREE.Matrix4();
	for (const c of obj.children) {
		if (isBone(c) || !c.userData.node) continue;
		c.traverse(o => {
			if (!o.isMesh || !o.geometry || !o.geometry.attributes.position || o.userData.hitbox) return;
			m.multiplyMatrices(inv, o.matrixWorld);
			const pos = o.geometry.attributes.position;
			for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m));
		});
	}
	let hb;
	if (box.isEmpty()) hb = { center: [0, 0, 0], axis: 'y', radius: 1, length: 2, empty: true };
	else {
		const size = box.getSize(V3()), c = box.getCenter(V3());
		const dims = [size.x, size.y, size.z];
		const ai = dims.indexOf(Math.max(...dims));
		const others = dims.filter((_, i) => i !== ai);
		const radius = Math.max(0.25, (others[0] + others[1]) / 4);
		hb = { center: [round2(c.x), round2(c.y), round2(c.z)], axis: 'xyz'[ai], radius: round2(radius), length: round2(Math.max(dims[ai], 2 * radius)), empty: false };
	}
	obj.userData.hitboxAuto = hb;
	return hb;
}

// Hitbox efetiva (automática + o que o usuário mudou)
export function boneHitbox(project, obj) {
	const auto = autoHitbox(obj);
	const ov = (project && project.hitboxes && project.hitboxes[obj.userData.uuid]) || {};
	const radius = Math.max(0.05, ov.radius !== undefined ? Number(ov.radius) : auto.radius);
	const length = Math.max(2 * radius, ov.length !== undefined ? Number(ov.length) : auto.length);
	const offset = ov.offset || [0, 0, 0];
	return {
		enabled: ov.enabled !== undefined ? !!ov.enabled : !auto.empty,
		radius, length,
		axis: ov.axis || auto.axis,
		center: auto.center.map((c, i) => c + (Number(offset[i]) || 0)),
		offset, auto, custom: Object.keys(ov).length > 0,
	};
}

// Segmento da cápsula no espaço local do bone
export function hitboxLocalSegment(hb) {
	const half = Math.max(0, hb.length / 2 - hb.radius);
	const d = V3(...AXIS[hb.axis] || AXIS.y);
	const c = V3(...hb.center);
	return [c.clone().addScaledVector(d, -half), c.clone().addScaledVector(d, half)];
}

// ---------------------------------------------------------------------------
// Geometria
// ---------------------------------------------------------------------------

// Pontos mais próximos entre os segmentos p1-q1 e p2-q2 (Ericson, Real-Time Collision Detection)
const _d1 = V3(), _d2 = V3(), _r = V3();
function closestSegSeg(p1, q1, p2, q2, c1, c2) {
	_d1.subVectors(q1, p1); _d2.subVectors(q2, p2); _r.subVectors(p1, p2);
	const a = _d1.dot(_d1), e = _d2.dot(_d2), f = _d2.dot(_r);
	let s, t;
	if (a <= 1e-9 && e <= 1e-9) { s = t = 0; }
	else if (a <= 1e-9) { s = 0; t = Math.min(1, Math.max(0, f / e)); }
	else {
		const c = _d1.dot(_r);
		if (e <= 1e-9) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
		else {
			const b = _d1.dot(_d2), denom = a * e - b * b;
			s = denom > 1e-9 ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
			t = (b * s + f) / e;
			if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
			else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
		}
	}
	c1.copy(p1).addScaledVector(_d1, s);
	c2.copy(p2).addScaledVector(_d2, t);
	return [s, t];
}

// ---------------------------------------------------------------------------
// Simulação
// ---------------------------------------------------------------------------

// poseAt(t) aplica a pose animada (keyframes + modificadores anteriores). Tudo é calculado no espaço
// do modelo (Y para cima, chão em groundY). Retorna as partículas por quadro, como simulatePhysics.
export function simulateRigidBody(viewport, mod, poseAt, { length, fps }) {
	const tree = physicsTree(viewport, mod);
	if (!tree.length) return null;
	const parts = buildParticles(viewport, tree);
	const n = parts.length;
	const project = viewport.project;
	const root = viewport.modelRoot;
	const frames = Math.max(1, Math.round(length * fps));
	const S = 10, ITER = 6;
	const h = 1 / (fps * S);

	// Segmentos: partícula pai → partícula k, com o raio da hitbox do bone que os liga
	const segs = [];
	parts.forEach((p, k) => {
		if (p.parent < 0) return;
		const bone = tree[p.parent].obj;
		const hb = boneHitbox(project, bone);
		segs.push({ i: p.parent, j: k, r: hb.enabled ? hb.radius : 0.5, bone });
	});
	const pr = new Array(n).fill(0.5); // raio de cada partícula (para o chão)
	for (const s of segs) { pr[s.i] = Math.max(pr[s.i], s.r); pr[s.j] = Math.max(pr[s.j], s.r); }

	// Obstáculos: hitboxes dos outros bones (seguem a animação). Fora: os da própria cadeia e os
	// bones que vão junto com ela (descendentes).
	const inTree = new Set(tree.map(t => t.obj));
	const carried = (o) => { for (let p = o; p && p !== root; p = p.parent) if (inTree.has(p)) return true; return false; };
	const obstacles = [];
	if (mod.collideBones) {
		for (const obj of viewport.objectsByUuid.values()) {
			if (!isBone(obj) || carried(obj) || !obj.visible) continue;
			const hb = boneHitbox(project, obj);
			if (!hb.enabled) continue;
			obstacles.push({ obj, r: hb.radius, local: hitboxLocalSegment(hb) });
		}
	}
	const inv = new THREE.Matrix4();
	const sample = (t) => {
		poseAt(t);
		root.updateMatrixWorld(true);
		inv.copy(root.matrixWorld).invert();
		const pts = particlePoints(tree, parts).map(p => p.applyMatrix4(inv));
		const obs = obstacles.map(o => o.local.map(p => o.obj.localToWorld(p.clone()).applyMatrix4(inv)));
		return { pts, obs };
	};

	const first = sample(0);
	const lengths = parts.map((p, k) => p.parent < 0 ? 0 : first.pts[k].distanceTo(first.pts[p.parent]));
	const c1 = V3(), c2 = V3(), nrm = V3();
	// Pares que já se tocam na pose inicial (junta com o parente, partes encostadas) não colidem
	const pairOK = segs.map(s => obstacles.map((o, oi) => {
		closestSegSeg(first.pts[s.i], first.pts[s.j], first.obs[oi][0], first.obs[oi][1], c1, c2);
		return c1.distanceTo(c2) > s.r + o.r + 0.25;
	}));
	const selfPairs = [];
	if (mod.selfCollide) {
		for (let a = 0; a < segs.length; a++) for (let b = a + 1; b < segs.length; b++) {
			const A = segs[a], B = segs[b];
			if (A.i === B.i || A.i === B.j || A.j === B.i || A.j === B.j) continue; // vizinhos na junta
			closestSegSeg(first.pts[A.i], first.pts[A.j], first.pts[B.i], first.pts[B.j], c1, c2);
			if (c1.distanceTo(c2) > A.r + B.r + 0.25) selfPairs.push([a, b]);
		}
	}

	const free = !!mod.free;
	const start = Math.max(0, Number(mod.start) || 0);
	const pinned = parts.map(p => p.parent < 0 && !free);
	const w = pinned.map(p => p ? 0 : 1);
	const x = first.pts.map(p => p.clone());
	const xp = first.pts.map(p => p.clone());
	const vin = new Array(n).fill(0);
	const contact = new Array(n).fill(false);
	const P = first.pts.map(p => p.clone());
	const O = first.obs.map(s => s.map(p => p.clone()));
	const g = V3();
	let stiff = 0, bounce = 0, friction = 0, drag = 0;
	const readParams = (t) => {
		g.set(0, -paramAt(viewport, mod, 'gravity', t, 1) * 160, 0); // px/s² (16 px = 1 m)
		stiff = Math.max(0, Math.min(1, paramAt(viewport, mod, 'stiffness', t, 0)));
		bounce = Math.max(0, Math.min(1, Number(mod.bounce) || 0));
		friction = Math.max(0, Math.min(1, Number(mod.friction) || 0));
		drag = Math.max(0, Math.min(1, Number(mod.drag) || 0));
	};
	const groundY = Number(mod.groundY) || 0;
	const tmp = V3(), target = V3();

	// Empurra o segmento (a, b) para fora por pen na direção nrm, no ponto de parâmetro s
	const pushSeg = (a, b, s, amount) => {
		const wa = w[a] * (1 - s), wb = w[b] * s;
		const denom = wa * (1 - s) + wb * s;
		if (denom < 1e-9) return;
		const l = amount / denom;
		if (wa) x[a].addScaledVector(nrm, l * wa);
		if (wb) x[b].addScaledVector(nrm, l * wb);
	};

	const out = [];
	const record = () => out.push(x.map(p => p.clone()));
	record();
	let prev = first;
	for (let f = 1; f <= frames; f++) {
		const cur = sample(f / fps);
		readParams((f - 0.5) / fps);
		for (let sub = 1; sub <= S; sub++) {
			const a = sub / S;
			const t = (f - 1 + a) / fps;
			for (let k = 0; k < n; k++) P[k].lerpVectors(prev.pts[k], cur.pts[k], a);
			for (let o = 0; o < O.length; o++) { O[o][0].lerpVectors(prev.obs[o][0], cur.obs[o][0], a); O[o][1].lerpVectors(prev.obs[o][1], cur.obs[o][1], a); }
			// Antes do início: segue a animação (a velocidade fica guardada em x - xp)
			if (t < start - 1e-6) {
				for (let k = 0; k < n; k++) { xp[k].copy(x[k]); x[k].copy(P[k]); }
				continue;
			}
			// Integração (Verlet)
			for (let k = 0; k < n; k++) {
				if (pinned[k]) { x[k].copy(P[k]); xp[k].copy(P[k]); continue; }
				tmp.subVectors(x[k], xp[k]).multiplyScalar(1 - drag * 0.1);
				xp[k].copy(x[k]);
				x[k].add(tmp).addScaledVector(g, h * h);
				vin[k] = x[k].y - xp[k].y;
				contact[k] = false;
			}
			// Rigidez: puxa a forma para a da animação (cada segmento na direção animada)
			if (stiff > 0) {
				const pull = stiff >= 0.999 ? 1 : stiff * stiff * 0.35;
				for (let k = 0; k < n; k++) {
					const p = parts[k].parent;
					if (p < 0 || pinned[k]) continue;
					target.subVectors(P[k], P[p]).add(x[p]);
					x[k].lerp(target, pull);
				}
			}
			for (let it = 0; it < ITER; it++) {
				// Comprimentos fixos (segmentos rígidos)
				for (const s of segs) {
					const wi = w[s.i], wj = w[s.j];
					if (wi + wj === 0) continue;
					tmp.subVectors(x[s.j], x[s.i]);
					const d = tmp.length();
					if (d < 1e-9) continue;
					const diff = (d - lengths[s.j]) / (d * (wi + wj));
					x[s.i].addScaledVector(tmp, diff * wi);
					x[s.j].addScaledVector(tmp, -diff * wj);
				}
				// Outros bones do modelo
				for (let si = 0; si < segs.length; si++) {
					const s = segs[si];
					for (let oi = 0; oi < O.length; oi++) {
						if (!pairOK[si][oi]) continue;
						const [ps] = closestSegSeg(x[s.i], x[s.j], O[oi][0], O[oi][1], c1, c2);
						nrm.subVectors(c1, c2);
						const d = nrm.length(), pen = s.r + obstacles[oi].r - d;
						if (pen <= 0) continue;
						if (d > 1e-6) nrm.divideScalar(d); else nrm.set(0, 1, 0);
						pushSeg(s.i, s.j, ps, pen);
					}
				}
				// Entre os próprios segmentos
				for (const [ai, bi] of selfPairs) {
					const A = segs[ai], B = segs[bi];
					const [sa, sb] = closestSegSeg(x[A.i], x[A.j], x[B.i], x[B.j], c1, c2);
					nrm.subVectors(c1, c2);
					const d = nrm.length(), pen = A.r + B.r - d;
					if (pen <= 0) continue;
					if (d > 1e-6) nrm.divideScalar(d); else nrm.set(0, 1, 0);
					pushSeg(A.i, A.j, sa, pen / 2);
					nrm.negate();
					pushSeg(B.i, B.j, sb, pen / 2);
				}
				// Chão
				if (mod.collideGround) {
					for (let k = 0; k < n; k++) {
						if (!w[k]) continue;
						const floor = groundY + pr[k];
						if (x[k].y < floor) { x[k].y = floor; contact[k] = true; }
					}
				}
			}
			// Resposta no chão: quique (inverte a velocidade vertical) e atrito (freia no plano)
			if (mod.collideGround) {
				for (let k = 0; k < n; k++) {
					if (!contact[k]) continue;
					const vy = vin[k];
					xp[k].y = vy < -0.05 ? x[k].y + vy * bounce : x[k].y;
					xp[k].x += (x[k].x - xp[k].x) * friction;
					xp[k].z += (x[k].z - xp[k].z) * friction;
				}
			}
		}
		prev = cur;
		record();
	}
	return { fps, frames, points: out, parts: parts.map(p => ({ node: p.node, tip: p.tip, parent: p.parent })), nodes: tree.length, free };
}
