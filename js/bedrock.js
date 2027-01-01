// Formatos nativos do Bedrock: geometria (.geo.json) e animações (.animation.json).
// A geometria é convertida para a mesma estrutura de um .bbmodel no formato "Bedrock Entity"
// (como o Blockbench faz ao importar), então todo o resto do programa funciona igual e o
// projeto pode ser salvo como .bbmodel/.abmodel. Os valores dos keyframes de um projeto Bedrock
// ficam na convenção do Bedrock (rotação X/Y e posição X invertidas em relação ao viewport).
import { uuid, FACE_NAMES } from './formats.js';

// JSON tolerante: os arquivos do Bedrock aceitam comentários (// e /* */) e vírgulas sobrando
export function parseJsonLoose(text) {
	text = String(text).replace(/^﻿/, '');
	try { return JSON.parse(text); } catch (e) { /* tenta limpar */ }
	let out = '';
	let inStr = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (inStr) {
			out += c;
			if (c === '\\') { out += text[++i] ?? ''; continue; }
			if (c === '"') inStr = false;
			continue;
		}
		if (c === '"') { inStr = true; out += c; continue; }
		if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
		if (c === '/' && text[i + 1] === '*') { const j = text.indexOf('*/', i + 2); i = j < 0 ? text.length : j + 1; continue; }
		// vírgula antes de } ou ]
		if (c === ',') {
			let j = i + 1;
			while (j < text.length && /\s/.test(text[j])) j++;
			if (text[j] === '}' || text[j] === ']') continue;
		}
		out += c;
	}
	return JSON.parse(out);
}

export function isBedrockGeometry(json) {
	return !!json && typeof json === 'object' && (Array.isArray(json['minecraft:geometry']) || Object.keys(json).some(k => k.startsWith('geometry.')));
}

export function isBedrockAnimationFile(json) {
	return !!json && typeof json === 'object' && json.animations && typeof json.animations === 'object' && !Array.isArray(json.animations) && !json.meta;
}

// Geometrias do arquivo (formato 1.12+ e o legado 1.8 "geometry.nome:pai")
export function listGeometries(json) {
	if (Array.isArray(json['minecraft:geometry'])) {
		return json['minecraft:geometry'].map(g => {
			const d = g.description || {};
			return { identifier: d.identifier || 'geometry.unknown', width: d.texture_width || 64, height: d.texture_height || 64, bounds: [d.visible_bounds_width, d.visible_bounds_height, (d.visible_bounds_offset || [])[1]], bones: g.bones || [] };
		});
	}
	return Object.keys(json).filter(k => k.startsWith('geometry.')).map(k => {
		const g = json[k] || {};
		return { identifier: k.split(':')[0], width: g.texturewidth || 64, height: g.textureheight || 64, bounds: [g.visible_bounds_width, g.visible_bounds_height, (g.visible_bounds_offset || [])[1]], bones: g.bones || [] };
	});
}

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const v3 = (a, d = [0, 0, 0]) => (Array.isArray(a) ? [num(a[0]), num(a[1]), num(a[2])] : d.slice());
// Bedrock -> Blockbench: X espelhado; rotações X e Y invertidas
const pivotToBB = (p) => [-p[0], p[1], p[2]];
const rotToBB = (r) => [-r[0], -r[1], r[2]];

// UV "box" (o mesmo cálculo do Blockbench, conferido com os .bbmodel)
export function boxUV(from, to, offset, mirror) {
	const s = [0, 1, 2].map(i => Math.floor(to[i] - from[i] + 1e-7));
	const [u, v] = offset;
	let list = [
		['east', [0, s[2]], [s[2], s[1]]],
		['west', [s[2] + s[0], s[2]], [s[2], s[1]]],
		['up', [s[2] + s[0], s[2]], [-s[0], -s[2]]],
		['down', [s[2] + s[0] * 2, 0], [-s[0], s[2]]],
		['south', [s[2] * 2 + s[0], s[2]], [s[0], s[1]]],
		['north', [s[2], s[2]], [s[0], s[1]]],
	];
	if (mirror) list = list.map(([f, a, b]) => [f === 'east' ? 'west' : f === 'west' ? 'east' : f, [a[0] + b[0], a[1]], [-b[0], b[1]]]);
	const faces = {};
	for (const [f, a, b] of list) faces[f] = { uv: [u + a[0], v + a[1], u + a[0] + b[0], v + a[1] + b[1]], texture: 0 };
	return faces;
}

