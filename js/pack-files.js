// Arquivos do resource pack ligados ao projeto: o .animation.json de cada animação (campo "path",
// o mesmo do Blockbench) e o .geo.json do modelo. O Ctrl+S atualiza só o que mudou dentro deles:
// outras animações, outras geometrias, bones e campos que o projeto não conhece ficam como estavam.
import { parseJsonLoose, listGeometries, geometryToBBModel, parseBedrockAnimations, toBedrockAnimationFile, effectsToBBAnimator, effectsFromBBAnimator } from './bedrock.js';

// ---------- Caminhos (o .bbmodel 5.0 guarda relativo à pasta dele) ----------
const isAbsolute = (p) => /^([a-z]:)?[\\/]/i.test(p);
const split = (p) => String(p).replace(/\\/g, '/').split('/');
export const dirOf = (p) => split(p).slice(0, -1).join('/');
export const fileName = (p) => split(p).pop();
const norm = (p) => {
	const out = [];
	for (const s of split(p)) { if (s === '..' && out.length > 1) out.pop(); else if (s !== '.' && (s || !out.length)) out.push(s); }
	return out.join('/');
};
// null quando não dá para saber (relativo, num projeto que ainda não está em disco)
export function resolvePath(dir, p) {
	if (!p || typeof p !== 'string') return null;
	if (isAbsolute(p)) return norm(p);
	return dir && isAbsolute(dir) ? norm(dir + '/' + p) : null;
}
export const samePath = (a, b) => !!a && !!b && norm(a).toLowerCase() === norm(b).toLowerCase();
export function relativePath(dir, p) {
	const a = split(norm(dir)), b = split(norm(p));
	if (a[0].toLowerCase() !== b[0].toLowerCase()) return norm(p);
	let i = 0;
	while (i < a.length && i < b.length - 1 && a[i].toLowerCase() === b[i].toLowerCase()) i++;
	return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

// ---------- JSON com vetores e cubos em uma linha, como o Blockbench grava ----------
const isPlain = (v) => v === null || typeof v !== 'object';
const inlineObject = (o) => Array.isArray(o.uv) && ((o.size && o.origin) || o.uv_size);
export function packJSON(v, pad = '') {
	if (isPlain(v)) return JSON.stringify(v);
	const inner = pad + '\t';
	if (Array.isArray(v)) {
		if (!v.length) return '[]';
		if (v.every(isPlain)) return '[' + v.map(x => JSON.stringify(x)).join(', ') + ']';
		return '[\n' + v.map(x => inner + packJSON(x, inner)).join(',\n') + '\n' + pad + ']';
	}
	const keys = Object.keys(v).filter(k => v[k] !== undefined);
	if (!keys.length) return '{}';
	if (inlineObject(v)) return '{' + keys.map(k => JSON.stringify(k) + ': ' + packJSON(v[k], '')).join(', ') + '}';
	return '{\n' + keys.map(k => inner + JSON.stringify(k) + ': ' + packJSON(v[k], inner)).join(',\n') + '\n' + pad + '}';
}
// Comparação sem depender da ordem das chaves
const key = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(n => [n, x[n]])) : x)) || '';

export const isBedrockFormat = (project) => /^bedrock(_block)?$/.test((project.source && project.source.meta && project.source.meta.model_format) || '');

// ---------- Animações ----------
const EFFECTS = ['sound_effects', 'particle_effects', 'timeline'];
const KNOWN = ['loop', 'animation_length', 'anim_time_update', 'blend_weight', 'start_delay', 'loop_delay', 'override_previous_animation', 'bones', ...EFFECTS];
const plainEffects = (a) => effectsFromBBAnimator(effectsToBBAnimator(a) || {});

// IK do próprio Blockbench (null object): só ele sabe cozinhar, então a animação não é regravada
export function hasBlockbenchIK(project, anim) {
	const orig = ((project.source && project.source.animations) || []).find(a => a.uuid === anim.uuid);
	return !!orig && Object.values(orig.animators || {}).some(a => a.type && a.type !== 'bone' && a.type !== 'effect' && (a.keyframes || []).length);
}

