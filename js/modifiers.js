// Modificadores de bones (como os "bone constraints" do Blender).
// Eles agem sobre a pose depois que os keyframes são aplicados e não são gravados nos keyframes:
// para o Blockbench e o Minecraft, o resultado precisa ser "cozinhado" (bake) em keyframes.
import * as THREE from 'three';
import { uuid } from './formats.js';
import { rotationToQuat, quatToRotation, sampleChannel } from './animation.js';

export const MODIFIER_TYPES = {
	ik: { label: 'Inverse Kinematics (IK)', short: 'IK' },
	physics: { label: 'Física (cadeia: cauda, orelha, cabelo…)', short: 'Física' },
	lookat: { label: 'Look At (o bone olha para um ponto)', short: 'Look At' },
	limitrot: { label: 'Limit Rotation (limita a rotação por eixo)', short: 'Limit Rot' },
	rigidbody: { label: 'Corpo rígido (cai e colide com o chão e o modelo)', short: 'Corpo rígido' },
	noise: { label: 'Ruído / Onda (movimento procedural)', short: 'Ruído' },
	fakeparent: { label: 'Falso Parente (segue outro bone sem mudar a hierarquia)', short: 'Parente' },
};

// Ruído / Onda: soma por cima da animação uma rotação procedural (respiração, tremor, balanço de
// cauda/antena). Onda = seno; Ruído = soma de senos de frequências diferentes (orgânico, sem repetir
// à vista). "Fechar loop" ajusta a frequência para um número inteiro de ciclos na duração da animação.
// Cadeia: desce N níveis pelos filhos, cada nível atrasado (o movimento "passa" pela cauda).
export function createNoise(boneUuid, name) {
	return {
		uuid: uuid(), type: 'noise', name, enabled: true, bone: boneUuid,
		mode: 'wave', // 'wave' | 'noise'
		ampX: 0, ampY: 10, ampZ: 0, // graus
		frequency: 1, // ciclos por segundo
		phase: 0, // graus
		chain: 0, // níveis de filhos (0 = só o bone)
		delay: 0.1, // atraso por nível (s)
		falloff: 1, // multiplicador da amplitude por nível
		seed: Math.floor(Math.random() * 1000),
		loop: true,
		influence: 1,
	};
}
export function noiseBones(viewport, mod) {
	const root = viewport.objectsByUuid.get(mod.bone);
	if (!root) return [];
	const bones = new Set(viewport.bones);
	const out = [];
	const walk = (o, d) => {
		out.push({ obj: o, d });
		if (d >= (Number(mod.chain) || 0)) return;
		for (const c of o.children) if (bones.has(c)) walk(c, d + 1);
	};
	walk(root, 0);
	return out;
}
// Valor da onda/ruído (−1…1) no tempo t
export function noiseValue(mod, axis, t, freq, loopLen) {
	const ph = (Number(mod.phase) || 0) * Math.PI / 180;
	if (mod.mode !== 'noise') return Math.sin(2 * Math.PI * freq * t + ph);
	// Ruído: 3 senos com fases do seed; no loop, multiplicadores inteiros (fecha o ciclo)
	const s = (Number(mod.seed) || 0) * 12.9898 + axis * 78.233;
	const r = (k) => { const x = Math.sin(s + k * 37.719) * 43758.5453; return (x - Math.floor(x)) * 2 * Math.PI; };
	const m = loopLen ? [1, 2, 3] : [1, 2.137, 3.713];
	return (0.55 * Math.sin(2 * Math.PI * freq * m[0] * t + ph + r(1)) + 0.3 * Math.sin(2 * Math.PI * freq * m[1] * t + r(2)) + 0.15 * Math.sin(2 * Math.PI * freq * m[2] * t + r(3)));
}
export function solveNoise(viewport, mod) {
	const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	if (influence <= 0) return true;
	const t = viewport.poseTime || 0;
	const prepared = viewport.preparedAnimation;
	const L = prepared && prepared.animation && prepared.animation.length || 0;
	let freq = Math.max(0, paramAt(viewport, mod, 'frequency', undefined, 1));
	const loopLen = mod.loop && L > 0 ? L : 0;
	if (loopLen) freq = Math.max(1, Math.round(freq * L)) / L;
	const amps = ['X', 'Y', 'Z'].map(a => paramAt(viewport, mod, 'amp' + a, undefined, 0));
	if (!amps.some(a => a)) return true;
	const inv = viewport.project && viewport.project.invertAnimationAxes ? -1 : 1;
	const delay = Number(mod.delay) || 0, falloff = mod.falloff ?? 1;
	const q = new THREE.Quaternion();
	for (const { obj, d } of noiseBones(viewport, mod)) {
		let td = t - d * delay;
		if (loopLen) td = ((td % loopLen) + loopLen) % loopLen;
		const k = influence * Math.pow(falloff, d);
		const v = amps.map((a, i) => a * k * noiseValue(mod, i, td, freq, loopLen));
		rotationToQuat(v, ZERO_EULER, inv, q);
		// Os eixos do bone mudaram no modo Modelar (Aplicar/Alinhar rotação): continua nos de quando foi criado
		const f = mod.frames && mod.frames[obj.userData.uuid];
		if (f) { const F = new THREE.Quaternion(...f); q.premultiply(F).multiply(F.invert()); }
		obj.quaternion.multiply(q);
	}
	viewport.modelRoot.updateMatrixWorld(true);
	return true;
}
// Modificadores simulados (física e corpo rígido): mesma cadeia, cache e aplicação
export const SIM_TYPES = new Set(['physics', 'rigidbody']);

// Limit Rotation (como o "Limit Rotation" do Blender): prende cada eixo marcado entre mín. e máx.
// Graus relativos ao repouso, na convenção dos keyframes (o que aparece nos campos X/Y/Z).
// Os keyframes podem passar do limite: o modificador prende o resultado.
export function createLimitRotation(boneUuid, name) {
	return {
		uuid: uuid(), type: 'limitrot', name, enabled: true, bone: boneUuid,
		useX: false, minX: 0, maxX: 0,
		useY: false, minY: 0, maxY: 0,
		useZ: false, minZ: 0, maxZ: 0,
		// Espaço dos ângulos: 0 = local (em relação ao parente, como os keyframes); 1 = global (rotação do
		// bone no mundo/modelo em relação ao repouso, não importa como os parentes giraram). Animável:
		// valores entre 0 e 1 misturam os dois resultados.
		globalSpace: 0,
		influence: 1,
	};
}

// Falso Parente (como o "Child Of" do Blender): o bone acompanha outro bone como se fosse filho dele, sem
// mudar o modelo. Ex.: pernas soltas do tronco. Os keyframes do bone continuam valendo por cima.
export function createFakeParent(boneUuid, parentUuid, name) {
	return { uuid: uuid(), type: 'fakeparent', name, enabled: true, bone: boneUuid, parent: parentUuid || null, followPosition: true, followRotation: true, influence: 1 };
}
// Bones que mudam a pose deste: ele, os parentes e os falsos parentes (com os parentes deles).
// all: conta também os modificadores desligados (para não deixar criar um ciclo)
export function inputBones(viewport, id, all) {
	const mods = ((viewport.project && viewport.project.modifiers) || []).filter(m => m.type === 'fakeparent' && m.parent && (all || m.enabled));
	const out = new Set();
	const visit = (start) => {
		for (let o = viewport.objectsByUuid.get(start); o && o !== viewport.modelRoot; o = o.parent) {
			const u = o.userData.uuid;
			if (!u || out.has(u)) continue;
			out.add(u);
			for (const m of mods) if (m.bone === u) visit(m.parent);
		}
	};
	visit(id);
	return out;
}
// Pode ser falso parente: não é o próprio bone, nem parente dele (já o acompanha), nem depende dele (ciclo)
export function canFakeParent(viewport, bone, parent, all) {
	const obj = viewport.objectsByUuid.get(bone), par = viewport.objectsByUuid.get(parent);
	if (!obj || !par || obj === par) return false;
	for (let o = obj.parent; o; o = o.parent) if (o === par) return false;
	return !inputBones(viewport, parent, all).has(bone);
}

// Look At: o bone gira para o eixo escolhido (no repouso: frente = −Z, para onde o modelo olha)
// apontar para um ponto animável (esfera). "Ângulo" gira o bone em volta da direção do olhar.
export const LOOK_AXES = {
	front: { label: 'Frente (−Z)', v: [0, 0, -1] },
	back: { label: 'Trás (+Z)', v: [0, 0, 1] },
	up: { label: 'Cima (+Y)', v: [0, 1, 0] },
	down: { label: 'Baixo (−Y)', v: [0, -1, 0] },
	left: { label: 'Esquerda (+X)', v: [1, 0, 0] },
	right: { label: 'Direita (−X)', v: [-1, 0, 0] },
};
export function createLookAt(boneUuid, name) {
	return {
		uuid: uuid(),
		type: 'lookat',
		name,
		enabled: true,
		bone: boneUuid,
		target: uuid(), // ponto para onde olha (localizador animável, keyframes de posição)
		targetName: 'olhar ' + name.replace(/^Look At\s+/, ''),
		targetPosition: [0, 0, 0],
		axis: 'front',
		angle: 0, // graus: giro em volta da direção do olhar
		influence: 1,
	};
}