// Converte uma geometria para um JSON de .bbmodel (formato Bedrock Entity)
export function geometryToBBModel(geo, name, texture) {
	const warnings = [];
	const elements = [];
	const groups = new Map();
	const order = [];
	let polyMeshes = 0;
	let allBox = true;
	for (const b of geo.bones) {
		if (!b || !b.name) continue;
		const origin = b.pivot ? pivotToBB(v3(b.pivot)) : [0, 0, 0];
		const group = {
			name: b.name, origin, rotation: b.rotation ? rotToBB(v3(b.rotation)) : [0, 0, 0],
			color: 0, uuid: uuid(), export: true, mirror_uv: !!b.mirror, isOpen: false, locked: false,
			visibility: !b.neverRender, autouv: 0, children: [],
		};
		if (b.binding) group.bedrock_binding = b.binding;
		if (b.reset) group.reset = true;
		if (b.material) group.material = b.material;
		if (groups.has(b.name)) warnings.push(`Bone "${b.name}" aparece duas vezes na geometria.`);
		groups.set(b.name, group);
		order.push([group, b.parent]);
		if (b.poly_mesh) polyMeshes++;
		for (const c of b.cubes || []) {
			const size = v3(c.size);
			const o = v3(c.origin);
			const from = [-(o[0] + size[0]), o[1], o[2]];
			const to = [from[0] + size[0], o[1] + size[1], o[2] + size[2]];
			const mirror = c.mirror ?? b.mirror ?? false;
			const cube = {
				name: b.name, box_uv: true, rescale: false, locked: false, render_order: 'default', allow_mirror_modeling: true,
				from, to, autouv: 0, color: 0,
				origin: c.pivot ? pivotToBB(v3(c.pivot)) : origin.slice(),
				rotation: c.rotation ? rotToBB(v3(c.rotation)) : [0, 0, 0],
				inflate: num(c.inflate ?? b.inflate, 0),
				type: 'cube', uuid: uuid(),
			};
			if (mirror) cube.mirror_uv = true;
			if (!c.uv || Array.isArray(c.uv)) {
				cube.uv_offset = v3(c.uv || [0, 0], [0, 0]).slice(0, 2);
				cube.faces = boxUV(from, to, cube.uv_offset, mirror);
			} else {
				allBox = false;
				cube.box_uv = false;
				cube.faces = {};
				for (const dir of FACE_NAMES) {
					const f = c.uv[dir];
					if (!f) { cube.faces[dir] = { uv: [0, 0, 0, 0], texture: null }; continue; }
					const [u, v] = v3(f.uv || [0, 0], [0, 0]);
					const [w, h] = v3(f.uv_size || [0, 0], [0, 0]);
					// Faces de cima/baixo vêm invertidas no Bedrock
					const uv = dir === 'up' || dir === 'down' ? [u + w, v + h, u, v] : [u, v, u + w, v + h];
					cube.faces[dir] = { uv, texture: 0 };
					if (f.uv_rotation) cube.faces[dir].rotation = num(f.uv_rotation);
					if (f.material_instance) cube.faces[dir].material_name = f.material_instance;
				}
			}
			elements.push(cube);
			group.children.push(cube.uuid);
		}
		// Localizadores (usados por partículas/efeitos): guardados para o .bbmodel salvo
		for (const [lname, l] of Object.entries(b.locators || {})) {
			const pos = Array.isArray(l) ? v3(l) : v3(l && l.offset);
			const loc = { name: lname, position: pivotToBB(pos), rotation: l && l.rotation ? rotToBB(v3(l.rotation)) : [0, 0, 0], ignore_inherited_scale: !!(l && l.ignore_inherited_scale), type: 'locator', uuid: uuid() };
			elements.push(loc);
			group.children.push(loc.uuid);
		}
	}
	const roots = [];
	for (const [group, parent] of order) {
		const p = parent && (groups.get(parent) || [...groups.values()].find(g => g.name.toLowerCase() === String(parent).toLowerCase()));
		if (p && p !== group) p.children.push(group);
		else roots.push(group);
	}
	if (polyMeshes) warnings.push(`${polyMeshes} bone(s) com poly_mesh foram ignorados (não suportado).`);
	const short = geo.identifier.replace(/^geometry\./, '');
	const textures = [{
		name: texture && texture.name ? texture.name : short + '.png', path: texture && texture.path ? texture.path : '',
		folder: '', namespace: '', id: '0', width: geo.width, height: geo.height, uv_width: geo.width, uv_height: geo.height,
		particle: false, use_as_default: false, layers_enabled: false, sync_to_project: '', render_mode: 'default', render_sides: 'auto',
		frame_time: 1, frame_order_type: 'loop', frame_order: '', frame_interpolate: false, visible: true, internal: true, saved: false,
		uuid: uuid(), source: texture && texture.dataUrl ? texture.dataUrl : '',
	}];
	const [bw, bh, by] = geo.bounds;
	const bb = {
		meta: { format_version: '4.10', model_format: 'bedrock', box_uv: allBox },
		name, model_identifier: short,
		visible_box: [num(bw, 1), num(bh, 1), num(by, 0)],
		variable_placeholders: '', variable_placeholder_buttons: [], timeline_setups: [], unhandled_root_fields: {},
		resolution: { width: geo.width, height: geo.height },
		elements, outliner: roots, textures, animations: [],
	};
	return { bb, warnings };
}

