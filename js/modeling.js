// Modo Modelar: a tela de edição do modelo (hierarquia, pivôs, cubos). As contas ficam em model-edit.js;
// aqui estão a seleção, o gizmo, o painel e o histórico. Misturado na instância do Vue: `this` é o app.
import * as THREE from 'three';
import { parseOutliner, uuid } from './formats.js';
import { ModelDoc, formatWarning } from './model-edit.js';
import { rotationToQuat, quatToRotation, prepareAnimation, sampleChannel } from './animation.js';
import { isMolangText } from './molang.js';

let ctx = null; // { viewport(), alt(), setParents(map) }
export function setModelContext(c) { ctx = c; }
const vp = () => ctx && ctx.viewport();

const docs = new WeakMap(); // JSON do modelo -> ModelDoc só de leitura
const states = new WeakMap(); // projeto -> { next, map: revisão -> JSON }, para desfazer e refazer
let rowDrag = null; // encerra o arrasto em andamento na hierarquia
let drag = null; // arraste em andamento { source, ids, doc, start, quat }
const docOf = (source) => { if (!docs.has(source)) docs.set(source, new ModelDoc(source)); return docs.get(source); };
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
const show = (v) => Math.round(v * 1e4) / 1e4 + 0;

function statesOf(project) {
	if (!states.has(project)) states.set(project, { next: 1, map: new Map([[project.modelRev || 0, project.source]]) });
	return states.get(project);
}

// Keyframes a mais, só onde a curva convertida se afasta mais de 1° da original. Ficam em quadros inteiros; entre
// dois quadros vizinhos, só se o desvio passar de 4° (giros perto de 90°, em que os ângulos Euler dão um salto)
function fillGaps(keys, original, curveOf, fn, base, inv, fps) {
	const list = keys.slice(), added = [], q = new THREE.Quaternion(), round = (v) => Math.round(v * 1e4) / 1e4 + 0;
	const tried = new Set(), whole = fps;
	let limit = 1 * Math.PI / 180;
	for (let pass = 0; pass < 60; pass++) {
		const curve = curveOf(list), fresh = [];
		for (let i = 0; i < list.length - 1; i++) {
			const a = list[i], b = list[i + 1];
			if (a.interpolation === 'step') continue;
			let worst = limit, at = null, value = null;
			for (let f = Math.floor(a.time * fps) + 1; f / fps < b.time - 1e-3; f++) {
				const t = round(f / fps);
				if (t - a.time < 1e-3 || tried.has(t)) continue;
				const now = sampleChannel(curve, t), want = fn(sampleChannel(original, t), now);
				const e = rotationToQuat(want, base, inv, q).angleTo(rotationToQuat(now, base, inv));
				if (e > worst) { worst = e; at = t; value = want; }
			}
			if (at === null) continue;
			tried.add(at);
			const k = { uuid: uuid(), channel: a.channel, time: at, interpolation: a.interpolation, dataPoints: [{ x: round(value[0]), y: round(value[1]), z: round(value[2]) }] };
			if (a.interpolation === 'bezier' || b.interpolation === 'bezier') {
				// Alças na inclinação da curva original, para o keyframe novo não criar uma parada
				const h = 1e-3, p = fn(sampleChannel(original, at - h), value), n = fn(sampleChannel(original, at + h), value), slope = value.map((_, j) => (n[j] - p[j]) / (2 * h));
				const l = (at - a.time) / 3, r = (b.time - at) / 3;
				k.interpolation = 'bezier';
				k.bezier = { lt: [-l, -l, -l], lv: slope.map(s => round(-s * l)), rt: [r, r, r], rv: slope.map(s => round(s * r)) };
			}
			fresh.push(k);
		}
		if (!fresh.length) {
			if (fps !== whole) break;
			fps *= 4; limit *= 4;
			continue;
		}
		added.push(...fresh);
		list.push(...fresh);
		list.sort((a, b) => a.time - b.time);
	}
	return added;
}