// Direções da dobra (pole) no espaço do modelo. O modelo olha para -Z (norte).
export const POLE_DIRECTIONS = {
	front: { label: 'Frente (−Z)', v: [0, 0, -1] },
	back: { label: 'Trás (+Z)', v: [0, 0, 1] },
	left: { label: 'Esquerda (+X)', v: [1, 0, 0] },
	right: { label: 'Direita (−X)', v: [-1, 0, 0] },
	up: { label: 'Cima (+Y)', v: [0, 1, 0] },
	down: { label: 'Baixo (−Y)', v: [0, -1, 0] },
	auto: { label: 'Dobra do próprio modelo', v: null },
};

// IK: o pivô do bone final (ex.: pé) vai até o alvo, girando os parentes da cadeia.
// target: uuid do alvo IK (um localizador animável com keyframes de posição).
export function createIK(boneUuid, chainRoot, name) {
	return {
		uuid: uuid(),
		type: 'ik',
		name,
		enabled: true,
		bone: boneUuid,
		chainRoot,
		target: uuid(),
		targetName: 'IK ' + name.replace(/^IK\s+/, ''),
		targetPosition: [0, 0, 0], // posição de repouso do alvo (espaço do modelo)
		pole: 'front',
		poleAngle: 0, // graus: gira os bones da cadeia no próprio eixo (a dobra não muda)
		followEnd: true, // a direção da dobra acompanha o giro (Y) do bone final
		// Limites por bone da cadeia e por eixo, em graus relativos ao repouso (mesma
		// convenção dos keyframes): { [uuid do bone]: { x: { on, min, max }, y: ..., z: ... } }
		// Pole animável (opcional): ponto para onde a dobra (joelho/cotovelo) aponta.
		// Quando existe, substitui a direção fixa de "pole".
		poleTarget: null,
		poleName: '',
		polePosition: [0, 0, 0],
		influence: 1,
		lockEndRotation: true,
		// A rotação do bone final não herda o giro dos pais (tronco, quadril…): os keyframes dele valem a partir
		// do repouso. Arquivos antigos não têm o campo: continuam herdando
		freeEndRotation: true,
		// Joelho virtual: para membros de 1 bone só (modelos simples, como os do Minecraft). Uma coxa
		// invisível é simulada acima do bone (bone pai virtual); o bone vira a canela.
		virtualKnee: false,
		thighLength: 0, // comprimento da coxa virtual (px); 0 = metade do comprimento do bone
		// Offset: ponto do bone final (px, no espaço local dele, a partir do pivô) que vai até o alvo.
		// 0 = o pivô (com joelho virtual, a ponta do membro). Animável.
		offsetX: 0, offsetY: 0, offsetZ: 0,
	};
}

// Bones da cadeia, do mais próximo do bone final até o parente escolhido (inclusive)
export function chainJoints(viewport, mod) {
	const end = viewport.objectsByUuid.get(mod.bone);
	const joints = [];
	if (!end) return joints;
	if (mod.virtualKnee) return [end]; // o próprio bone é a "coxa"
	for (let o = end.parent; o && o !== viewport.modelRoot; o = o.parent) {
		if (!o.userData.uuid) continue;
		joints.push(o);
		if (o.userData.uuid === mod.chainRoot) break;
	}
	return joints;
}

// O bone final do IK está solto do giro dos pais? (endBaked: a rotação cozinhada já tem esse giro)
export function endIsFree(mod) {
	return mod.type === 'ik' && !mod.virtualKnee && !!mod.lockEndRotation && !!mod.freeEndRotation && !mod.endBaked;
}
// Base (no mundo) a que os keyframes de rotação do bone final se aplicam: a do pai no repouso, misturada com a
// do pai só com os keyframes conforme a influência. Chamar com a pose ainda sem o IK
export function ikEndBase(viewport, mod, end, influence) {
	const q = new THREE.Quaternion();
	restWorldMatrix(viewport, end).decompose(new THREE.Vector3(), q, new THREE.Vector3());
	q.multiply(new THREE.Quaternion().setFromEuler(end.userData.baseRotation).invert());
	if (influence === undefined) influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	return influence < 1 ? end.parent.getWorldQuaternion(new THREE.Quaternion()).slerp(q, influence) : q;
}

const _qp = new THREE.Quaternion();
const V3 = (...a) => new THREE.Vector3(...a);

// Componente de "a" perpendicular a "axis" (axis normalizado)
function perpendicular(a, axis) {
	return a.clone().sub(axis.clone().multiplyScalar(a.dot(axis)));
}

// Matriz de mundo de um bone na pose de repouso (sem animação)
function restWorldMatrix(viewport, obj) {
	const chain = [];
	for (let o = obj; o && o !== viewport.modelRoot; o = o.parent) chain.unshift(o);
	const m = viewport.modelRoot.matrixWorld.clone();
	for (const o of chain) {
		const ud = o.userData;
		m.multiply(new THREE.Matrix4().compose(ud.basePosition, new THREE.Quaternion().setFromEuler(ud.baseRotation), ud.baseScale));
	}
	return m;
}

// Só o giro em torno do Y do mundo (decomposição swing-twist)
function yawOnly(q) {
	const t = new THREE.Quaternion(0, q.y, 0, q.w);
	return t.lengthSq() < 1e-10 ? new THREE.Quaternion() : t.normalize();
}

// Base ortonormal: X = direção do bone, Z = eixo da dobra (normal do plano da cadeia)
function frame(dir, normal) {
	const x = dir.clone().normalize();
	let z = perpendicular(normal, x);
	if (z.lengthSq() < 1e-10) z = perpendicular(Math.abs(x.y) < 0.9 ? V3(0, 1, 0) : V3(1, 0, 0), x);
	z.normalize();
	const y = new THREE.Vector3().crossVectors(z, x);
	return new THREE.Matrix4().makeBasis(x, y, z);
}

// Posições 2D da cadeia no plano da dobra (x ao longo de raiz→alvo, y para o lado da dobra)
function solvePlanar(lengths, dist, initial) {
	const n = lengths.length;
	const total = lengths.reduce((s, l) => s + l, 0);
	if (n === 1) return [[0, 0], [lengths[0], 0]];
	if (n === 2) {
		// Solução analítica (lei dos cossenos): exata e estável, inclusive com a perna esticada
		const [a, b] = lengths;
		const c = Math.min(Math.max(dist, Math.abs(a - b) + 1e-4), a + b - 1e-4);
		const cos = Math.max(-1, Math.min(1, (a * a + c * c - b * b) / (2 * a * c)));
		return [[0, 0], [a * cos, a * Math.sqrt(1 - cos * cos)], [c, 0]];
	}
	// FABRIK no plano, partindo da forma de repouso (dobrada para +y)
	const p = initial.map(q => q.slice());
	const goal = [Math.min(dist, total - 1e-4), 0];
	for (let it = 0; it < 40; it++) {
		p[n] = goal.slice();
		for (let i = n - 1; i >= 0; i--) {
			const dx = p[i][0] - p[i + 1][0], dy = p[i][1] - p[i + 1][1], l = Math.hypot(dx, dy) || 1;
			p[i] = [p[i + 1][0] + dx / l * lengths[i], p[i + 1][1] + dy / l * lengths[i]];
		}
		p[0] = [0, 0];
		for (let i = 0; i < n; i++) {
			const dx = p[i + 1][0] - p[i][0], dy = p[i + 1][1] - p[i][1], l = Math.hypot(dx, dy) || 1;
			p[i + 1] = [p[i][0] + dx / l * lengths[i], p[i][1] + dy / l * lengths[i]];
		}
		if (Math.hypot(p[n][0] - goal[0], p[n][1] - goal[1]) < 1e-4) break;
	}
	return p;
}

// IK com plano de dobra definido: a cadeia é resolvida no plano (raiz, alvo, direção da dobra)
// e cada bone é orientado pela direção do segmento + eixo da dobra. Assim o eixo do
// joelho/cotovelo nunca torce, mesmo com a perna esticada ou o pé fora da linha.
// Ponta de um membro de 1 bone (espaço local): o lado dos cubos oposto ao pivô. Não depende da pose.
export function limbTip(obj) {
	if (obj.userData.limbTip) return obj.userData.limbTip;
	obj.updateMatrixWorld(true);
	const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
	const box = new THREE.Box3(), v = new THREE.Vector3(), m = new THREE.Matrix4();
	for (const c of obj.children) {
		if (isBone(c) || !c.userData.node) continue;
		c.traverse(o => {
			if (!o.isMesh || !o.geometry || !o.geometry.attributes.position || o.userData.hitbox) return;
			m.multiplyMatrices(inv, o.matrixWorld);
			const pos = o.geometry.attributes.position;
			for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m));
		});
	}
	let tip;
	if (box.isEmpty()) tip = V3(0, -8, 0);
	else {
		tip = box.getCenter(V3()).multiplyScalar(2);
		if (tip.length() < 0.5) tip = V3(0, box.min.y, 0); // cubo centrado no pivô: a base
		if (tip.length() < 0.5) tip = V3(0, -8, 0);
	}
	obj.userData.limbTip = tip;
	return tip;
}