// ---------------------------------------------------------------------------
// Animações
// ---------------------------------------------------------------------------

const cleanValue = (v) => {
	if (typeof v === 'number') return v;
	const s = String(v ?? '').trim();
	if (s === '') return 0;
	return /^-?\d*\.?\d+(e-?\d+)?$/i.test(s) ? Number(s) : s;
};
const AXIS_FLIP = { rotation: [true, true, false], position: [true, false, false], scale: [false, false, false] };
// Molang: sempre envolve (desembrulhar "-(a)*(b)" mudaria o sentido)
const negate = (raw) => { const v = cleanValue(raw); return typeof v === 'number' ? (v === 0 ? 0 : -v) : '-(' + v + ')'; };
// Converte um ponto entre a convenção do Bedrock e a do viewport (é a mesma operação nos dois sentidos)
function flipPoint(dp, channel) {
	const f = AXIS_FLIP[channel];
	if (!f) return dp;
	return { x: f[0] ? negate(dp.x) : dp.x, y: f[1] ? negate(dp.y) : dp.y, z: f[2] ? negate(dp.z) : dp.z };
}

function toPoint(value) {
	if (Array.isArray(value)) return { x: cleanValue(value[0] ?? 0), y: cleanValue(value[1] ?? 0), z: cleanValue(value[2] ?? 0) };
	const v = cleanValue(value ?? 0);
	return { x: v, y: v, z: v };
}
const samePoint = (a, b) => a && b && String(a.x) === String(b.x) && String(a.y) === String(b.y) && String(a.z) === String(b.z);
const isKeyedObject = (v) => v && typeof v === 'object' && !Array.isArray(v) && !('pre' in v) && !('post' in v) && Object.keys(v).length && Object.keys(v).every(k => Number.isFinite(parseFloat(k)));

function boneIndex(project) {
	const map = new Map();
	const walk = (nodes) => nodes.forEach(n => {
		if (n.kind !== 'group') return;
		if (!map.has(n.name)) map.set(n.name, n.uuid);
		if (!map.has(n.name.toLowerCase())) map.set(n.name.toLowerCase(), n.uuid);
		walk(n.children);
	});
	walk(project.outliner);
	return map;
}