// Depois de Aplicar Rotação ou Alinhar aos cubos os eixos dos bones são outros: reescreve os keyframes para o movimento continuar o
// mesmo. Exato em cada keyframe; onde a curva entre eles se afastaria da original, entra um keyframe a mais. Devolve
// o que não deu para converter
export function convertAnimations(project, before, after) {
	const DEG = Math.PI / 180, inv = project.invertAnimationAxes ? -1 : 1, none = { x: 0, y: 0, z: 0 }, left = new Set();
	const base = (doc, id) => { const r = doc.rotation(id); return { x: r[0] * DEG, y: r[1] * DEG, z: r[2] * DEG }; };
	const own = (doc, id) => (id ? doc.worldQuat(doc.parent.get(id)).multiply(doc.quat(id)) : new THREE.Quaternion());
	// Giro que leva os eixos antigos do bone aos novos
	const frames = new Map(), still = new THREE.Quaternion();
	const frameOf = (id) => { if (!frames.has(id)) frames.set(id, own(after, id).invert().multiply(own(before, id))); return frames.get(id); };
	const moved = (q) => q.angleTo(still) > 1e-4;
	const changed = [...after.groups.keys()].filter(id => moved(frameOf(id)) || moved(frameOf(after.parent.get(id))));
	const byName = new Map(changed.map(id => [after.get(id).name, id]));
	const arr = (p) => [p.x, p.y, p.z].map(v => Number(v) || 0), round = (v) => Math.round(v * 1e4) / 1e4 + 0;
	for (const anim of project.animations) for (const a of anim.animators) {
		const id = after.isGroup(a.target) ? a.target : byName.get(a.name);
		if (!changed.includes(id)) continue;
		const F = frameOf(id), P = frameOf(after.parent.get(id)), Fi = F.clone().invert(), b0 = base(before, id), b1 = base(after, id);
		const spin = (v, q) => { const p = new THREE.Vector3(inv * v[0], v[1], v[2]).applyQuaternion(q); return [inv * p.x, p.y, p.z]; };
		const turnKey = (from, to) => (v, ref) => quatToRotation(P.clone().multiply(rotationToQuat(v, from, inv)).multiply(Fi), to, inv, ref);
		const adjust = (v, ref) => quatToRotation(F.clone().multiply(rotationToQuat(v, none, inv)).multiply(Fi), none, inv, ref);
		// Escala: só troca de eixo em giros de 90°; igual nos três eixos não muda
		const m = new THREE.Matrix4().makeRotationFromQuaternion(F).elements, col = [0, 1, 2].map(r => [0, 1, 2].findIndex(c => Math.abs(m[c * 4 + r]) > 0.9999));
		const channels = {
			rotation: moved(P) || moved(F) ? turnKey(b0, b1) : null, adjust: moved(F) ? adjust : null, position: moved(P) ? (v) => spin(v, P) : null,
			scale: moved(F) ? (v) => (Math.abs(v[0] - v[1]) < 1e-6 && Math.abs(v[1] - v[2]) < 1e-6 ? v : col.includes(-1) ? null : col.map(c => v[c])) : null,
		};
		for (const ch in channels) {
			const fn = channels[ch], keys = a.keyframes.filter(k => k.channel === ch).sort((x, y) => x.time - y.time);
			if (!fn || !keys.length) continue;
			const molang = keys.some(k => k.dataPoints.some(p => [p.x, p.y, p.z].some(isMolangText)));
			if (molang || (ch === 'scale' && keys.some(k => k.dataPoints.some(p => !fn(arr(p)))))) { left.add(after.get(id).name + (molang ? ' (Molang)' : ' (escala)')); continue; }
			// Anda em passos curtos a partir do repouso: assim voltas de mais de 180° não se perdem
			const walk = ch === 'rotation' || ch === 'adjust';
			const curveOf = (list) => prepareAnimation({ ...anim, animators: [{ target: '', keyframes: list }] }).tracks[0].channels[ch];
			const original = walk && curveOf(keys);
			let at = [0, 0, 0], ref = [0, 0, 0];
			const go = (v) => {
				if (!walk) return fn(v);
				const n = Math.max(1, Math.ceil(Math.max(...v.map((x, i) => Math.abs(x - at[i]))) / 15)), from = at;
				for (let s = 1; s <= n; s++) ref = fn(from.map((x, i) => x + (v[i] - x) * s / n), ref);
				at = v;
				return ref;
			};
			for (const k of keys) {
				const old = k.dataPoints.map(arr), made = old.map(go);
				if (k.bezier) for (const [h, i] of [['lv', 0], ['rv', made.length - 1]]) {
					const v = old[i].map((x, j) => x + (Number(k.bezier[h][j]) || 0)), w = walk ? fn(v, made[i]) : fn(v);
					if (w) k.bezier[h] = w.map((x, j) => round(x - made[i][j]));
				}
				k.dataPoints = made.map(v => ({ x: round(v[0]), y: round(v[1]), z: round(v[2]) }));
			}
			if (walk) a.keyframes.push(...fillGaps(keys, original, curveOf, fn, ch === 'rotation' ? b1 : none, inv, anim.snapping || 24));
		}
	}
	for (const id of changed) {
		const F = frameOf(id), name = after.get(id).name;
		if (!moved(F) && !moved(frameOf(after.parent.get(id)))) continue;
		const c = moved(F) && (project.controls || {})[id];
		if (c) {
			c.offset = new THREE.Vector3(...(c.offset || [0, 0, 0]).map(Number)).applyQuaternion(F).toArray().map(round);
			c.rotation = quatToRotation(F.clone().multiply(rotationToQuat((c.rotation || [0, 0, 0]).map(Number), none, 1)), none, 1).map(round);
		}
		if (moved(F) && (project.hitboxes || {})[id]) left.add(name + ' (hitbox)');
		for (const anim of project.animations) for (const x of anim.modifiers || []) {
			// Ruído: balança nos eixos do bone; guarda o giro de cada bone que ele alcança
			if (x.type === 'noise' && moved(F) && (x.bone === id || after.isInside(id, x.bone))) {
				const frames = { ...(x.frames || {}) }, q = F.clone().multiply(new THREE.Quaternion(...(frames[id] || [0, 0, 0, 1]))).normalize();
				if (moved(q)) frames[id] = q.toArray(); else delete frames[id];
				if (Object.keys(frames).length) x.frames = frames; else delete x.frames;
			}
			if (x.bone !== id) continue;
			if (x.type === 'ik' && moved(F)) {
				if (anim.animators.some(t => t.target === x.uuid && t.keyframes.some(k => /^param:offset/.test(k.channel)))) left.add(name + ' (offset do IK)');
				else { const o = new THREE.Vector3(...['X', 'Y', 'Z'].map(k => Number(x['offset' + k]) || 0)); if (o.length()) o.applyQuaternion(F).toArray().forEach((v, i) => { x['offset' + 'XYZ'[i]] = round(v); }); }
			}
			if (x.type === 'limitrot') left.add(name + ' (Limit Rotation)');
		}
	}
	return [...left];
}

// Modelo editado, para a recuperação e a recarga ao vivo (undefined: igual ao arquivo aberto)
export function modelData(project) {
	if (!project.source || !project.modelRev) return undefined;
	const { elements, groups, outliner } = project.source;
	return { elements, groups, outliner };
}