// IK de 1 bone com coxa virtual: o bone vira a "canela" e uma coxa invisível é simulada acima dele,
// presa ao parente (quadril virtual = pivô do bone + eixo do bone para cima × comprimento da coxa,
// no repouso). IK de 2 bones (coxa virtual + bone) no plano do pole: o pivô do bone (o joelho) se
// desloca e o bone gira para a ponta chegar ao alvo. O pole (fixo ou animável) dobra esse joelho.
const _qb = new THREE.Quaternion(), _eb = new THREE.Euler();
// Offset do IK no tempo atual (espaço local do bone final)
export function ikOffset(viewport, mod) {
	return V3(paramAt(viewport, mod, 'offsetX', undefined, 0) || 0, paramAt(viewport, mod, 'offsetY', undefined, 0) || 0, paramAt(viewport, mod, 'offsetZ', undefined, 0) || 0);
}
// Ponto do bone final que persegue o alvo (espaço local): pivô (ou ponta, no joelho virtual) + offset
export function ikEffectorLocal(viewport, mod, obj) {
	const base = mod.virtualKnee ? limbTip(obj).clone() : V3();
	return base.add(ikOffset(viewport, mod));
}
export function virtualThighLength(obj, mod) {
	const v = Number(mod.thighLength);
	return v > 0 ? v : Math.max(1, Math.round(limbTip(obj).length() / 2 * 10) / 10);
}
function solveVirtualKnee(viewport, mod, influence) {
	const bone = viewport.objectsByUuid.get(mod.bone);
	const target = viewport.objectsByUuid.get(mod.target);
	const parent = bone && bone.parent;
	if (!bone || !target || !parent) return;
	viewport.modelRoot.updateMatrixWorld(true);
	const tip = limbTip(bone);
	const eff = ikEffectorLocal(viewport, mod, bone);
	const L = eff.length();
	if (L < 1e-4) return;
	const animated = paramAt(viewport, mod, 'thighLength', undefined, 0);
	const thigh = animated > 0 ? Math.max(0.1, animated) : virtualThighLength(bone, mod); // 0 = automático
	// Quadril virtual no espaço do parente: preso a ele (segue posição animada do próprio bone, se houver)
	const base = bone.userData.basePosition || bone.position;
	_qb.setFromEuler(_eb.copy(bone.userData.baseRotation || bone.rotation));
	const restTip = tip.clone().applyQuaternion(_qb).add(base);
	const up = base.clone().sub(restTip).normalize();
	for (const e of bone.userData.fakeParent || []) if (e.quat) up.applyQuaternion(e.quat); // o quadril gira com o falso parente
	const offset = bone.position.clone().sub(base);
	const hipLocal = base.clone().addScaledVector(up, thigh).add(offset);
	const H = parent.localToWorld(hipLocal.clone());
	const kneeFK = bone.getWorldPosition(V3());
	const T = target.getWorldPosition(V3());
	// Escala do mundo (o comprimento do bone está no espaço local)
	const sc = bone.getWorldScale(V3()).x || 1;
	const l1 = thigh * sc, l2 = L * sc;
	let d = T.clone().sub(H);
	let dist = d.length();
	d = dist < 1e-6 ? up.clone().negate().transformDirection(parent.matrixWorld) : d.divideScalar(dist);
	dist = Math.max(Math.abs(l1 - l2) + 1e-4, Math.min(l1 + l2 - 1e-4, dist));
	const poleObj = mod.poleTarget ? viewport.objectsByUuid.get(mod.poleTarget) : null;
	const fixed = POLE_DIRECTIONS[mod.pole] && POLE_DIRECTIONS[mod.pole].v;
	const pole = poleObj ? poleObj.getWorldPosition(V3()).sub(H) : V3(...(fixed || [0, 0, -1]));
	let k = perpendicular(pole, d);
	if (k.lengthSq() < 1e-8) k = perpendicular(V3(0, 0, -1), d);
	if (k.lengthSq() < 1e-8) k = perpendicular(V3(1, 0, 0), d);
	k.normalize();
	const along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
	const K = H.clone().addScaledVector(d, along).addScaledVector(k, Math.sqrt(Math.max(0, l1 * l1 - along * along)));
	const end = H.clone().addScaledVector(d, dist); // alvo (ou o ponto mais perto alcançável)
	// Joelho: o pivô do bone vai para K
	const kneeWorld = kneeFK.clone().lerp(K, influence);
	bone.position.copy(parent.worldToLocal(kneeWorld.clone()));
	bone.updateMatrixWorld(true);
	// Canela: a ponta aponta do joelho para o alvo
	const cur = bone.localToWorld(eff.clone()).sub(kneeWorld).normalize();
	const aim = end.clone().sub(K).normalize();
	const q = new THREE.Quaternion().setFromUnitVectors(cur, aim);
	const twist = (paramAt(viewport, mod, 'poleAngle', undefined, 0) || 0) * Math.PI / 180;
	if (twist) q.premultiply(new THREE.Quaternion().setFromAxisAngle(aim, twist));
	if (influence < 1) q.slerp(new THREE.Quaternion(), 1 - influence);
	const qw = bone.getWorldQuaternion(new THREE.Quaternion());
	parent.getWorldQuaternion(_qp).invert();
	bone.quaternion.copy(_qp).multiply(q).multiply(qw);
	bone.updateMatrixWorld(true);
	if (!viewport.kneePoints) viewport.kneePoints = new Map();
	viewport.kneePoints.set(mod.uuid, [H, K, T]);
}