// .animation.json -> animações internas do projeto. onlyNames: Set opcional de nomes a importar.
export function parseBedrockAnimations(json, project, onlyNames) {
	const bones = boneIndex(project);
	// O .animation.json tem rotação X/Y e posição X invertidas em relação ao viewport. Projetos 5.0+
	// guardam os valores do viewport: converte. Projetos antigos já guardam na convenção do Bedrock.
	const flip = !project.invertAnimationAxes;
	const animations = [];
	const missing = new Set();
	for (const [name, a] of Object.entries((json && json.animations) || {})) {
		if (onlyNames && !onlyNames.has(name)) continue;
		if (!a || typeof a !== 'object') continue;
		const animators = [];
		let maxTime = 0;
		const times = [];
		for (const [boneName, chans] of Object.entries(a.bones || {})) {
			const target = bones.get(boneName) || bones.get(boneName.toLowerCase());
			if (!target) { missing.add(boneName); continue; }
			const keyframes = [];
			for (const channel of ['rotation', 'position', 'scale']) {
				const value = chans && chans[channel];
				if (value === undefined || value === null) continue;
				const entries = isKeyedObject(value)
					? Object.entries(value).map(([t, v]) => [parseFloat(t), v]).sort((x, y) => x[0] - y[0])
					: [[0, value]];
				let prev = null;
				for (const [time, raw] of entries) {
					maxTime = Math.max(maxTime, time);
					times.push(time);
					let interpolation = 'linear';
					let points;
					if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
						if (raw.lerp_mode === 'catmullrom') interpolation = 'catmullrom';
						else if (raw.lerp_mode === 'step') interpolation = 'step';
						const pre = raw.pre !== undefined ? toPoint(raw.pre) : null;
						const post = raw.post !== undefined ? toPoint(raw.post) : pre;
						points = pre && post && !samePoint(pre, post) ? [pre, post] : [post || pre || toPoint(0)];
						// "pre" igual ao valor anterior = o anterior é um degrau (como o Blockbench exporta)
						if (points.length === 2 && prev && samePoint(points[0], prev.dataPoints[prev.dataPoints.length - 1])) {
							prev.interpolation = 'step';
							points = [points[1]];
						}
					} else points = [toPoint(raw)];
					const kf = { uuid: uuid(), channel, time, interpolation, dataPoints: flip ? points.map(p => flipPoint(p, channel)) : points };
					keyframes.push(kf);
					prev = kf;
				}
			}
			if (keyframes.length) animators.push({ target, name: boneName, keyframes });
		}
		// Quadros por segundo: 20 quando todos os tempos caem em 1/20 s e não em 1/24 s
		const on = (fps) => times.every(t => Math.abs(t * fps - Math.round(t * fps)) < 1e-3);
		// Tempos gravados com 4 casas (0.0833) voltam ao quadro exato (2/24 = 0.08333), como no Blockbench
		const fps = !on(24) && on(20) ? 20 : 24;
		for (const an of animators) for (const kf of an.keyframes) {
			const f = kf.time * fps;
			if (Math.abs(f - Math.round(f)) < 0.01) kf.time = Math.round(Math.round(f) / fps * 100000) / 100000;
		}
		const loop = a.loop === true || a.loop === 'true' ? 'loop' : a.loop === 'hold_on_last_frame' ? 'hold' : 'once';
		const bedrock = {};
		for (const k of ['anim_time_update', 'blend_weight', 'start_delay', 'loop_delay', 'override_previous_animation']) if (a[k] !== undefined) bedrock[k] = a[k];
		const effects = {};
		for (const k of ['sound_effects', 'particle_effects', 'timeline']) if (a[k]) effects[k] = a[k];
		if (Object.keys(effects).length) bedrock.effects = effects;
		animations.push({
			uuid: uuid(), name, loop,
			length: Number(a.animation_length) || Math.round(maxTime * 10000) / 10000,
			snapping: fps,
			animators,
			bedrock,
		});
	}
	return { animations, missingBones: [...missing] };
}

// Efeitos (sons, partículas, timeline) do Bedrock -> animador "effects" do .bbmodel
export function effectsToBBAnimator(effects) {
	const keyframes = [];
	const add = (channel, obj, toPoints) => {
		for (const [t, v] of Object.entries(obj || {})) for (const item of [].concat(v)) keyframes.push({ channel, data_points: toPoints(item), uuid: uuid(), time: parseFloat(t) || 0, color: -1, interpolation: 'linear' });
	};
	add('sound', effects.sound_effects, (s) => [{ effect: (s && s.effect) || '' }]);
	add('particle', effects.particle_effects, (p) => [{ effect: (p && p.effect) || '', locator: (p && p.locator) || '', script: (p && p.pre_effect_script) || '', ...(p && p.bind_to_actor === false ? { bind_to_actor: false } : {}) }]);
	add('timeline', effects.timeline, (s) => [{ script: [].concat(s).join('\n') }]);
	return keyframes.length ? { name: 'Effects', type: 'effect', keyframes } : null;
}

// scale: velocidade mudada no AnimatorBench depois de abrir
export function effectsFromBBAnimator(animator, scale) {
	const out = {};
	// Vários efeitos no mesmo tempo viram uma lista
	const add = (channel, t, v) => {
		const o = out[channel] = out[channel] || {};
		o[t] = o[t] === undefined ? v : [].concat(o[t], v);
	};
	for (const kf of (animator && animator.keyframes) || []) {
		const t = timeKey(kf.time / (scale || 1));
		for (const dp of kf.data_points || []) {
			if (kf.channel === 'sound') add('sound_effects', t, { effect: dp.effect || '' });
			else if (kf.channel === 'particle') {
				const p = { effect: dp.effect || '' };
				if (dp.locator) p.locator = dp.locator;
				if (dp.script) p.pre_effect_script = dp.script;
				if (dp.bind_to_actor === false) p.bind_to_actor = false;
				add('particle_effects', t, p);
			} else if (kf.channel === 'timeline') add('timeline', t, String(dp.script || '').split('\n').filter(Boolean));
		}
	}
	return out;
}