// Junta animações no conteúdo de um .animation.json. items: [{ anim (já cozinhada), oldName }].
// keepNames: nomes que outras animações do projeto usam neste arquivo (renomear não os apaga).
// Devolve null quando nada muda no arquivo.
export function mergeAnimations(text, project, items, keepNames) {
	const file = text ? parseJsonLoose(text) : { format_version: '1.8.0', animations: {} };
	if (!file || typeof file !== 'object' || !file.animations || typeof file.animations !== 'object' || Array.isArray(file.animations)) throw new Error('não é um arquivo de animações do Bedrock');
	const modelBones = new Set();
	const walk = (nodes) => nodes.forEach(n => { if (n.kind === 'group') { modelBones.add(n.name.toLowerCase()); walk(n.children); } });
	walk(project.outliner);
	let changed = false;
	for (const { anim, oldName } of items) {
		const next = toBedrockAnimationFile(project, [anim]).json.animations[anim.name];
		const renamed = oldName && oldName !== anim.name && file.animations[oldName] && !keepNames.has(oldName) && !file.animations[anim.name];
		const from = renamed ? oldName : anim.name;
		const old = file.animations[from];
		let merged = next;
		if (old && typeof old === 'object') {
			const parsed = parseBedrockAnimations({ animations: { [anim.name]: old } }, project).animations;
			const was = toBedrockAnimationFile(project, parsed).json.animations[anim.name];
			merged = {};
			for (const k of Object.keys(old)) if (!KNOWN.includes(k)) merged[k] = old[k];
			// Campo que não mudou fica como foi escrito, inclusive ausente
			for (const k of KNOWN) if (k !== 'bones') {
				const v = key(was[k]) === key(next[k]) ? old[k] : next[k];
				if (v !== undefined) merged[k] = v;
			}
			// Efeitos: o formato de quem escreveu o arquivo fica, se o conteúdo é o mesmo
			if (key(plainEffects(old)) === key(plainEffects(next))) for (const k of EFFECTS) { if (old[k] !== undefined) merged[k] = old[k]; else delete merged[k]; }
			const bones = {}, oldNames = new Map(Object.keys(old.bones || {}).map(n => [n.toLowerCase(), n]));
			for (const n of Object.keys(old.bones || {})) if (!modelBones.has(n.toLowerCase())) bones[n] = old.bones[n]; // bones de outro modelo
			for (const [n, data] of Object.entries(next.bones || {})) {
				const o = oldNames.get(n.toLowerCase());
				if (o && key((was.bones || {})[n]) === key(data)) bones[o] = old.bones[o];
				else bones[o || n] = o && old.bones[o].relative_to ? Object.assign({ relative_to: old.bones[o].relative_to }, data) : data;
			}
			if (Object.keys(bones).length) merged.bones = bones;
		}
		if (!renamed && old && key(old) === key(merged)) continue;
		changed = true;
		if (!old) file.animations[anim.name] = merged;
		else file.animations = Object.fromEntries(Object.entries(file.animations).map(([n, a]) => (n === from ? [anim.name, merged] : [n, a])));
	}
	return changed ? packJSON(file) : null;
}

// ---------- Geometria ----------
const r5 = (n) => { const v = Math.round((Number(n) || 0) * 1e5) / 1e5; return v === 0 ? 0 : v; };
const vec = (v) => [0, 1, 2].map(i => r5(v && v[i]));
const flipX = (v) => { const p = vec(v); return [r5(-p[0]), p[1], p[2]]; };
const flipRot = (v) => { const p = vec(v); return [r5(-p[0]), r5(-p[1]), p[2]]; };
const isZero = (v) => vec(v).every(n => n === 0);
const SUPPORTED = ['cube', 'locator', 'null_object'];

// Elementos do modelo que a geometria do Bedrock não tem (ex.: mesh)
export const unsupportedElements = (source) => (source.elements || []).filter(e => e.export !== false && !SUPPORTED.includes(e.type || 'cube')).length;