export function solveIK(viewport, mod) {
	if (mod.virtualKnee) {
		const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
		if (influence > 0) solveVirtualKnee(viewport, mod, influence);
		return;
	}
	const end = viewport.objectsByUuid.get(mod.bone);
	const target = viewport.objectsByUuid.get(mod.target);
	const joints = chainJoints(viewport, mod);
	if (!end || !target || !joints.length) return;
	const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	if (influence <= 0) return;

	viewport.modelRoot.updateMatrixWorld(true);
	const chain = joints.slice().reverse(); // da raiz para o final
	const n = chain.length;
	const nodes = [...chain, end];
	const fk = chain.map(j => j.quaternion.clone());
	const fkEndQuat = end.getWorldQuaternion(new THREE.Quaternion());
	// Rotação final do bone no mundo: a dos keyframes, com ou sem o giro dos pais
	const endWorldQuat = endIsFree(mod) ? ikEndBase(viewport, mod, end, influence).multiply(end.quaternion) : fkEndQuat;

	// Pose de repouso: posições, rotações e comprimentos dos segmentos
	const restM = nodes.map(o => restWorldMatrix(viewport, o));
	const R = restM.map(m => new THREE.Vector3().setFromMatrixPosition(m));
	const restQ = restM.map(m => { const q = new THREE.Quaternion(); m.decompose(new THREE.Vector3(), q, new THREE.Vector3()); return q; });
	const lengths = chain.map((_, i) => Math.max(R[i + 1].distanceTo(R[i]), 1e-4));

	// Plano da dobra no repouso: lado para onde a cadeia já dobra (ou a direção escolhida, se reta)
	let dRest = R[n].clone().sub(R[0]);
	if (dRest.lengthSq() < 1e-10) dRest = V3(0, -1, 0);
	dRest.normalize();
	const fixed = mod.pole !== 'auto' && POLE_DIRECTIONS[mod.pole] ? POLE_DIRECTIONS[mod.pole].v : null;
	let kRest = new THREE.Vector3();
	for (let i = 1; i < n; i++) kRest.add(perpendicular(R[i].clone().sub(R[0]), dRest));
	const restBent = kRest.length() > 0.05;
	if (!restBent) kRest = perpendicular(V3(...(fixed || [0, 0, -1])), dRest);
	if (kRest.lengthSq() < 1e-8) kRest = perpendicular(V3(0, 0, -1), dRest);
	if (kRest.lengthSq() < 1e-8) kRest = perpendicular(V3(1, 0, 0), dRest);
	kRest.normalize();

	// Giro (Y) do bone final em relação ao repouso: a dobra acompanha para onde o pé aponta
	const yaw = mod.followEnd === false ? new THREE.Quaternion() : yawOnly(fkEndQuat.clone().multiply(restQ[n].clone().invert()));

	// Direção da dobra agora
	const root = chain[0].getWorldPosition(new THREE.Vector3());
	const place = (targetPos) => {
	const poleObj = mod.poleTarget ? viewport.objectsByUuid.get(mod.poleTarget) : null;
	let pole;
	if (poleObj) pole = poleObj.getWorldPosition(new THREE.Vector3()).sub(root);
	else if (fixed) pole = V3(...fixed).applyQuaternion(yaw);
	else pole = kRest.clone().applyQuaternion(yaw);

	let d = targetPos.clone().sub(root);
	const dist = d.length();
	if (dist < 1e-6) d = dRest.clone(); else d.normalize();
	let k = perpendicular(pole, d);
	// Pole quase na linha raiz→alvo: usa o lado de repouso girado pelo pé
	if (k.length() < 0.05 * Math.max(pole.length(), 1e-6)) k = perpendicular(kRest.clone().applyQuaternion(yaw), d);
	if (k.lengthSq() < 1e-8) k = perpendicular(V3(0, 0, -1), d);
	if (k.lengthSq() < 1e-8) k = perpendicular(V3(1, 0, 0), d);
	k.normalize();

	// Forma inicial (para FABRIK) = forma de repouso no plano; se reta, levemente curvada
	const total = lengths.reduce((s, l) => s + l, 0);
	let acc = 0;
	const initial = R.map((p, i) => {
		const rel = p.clone().sub(R[0]);
		if (i > 0) acc += lengths[i - 1];
		return [rel.dot(dRest), restBent ? rel.dot(kRest) : Math.sin(Math.PI * acc / total) * total * 0.15];
	});
	const pts = solvePlanar(lengths, dist, initial);
	const P = pts.map(([x, y]) => root.clone().addScaledVector(d, x).addScaledVector(k, y));

	// Orienta cada bone: leva (direção, normal) do repouso para (direção, normal) da solução
	// Ângulo do pole: qual lado do bone (no repouso) fica virado para o pole
	const kFrame = kRest.clone().applyAxisAngle(dRest, (paramAt(viewport, mod, 'poleAngle', undefined, 0) || 0) * Math.PI / 180);
	const normalRest = new THREE.Vector3().crossVectors(dRest, kFrame).normalize();
	const normalNew = new THREE.Vector3().crossVectors(d, k).normalize();
	for (let i = 0; i < n; i++) {
		const restDir = R[i + 1].clone().sub(R[i]);
		const newDir = P[i + 1].clone().sub(P[i]);
		if (restDir.lengthSq() < 1e-10 || newDir.lengthSq() < 1e-10) continue;
		const A = frame(newDir, normalNew).multiply(frame(restDir, normalRest).transpose());
		const world = new THREE.Quaternion().setFromRotationMatrix(A).multiply(restQ[i]);
		chain[i].parent.getWorldQuaternion(_qp).invert();
		chain[i].quaternion.copy(_qp).multiply(world);
		chain[i].updateMatrixWorld(true);
	}

	// Limit Rotation nos bones da cadeia: o IK respeita os limites e reaproxima a ponta do alvo
	const limitMods = chainLimitMods(viewport, chain);
	if (limitMods.size) applyLimits(viewport, limitMods, chain, end, targetPos);
	};
	// Offset: quem vai até o alvo é um ponto do bone final (não o pivô). O pivô mira no alvo
	// menos o offset girado pelo bone; sem "manter rotação", o giro final depende da cadeia: refina.
	const goal = target.getWorldPosition(new THREE.Vector3());
	const off = ikOffset(viewport, mod);
	if (off.lengthSq() < 1e-10) place(goal);
	else {
		const sc = end.getWorldScale(new THREE.Vector3());
		const offW = (q) => off.clone().multiply(sc).applyQuaternion(q);
		if (mod.lockEndRotation) place(goal.clone().sub(offW(endWorldQuat)));
		else {
			// O ponto gira junto com a cadeia: corrige a mira aos poucos (Broyden 3×3) e fica com a melhor
			const aim = goal.clone().sub(offW(endWorldQuat));
			const errAt = (a) => { place(a); return goal.clone().sub(end.localToWorld(off.clone())); };
			let e = errAt(aim), best = { n: e.length(), aim: aim.clone() }, k_reset = 0;
			const J = new THREE.Matrix3(); // inversa aproximada de d(erro)/d(mira), começa em -I
			J.set(1, 0, 0, 0, 1, 0, 0, 0, 1);
			const reach = goal.distanceTo(chain[0].getWorldPosition(new THREE.Vector3())) + off.length() * 2 + 1;
			for (let it = 0; it < 16 && best.n > 0.005; it++) {
				let step = e.clone().applyMatrix3(J);
				// Passo grande demais (fora do alcance): limita
				if (step.length() > reach) step.setLength(reach);
				// Busca em linha: só aceita passo que diminui o erro (senão volta o Jacobiano para -I)
				let next, e2, ok = false;
				for (let k = 0; k < 4; k++) {
					next = aim.clone().add(step);
					e2 = errAt(next);
					if (Number.isFinite(e2.x + e2.y + e2.z) && e2.length() < e.length()) { ok = true; break; }
					step.multiplyScalar(0.5);
				}
				if (!ok) { J.set(1, 0, 0, 0, 1, 0, 0, 0, 1); if (k_reset++ > 2) break; continue; }
				const de = e.clone().sub(e2); // quanto o erro caiu
				const den = step.dot(de.clone().applyMatrix3(J));
				if (Math.abs(den) > 1e-9) {
					// J += (step - J·de) (stepᵀ J) / (stepᵀ J de)
					const u = step.clone().sub(de.clone().applyMatrix3(J));
					const w = step.clone().applyMatrix3(J.clone().transpose());
					const m = J.elements;
					for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 3 + r] += u.getComponent(r) * w.getComponent(c) / den;
				}
				aim.copy(next); e = e2;
				if (e.length() < best.n) best = { n: e.length(), aim: aim.clone() };
			}
			place(best.aim);
		}
	}

	if (influence < 1) {
		chain.forEach((j, i) => { j.quaternion.copy(fk[i].clone().slerp(j.quaternion, influence)); });
		viewport.modelRoot.updateMatrixWorld(true);
	}
	// Mantém a rotação do bone final no mundo (ex.: pé continua plano no chão)
	if (mod.lockEndRotation) {
		end.parent.getWorldQuaternion(_qp).invert();
		end.quaternion.copy(_qp).multiply(endWorldQuat);
		end.updateMatrixWorld(true);
	}
}

// Falso Parente: aplica no bone o quanto o parente se moveu desde o repouso, medido a partir do parente em
// comum dos dois (o movimento que ambos já recebem da hierarquia não conta duas vezes).
export function solveFakeParent(viewport, mod) {
	if (!mod.parent || !canFakeParent(viewport, mod.bone, mod.parent)) return false;
	const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	if (influence <= 0) return true;
	const bone = viewport.objectsByUuid.get(mod.bone), par = viewport.objectsByUuid.get(mod.parent);
	viewport.modelRoot.updateMatrixWorld(true);
	const above = new Set();
	for (let o = bone.parent; o; o = o.parent) above.add(o);
	let common = par.parent;
	while (common && !above.has(common)) common = common.parent;
	if (!common) return false;
	const quatOf = (m) => { const q = new THREE.Quaternion(); m.decompose(V3(), q, V3()); return q; };
	const restP = restWorldMatrix(viewport, par), restC = restWorldMatrix(viewport, common);
	// Pivô do parente: onde estaria sem se mover (só com o parente em comum) e onde está
	const from = V3().setFromMatrixPosition(restP).applyMatrix4(restC.clone().invert()).applyMatrix4(common.matrixWorld);
	const to = from.clone().lerp(V3().setFromMatrixPosition(par.matrixWorld), influence);
	const turn = quatOf(par.matrixWorld).multiply(quatOf(restP).invert()).multiply(quatOf(restC)).multiply(quatOf(common.matrixWorld).invert()).normalize();
	if (influence < 1) turn.slerp(new THREE.Quaternion(), 1 - influence);
	// No espaço do parente real do bone, onde ficam a posição e a rotação dele
	const space = bone.parent.matrixWorld, sq = quatOf(space);
	const matrix = space.clone().invert()
		.multiply(new THREE.Matrix4().makeTranslation(to.x, to.y, to.z))
		.multiply(new THREE.Matrix4().makeRotationFromQuaternion(turn))
		.multiply(new THREE.Matrix4().makeTranslation(-from.x, -from.y, -from.z))
		.multiply(space);
	const entry = { mod, matrix: mod.followPosition === false ? null : matrix, quat: mod.followRotation === false ? null : sq.clone().invert().multiply(turn).multiply(sq) };
	if (entry.matrix) bone.position.applyMatrix4(entry.matrix);
	if (entry.quat) bone.quaternion.premultiply(entry.quat);
	(bone.userData.fakeParent || (bone.userData.fakeParent = [])).push(entry);
	bone.updateMatrixWorld(true);
	return true;
}
// Posição e rotação do bone sem o Falso Parente: é o que vai para os keyframes (o gizmo mexe no resultado).
// baked: modificadores que estão sendo cozinhados (o efeito deles fica)
export function withoutFakeParent(obj, baked) {
	const position = obj.position.clone(), quaternion = obj.quaternion.clone();
	for (const e of (obj.userData.fakeParent || []).slice().reverse()) {
		if (baked && baked.includes(e.mod)) continue;
		if (e.matrix) position.applyMatrix4(e.matrix.clone().invert());
		if (e.quat) quaternion.premultiply(e.quat.clone().invert());
	}
	return { position, quaternion };
}