const r4 = (n) => Math.round(n * 10000) / 10000;
function timeKey(t) {
	const v = r4(Number(t) || 0);
	return Number.isInteger(v) ? v.toFixed(1) : String(v);
}
const outValue = (raw) => { const v = cleanValue(raw); return typeof v === 'number' ? r4(v) : v; };
const outArray = (dp) => [outValue(dp.x), outValue(dp.y), outValue(dp.z)];

// Animações internas -> arquivo .animation.json do Bedrock
export function toBedrockAnimationFile(project, animations) {
	const names = new Map();
	const walk = (nodes) => nodes.forEach(n => { if (n.kind === 'group') { names.set(n.uuid, n.name); walk(n.children); } });
	walk(project.outliner);
	const flip = !project.invertAnimationAxes;
	const originals = new Map(((project.source && project.source.animations) || []).map(a => [a.uuid, a]));
	const out = { format_version: '1.8.0', animations: {} };
	const warnings = [];
	for (const anim of animations) {
		const a = {};
		if (anim.loop === 'loop') a.loop = true;
		else if (anim.loop === 'hold') a.loop = 'hold_on_last_frame';
		const orig = originals.get(anim.uuid) || {};
		const extra = Object.assign({}, anim.bedrock || {});
		if (orig.override && extra.override_previous_animation === undefined) extra.override_previous_animation = true;
		for (const k of ['anim_time_update', 'blend_weight', 'start_delay', 'loop_delay']) if (orig[k] && extra[k] === undefined) extra[k] = orig[k];
		for (const k of ['anim_time_update', 'blend_weight', 'start_delay', 'loop_delay', 'override_previous_animation']) if (extra[k] !== undefined && extra[k] !== '') a[k] = extra[k];
		if (Number(anim.length) > 0) a.animation_length = r4(Number(anim.length)); // sem duração (só Molang): o campo não existe, como no Blockbench
		const bones = {};
		const seen = new Set();
		for (const animator of anim.animators) {
			const bone = names.get(animator.target);
			if (!bone) continue; // alvos/poles de IK, parâmetros de modificadores
			if (seen.has(bone)) warnings.push(`Mais de um bone se chama "${bone}": no Bedrock eles se misturam.`);
			seen.add(bone);
			const channels = {};
			for (const channel of ['rotation', 'position', 'scale']) {
				const kfs = animator.keyframes.filter(k => k.channel === channel && k.dataPoints.length).sort((x, y) => x.time - y.time);
				if (!kfs.length) continue;
				const obj = {};
				kfs.forEach((kf, i) => {
					const pts = flip ? kf.dataPoints.map(dp => flipPoint(dp, channel)) : kf.dataPoints;
					const prev = kfs[i - 1];
					let value;
					if (kf.interpolation === 'catmullrom') {
						value = { post: outArray(pts[pts.length - 1]), lerp_mode: 'catmullrom' };
						if (pts.length > 1) value.pre = outArray(pts[0]);
					} else if (pts.length > 1) value = { pre: outArray(pts[0]), post: outArray(pts[pts.length - 1]) };
					else if (prev && prev.interpolation === 'step') {
						const pp = flip ? flipPoint(prev.dataPoints[prev.dataPoints.length - 1], channel) : prev.dataPoints[prev.dataPoints.length - 1];
						value = { pre: outArray(pp), post: outArray(pts[0]) };
					} else value = outArray(pts[0]);
					obj[timeKey(kf.time)] = value;
				});
				channels[channel] = obj;
			}
			if (!Object.keys(channels).length) continue;
			// "Rotação global" do Blockbench
			const global = ((orig.animators || {})[animator.target] || {}).rotation_global;
			bones[bone] = Object.assign(bones[bone] || {}, global ? { relative_to: { rotation: 'entity' } } : {}, channels);
		}
		if (Object.keys(bones).length) a.bones = bones;
		// Efeitos: do .animation.json importado ou do animador de efeitos do .bbmodel
		const effects = (anim.bedrock && anim.bedrock.effects) || effectsFromBBAnimator(Object.values(orig.animators || {}).find(x => x.type === 'effect'), anim.timeScale);
		Object.assign(a, effects || {});
		out.animations[anim.name] = a;
	}
	return { json: out, content: JSON.stringify(out, null, '\t'), warnings: [...new Set(warnings)] };
}