function cubeToGeo(el, bone, boxDefault) {
	const from = vec(el.from), to = vec(el.to);
	const size = [0, 1, 2].map(i => r5(to[i] - from[i]));
	const c = { origin: [r5(-(from[0] + size[0])), from[1], from[2]], size };
	if (el.inflate) c.inflate = r5(el.inflate);
	if (!isZero(el.rotation)) { c.pivot = flipX(el.origin); c.rotation = flipRot(el.rotation); }
	if (el.box_uv ?? boxDefault) {
		c.uv = [r5((el.uv_offset || [])[0]), r5((el.uv_offset || [])[1])];
		if (!!el.mirror_uv !== !!bone.mirror) c.mirror = !!el.mirror_uv;
		return c;
	}
	c.uv = {};
	for (const [dir, f] of Object.entries(el.faces || {})) {
		if (!f || f.texture === null || f.enabled === false) continue;
		const uv = f.uv || [0, 0, 0, 0];
		let at = [r5(uv[0]), r5(uv[1])], wh = [r5(uv[2] - uv[0]), r5(uv[3] - uv[1])];
		if (dir === 'up' || dir === 'down') { at = [r5(uv[2]), r5(uv[3])]; wh = [r5(-wh[0]), r5(-wh[1])]; }
		c.uv[dir] = { uv: at, uv_size: wh };
		if (f.rotation) c.uv[dir].uv_rotation = f.rotation;
		if (f.material_name) c.uv[dir].material_instance = f.material_name;
	}
	return c;
}

// Ponto girado em volta de um pivot (ordem ZYX, graus)
function rotated(p, pivot, rot) {
	let [x, y, z] = p.map((n, i) => n - pivot[i]);
	const [a, b, c] = rot.map(d => d * Math.PI / 180);
	[y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
	[x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)];
	[x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
	return [x + pivot[0], y + pivot[1], z + pivot[2]];
}

// JSON de .bbmodel -> uma geometria do Bedrock, com as regras do Blockbench
export function geometryFromSource(source) {
	const elements = new Map((source.elements || []).map(e => [e.uuid, e]));
	const groups = new Map((source.groups || []).map(g => [g.uuid, g]));
	const boxDefault = !!(source.meta && source.meta.box_uv);
	const bones = [], min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
	const exported = (node) => (node.children || []).some(c => {
		if (typeof c === 'string') { const e = elements.get(c); return !!e && e.export !== false; }
		return Object.assign({}, groups.get(c.uuid), c).export !== false || exported(c);
	});
	const walk = (node, parent, chain) => {
		const g = Object.assign({}, groups.get(node.uuid), node);
		const inside = [{ pivot: vec(g.origin), rot: vec(g.rotation) }, ...chain];
		const b = { name: g.name };
		if (parent) b.parent = parent;
		b.pivot = flipX(g.origin);
		if (!isZero(g.rotation)) b.rotation = flipRot(g.rotation);
		if (g.bedrock_binding) b.binding = g.bedrock_binding;
		if (g.reset) b.reset = true;
		if (g.mirror_uv && boxDefault) b.mirror = true;
		if (g.material) b.material = g.material;
		const cubes = [], locators = {};
		for (const c of g.children || []) {
			const e = typeof c === 'string' ? elements.get(c) : null;
			if (!e || e.export === false) continue;
			const type = e.type || 'cube';
			if (type === 'cube') {
				cubes.push(cubeToGeo(e, b, boxDefault));
				for (let i = 0; i < 8; i++) {
					let p = [i & 1 ? e.to : e.from, i & 2 ? e.to : e.from, i & 4 ? e.to : e.from].map((v, k) => v[k]);
					p = rotated(p, vec(e.origin), vec(e.rotation));
					for (const q of inside) p = rotated(p, q.pivot, q.rot);
					p.forEach((n, k) => { min[k] = Math.min(min[k], n); max[k] = Math.max(max[k], n); });
				}
			} else if (type === 'locator' || type === 'null_object') {
				const pos = flipX(e.position);
				if (type === 'locator' && (!isZero(e.rotation) || e.ignore_inherited_scale)) {
					locators[e.name] = { offset: pos, rotation: flipRot(e.rotation) };
					if (e.ignore_inherited_scale) locators[e.name].ignore_inherited_scale = true;
				} else locators[(type === 'null_object' ? '_null_' : '') + e.name] = pos;
			}
		}
		if (cubes.length) b.cubes = cubes;
		if (Object.keys(locators).length) b.locators = locators;
		const on = g.export !== false || exported(g);
		if (on) bones.push(b);
		for (const c of g.children || []) if (c && typeof c === 'object') walk(c, on ? g.name : parent, inside);
	};
	const roots = (source.outliner || []).filter(n => n && typeof n === 'object');
	const loose = (source.outliner || []).filter(n => typeof n === 'string' && elements.has(n));
	if (loose.length) {
		const used = new Set([...groups.values(), ...roots].map(g => g.name));
		let name = 'bb_main';
		for (let i = 2; used.has(name); i++) name = 'bb_main' + i;
		walk({ name, origin: [0, 0, 0], children: loose }, null, []);
	}
	for (const r of roots) walk(r, null, []);
	// Caixa de visibilidade: a do projeto, aumentada se o modelo passar dela
	const box = (source.visible_box || [1, 1, 0]).map(Number);
	if (max[0] > -Infinity) {
		const w = Math.max(box[0], Math.ceil(Math.max(max[0] + 8, max[2] + 8, -min[0] - 8, -min[2] - 8) * 2 / 16));
		const lo = Math.min(Math.floor((min[1] + 8) / 16), box[2] - box[1] / 2), hi = Math.max(Math.ceil((max[1] + 8) / 16), box[2] + box[1] / 2);
		box.splice(0, 3, w, hi - lo, (hi + lo) / 2);
	}
	const res = source.resolution || {};
	return {
		description: {
			identifier: 'geometry.' + (source.model_identifier || source.geometry_name || source.name || 'unknown'),
			texture_width: res.width || 16, texture_height: res.height || 16,
			visible_bounds_width: box[0], visible_bounds_height: box[1], visible_bounds_offset: [0, box[2], 0],
		},
		bones,
	};
}

const BONE_KEYS = ['name', 'parent', 'pivot', 'rotation', 'binding', 'reset', 'mirror', 'material', 'cubes', 'locators', 'inflate', 'neverRender'];
const older = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };

// Conteúdo do .geo.json com o modelo do projeto no lugar da geometria de mesmo nome. null = nada muda.
export function mergeGeometry(text, source) {
	const next = geometryFromSource(source);
	const need = next.bones.some(b => (b.cubes || []).some(c => !Array.isArray(c.uv) && Object.values(c.uv).some(f => f.uv_rotation))) ? '1.21.0' : next.bones.some(b => b.binding) ? '1.16.0' : '1.12.0';
	if (!text) return packJSON({ format_version: need, 'minecraft:geometry': [next] });
	const file = parseJsonLoose(text);
	const list = file && file['minecraft:geometry'];
	if (!Array.isArray(list)) throw new Error('é uma geometria no formato antigo (1.8)');
	const at = list.findIndex(g => g.description && g.description.identifier === next.description.identifier);
	if (at < 0) list.push(next);
	else {
		const old = list[at];
		const was = geometryFromSource(geometryToBBModel(listGeometries({ 'minecraft:geometry': [old] })[0], 'x', null).bb);
		const wasBones = new Map(was.bones.map(b => [b.name, key(b)])), oldBones = new Map((old.bones || []).map(b => [b.name, b]));
		const sameBone = (b) => wasBones.get(b.name) === key(b);
		const d = old.description, n = next.description;
		const sameSize = (d.texture_width || 64) === n.texture_width && (d.texture_height || 64) === n.texture_height;
		if (sameSize && wasBones.size === next.bones.length && next.bones.every(sameBone)) return null;
		const bones = next.bones.map(b => {
			const o = oldBones.get(b.name);
			if (!o) return b;
			if (sameBone(b)) return o;
			return Object.assign({}, b, Object.fromEntries(Object.entries(o).filter(([k]) => !BONE_KEYS.includes(k))));
		});
		list[at] = Object.assign({}, old, { description: Object.assign({}, d, n), bones });
	}
	if (!file.format_version || older(file.format_version, need)) file.format_version = need;
	return packJSON(file);
}