// Look At: gira o bone (a partir da pose animada, só o necessário) para o eixo escolhido apontar
// para o alvo; depois gira "ângulo" graus em volta da direção do olhar. A influência mistura.
export function solveLookAt(viewport, mod) {
	const bone = viewport.objectsByUuid.get(mod.bone);
	const target = viewport.objectsByUuid.get(mod.target);
	if (!bone || !target) return false;
	const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	if (influence <= 0) return true;
	viewport.modelRoot.updateMatrixWorld(true);
	const pivot = bone.getWorldPosition(new THREE.Vector3());
	const dir = target.getWorldPosition(new THREE.Vector3()).sub(pivot);
	if (dir.lengthSq() < 1e-8) return true;
	dir.normalize();
	// Eixo do olhar agora = eixo no repouso (espaço do modelo) levado pela rotação atual do bone
	const restQ = new THREE.Quaternion();
	restWorldMatrix(viewport, bone).decompose(new THREE.Vector3(), restQ, new THREE.Vector3());
	const world = bone.getWorldQuaternion(new THREE.Quaternion());
	const rootQ = viewport.modelRoot.getWorldQuaternion(new THREE.Quaternion());
	const axisRest = V3(...((LOOK_AXES[mod.axis] || LOOK_AXES.front).v)).applyQuaternion(rootQ);
	const forward = axisRest.applyQuaternion(world.clone().multiply(restQ.clone().invert())).normalize();
	const aimed = new THREE.Quaternion().setFromUnitVectors(forward, dir).multiply(world);
	const angle = paramAt(viewport, mod, 'angle', undefined, 0) || 0;
	if (angle) aimed.premultiply(new THREE.Quaternion().setFromAxisAngle(dir, angle * Math.PI / 180));
	const result = influence < 1 ? world.clone().slerp(aimed, influence) : aimed;
	bone.parent.getWorldQuaternion(_qp).invert();
	bone.quaternion.copy(_qp).multiply(result);
	bone.updateMatrixWorld(true);
	return true;
}

// Rotação de repouso do bone no espaço do modelo (todos os parentes no repouso)
function restModelQuat(viewport, obj) {
	const chain = [];
	for (let o = obj; o && o !== viewport.modelRoot; o = o.parent) chain.unshift(o);
	const q = new THREE.Quaternion(), e = new THREE.Euler(), tmp = new THREE.Quaternion();
	for (const o of chain) {
		const b = o.userData.baseRotation;
		if (b) q.multiply(tmp.setFromEuler(e.set(b.x, b.y, b.z, 'ZYX')));
	}
	return q;
}
// Rotação do bone no espaço do modelo (sem o giro do modelo na cena)
function modelQuat(viewport, obj, local) {
	const rootInv = viewport.modelRoot.getWorldQuaternion(new THREE.Quaternion()).invert();
	const parent = obj.parent.getWorldQuaternion(new THREE.Quaternion());
	return rootInv.multiply(parent).multiply(local || obj.quaternion);
}
const NO_BASE = { x: 0, y: 0, z: 0 };
// Ângulos globais do bone: quanto ele está girado, nos eixos do modelo, em relação ao repouso
export function globalAngles(viewport, obj, ref) {
	viewport.modelRoot.updateMatrixWorld(true);
	const inv = viewport.project && viewport.project.invertAnimationAxes ? -1 : 1;
	const delta = modelQuat(viewport, obj).multiply(restModelQuat(viewport, obj).invert());
	return quatToRotation(delta, NO_BASE, inv, ref || [0, 0, 0]);
}

export function solveLimitRotation(viewport, mod) {
	const obj = viewport.objectsByUuid.get(mod.bone);
	if (!obj || !obj.userData.baseRotation) return false;
	const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	if (influence <= 0 || !(mod.useX || mod.useY || mod.useZ)) return true;
	const inv = viewport.project && viewport.project.invertAnimationAxes ? -1 : 1;
	const clampAll = (v) => {
		let changed = false;
		['X', 'Y', 'Z'].forEach((a, i) => {
			if (!mod['use' + a]) return;
			const lo = paramAt(viewport, mod, 'min' + a, undefined, 0), hi = paramAt(viewport, mod, 'max' + a, undefined, 0);
			const c = Math.min(Math.max(v[i], Math.min(lo, hi)), Math.max(lo, hi));
			if (Math.abs(c - v[i]) > 1e-6) { v[i] = c; changed = true; }
		});
		return changed;
	};
	const g = Math.max(0, Math.min(1, paramAt(viewport, mod, 'globalSpace', undefined, 0) || 0));
	let localQ = null, globalQ = null;
	// Local: ângulos em relação ao parente (os mesmos dos keyframes)
	if (g < 1) {
		const base = obj.userData.baseRotation;
		const v = quatToRotation(obj.quaternion, base, inv, [0, 0, 0]);
		localQ = clampAll(v) ? rotationToQuat(v, base, inv, new THREE.Quaternion()) : obj.quaternion.clone();
	}
	// Global: ângulos da rotação do bone no modelo em relação ao repouso
	if (g > 0) {
		viewport.modelRoot.updateMatrixWorld(true);
		const rest = restModelQuat(viewport, obj);
		const parentModel = modelQuat(viewport, obj, new THREE.Quaternion());
		const delta = parentModel.clone().multiply(obj.quaternion).multiply(rest.clone().invert());
		const v = quatToRotation(delta, NO_BASE, inv, [0, 0, 0]);
		if (clampAll(v)) {
			const limited = rotationToQuat(v, NO_BASE, inv, new THREE.Quaternion()).multiply(rest);
			globalQ = parentModel.invert().multiply(limited);
		} else globalQ = obj.quaternion.clone();
	}
	const result = !globalQ ? localQ : !localQ ? globalQ : localQ.slerp(globalQ, g);
	if (influence < 1) obj.quaternion.slerp(result, influence); else obj.quaternion.copy(result);
	obj.updateMatrixWorld(true);
	return true;
}

// Visualização do Limit Rotation: para cada eixo limitado, o leque por onde o membro pode girar (do
// mín. ao máx., com os outros eixos como estão agora), o ângulo atual e, no espaço local, o que os
// keyframes pedem quando passa do limite. Tudo em coordenadas do mundo.
export function limitRotationFans(viewport, mod) {
	const obj = viewport.objectsByUuid.get(mod.bone);
	if (!obj || !obj.userData.baseRotation || !obj.parent || !(mod.useX || mod.useY || mod.useZ)) return null;
	viewport.modelRoot.updateMatrixWorld(true);
	const inv = viewport.project && viewport.project.invertAnimationAxes ? -1 : 1;
	const tip = limbTip(obj);
	const len = tip.length();
	const radius = Math.max(6, Math.min(36, (len || 8) * 1.45)); // um pouco além da ponta do membro
	const pivot = obj.getWorldPosition(new THREE.Vector3());
	const global = (paramAt(viewport, mod, 'globalSpace', undefined, 0) || 0) >= 0.5;
	const base = obj.userData.baseRotation;
	let cur, toWorld;
	if (!global) {
		const parentW = obj.parent.getWorldQuaternion(new THREE.Quaternion());
		cur = quatToRotation(obj.quaternion, base, inv, [0, 0, 0]);
		toWorld = (v) => parentW.clone().multiply(rotationToQuat(v, base, inv, new THREE.Quaternion()));
	} else {
		const rest = restModelQuat(viewport, obj);
		const rootW = viewport.modelRoot.getWorldQuaternion(new THREE.Quaternion());
		cur = quatToRotation(modelQuat(viewport, obj).multiply(rest.clone().invert()), NO_BASE, inv, [0, 0, 0]);
		toWorld = (v) => rootW.clone().multiply(rotationToQuat(v, NO_BASE, inv, new THREE.Quaternion())).multiply(rest);
	}
	// O que os keyframes pedem (só no espaço local, que é o dos keyframes)
	let requested = null;
	if (!global && viewport.preparedAnimation) {
		const track = viewport.preparedAnimation.tracks.find(t => t.target === mod.bone);
		const c = track && track.channels.rotation;
		const v = c && sampleChannel(c, viewport.poseTime || 0);
		if (v && v.every(Number.isFinite)) requested = v;
	}
	const dirs = [len > 0.5 ? tip.clone().normalize() : new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)];
	const axes = [];
	['X', 'Y', 'Z'].forEach((A, i) => {
		if (!mod['use' + A]) return;
		const a0 = paramAt(viewport, mod, 'min' + A, undefined, 0), a1 = paramAt(viewport, mod, 'max' + A, undefined, 0);
		const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
		const at = (angle, dir) => { const v = cur.slice(); v[i] = angle; return dir.clone().applyQuaternion(toWorld(v)).multiplyScalar(radius).add(pivot); };
		// Direção de referência: a do membro; se girar nesse eixo quase não a move (torção), uma perpendicular
		const dir = dirs.find(d => at(cur[i], d).distanceTo(at(cur[i] + 40, d)) > radius * 0.3) || dirs[0];
		const steps = Math.max(2, Math.ceil((hi - lo) / 4));
		const arc = [];
		for (let k = 0; k <= steps; k++) arc.push(at(lo + (hi - lo) * k / steps, dir));
		const out = requested && (requested[i] < lo - 0.05 || requested[i] > hi + 0.05) ? at(requested[i], dir) : null;
		axes.push({ axis: A, index: i, lo, hi, arc, current: at(cur[i], dir), currentAngle: cur[i], requested: out });
	});
	return { pivot, radius, axes };
}

// Modificadores Limit Rotation ligados nos bones da cadeia do IK (bone → lista)
function chainLimitMods(viewport, chain) {
	const map = new Map();
	const mods = (viewport.project && viewport.project.modifiers) || [];
	for (const j of chain) {
		const list = mods.filter(x => x.type === 'limitrot' && x.enabled && x.bone === j.userData.uuid && (x.useX || x.useY || x.useZ));
		if (list.length) map.set(j, list);
	}
	return map;
}