export const modelingData = (settings) => ({
	modeling: false,
	modelTool: 'move', // move | resize | rotate | pivot
	modelSnap: typeof settings.modelSnap === 'number' ? settings.modelSnap : 1,
	modelKeep: settings.modelKeep !== false, // mudar de pai sem sair do lugar
	modelDrag: null, // ids sendo arrastados na hierarquia
	modelDrop: null, // { id, where: 'before' | 'inside' | 'after' }
	modelRenaming: null,
	modelTick: 0,
});

export const modelingComputed = {
	canModel() { return !!(this.project && this.project.source); },
	// Item mostrado no painel Elemento
	modelNode() {
		void this.modelTick;
		if (!this.modeling || !this.canModel || !this.selected) return null;
		const doc = drag && drag.doc ? drag.doc : docOf(this.project.source), id = this.selected;
		if (!doc.has(id)) return null;
		const n = doc.get(id), kind = doc.kind(id), leaves = doc.leaves(this.selection), geo = leaves.filter(x => doc.kind(x) === 'cube' || doc.kind(x) === 'mesh');
		const face = geo.length ? Object.values(doc.get(geo[0]).faces || {}).find(f => f.texture !== null && f.texture !== undefined) : null;
		const tex = !face ? -1 : typeof face.texture === 'number' ? face.texture : this.project.textures.findIndex(t => t.uuid === face.texture);
		return {
			id, kind, name: n.name, label: { group: 'Bone', cube: 'Cubo', mesh: 'Mesh', point: n.type === 'locator' ? 'Localizador' : n.type === 'null_object' ? 'Null object' : n.type }[kind],
			position: (kind === 'cube' ? n.from : doc.pivot(id)).map(show), size: geo.includes(id) ? doc.size(id).map(show) : null,
			pivot: kind === 'point' ? null : doc.pivot(id).map(show), rotation: kind === 'point' && !n.rotation ? null : doc.rotation(id).map(show),
			inflate: kind === 'cube' ? Number(n.inflate) || 0 : null, texture: geo.length ? tex : null, boxUv: kind === 'cube' && doc.isBox(n),
			cubes: leaves.length, warning: formatWarning(doc, id),
		};
	},
};

