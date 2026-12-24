// Reprodução de animações de bones (keyframes de rotação, posição e escala)
import * as THREE from 'three';
import { compileMolang, isMolangText } from './molang.js';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// Rotação: os keyframes são sempre Euler (graus, ordem ZYX, somados à rotação
// base do bone), como no Blockbench e no Minecraft. Estas funções convertem
// entre esses valores e quaternions.
// ---------------------------------------------------------------------------
const _euler = new THREE.Euler(0, 0, 0, 'ZYX');

export function rotationToQuat(values, base, inv, out = new THREE.Quaternion()) {
	_euler.set(base.x + inv * values[0] * DEG, base.y + inv * values[1] * DEG, base.z + values[2] * DEG, 'ZYX');
	return out.setFromEuler(_euler);
}

// Quaternion -> valores Euler do keyframe. Entre as representações equivalentes
// (a canônica, a alternativa (x+180, 180-y, z+180) e voltas de 360°) escolhe a mais
// próxima de ref, para os valores não saltarem e a interpolação não dar voltas.
export function quatToRotation(q, base, inv, ref = [0, 0, 0]) {
	_euler.setFromQuaternion(q, 'ZYX');
	const sets = [
		[_euler.x, _euler.y, _euler.z],
		[_euler.x + Math.PI, Math.PI - _euler.y, _euler.z + Math.PI],
	];
	let best = null, bestDist = Infinity;
	for (const r of sets) {
		const v = [inv * (r[0] - base.x) / DEG, inv * (r[1] - base.y) / DEG, (r[2] - base.z) / DEG]
			.map((x, i) => x + 360 * Math.round((ref[i] - x) / 360));
		const dist = Math.abs(v[0] - ref[0]) + Math.abs(v[1] - ref[1]) + Math.abs(v[2] - ref[2]);
		if (dist < bestDist) { bestDist = dist; best = v; }
	}
	return best;
}

// Segmento de keyframes em torno do tempo (ou null fora dele)
function segmentAt(keyframes, time) {
	if (!keyframes || keyframes.length < 2) return null;
	if (time <= keyframes[0].time || time >= keyframes[keyframes.length - 1].time) return null;
	let i = 0;
	while (i < keyframes.length - 1 && keyframes[i + 1].time <= time) i++;
	return { i, before: keyframes[i], after: keyframes[i + 1] };
}

function parseValue(value) {
	if (typeof value === 'number') return value;
	const n = parseFloat(value);
	return Number.isFinite(n) ? n : 0;
}

function isMolang(value) {
	return isMolangText(value);
}

// Valor de um eixo: número, ou função do tempo (Molang avaliado na prévia)
function axisValue(value, ctx) {
	if (!isMolang(value)) return parseValue(value);
	const c = compileMolang(value);
	if (!c.fn) { ctx.errors++; return 0; }
	return (t) => c.fn({ time: t, length: ctx.length, fps: ctx.fps });
}

function pointToArray(dp, ctx) {
	return dp ? [axisValue(dp.x, ctx), axisValue(dp.y, ctx), axisValue(dp.z, ctx)] : [0, 0, 0];
}

// Resolve os eixos em Molang no tempo t
function resolve(arr, t) {
	return typeof arr[0] === 'function' || typeof arr[1] === 'function' || typeof arr[2] === 'function'
		? arr.map(v => (typeof v === 'function' ? v(t) : v)) : arr;
}

// Prepara os canais de uma animação: keyframes ordenados por tempo, valores numéricos
export function prepareAnimation(animation, invertAxes = false) {
	const ctx = { errors: 0, length: animation.length || 0, fps: animation.snapping || 24 };
	const tracks = [];
	for (const animator of animation.animators) {
		const channels = {};
		for (const kf of animator.keyframes) {
			if (!kf.dataPoints.length) continue;
			(channels[kf.channel] = channels[kf.channel] || []).push({
				time: kf.time,
				interpolation: kf.interpolation,
				arrive: pointToArray(kf.dataPoints[0], ctx),
				leave: pointToArray(kf.dataPoints[kf.dataPoints.length - 1], ctx),
				bezier: kf.bezier || null,
			});
		}
		for (const key in channels) {
			channels[key].sort((a, b) => a.time - b.time);
			// Loop: a curva suave olha os keyframes do outro lado da emenda (como no Blockbench)
			channels[key].wrap = animation.loop === 'loop' && channels[key].length >= 3;
		}
		tracks.push({ target: animator.target, name: animator.name, channels });
	}
	// molangCount: expressões Molang com erro (as válidas são avaliadas na prévia)
	return { animation, tracks, molangCount: ctx.errors, invertAxes, rotationMode: 'euler' };
}