// Ângulos atuais do bone nos eixos X, Y, Z (graus, relativos ao repouso, convenção dos keyframes)
export function boneAngles(viewport, obj) {
	const inv = viewport.project && viewport.project.invertAnimationAxes ? -1 : 1;
	return quatToRotation(obj.quaternion, obj.userData.baseRotation, inv, [0, 0, 0]);
}

// Respeita os Limit Rotation da cadeia: prende cada eixo (local ou global, com os valores animados)
// e reaproxima o bone final do alvo girando os bones da cadeia (sempre dentro dos limites),
// como o IK do Blender com limites
function applyLimits(viewport, limitMods, chain, end, targetPos) {
	const clamp = (j) => {
		const list = limitMods.get(j);
		if (!list) return;
		for (const lm of list) solveLimitRotation(viewport, lm);
	};
	chain.forEach(clamp);
	const a = new THREE.Vector3(), b = new THREE.Vector3(), q = new THREE.Quaternion(), qw = new THREE.Quaternion();
	for (let it = 0; it < 30; it++) {
		for (let i = chain.length - 1; i >= 0; i--) {
			const j = chain[i];
			const jp = j.getWorldPosition(new THREE.Vector3());
			a.copy(end.getWorldPosition(new THREE.Vector3())).sub(jp);
			b.copy(targetPos).sub(jp);
			if (a.lengthSq() < 1e-8 || b.lengthSq() < 1e-8) continue;
			q.setFromUnitVectors(a.normalize(), b.normalize());
			j.getWorldQuaternion(qw);
			j.parent.getWorldQuaternion(_qp).invert();
			j.quaternion.copy(_qp).multiply(q).multiply(qw);
			j.updateMatrixWorld(true);
			clamp(j);
		}
		if (end.getWorldPosition(new THREE.Vector3()).distanceTo(targetPos) < 1e-3) break;
	}
}


// ---------------------------------------------------------------------------
// Física (cadeia): overlapping action para caudas, orelhas, antenas, cabelo...
// Cada pivô da cadeia (e a ponta do último bone) é uma partícula com inércia que é
// puxada para a pose animada (rigidez), sofre gravidade e perde velocidade (amortecimento).
// A simulação é pré-calculada quadro a quadro para a animação inteira (prévia exata ao
// arrastar a timeline) e depois cozinhada em keyframes de rotação.
// ---------------------------------------------------------------------------
export function createPhysics(endBone, startBone, name) {
	return {
		uuid: uuid(),
		type: 'physics',
		name,
		enabled: true,
		bone: startBone, // bone do modificador: a cadeia começa nele (o pivô dele fica preso ao parente)
		chainRoot: startBone,
		chainLength: 0, // como no Blender: quantos níveis de bones a partir dele (1 = só ele); 0 = todos os filhos
		stiffness: 0.5, // 0 = mole, 1 = segue a animação exatamente
		gravity: 0.3,
		damping: 0.5, // 0 = balança muito, 1 = sem balanço (só atraso suave)
		influence: 1,
	};
}

const isBone = (o) => !!(o && o.userData && o.userData.node && o.userData.node.kind === 'group');

// Pontas da física: o bone final principal + os bones adicionados à cadeia
export function physicsEnds(mod) {
	return [mod.bone, ...(mod.ends || [])].filter((v, i, a) => v && a.indexOf(v) === i);
}

// Árvore da física: todos os bones nos caminhos do bone inicial (chainRoot) até cada ponta,
// em ordem (pais antes dos filhos). parent = índice do nó pai na lista (-1 no inicial).
export function physicsTree(viewport, mod) {
	// Cadeia pelo tamanho (como no Blender): o bone do modificador e os filhos dele, até N níveis
	// (0 = todos), com ramificações
	if (mod.chainLength !== undefined && mod.chainLength !== null) {
		const start = viewport.objectsByUuid.get(mod.chainRoot || mod.bone);
		if (!start) return [];
		const max = Math.max(0, Math.round(Number(mod.chainLength) || 0));
		const list = [];
		const visit = (obj, parent, depth) => {
			const i = list.length;
			list.push({ obj, parent, children: [] });
			if (parent >= 0) list[parent].children.push(i);
			if (max && depth >= max) return;
			for (const c of obj.children) if (isBone(c)) visit(c, i, depth + 1);
		};
		visit(start, -1, 1);
		return list;
	}
	const root = viewport.objectsByUuid.get(mod.chainRoot);
	const nodes = [], index = new Map();
	const add = (obj, parent) => { index.set(obj, nodes.length); nodes.push({ obj, parent, children: [] }); if (parent >= 0) nodes[parent].children.push(nodes.length - 1); };
	for (const endId of physicsEnds(mod)) {
		const end = viewport.objectsByUuid.get(endId);
		const path = [];
		let o = end, ok = false;
		for (; o && o !== viewport.modelRoot; o = o.parent) {
			if (!isBone(o)) continue;
			path.unshift(o);
			if (o === root) { ok = true; break; }
		}
		if (!ok) continue; // ponta fora da cadeia (não descende do bone inicial)
		for (const obj of path) if (!index.has(obj)) add(obj, obj === root ? -1 : index.get(path[path.indexOf(obj) - 1]));
	}
	return nodes;
}

// Compatibilidade: lista simples dos bones da física
export function physicsChain(viewport, mod) {
	return physicsTree(viewport, mod).map(n => n.obj);
}

// Ponta de um bone folha (no espaço local dele): o lado mais distante dos cubos do próprio bone
function leafTip(viewport, end, parentObj) {
	if (end.userData.physicsTip) return end.userData.physicsTip;
	viewport.resetPose();
	viewport.modelRoot.updateMatrixWorld(true);
	const pivot = end.getWorldPosition(new THREE.Vector3());
	const box = new THREE.Box3();
	for (const c of end.children) if (!isBone(c) && c.userData.node) box.expandByObject(c);
	let tipWorld;
	if (!box.isEmpty()) {
		const center = box.getCenter(new THREE.Vector3());
		tipWorld = center.clone().multiplyScalar(2).sub(pivot); // centro refletido = ponta oposta ao pivô
		if (tipWorld.distanceTo(pivot) < 1e-3) tipWorld = pivot.clone().add(new THREE.Vector3(0, -1, 0));
	} else if (parentObj) {
		const prev = parentObj.getWorldPosition(new THREE.Vector3());
		tipWorld = pivot.clone().add(pivot.clone().sub(prev));
	} else {
		tipWorld = pivot.clone().add(new THREE.Vector3(0, -4, 0));
	}
	end.userData.physicsTip = end.worldToLocal(tipWorld.clone());
	return end.userData.physicsTip;
}

// Partículas: uma por pivô da árvore + uma na ponta de cada folha.
// parent: partícula de onde o segmento sai (-1 = pivô inicial, preso ao parente)
export function buildParticles(viewport, tree) {
	const parts = tree.map((n, i) => ({ node: i, tip: null, parent: n.parent }));
	tree.forEach((n, i) => {
		if (!n.children.length) parts.push({ node: i, tip: leafTip(viewport, n.obj, n.parent >= 0 ? tree[n.parent].obj : null), parent: i });
	});
	return parts;
}

export function particlePoints(tree, parts) {
	return parts.map(p => p.tip ? tree[p.node].obj.localToWorld(p.tip.clone()) : tree[p.node].obj.getWorldPosition(new THREE.Vector3()));
}