export const modelingMethods = {
	// ---------------- Entrar e sair ----------------
	async setModeling(on) {
		on = !!on;
		if (on === this.modeling) return;
		if (on && !this.canModel) {
			this.flash(this.project ? 'Modelos Java (.json) só podem ser animados. Para editar a geometria, abra o .bbmodel.' : 'Abra um modelo primeiro.');
			return;
		}
		await this.whenSaved(); // o bake do salvamento usa a pose do viewport
		if (on && !this.canModel) return;
		if (this.transition) this.stopTransition();
		this.playing = false;
		this.selectedKeyframes = [];
		this.modelRenaming = this.modelDrag = this.modelDrop = null;
		this.modeling = on;
		const v = vp();
		v.modeling = on;
		if (!on) {
			this.selection = [...new Set(this.selection.map(id => this.boneOf(id)).filter(Boolean))];
			this.selected = this.boneOf(this.selected) || this.selection[this.selection.length - 1] || null;
			v.setModelPivot(null);
			v.setSpace(this.space);
			v.setTransformMode(this.tool);
			v.setSnaps(this.rotationSnap, this.positionSnap);
		}
		v.syncLocators();
		this.syncHitboxes();
		this.refreshPose();
		v.select(this.selection);
		this.attachGizmo();
	},
	// Gizmo no lugar certo para o modo atual
	attachGizmo() {
		if (this.modeling) this.syncModelGizmo(); else vp().attachGizmo(this.selectedBone);
	},
	modelIds() {
		const doc = this.canModel ? docOf(this.project.source) : null;
		return doc ? doc.top(this.selection.filter(id => doc.has(id))) : [];
	},
	setModelTool(tool) {
		this.modelTool = tool;
		this.syncModelGizmo();
	},
	syncModelGizmo() {
		const v = vp();
		if (!v || !this.modeling) return;
		v.space = 'local'; // os eixos vão na rotação da alça
		v.setSnaps(this.rotationSnap, 0); // o snap de posição é aplicado aqui, no deslocamento
		const ids = this.modelIds();
		if (!ids.length) { v.setModelHandle(null); v.setModelPivot(null); return; }
		const doc = docOf(this.project.source), tool = this.modelTool;
		const id = ids.includes(this.selected) ? this.selected : ids[ids.length - 1], parent = doc.parent.get(id);
		const own = (x) => doc.worldQuat(doc.parent.get(x)).multiply(doc.quat(x));
		v.setModelPivot(doc.toWorld(parent, doc.pivot(id)), own(id));
		let at = doc.toWorld(parent, doc.pivot(id)), axes = this.space === 'local' ? own(id) : new THREE.Quaternion();
		if (tool === 'resize') {
			const geo = doc.leaves(ids).filter(x => doc.kind(x) !== 'point');
			if (!geo.length) { v.setModelHandle(null); return; }
			at = doc.worldCenter(geo[0]);
			axes = own(geo[0]); // o tamanho é sempre nos eixos do próprio elemento
		} else if (tool === 'move' && !doc.isGroup(id)) at = doc.worldCenter(id);
		v.setModelHandle(at, axes, tool === 'rotate' ? 'rotate' : 'translate');
	},

	// ---------------- Aplicar mudanças ----------------
	// Toda edição passa por aqui: fn recebe o ModelDoc e devolve false para cancelar
	modelEdit(label, fn) {
		if (!this.canModel || drag) return false;
		if (this.saving) { this.flash('Salvando… tente de novo em um instante.'); return false; }
		const doc = new ModelDoc(this.project.source);
		const result = fn(doc);
		if (result === false) return false;
		this.pushUndo(label);
		this.commitModel(doc);
		return result;
	},
	commitModel(doc) {
		this.followModel(docOf(this.project.source), doc);
		this.setModelSource(doc.toSource());
	},
	// Troca o modelo do projeto e refaz hierarquia e viewport. rev: volta para um estado já guardado
	setModelSource(source, rev) {
		const p = this.project, list = statesOf(p);
		if (rev === undefined) {
			rev = list.next++;
			// Congelado: o Vue não percorre o modelo, e um passo do histórico nunca muda por engano
			list.map.set(rev, Object.freeze(source));
		} else source = list.map.get(rev);
		if (!source) return;
		const old = new Map();
		const keep = (nodes) => nodes.forEach(n => { old.set(n.uuid, n); if (n.children) keep(n.children); });
		keep(p.outliner);
		const before = docOf(p.source);
		p.source = source;
		p.modelRev = rev;
		const { outliner } = parseOutliner(source, p), parents = new Map();
		const walk = (nodes, parent) => nodes.forEach(n => {
			const o = old.get(n.uuid);
			// O que está escondido na tela continua assim, a não ser que este passo mude a visibilidade (desfazer/refazer)
			if (o) { if (n.visible === ((before.get(n.uuid) || {}).visibility !== false)) n.visible = o.visible; if (o.open !== undefined) n.open = o.open; }
			if (parent) parents.set(n.uuid, parent);
			if (n.children) walk(n.children, n.uuid);
		});
		walk(outliner, null);
		p.outliner = outliner;
		ctx.setParents(parents);
		const has = (id) => parents.has(id) || outliner.some(n => n.uuid === id) || (!this.modeling && this.modifiers.some(m => m.target === id || m.poleTarget === id));
		if (this.selection.some(id => !has(id))) this.selection = this.selection.filter(has);
		if (this.selected && !has(this.selected)) this.selected = this.selection[this.selection.length - 1] || null;
		vp().buildModel(outliner);
		this.modelTick++;
		this.refreshPose();
		vp().select(this.selection);
		this.attachGizmo();
	},
	// Animações acompanham o modelo: alvos de IK/Look At seguem o bone, nomes atualizam, e o que
	// pertencia a um bone excluído sai junto (como no Blockbench)
	followModel(before, after) {
		const p = this.project, gone = new Set([...before.parent.keys()].filter(id => !after.has(id)));
		const world = (doc, id) => doc.toWorld(doc.parent.get(id), doc.pivot(id));
		for (const anim of p.animations) {
			const mods = anim.modifiers || [];
			const out = mods.filter(m => gone.has(m.bone) || gone.has(m.chainRoot) || (m.type === 'fakeparent' && gone.has(m.parent)));
			const dead = new Set([...gone, ...out.flatMap(m => [m.uuid, m.target, m.poleTarget])]);
			if (out.length) anim.modifiers = mods.filter(m => !out.includes(m));
			if (dead.size && anim.animators.some(a => dead.has(a.target))) anim.animators = anim.animators.filter(a => !dead.has(a.target));
			for (const a of anim.animators) if (after.isGroup(a.target) && a.name !== after.get(a.target).name) a.name = after.get(a.target).name;
			for (const m of anim.modifiers || []) {
				if ((m.type !== 'ik' && m.type !== 'lookat') || !before.has(m.bone) || !after.has(m.bone)) continue;
				const a = world(before, m.bone), b = world(after, m.bone);
				if (near(a, b)) continue;
				for (const k of ['targetPosition', 'polePosition']) if (Array.isArray(m[k])) m[k] = m[k].map((v, i) => show(v + b[i] - a[i]));
			}
		}
		if (!gone.size) return;
		for (const k of ['hitboxes', 'controls']) for (const id of Object.keys(p[k] || {})) if (gone.has(id)) this.$delete(p[k], id);
		if (p.pinnedBones) p.pinnedBones = p.pinnedBones.filter(id => !gone.has(id));
		this.timelineBones = this.timelineBones.filter(id => !gone.has(id));
	},

	// ---------------- Gizmo e G ----------------
	modelDragStart() {
		const ids = this.modelIds(), h = vp().modelHandle;
		if (!ids.length || this.saving) return;
		drag = { source: this.project.source, ids, doc: null, start: h.position.clone(), quat: h.quaternion.clone(), tool: this.modelTool, side: null };
	},
	modelDragChange(obj, mode) {
		if (!drag) return;
		const doc = new ModelDoc(drag.source), { ids, quat, start } = drag;
		if (mode === 'rotate') doc.rotateWorld(ids, obj.quaternion.clone().multiply(quat.clone().invert()));
		else {
			const step = this.modelSnap || 0.001;
			const local = obj.position.clone().sub(start).applyQuaternion(quat.clone().invert()).toArray().map(v => Math.round(v / step) * step);
			const delta = new THREE.Vector3(...local).applyQuaternion(quat);
			if (!this.grabbing) obj.position.copy(start).add(delta); // a alça anda nos passos do snap (o G guarda a própria posição)
			const world = delta.toArray();
			if (drag.tool === 'resize' && !this.grabbing) {
				if (!drag.side) drag.side = [0, 1, 2].map(i => vp().handleSide(i));
				for (const id of doc.leaves(ids)) local.forEach((d, i) => { if (d) doc.resize(id, i, d * drag.side[i], drag.side[i] < 0, ctx.alt()); });
			} else if (drag.tool === 'pivot') {
				for (const id of ids) { const p = doc.parent.get(id), w = doc.toWorld(p, doc.pivot(id)); doc.setPivot(id, doc.toLocal(p, w.map((v, i) => v + world[i]))); }
			} else doc.moveWorld(ids, world, this.space === 'local');
			drag.still = local.every(v => !v);
		}
		drag.doc = doc;
		vp().buildModel(parseOutliner(doc.toSource(), this.project).outliner);
		vp().select(this.selection);
		this.modelTick++;
	},
	modelDragEnd(cancel) {
		const d = drag;
		drag = null;
		if (!d) return;
		if (d.doc && !cancel && !d.still) {
			this.pushUndo({ move: 'Mover ', resize: 'Redimensionar ', rotate: 'Girar ', pivot: 'Mover pivô de ' }[d.tool] + this.modelNames(d.ids));
			this.commitModel(d.doc);
		} else if (d.doc) this.setModelSource(null, this.project.modelRev);
		else this.syncModelGizmo();
	},
	modelNames(ids) {
		if (ids.length !== 1) return ids.length + ' itens';
		return (docOf(this.project.source).get(ids[0]) || {}).name || 'item';
	},

	// ---------------- Seleção ----------------
	modelSelect(ids) {
		this.selection = ids;
		this.selected = ids[ids.length - 1] || null;
		vp().select(ids);
	},
	// Shift na hierarquia: do último selecionado até aqui, nas linhas visíveis
	modelSelectRange(uuid) {
		const rows = [];
		const walk = (nodes) => nodes.forEach(n => { rows.push(n.uuid); if (n.children && n.open !== false) walk(n.children); });
		walk(this.project.outliner);
		const a = rows.indexOf(this.selected), b = rows.indexOf(uuid);
		if (a < 0) { this.select(uuid); return; }
		const range = rows.slice(Math.min(a, b), Math.max(a, b) + 1);
		this.modelSelect([...this.selection.filter(id => !range.includes(id)), ...range.filter(id => id !== uuid), uuid]);
	},
	// Hierarquia: abre os grupos acima do selecionado e rola até ele ficar no meio
	modelReveal(id = this.selected) {
		if (!this.modeling || !id || !this.project) return;
		const open = (nodes) => nodes.some(n => {
			if (n.uuid === id) return true;
			if (!n.children || !open(n.children)) return false;
			if (n.open === false) this.$set(n, 'open', true);
			return true;
		});
		if (!open(this.project.outliner)) return;
		this.$nextTick(() => {
			const list = this.$el.querySelector('.outliner'), row = list && list.querySelector('.outliner-row.selected');
			if (!row) return;
			let box = list.parentElement;
			while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
			if (!box) return;
			const r = row.getBoundingClientRect(), b = box.getBoundingClientRect();
			// Clique na própria lista: a linha já está sob o mouse e não pode fugir (duplo clique, arraste)
			if (list.matches(':hover') && r.top >= b.top && r.bottom <= b.bottom) return;
			box.scrollTop += (r.top + r.bottom - b.top - b.bottom) / 2;
		});
	},
	// No viewport o clique pega o próprio cubo; Shift sobe para o bone e, de novo, para o pai dele
	modelPick(uuid, mods) {
		if (mods.ctrl) { this.toggleSelect(uuid); return; }
		if (mods.shift && uuid) {
			const doc = docOf(this.project.source), up = this.selected && (this.selected === uuid || doc.isInside(uuid, this.selected)) ? doc.parent.get(this.selected) : doc.parent.get(uuid);
			this.select(up || this.selected || uuid);
			this.modelReveal();
			return;
		}
		this.select(uuid);
		this.modelReveal(); // também quando já era o selecionado e a lista foi rolada
	},

	// ---------------- Painel Elemento ----------------
	modelField(key, axis, value) {
		value = Number(value);
		const now = this.modelNode;
		if (!now || !Number.isFinite(value)) { this.modelTick++; return; }
		const old = Array.isArray(now[key]) ? now[key][axis] : now[key], ids = this.modelIds();
		if (old === value) return;
		const label = { position: 'Posição', size: 'Tamanho', pivot: 'Pivô', rotation: 'Rotação', inflate: 'Inflar' }[key];
		this.modelEdit(label + ' de ' + this.modelNames(ids), (doc) => {
			if (key === 'position') { doc.setPosition(ids, axis, value); return; }
			if (key === 'size') { for (const id of doc.leaves(ids)) { const s = doc.size(id); if (s && doc.kind(id) !== 'point') doc.resize(id, axis, value - s[axis], false, false); } return; }
			for (const id of key === 'inflate' ? doc.leaves(ids).filter(x => doc.kind(x) === 'cube') : ids) {
				if (key === 'inflate') { doc.edit(id).inflate = value; continue; }
				const v = key === 'pivot' ? doc.pivot(id) : doc.rotation(id);
				v[axis] = value;
				if (key === 'pivot') doc.setPivot(id, v); else doc.setRotation(id, v);
			}
		});
	},
	modelSetTexture(index) {
		const ids = this.modelIds();
		this.modelEdit('Textura de ' + this.modelNames(ids), (doc) => doc.setTexture(ids, index < 0 ? null : index));
	},
	modelRename(id, name) {
		this.modelRenaming = null;
		name = String(name || '').trim();
		const old = docOf(this.project.source).get(id);
		if (!name || !old || old.name === name) return;
		const got = this.modelEdit('Renomear ' + old.name, (doc) => doc.rename(id, name));
		if (got && got !== name) this.flash('Já existe um bone "' + name + '": ficou "' + got + '".', 'info');
	},

	// ---------------- Comandos ----------------
	modelCenterPivot(where = 'average') {
		const ids = this.modelIds();
		if (!ids.length) { this.flash('Selecione um bone ou cubo.'); return; }
		const n = this.modelEdit('Centralizar pivô de ' + this.modelNames(ids), (doc) => doc.centerPivot(ids, where) || false);
		if (!n) this.flash('Não há geometria na seleção para centralizar o pivô.');
	},
	// Aplicar Rotação (como no Blender): a rotação do bone vira 0, 0, 0 e o modelo e as animações ficam como estão
	modelApplyRotation() {
		if (!this.canModel) return;
		const before = docOf(this.project.source), ids = this.selection.filter(id => before.has(id)), ok = ids.filter(id => ['group', 'mesh'].includes(before.kind(id)));
		if (!ok.length) { this.flash(ids.length ? 'Um cubo sozinho não tem para onde passar a rotação. Selecione o bone.' : 'Selecione um bone.'); return; }
		const n = this.modelEdit('Aplicar rotação de ' + this.modelNames(ok), (doc) => doc.applyRotation(ok) || false);
		if (!n) { if (!this.saving) this.flash('A rotação já é 0, 0, 0.', 'info'); return; }
		this.modelKeepMotion(before, 'Rotação aplicada.');
	},
	// Os eixos dos bones mudaram: converte as animações e avisa
	modelKeepMotion(before, text) {
		const left = convertAnimations(this.project, before, docOf(this.project.source));
		this.syncHitboxes();
		this.refreshPose();
		if (left.length) this.flash(text + ' Confira o que não deu para converter: ' + left.slice(0, 6).join(', ') + (left.length > 6 ? ' e mais ' + (left.length - 6) : '') + '.');
		else this.flash(text, 'info');
	},
	// O contrário de Aplicar Rotação: o bone recebe a rotação média dos cubos e eles ficam retos dentro dele.
	// chain: também cada bone de dentro. Com um cubo selecionado, vale o bone dele
	modelAlignRotation(chain = false) {
		if (!this.canModel) return;
		const before = docOf(this.project.source);
		const ids = [...new Set(this.selection.filter(id => before.has(id)).map(id => (before.isGroup(id) ? id : before.parent.get(id))).filter(Boolean))];
		if (!ids.length) { this.flash('Selecione um bone com cubos.'); return; }
		const done = this.modelEdit('Alinhar rotação aos cubos: ' + this.modelNames(ids), (doc) => { const list = doc.alignRotation(ids, chain); return list.length ? list : false; });
		if (!done) {
			if (!this.saving) this.flash(before.leaves(ids).some(id => before.kind(id) !== 'point') ? 'A rotação já acompanha os cubos.' : 'Não há cubos na seleção para medir a rotação.', 'info');
			return;
		}
		const now = docOf(this.project.source);
		this.modelKeepMotion(before, done.length === 1 ? now.get(done[0]).name + ' alinhado aos cubos: ' + now.rotation(done[0]).map(show).join(', ') + '.' : done.length + ' bones alinhados aos cubos.');
	},
	// Pivô para o do pai, ou para a origem do modelo
	modelPivotTo(where) {
		const ids = this.modelIds();
		if (!ids.length) return;
		this.modelEdit('Pivô de ' + this.modelNames(ids), (doc) => { for (const id of ids) { const p = doc.parent.get(id); doc.setPivot(id, where === 'parent' && p ? doc.pivot(p) : doc.toLocal(p, [0, 0, 0])); } });
	},
	// Bone que recebe um item novo: o selecionado, ou o pai do cubo selecionado
	modelTargetParent(doc) { const id = this.selected; return !id || !doc.has(id) ? null : doc.isGroup(id) ? id : doc.parent.get(id); },
	modelAdd(kind) {
		// Vários selecionados: o bone novo nasce em volta deles
		if (kind === 'group' && this.selection.length > 1 && this.modelIds().length) { this.modelGroup(); return; }
		const id = this.modelEdit(kind === 'cube' ? 'Novo cubo' : 'Novo bone', (doc) => {
			const parent = this.modelTargetParent(doc);
			return kind === 'cube' ? doc.addCube(parent, this.project.textures.length ? 0 : null) : doc.addGroup(parent);
		});
		if (id) { this.modelReveal(id); this.select(id); if (kind !== 'cube') this.modelRenaming = id; }
	},
	modelDuplicate() {
		const ids = this.modelIds();
		if (!ids.length) return;
		const made = this.modelEdit('Duplicar ' + this.modelNames(ids), (doc) => doc.duplicate(ids));
		if (made) this.modelSelect(made);
	},
	modelDelete() {
		const ids = this.modelIds();
		if (!ids.length) return;
		const doc = docOf(this.project.source), all = ids.flatMap(id => [id, ...(doc.isGroup(id) ? doc.order(id) : [])]);
		const used = this.project.animations.filter(a => a.animators.some(x => x.keyframes.length && all.includes(x.target))).length;
		if (this.modelEdit('Excluir ' + this.modelNames(ids), (d) => { d.remove(ids); }) !== false && used) this.flash('Excluído, junto com os keyframes em ' + used + ' animação(ões). Ctrl+Z desfaz.', 'info');
	},
	modelGroup() {
		const ids = this.modelIds();
		if (!ids.length) return;
		const id = this.modelEdit('Agrupar ' + this.modelNames(ids), (doc) => doc.groupNodes(ids));
		if (id) { this.modelReveal(id); this.select(id); this.modelRenaming = id; }
	},
	modelUngroup() {
		const doc = this.canModel && docOf(this.project.source), ids = this.modelIds().filter(id => doc.isGroup(id));
		if (!ids.length) { this.flash('Selecione um bone para desagrupar.'); return; }
		const kids = this.modelEdit('Desagrupar ' + this.modelNames(ids), (d) => ids.flatMap(id => d.ungroup(id)));
		if (kids) this.modelSelect(kids);
	},
	modelFlip(axis) {
		const ids = this.modelIds();
		if (ids.length) this.modelEdit('Espelhar ' + this.modelNames(ids) + ' em ' + 'XYZ'[axis], (doc) => { doc.flip(ids, axis); });
	},
	modelMoveTo(ids, parent, before, copy) {
		const names = this.modelNames(ids);
		const done = this.modelEdit((copy ? 'Duplicar ' : 'Mover na hierarquia: ') + names, (doc) => {
			if (!copy && !doc.canMoveTo(ids, parent)) return false;
			const list = copy ? doc.duplicate(ids) : ids;
			return doc.reparent(list, parent, before, this.modelKeep) ? list : false;
		});
		if (!done) { this.flash('Um bone não pode entrar dentro dele mesmo.'); return; }
		this.modelReveal(done[0]);
		this.modelSelect(done);
	},
	// Olho da hierarquia: no modo Modelar vai para o arquivo, como no Blockbench
	modelToggleVisible(node) {
		const visible = !node.visible, ids = this.selection.includes(node.uuid) ? this.selection.slice() : [node.uuid];
		this.modelSetVisible(ids.map(id => [id, visible]), (visible ? 'Mostrar ' : 'Esconder ') + this.modelNames(ids));
	},
	modelSetVisible(changes, label) {
		const ok = this.modelEdit(label, (doc) => { for (const [id, visible] of changes) if (doc.has(id)) doc.edit(id).visibility = visible; });
		if (ok !== false) for (const [id, visible] of changes) { const n = this.findNode(id); if (n) this.setVisible(n, visible); }
	},

	// ---------------- Arrastar na hierarquia ----------------
	// Arrasto próprio, não o nativo: durante o nativo a página não recebe a roda do mouse e a lista não rolaria
	modelDragRow(node, e) {
		if (!this.modeling || rowDrag || e.target.closest('input, .twisty, .eye')) return;
		const box = e.currentTarget.closest('.scroll'), x0 = e.clientX, y0 = e.clientY, EDGE = 28;
		let x = x0, y = y0, inside = false, frame = 0, last = 0, label = null;
		const over = () => {
			const b = box.getBoundingClientRect();
			inside = x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
			const el = inside && document.elementFromPoint(x, y), row = el && el.closest('.outliner-row');
			if (!row) { this.modelDrop = null; return; }
			const id = row.dataset.uuid, r = row.getBoundingClientRect(), k = (y - r.top) / r.height;
			const where = docOf(this.project.source).isGroup(id) ? (k < 0.25 ? 'before' : k > 0.75 ? 'after' : 'inside') : k < 0.5 ? 'before' : 'after';
			if (!this.modelDrop || this.modelDrop.id !== id || this.modelDrop.where !== where) this.modelDrop = { id, where };
		};
		// Perto da borda de cima ou de baixo a lista rola sozinha, mais rápido quanto mais longe
		const roll = (now) => {
			frame = requestAnimationFrame(roll);
			const b = box.getBoundingClientRect(), dt = Math.min(0.05, (now - last) / 1000);
			last = now;
			if (x < b.left - 40 || x > b.right + 40) return;
			const d = y < b.top + EDGE ? y - b.top - EDGE : y > b.bottom - EDGE ? y - b.bottom + EDGE : 0;
			if (d) box.scrollTop += Math.sign(d) * Math.max(1, Math.min(900, Math.abs(d) * 14) * dt);
		};
		const begin = () => {
			this.modelDrag = this.selection.includes(node.uuid) ? this.modelIds() : [node.uuid];
			document.body.classList.add('model-dragging');
			label = document.createElement('div');
			label.className = 'model-drag-label';
			document.body.appendChild(label);
			last = performance.now();
			frame = requestAnimationFrame(roll);
		};
		const move = (ev) => {
			if (!(ev.buttons & 1) || (label && !this.modelDrag)) { stop(); return; } // soltou fora da janela, ou saiu do modo
			x = ev.clientX; y = ev.clientY;
			if (!label) { if (Math.hypot(x - x0, y - y0) < 5) return; begin(); }
			label.textContent = (ev.altKey ? '+ ' : '') + this.modelNames(this.modelDrag);
			label.style.left = x + 14 + 'px';
			label.style.top = y + 10 + 'px';
			over();
		};
		const up = (ev) => {
			if (ev.button !== 0) return;
			const ids = label && this.modelDrag;
			if (ids) {
				x = ev.clientX; y = ev.clientY;
				over();
				// O clique que vem depois de soltar não pode trocar a seleção
				const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
				window.addEventListener('click', eat, true);
				setTimeout(() => window.removeEventListener('click', eat, true));
			}
			const drop = this.modelDrop, ok = ids && inside;
			stop();
			if (ok) this.modelDropRow(ids, drop, ev.altKey);
		};
		const key = (ev) => { if (label && ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); stop(); } };
		const scrolled = () => { if (label) over(); };
		const stop = rowDrag = () => {
			rowDrag = null;
			cancelAnimationFrame(frame);
			if (label) label.remove();
			document.body.classList.remove('model-dragging');
			this.modelDrag = this.modelDrop = null;
			window.removeEventListener('mousemove', move, true);
			window.removeEventListener('mouseup', up, true);
			window.removeEventListener('keydown', key, true);
			window.removeEventListener('blur', stop);
			box.removeEventListener('scroll', scrolled);
		};
		window.addEventListener('mousemove', move, true);
		window.addEventListener('mouseup', up, true);
		window.addEventListener('keydown', key, true);
		window.addEventListener('blur', stop);
		box.addEventListener('scroll', scrolled);
	},
	// drop null: solto no espaço vazio, vai para o fim da raiz
	modelDropRow(ids, drop, copy) {
		if (!drop) { this.modelMoveTo(ids, null, null, copy); return; }
		const { id, where } = drop;
		if (ids.includes(id) && !copy) return;
		const doc = docOf(this.project.source), parent = where === 'inside' ? id : doc.parent.get(id), sib = doc.kids.get(parent);
		this.modelMoveTo(ids, parent, where === 'inside' ? null : where === 'before' ? id : sib[sib.indexOf(id) + 1] || null, copy);
	},

	// ---------------- Atalhos e menu ----------------
	// Ações do app com outro sentido (ou sem sentido) no modo Modelar. Devolve true se já resolveu
	modelAction(id, def) {
		const model = {
			tool_move: () => this.setModelTool('move'), tool_rotate: () => this.setModelTool('rotate'), tool_scale: () => this.setModelTool('resize'),
			tool_move_global: () => { this.space = 'world'; this.setModelTool('move'); }, tool_rotate_global: () => { this.space = 'world'; this.setModelTool('rotate'); },
			model_pivot: () => this.setModelTool('pivot'), model_center_pivot: () => this.modelCenterPivot('average'),
			model_center_pivot_box: () => this.modelCenterPivot('center'), model_center_pivot_base: () => this.modelCenterPivot('base'),
			model_apply_rotation: () => this.modelApplyRotation(),
			model_align_rotation: () => this.modelAlignRotation(),
			model_align_rotation_chain: () => this.modelAlignRotation(true),
			model_add_cube: () => this.modelAdd('cube'), model_add_group: () => this.modelAdd('group'),
			model_group: () => this.modelGroup(), model_ungroup: () => this.modelUngroup(),
			model_rename: () => { this.modelReveal(this.selected); this.modelRenaming = this.selected; },
			model_flip_x: () => this.modelFlip(0), model_flip_y: () => this.modelFlip(1), model_flip_z: () => this.modelFlip(2),
			duplicate: () => this.modelDuplicate(), delete_keyframes: () => this.modelDelete(), delete_keyframes_alt: () => this.modelDelete(),
			select_all: () => this.modelSelect(docOf(this.project.source).kids.get(null).slice()),
			select_parent: () => { const p = this.selected && docOf(this.project.source).parent.get(this.selected); if (p) this.select(p); },
			grab: () => { if (this.modelTool === 'resize' || this.modelTool === 'rotate') this.setModelTool('move'); if (this.modelIds().length && !this.grabbing && vp().startGrab(null)) { this.grabbing = true; vp().reportGrab(); } },
		};
		if (model[id]) { model[id](); return true; }
		if (!def || (def.category !== 'Animação' && !['copy', 'cut', 'paste', 'invert_selection', 'copy_world_pose', 'paste_world_pose', 'paste_world_pose_range', 'add_selection_set', 'add_ik', 'toggle_mirror', 'toggle_motion_path', 'export_video', 'breakdown'].includes(id))) return false;
		this.flash('"' + def.label + '" é do modo Animar (' + this.combo('toggle_modeling') + ' troca de modo).', 'info');
		return true;
	},
	modelContextItems(A, sep) {
		const n = this.modelNode, group = n && n.kind === 'group', any = !!n;
		return { key: 'model', title: this.selection.length > 1 ? this.selection.length + ' itens' : n ? n.name : 'Modelo', items: [
			A('model_add_cube', 'Novo cubo'), A('model_add_group', 'Novo bone'), sep,
			A('model_center_pivot', 'Centralizar pivô', any),
			{ id: 'pivot', label: 'Mais opções de pivô', enabled: any, children: [
				A('model_center_pivot_box', 'No centro da caixa da geometria'), A('model_center_pivot_base', 'Na base da geometria'),
				{ id: 'pivot_parent', label: 'No pivô do bone pai', enabled: true, run: () => this.modelPivotTo('parent') }, { id: 'pivot_zero', label: 'Na origem (0, 0, 0)', enabled: true, run: () => this.modelPivotTo('zero') }] }, sep,
			A('model_apply_rotation', 'Aplicar rotação', any && n.kind !== 'cube'),
			A('model_align_rotation', 'Alinhar rotação aos cubos', any), A('model_align_rotation_chain', 'Alinhar a cadeia aos cubos', any), sep,
			A('model_group', 'Agrupar em um bone', any), A('model_ungroup', 'Desagrupar', !!group),
			A('duplicate', 'Duplicar', any), A('model_rename', 'Renomear', any), A('delete_keyframes', 'Excluir', any), sep,
			{ id: 'flip', label: 'Espelhar', enabled: any, children: [A('model_flip_x', 'Em X'), A('model_flip_y', 'Em Y'), A('model_flip_z', 'Em Z')] }, sep,
			{ id: 'visibility', label: 'Visibilidade', children: [A('hide_selected', 'Esconder', any), A('hide_unselected', 'Esconder os outros', any), A('show_all', 'Mostrar tudo')] }, sep,
			A('select_parent', 'Selecionar bone pai', any), A('frame_selected', null, any), A('center_selected', null, any),
		] };
	},
};