// Bézier (como o Blockbench): cada keyframe tem alças à esquerda e à direita por eixo, em tempo
// (s) e valor relativos ao keyframe. Sem alças salvas: ease in/out (alças planas de 1/3 do intervalo).
export function bezierHandles(kf, prevTime, nextTime) {
	if (kf.bezier) return kf.bezier;
	const l = prevTime === undefined ? 0.1 : (kf.time - prevTime) / 3;
	const r = nextTime === undefined ? 0.1 : (nextTime - kf.time) / 3;
	return { lt: [-l, -l, -l], lv: [0, 0, 0], rt: [r, r, r], rv: [0, 0, 0] };
}
// Valor da curva Bézier no tempo t entre (t0, v0) e (t1, v1), alças (rt, rv) e (lt, lv)
export function bezierValue(t0, v0, rt, rv, t1, v1, lt, lv, t) {
	const x1 = Math.min(t0 + Math.max(0, rt), t1), x2 = Math.max(t1 + Math.min(0, lt), t0);
	const y1 = v0 + rv, y2 = v1 + lv;
	const bx = (s) => { const u = 1 - s; return u * u * u * t0 + 3 * u * u * s * x1 + 3 * u * s * s * x2 + s * s * s * t1; };
	let lo = 0, hi = 1;
	for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (bx(mid) < t) lo = mid; else hi = mid; }
	const s = (lo + hi) / 2, u = 1 - s;
	return u * u * u * v0 + 3 * u * u * s * y1 + 3 * u * s * s * y2 + s * s * s * v1;
}
function catmullRom(p0, p1, p2, p3, t) {
	const t2 = t * t, t3 = t2 * t;
	return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

export function sampleChannel(keyframes, time) {
	if (!keyframes || !keyframes.length) return null;
	// Molang: cada expressão é avaliada no tempo atual da animação (como no Blockbench)
	if (time <= keyframes[0].time) return resolve(keyframes[0].arrive, time);
	const last = keyframes[keyframes.length - 1];
	if (time >= last.time) return resolve(last.leave, time);
	let i = 0;
	while (i < keyframes.length - 1 && keyframes[i + 1].time <= time) i++;
	const before = keyframes[i];
	const after = keyframes[i + 1];
	if (before.interpolation === 'step') return resolve(before.leave, time);
	const alpha = (time - before.time) / Math.max(after.time - before.time, 1e-6);
	const bl = resolve(before.leave, time), aa = resolve(after.arrive, time);
	if (before.interpolation === 'bezier' || after.interpolation === 'bezier') {
		// Keyframe que não é Bézier entra com alça de tamanho zero (como no Blockbench)
		const hb = before.interpolation === 'bezier' ? bezierHandles(before, keyframes[i - 1] && keyframes[i - 1].time, after.time) : { rt: [0, 0, 0], rv: [0, 0, 0] };
		const ha = after.interpolation === 'bezier' ? bezierHandles(after, before.time, keyframes[i + 2] && keyframes[i + 2].time) : { lt: [0, 0, 0], lv: [0, 0, 0] };
		return [0, 1, 2].map(a => bezierValue(before.time, bl[a], hb.rt[a], hb.rv[a], after.time, aa[a], ha.lt[a], ha.lv[a], time));
	}
	if (before.interpolation === 'catmullrom' || after.interpolation === 'catmullrom') {
		const kPrev = keyframes[i - 1] || (keyframes.wrap ? keyframes[keyframes.length - 2] : null);
		const kNext = keyframes[i + 2] || (keyframes.wrap ? keyframes[1] : null);
		const prev = kPrev ? resolve(kPrev.leave, time) : bl;
		const next = kNext ? resolve(kNext.arrive, time) : aa;
		return [0, 1, 2].map(a => catmullRom(prev[a], bl[a], aa[a], next[a], alpha));
	}
	return [0, 1, 2].map(a => bl[a] + (aa[a] - bl[a]) * alpha);
}

// Aplica a pose da animação no tempo dado (mesmas convenções de eixo do Blockbench)
export function applyAnimation(prepared, time, viewport) {
	viewport.resetPose();
	viewport.poseTime = time;
	if (viewport.modeling) return; // modo Modelar: sempre a pose de repouso, sem animação nem modificadores
	if (viewport.setTextureTime) viewport.setTextureTime(time); // texturas animadas seguem a timeline
	viewport.preparedAnimation = prepared; // os modificadores leem dela os parâmetros animados
	viewport.adjustValues = new Map(); // canal "Ajuste": rotação somada depois dos modificadores
	if (prepared) applyTracks(prepared, time, viewport);
	// Outras animações tocando junto (somadas, como no Blockbench): cada uma no próprio tempo
	if (prepared && prepared.layers) {
		for (const layer of prepared.layers) {
			const len = layer.length || 0;
			const t = len <= 0 ? 0 : layer.loop === 'loop' ? time % len : Math.min(time, len);
			applyTracks(layer.prepared, t, viewport);
		}
	}
	// Modificadores (IK etc.) agem depois dos keyframes
	if (viewport.afterPose) viewport.afterPose();
}

function applyTracks(prepared, time, viewport) {
	const inv = prepared.invertAxes ? -1 : 1;
	for (const track of prepared.tracks) {
		let bone = viewport.objectsByUuid.get(track.target);
		if (!bone && track.name) bone = viewport.bones.find(b => b.name === track.name);
		if (!bone) continue;
		const slerped = prepared.rotationMode === 'quaternion' && slerpRotation(track.channels.rotation, time, bone, inv);
		const rot = slerped ? null : sampleChannel(track.channels.rotation, time);
		if (slerped) bone.quaternion.copy(slerped);
		if (rot) {
			bone.rotation.x += inv * rot[0] * DEG;
			bone.rotation.y += inv * rot[1] * DEG;
			bone.rotation.z += rot[2] * DEG;
		}
		const adj = sampleChannel(track.channels.adjust, time);
		if (adj && viewport.adjustValues && bone.userData.uuid) viewport.adjustValues.set(bone.userData.uuid, adj);
		const pos = sampleChannel(track.channels.position, time);
		if (pos) {
			bone.position.x += inv * pos[0];
			bone.position.y += pos[1];
			bone.position.z += pos[2];
		}
		const scale = sampleChannel(track.channels.scale, time);
		if (scale) {
			bone.scale.x *= scale[0];
			bone.scale.y *= scale[1];
			bone.scale.z *= scale[2];
		}
	}
}

// Modo quaternion: entre dois keyframes lineares a rotação segue o caminho mais curto (slerp)
const _q0 = new THREE.Quaternion(), _q1 = new THREE.Quaternion(), _qOut = new THREE.Quaternion();
function slerpRotation(keyframes, time, bone, inv) {
	const seg = segmentAt(keyframes, time);
	if (!seg) return null;
	const { before, after } = seg;
	if (before.interpolation !== 'linear' || after.interpolation === 'catmullrom') return null;
	const base = bone.userData.baseRotation;
	const alpha = (time - before.time) / Math.max(after.time - before.time, 1e-6);
	rotationToQuat(resolve(before.leave, time), base, inv, _q0);
	rotationToQuat(resolve(after.arrive, time), base, inv, _q1);
	return _qOut.copy(_q0).slerp(_q1, alpha);
}

// Diferença máxima (graus) entre o caminho Euler linear e o slerp num segmento
export function eulerSlerpError(v0, v1, base, inv, samples = 8) {
	const q0 = rotationToQuat(v0, base, inv), q1 = rotationToQuat(v1, base, inv);
	let max = 0;
	const qe = new THREE.Quaternion(), qs = new THREE.Quaternion();
	for (let k = 1; k < samples; k++) {
		const t = k / samples;
		rotationToQuat(v0.map((x, i) => x + (v1[i] - x) * t), base, inv, qe);
		qs.copy(q0).slerp(q1, t);
		max = Math.max(max, qe.angleTo(qs) / DEG);
	}
	return max;
}

// Valores Euler do slerp no ponto t do segmento (contínuos com a interpolação Euler)
export function slerpRotationValues(v0, v1, base, inv, t) {
	const q = rotationToQuat(v0, base, inv).slerp(rotationToQuat(v1, base, inv), t);
	return quatToRotation(q, base, inv, v0.map((x, i) => x + (v1[i] - x) * t));
}

// Avança o tempo de acordo com o modo de loop da animação
export function advanceTime(animation, time, delta) {
	const length = animation.length || 0;
	let t = time + delta;
	let stopped = false;
	if (length > 0 && t > length) {
		if (animation.loop === 'loop') t = t % length;
		else { t = length; stopped = true; }
	}
	return { time: t, stopped };
}