// Simula a árvore em todos os quadros. poseAt(t) aplica a pose animada (keyframes + outros
// modificadores) sem esta física. Retorna as posições das partículas (espaço do modelo) por quadro.
export function simulatePhysics(viewport, mod, poseAt, { length, fps, loop }) {
	const tree = physicsTree(viewport, mod);
	if (!tree.length) return null;
	const parts = buildParticles(viewport, tree);
	const frames = Math.max(1, Math.round(length * fps));
	const S = 8; // sub-passos por quadro
	const h = 1 / (fps * S);
	// Cada segmento é uma mola de ÂNGULO amortecida que segue a direção que ele teria se estivesse
	// preso ao segmento anterior JÁ simulado (cascata). Assim o atraso cresce da base para a ponta
	// (overlapping action) e, com amortecimento alto, nada passa do ponto.
	//  rigidez → frequência da mola (0 = 0,4 Hz, bem mole; 1 = segue a animação exatamente)
	//  amortecimento → 0 = balança bastante; 1 = sem balanço, só atraso suave
	// Parâmetros podem ser animados: são lidos a cada quadro
	let stiff, rigid, omega, zeta;
	const gravity = new THREE.Vector3();
	const readParams = (t) => {
		stiff = Math.max(0, Math.min(1, paramAt(viewport, mod, 'stiffness', t, 0.45)));
		rigid = stiff >= 0.999;
		omega = 2 * Math.PI * 0.4 * Math.pow(40, stiff);
		zeta = 0.12 + 0.98 * Math.max(0, Math.min(1, paramAt(viewport, mod, 'damping', t, 0.5)));
		gravity.set(0, -paramAt(viewport, mod, 'gravity', t, 0.3) * 250, 0); // px/s² (16 px = 1 bloco)
	};

	const sample = (t) => { poseAt(t); viewport.modelRoot.updateMatrixWorld(true); return particlePoints(tree, parts); };
	const first = sample(0);
	readParams(0);
	const n = parts.length;
	const lengths = parts.map((p, k) => p.parent < 0 ? 0 : first[k].distanceTo(first[p.parent]));
	const x = first.map(p => p.clone());
	// direção simulada de cada segmento e sua velocidade angular (vetor tangente)
	const dirOf = (pts, k) => parts[k].parent < 0 ? null : pts[k].clone().sub(pts[parts[k].parent]).normalize();
	const u = parts.map((_, k) => dirOf(first, k));
	const w = parts.map(() => new THREE.Vector3());
	const prevInput = parts.map(() => null);
	// Inércia da translação: velocidade anterior do ponto (animado) onde cada segmento se prende
	let lastP = first.map(p => p.clone());
	let frameJump = false; // o corpo saltou entre dois quadros (mais de 12 px: keyframe "step" ou corte)
	const baseVel = parts.map(() => new THREE.Vector3());
	const vb = new THREE.Vector3(), dv = new THREE.Vector3();
	const out = [], animOut = [], baseQ = [];
	const inv = new THREE.Matrix4();
	const anchor = tree[0].obj.parent; // onde a cadeia se prende (o desvio do loop é medido no espaço dele)
	const qRoot = new THREE.Quaternion();
	const record = (targets) => {
		inv.copy(viewport.modelRoot.matrixWorld).invert();
		out.push(x.map(p => p.clone().applyMatrix4(inv)));
		animOut.push(targets.map(p => p.clone().applyMatrix4(inv)));
		viewport.modelRoot.getWorldQuaternion(qRoot).invert();
		baseQ.push(anchor ? qRoot.clone().multiply(anchor.getWorldQuaternion(new THREE.Quaternion())) : new THREE.Quaternion());
	};
	const q = new THREE.Quaternion(), acc = new THREE.Vector3(), tmp = new THREE.Vector3(), vin = new THREE.Vector3();
	const tangent = (vec, dir) => vec.sub(tmp.copy(dir).multiplyScalar(vec.dot(dir)));
	// Um sub-passo com a pose animada interpolada P (pontos) entre dois quadros
	const step = (P, om, ze, dt) => {
		const kk = om * om, cc = 2 * ze * om;
		// Salto instantâneo do corpo (keyframe "step", corte): não é movimento, não gera inércia
		const teleport = frameJump || (dt > 0 && P[0].distanceTo(lastP[0]) > 3);
		for (let k = 0; k < n; k++) {
			const pk = parts[k].parent;
			if (pk < 0) { x[k].copy(P[k]); continue; } // pivô inicial preso ao parente
			// Entrada: direção animada deste segmento, girada como o segmento anterior foi girado pela simulação
			const D = dirOf(P, k);
			const ppk = parts[pk].parent;
			let input = D;
			if (ppk >= 0) { q.setFromUnitVectors(dirOf(P, pk), u[pk]); input = D.clone().applyQuaternion(q); }
			if (rigid) { u[k].copy(input); w[k].set(0, 0, 0); }
			else {
				// Amortecimento sobre o giro absoluto (como resistência do ar): cria o atraso suave e,
				// proporcional à rigidez, nunca trava a cadeia (1 = amortecimento crítico: sem balanço)
				vin.set(0, 0, 0);
				acc.subVectors(input, u[k]).multiplyScalar(kk)
					.addScaledVector(tmp.subVectors(w[k], vin), -cc)
					.addScaledVector(gravity, 1 / Math.max(lengths[k], 1e-3));
				tangent(acc, u[k]);
				w[k].addScaledVector(acc, dt);
				// Quando o ponto onde a cadeia se prende ao corpo acelera ou freia (o corpo anda, pula, para),
				// cada segmento sente a força contrária: atrasa ao arrancar e continua ao parar
				if (dt > 0 && !teleport) {
					vb.subVectors(P[0], lastP[0]).divideScalar(dt);
					dv.subVectors(vb, baseVel[k]);
					baseVel[k].copy(vb);
					w[k].add(tangent(dv.multiplyScalar(-1 / Math.max(lengths[k], 1e-3)), u[k]));
				}
				u[k].addScaledVector(w[k], dt).normalize();
				tangent(w[k], u[k]);
			}
			prevInput[k] = input.clone();
			x[k].copy(x[pk]).addScaledVector(u[k], lengths[k]);
		}
		for (let k = 0; k < n; k++) lastP[k].copy(P[k]);
	};
	// Acomoda a cadeia parada na pose do quadro 0 (gravidade incluída, sem balançar),
	// para a simulação não começar com a cauda caindo ou indo para o lado
	const settleW = Math.max(omega, 2 * Math.PI * 1.5);
	for (let i = 0; i < Math.ceil(4 / h); i++) step(first, settleW, 1, h);
	w.forEach(v => v.set(0, 0, 0));
	baseVel.forEach(v => v.set(0, 0, 0));
	// Em loop, as primeiras voltas só aquecem, para o início emendar no fim. Isso só vale se a animação
	// for um ciclo de verdade (pose do fim = pose do começo); senão a virada do loop seria um salto do
	// corpo, e a cadeia começaria no meio de um tranco. Nesse caso ela começa assentada na pose inicial.
	const endPose = loop ? sample(length) : null;
	const cyclic = loop && endPose.every((p, k) => p.distanceTo(first[k]) < 0.05);
	const passes = cyclic ? 3 : 1;
	let prevTargets = first;
	const P = first.map(p => p.clone());
	for (let pass = 0; pass < passes; pass++) {
		const recording = pass === passes - 1;
		if (recording) record(sample(0)); // quadro 0 (aplica a pose do quadro 0: a última amostrada pode ser a do fim)
		for (let f = 1; f <= frames; f++) {
			const targets = sample(f / fps);
			readParams((f - 0.5) / fps);
			frameJump = targets[0].distanceTo(prevTargets[0]) > 12;
			for (let sub = 1; sub <= S; sub++) {
				for (let k = 0; k < n; k++) P[k].lerpVectors(prevTargets[k], targets[k], sub / S);
				step(P, omega, zeta, h);
			}
			prevTargets = targets;
			frameJump = false;
			if (recording) record(targets);
		}
	}
	// Loop: o último quadro tem de fechar exatamente no primeiro. O que sobra da diferença (o desvio
	// da física em relação à pose animada, no espaço do parente da cadeia, no fim x no começo) é
	// distribuído em rampa linear pelo ciclo inteiro: no fim o desvio é igual ao do quadro 0 (a cadeia
	// fica na mesma pose local, mesmo se a animação não fechar o ciclo) e a velocidade continua igual na virada.
	let loopGap = 0;
	if (loop && frames > 0) {
		const dev = (f, k) => out[f][k].clone().sub(animOut[f][k]).applyQuaternion(baseQ[f].clone().invert());
		const fix = out[0].map((p, k) => dev(0, k).sub(dev(frames, k)));
		loopGap = Math.max(...fix.map(v => v.length()));
		for (let f = 1; f <= frames; f++) {
			const a = f / frames;
			out[f].forEach((p, k) => p.addScaledVector(fix[k].clone().applyQuaternion(baseQ[f]), a));
		}
	}
	return { fps, frames, loopGap, points: out, parts: parts.map(p => ({ node: p.node, tip: p.tip, parent: p.parent })), nodes: tree.length };
}

// Aplica a física guardada (interpolando entre quadros) sobre a pose atual
export function applyPhysics(viewport, mod) {
	// Física congelada (durante o arraste de um gizmo): reaplica o desvio que a simulação dava a
	// cada bone no começo do arraste, sem resimular. A cadeia acompanha o corpo, leve.
	const frozen = viewport.physicsFrozen && viewport.physicsFrozen.get(mod.uuid);
	if (frozen) {
		for (const [obj, delta, dpos] of frozen) { if (dpos) obj.position.add(dpos); obj.quaternion.multiply(delta); obj.updateMatrixWorld(true); }
		return true;
	}
	const cache = viewport.physicsCache && viewport.physicsCache.get(mod.uuid);
	if (!cache) return false;
	const tree = physicsTree(viewport, mod);
	if (tree.length !== cache.nodes) return false;
	const capture = viewport.physicsCapture;
	const before = capture ? tree.map(n => n.obj.quaternion.clone()) : null;
	const beforePos = capture ? tree[0].obj.position.clone() : null;
	const parts = cache.parts;
	const influence = Math.max(0, Math.min(1, paramAt(viewport, mod, 'influence', undefined, 1)));
	const f = Math.max(0, Math.min(cache.frames, (viewport.poseTime || 0) * cache.fps));
	const i0 = Math.floor(f), i1 = Math.min(cache.frames, i0 + 1), a = f - i0;
	viewport.modelRoot.updateMatrixWorld(true);
	const pts = cache.points[i0].map((p, k) => p.clone().lerp(cache.points[i1][k], a).applyMatrix4(viewport.modelRoot.matrixWorld));
	// Corpo rígido solto: o primeiro bone também se desloca (o pivô vai para a partícula simulada)
	if (cache.free && tree[0].obj.parent) {
		const root = tree[0].obj;
		const local = root.parent.worldToLocal(pts[0].clone());
		root.position.lerp(local, influence);
		root.updateMatrixWorld(true);
	}
	// Partículas que cada bone "segura": filhos na árvore e a ponta (se folha)
	const held = tree.map(() => []);
	parts.forEach((p, k) => { if (p.parent >= 0) held[p.tip ? p.node : tree[p.node].parent].push(k); });
	const qw = new THREE.Quaternion(), qp = new THREE.Quaternion(), q = new THREE.Quaternion();
	for (let n = 0; n < tree.length; n++) {
		const obj = tree[n].obj;
		if (!held[n].length) continue;
		const pivot = obj.getWorldPosition(new THREE.Vector3());
		// Direção atual x direção simulada (média, quando o bone se ramifica)
		const from = new THREE.Vector3(), to = new THREE.Vector3();
		for (const k of held[n]) {
			const p = parts[k];
			const cur = p.tip ? obj.localToWorld(p.tip.clone()) : tree[p.node].obj.getWorldPosition(new THREE.Vector3());
			const d1 = cur.sub(pivot), d2 = pts[k].clone().sub(pivot);
			if (d1.lengthSq() < 1e-10 || d2.lengthSq() < 1e-10) continue;
			from.add(d1.normalize()); to.add(d2.normalize());
		}
		if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) continue;
		q.setFromUnitVectors(from.normalize(), to.normalize());
		if (influence < 1) q.slerp(new THREE.Quaternion(), 1 - influence);
		obj.getWorldQuaternion(qw);
		obj.parent.getWorldQuaternion(qp).invert();
		obj.quaternion.copy(qp).multiply(q).multiply(qw);
		obj.updateMatrixWorld(true);
	}
	// Captura para congelar: desvio local = antes⁻¹ · depois
	if (capture) capture.set(mod.uuid, tree.map((n, i) => [n.obj, before[i].clone().invert().multiply(n.obj.quaternion), i === 0 && cache.free ? n.obj.position.clone().sub(beforePos) : null]));
	return true;
}

// Ordem de avaliação: do pai para os filhos (como o Blender), não a ordem da lista. Ex.: Look At na
// cabeça e física nas orelhas: o Look At gira a cabeça primeiro e a física dos filhos vem depois;
// na ordem contrária, o giro do pai era somado por cima da direção simulada (filhos de lado).
// No mesmo nível, vale a ordem da lista.
export function evaluationOrder(viewport, mods) {
	// Um bone com Falso Parente fica abaixo dele também: tudo o que move o falso parente vem antes
	const fakes = ((viewport.project && viewport.project.modifiers) || []).filter(m => m.type === 'fakeparent' && m.enabled && m.parent);
	const known = new Map();
	const depth = (id, path = []) => {
		if (known.has(id)) return known.get(id);
		const o = viewport.objectsByUuid.get(id);
		if (!o || path.includes(id)) return 0;
		const next = [...path, id];
		let d = o.parent && o.parent !== viewport.modelRoot ? depth(o.parent.userData.uuid, next) : 0;
		for (const f of fakes) if (f.bone === id) d = Math.max(d, depth(f.parent, next));
		known.set(id, d + 1);
		return d + 1;
	};
	// Bone mais alto que o modificador gira
	const top = (m) => m.type === 'ik' && !m.virtualKnee && m.chainRoot ? m.chainRoot : m.bone;
	// No mesmo bone, o Falso Parente vem primeiro (é a base dos outros)
	const late = (m) => m.type === 'fakeparent' ? 0 : 1;
	return mods.map((m, i) => ({ m, i, d: depth(top(m)) })).sort((a, b) => a.d - b.d || late(a.m) - late(b.m) || a.i - b.i).map(e => e.m);
}
export function solveModifiers(viewport) {
	const mods = viewport.project && viewport.project.modifiers;
	if (!mods || !mods.length) return;
	const done = new Set();
	for (const mod of evaluationOrder(viewport, mods)) {
		if (!mod.enabled) continue;
		const bones = adjustableBones(viewport, mod);
		bones.forEach(id => done.add(id));
		let applied = false;
		if (mod.type === 'fakeparent') { solveFakeParent(viewport, mod); continue; }
		if (mod.type === 'ik') { solveIK(viewport, mod); applied = true; }
		else if (mod.type === 'lookat') applied = solveLookAt(viewport, mod);
		// IK e Look At sobrescrevem a rotação: os Limit Rotation dos bones que eles movem valem de novo
		// depois deles, não importa a ordem na lista (inclui o bone final do IK e o do joelho virtual)
		if (applied && (mod.type === 'ik' || mod.type === 'lookat')) {
			const moved = new Set([...affectedBones(viewport, mod), mod.bone]);
			for (const lm of mods) if (lm.type === 'limitrot' && lm.enabled && moved.has(lm.bone)) solveLimitRotation(viewport, lm);
		}
		else if (mod.type === 'limitrot') applied = solveLimitRotation(viewport, mod);
		else if (mod.type === 'noise') applied = solveNoise(viewport, mod);
		// Física pausada enquanto um bone da cadeia é editado (edita-se a pose base, sem a simulação).
		// Sem simulação pronta (inclusive durante o próprio cálculo dela) o ajuste também não entra.
		else if (SIM_TYPES.has(mod.type) && !(viewport.physicsSuspended && viewport.physicsSuspended.has(mod.uuid))) applied = applyPhysics(viewport, mod);
		// Ajuste: correção de rotação por cima do resultado do modificador (os modificadores seguintes já o veem)
		if (applied) applyAdjust(viewport, bones);
	}
	// Ajustes que sobraram (modificador desligado ou removido): continuam valendo
	if (viewport.adjustValues && viewport.adjustValues.size) applyAdjust(viewport, [...viewport.adjustValues.keys()].filter(id => !done.has(id)), true);
}

// Bones cuja rotação o modificador sobrescreve: girá-los com o gizmo grava "Ajuste" em vez de rotação.
// (O bone final do IK não entra: a rotação dele vale normalmente.)
export function adjustableBones(viewport, mod) {
	if (mod.type === 'ik') return chainJoints(viewport, mod).map(j => j.userData.uuid);
	if (mod.type === 'lookat') return [mod.bone];
	if (SIM_TYPES.has(mod.type)) return physicsChain(viewport, mod).map(o => o.userData.uuid);
	return [];
}

const ZERO_EULER = new THREE.Euler(0, 0, 0, 'ZYX');
function applyAdjust(viewport, ids, plain) {
	const inv = viewport.project && viewport.project.invertAnimationAxes ? -1 : 1;
	const objs = ids.map(id => viewport.objectsByUuid.get(id)).filter(Boolean);
	// Guarda a rotação local antes do ajuste (base para o gizmo) de todos, depois aplica do pai para o filho
	if (!plain) for (const o of objs) o.userData.preAdjust = o.quaternion.clone();
	let changed = false;
	for (const o of objs) {
		const v = viewport.adjustValues && viewport.adjustValues.get(o.userData.uuid);
		if (!v || (!v[0] && !v[1] && !v[2])) continue;
		o.quaternion.multiply(rotationToQuat(v, ZERO_EULER, inv, new THREE.Quaternion()));
		changed = true;
	}
	if (changed) viewport.modelRoot.updateMatrixWorld(true);
}

// Parâmetros numéricos que podem ser animados (keyframes no canal "param:<nome>" de um animador
// cujo alvo é o próprio modificador), como no Blender
export const ANIMATABLE_PARAMS = {
	ik: ['influence', 'poleAngle', 'thighLength', 'offsetX', 'offsetY', 'offsetZ'],
	lookat: ['angle', 'influence'],
	limitrot: ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ', 'globalSpace', 'influence'],
	physics: ['stiffness', 'gravity', 'damping', 'influence'],
	rigidbody: ['gravity', 'stiffness', 'influence'],
	noise: ['ampX', 'ampY', 'ampZ', 'frequency', 'influence'],
	fakeparent: ['influence'],
};
// Valor do parâmetro no tempo t: keyframes da animação atual, senão o valor fixo do modificador
export function paramAt(viewport, mod, key, t, fallback) {
	const prepared = viewport.preparedAnimation;
	const track = prepared && prepared.tracks.find(tr => tr.target === mod.uuid);
	const v = track && sampleChannel(track.channels['param:' + key], t ?? viewport.poseTime ?? 0);
	if (v && Number.isFinite(v[0])) return v[0];
	return mod[key] ?? fallback;
}

// Bones cuja rotação o modificador altera (usado no bake)
export function affectedBones(viewport, mod) {
	if (SIM_TYPES.has(mod.type)) return physicsChain(viewport, mod).map(o => o.userData.uuid);
	if (mod.type === 'lookat' || mod.type === 'limitrot' || mod.type === 'fakeparent') return [mod.bone];
	if (mod.type === 'noise') return noiseBones(viewport, mod).map(n => n.obj.userData.uuid);
	if (mod.type !== 'ik') return [];
	if (mod.virtualKnee) return [mod.bone];
	const list = chainJoints(viewport, mod).map(j => j.userData.uuid);
	if (mod.lockEndRotation) list.unshift(mod.bone);
	return list;
}
