// Edição do modelo (modo Modelar), com as mesmas regras do Blockbench 5.
// Trabalha direto no JSON do .bbmodel (elements, groups, outliner): campos que o AnimatorBench não conhece
// ficam como estavam. O JSON de entrada nunca é alterado: cada elemento é copiado na primeira mudança e o
// resto é compartilhado, então guardar um estado por passo do histórico custa pouco.
//
// Coordenadas, como no Blockbench: tudo é absoluto no espaço do modelo SEM as rotações dos grupos acima.
// Um grupo com rotação R e pivô o leva o ponto x dos filhos para R(x - o) + o, no espaço do pai dele.
import * as THREE from 'three';

const DEG = Math.PI / 180;
export const FACES = ['north', 'east', 'south', 'west', 'up', 'down'];
const newId = () => crypto.randomUUID();
const clean = (n) => Math.round(n * 1e6) / 1e6 + 0;
const vec = (v) => [0, 1, 2].map(i => Number(v && v[i]) || 0);
const add = (a, b) => a.map((x, i) => clean(x + b[i]));
const sub = (a, b) => a.map((x, i) => x - b[i]);
const clone = (o) => JSON.parse(JSON.stringify(o));
const quatOf = (rot, order = 'ZYX') => new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG, order));
const turn = (v, q) => new THREE.Vector3(...v).applyQuaternion(q).toArray();
const eulerOf = (q, order) => { const e = new THREE.Euler().setFromQuaternion(q, order); return [e.x, e.y, e.z].map(a => clean(Math.round(a / DEG * 1e4) / 1e4)); };
const eulerNear = (q, ref, order) => {
	const wrap = (v, r) => clean(v + 360 * Math.round((r - v) / 360));
	const e = eulerOf(q, order), list = [e, [e[0] + 180, 180 - e[1], e[2] + 180]].map(o => o.map((v, i) => wrap(v, ref[i])));
	const far = (o) => o.reduce((t, v, i) => t + Math.abs(v - ref[i]), 0);
	return far(list[1]) < far(list[0]) - 1e-3 ? list[1] : list[0];
};
// Os 24 giros de 90° que deixam uma caixa com as mesmas arestas
const BOX_TURNS = [];
for (const a of [[0, 0, 0], [0, 90, 0], [0, 180, 0], [0, 270, 0], [90, 0, 0], [270, 0, 0]]) for (const y of [0, 90, 180, 270]) BOX_TURNS.push(quatOf(a).multiply(quatOf([0, 0, y])));
// Bones duplicados nesta sessão: uuid -> { from: nome do original, name: nome que a cópia recebeu }. O número só
// existe porque dois bones não podem ter o mesmo nome; ao espelhar a cópia, vale o nome do original
const copies = new Map();
const isCube = (el) => !el.type || el.type === 'cube';
const isMesh = (el) => el.type === 'mesh';

export class ModelDoc {
	constructor(source) {
		this.source = source;
		this.box = !!(source.meta && source.meta.box_uv);
		this.format = (source.meta && source.meta.model_format) || 'free';
		// Até o Blockbench 4, os dados do grupo ficam dentro do outliner; no 5, em "groups"
		this.separate = (source.groups || []).length > 0 || (parseInt((source.meta || {}).format_version, 10) >= 5 && !(source.outliner || []).some(n => n && n.origin));
		this.els = new Map((source.elements || []).map(e => [e.uuid, e]));
		this.groups = new Map();
		this.entries = new Map(); // campos do outliner de cada grupo (isOpen etc.)
		this.kids = new Map([[null, []]]);
		this.parent = new Map();
		this.owned = new Set();
		const data = new Map((source.groups || []).map(g => [g.uuid, g]));
		const walk = (list, parent) => {
			for (const item of list || []) {
				const id = typeof item === 'string' ? item : item && item.uuid;
				if (!id || this.parent.has(id) || (typeof item === 'string' && !this.els.has(id))) continue;
				this.kids.get(parent).push(id);
				this.parent.set(id, parent);
				if (typeof item === 'string') continue;
				const { children, ...entry } = item;
				this.entries.set(id, entry);
				this.groups.set(id, { ...(data.get(id) || {}), ...entry });
				this.kids.set(id, []);
				walk(children, id);
			}
		};
		walk(source.outliner, null);
		for (const id of this.els.keys()) if (!this.parent.has(id)) { this.kids.get(null).push(id); this.parent.set(id, null); }
		this.initial = new Set(this.parent.keys());
	}

	// ---------------- Leitura ----------------
	has(id) { return this.parent.has(id); }
	isGroup(id) { return this.groups.has(id); }
	get(id) { return this.groups.get(id) || this.els.get(id) || null; }
	kind(id) { if (this.isGroup(id)) return 'group'; const e = this.els.get(id); return !e ? null : isCube(e) ? 'cube' : isMesh(e) ? 'mesh' : 'point'; }
	// Localizadores e null objects não têm pivô: a posição faz esse papel
	pivot(id) { const n = this.get(id); return vec(n.origin || n.position || n.from); }
	rotation(id) { return vec(this.get(id).rotation); }
	// O Blockbench gira meshes na ordem XYZ e todo o resto em ZYX
	eulerOrder(id) { return this.kind(id) === 'mesh' ? 'XYZ' : 'ZYX'; }
	quat(id) { return quatOf(this.rotation(id), this.eulerOrder(id)); }
	isInside(id, ancestor) { for (let p = this.parent.get(id); p; p = this.parent.get(p)) if (p === ancestor) return true; return false; }
	// Só os de cima: quem já tem um pai na lista vai junto com ele. Na ordem da hierarquia
	top(ids) {
		const set = new Set(ids);
		return this.order().filter(id => set.has(id) && ![...set].some(o => o !== id && this.isInside(id, o)));
	}
	order(parent = null) { return this.kids.get(parent).flatMap(id => [id, ...(this.isGroup(id) ? this.order(id) : [])]); }
	// Elementos com geometria dentro da seleção
	leaves(ids) {
		const out = new Set();
		for (const id of ids) for (const x of [id, ...(this.isGroup(id) ? this.order(id) : [])]) if (!this.isGroup(x)) out.add(x);
		return [...out];
	}

	// Ponto do espaço dos filhos de "id" para o espaço do pai dele, e do espaço de um grupo para o mundo
	out(id, x) { const o = this.pivot(id); return add(turn(sub(x, o), this.quat(id)), o); }
	toWorld(parent, x) { for (let p = parent; p; p = this.parent.get(p)) x = this.out(p, x); return x; }
	toLocal(parent, x) {
		const chain = [];
		for (let p = parent; p; p = this.parent.get(p)) chain.unshift(p);
		for (const p of chain) { const o = this.pivot(p); x = add(turn(sub(x, o), this.quat(p).invert()), o); }
		return x;
	}
	worldQuat(parent) { const q = new THREE.Quaternion(); for (let p = parent; p; p = this.parent.get(p)) q.premultiply(this.quat(p)); return q; }

	// Cantos/vértices do elemento no espaço dele mesmo (antes da própria rotação)
	points(id) {
		const e = this.els.get(id);
		if (isMesh(e)) { const o = this.pivot(id); return Object.values(e.vertices || {}).map(v => add(vec(v), o)); }
		if (!e.from || !e.to) return [this.pivot(id)];
		const a = vec(e.from), b = vec(e.to), inf = Number(e.inflate) || 0;
		const lo = a.map((v, i) => Math.min(v, b[i]) - inf), hi = a.map((v, i) => Math.max(v, b[i]) + inf);
		return [0, 1, 2, 3, 4, 5, 6, 7].map(k => [0, 1, 2].map(i => ((k >> i) & 1 ? hi[i] : lo[i])));
	}
	// Centro no mundo, como o getWorldCenter do Blockbench
	worldCenter(id) {
		if (this.isGroup(id)) return this.toWorld(this.parent.get(id), this.pivot(id));
		const e = this.els.get(id), pts = isMesh(e) ? this.points(id) : null;
		const c = pts && pts.length ? [0, 1, 2].map(i => pts.reduce((s, p) => s + p[i], 0) / pts.length)
			: e.from && e.to ? vec(e.from).map((v, i) => (v + vec(e.to)[i]) / 2) : this.pivot(id);
		return this.toWorld(this.parent.get(id), this.out(id, c));
	}
	// Caixa da geometria do bone ou elemento, no próprio espaço dele: { min, max } ou null
	bounds(id) {
		const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
		for (const leaf of this.leaves([id])) {
			if (this.kind(leaf) === 'point') continue;
			for (let p of this.points(leaf)) {
				if (leaf !== id) { p = this.out(leaf, p); for (let g = this.parent.get(leaf); g !== id; g = this.parent.get(g)) p = this.out(g, p); }
				p.forEach((v, i) => { min[i] = Math.min(min[i], v); max[i] = Math.max(max[i], v); });
			}
		}
		return min[0] === Infinity ? null : { min, max };
	}

	// ---------------- Escrita ----------------
	edit(id) {
		const map = this.groups.has(id) ? this.groups : this.els;
		if (!this.owned.has(id)) { map.set(id, clone(map.get(id))); this.owned.add(id); }
		return map.get(id);
	}
	// Soma v às coordenadas do nó e de tudo dentro dele. uv: refaz o UV automático por posição
	shift(id, v, uv = false) {
		if (!v.some(x => Math.abs(x) > 1e-7)) return;
		for (const x of [id, ...(this.isGroup(id) ? this.order(id) : [])]) {
			const n = this.edit(x);
			if (!n.position || n.origin) n.origin = add(vec(n.origin), v);
			for (const k of ['from', 'to', 'position']) if (n[k]) n[k] = add(vec(n[k]), v);
			if (uv && this.kind(x) === 'cube' && Number(n.autouv) === 2) this.autoUV(n);
		}
	}
	// Move no mundo: cada um converte para o espaço do próprio pai. Como no Blockbench, o pivô de um cubo fica
	// parado nos eixos locais ou com algum bone acima girado; o de uma mesh, só nos eixos locais
	moveWorld(ids, delta, local = false) {
		for (const id of this.top(ids)) {
			const parent = this.parent.get(id), kind = this.kind(id);
			let turned = false;
			for (let p = parent; p; p = this.parent.get(p)) turned = turned || this.rotation(p).some(Boolean);
			if ((kind === 'cube' && (local || turned)) || (kind === 'mesh' && local)) this.moveGeometry(id, turn(delta, this.worldQuat(parent).multiply(this.quat(id)).invert()));
			else this.shift(id, turn(delta, this.worldQuat(parent).invert()), true);
		}
	}
	// Só a geometria, nos eixos do próprio elemento
	moveGeometry(id, v) {
		const e = this.edit(id);
		if (isMesh(e)) { for (const k in e.vertices) e.vertices[k] = add(vec(e.vertices[k]), v); return; }
		for (const k of ['from', 'to']) if (e[k]) e[k] = add(vec(e[k]), v);
		if (Number(e.autouv) === 2) this.autoUV(e);
	}
	// Campo "Posição": como no Blockbench, no elemento só a geometria anda; o pivô fica. No grupo vai tudo
	setPosition(ids, axis, value) {
		for (const id of this.top(ids)) {
			const n = this.get(id), main = n.from && !this.isGroup(id) ? 'from' : null;
			const d = [0, 0, 0];
			d[axis] = value - (main ? vec(n.from) : this.pivot(id))[axis];
			if (!main) { this.shift(id, d); continue; }
			const e = this.edit(id);
			e.from = add(vec(e.from), d);
			if (e.to) e.to = add(vec(e.to), d);
			if (isCube(e)) this.autoUV(e);
		}
	}
	setRotation(id, rot) {
		if (this.kind(id) === 'point' && !this.get(id).rotation) return;
		this.edit(id).rotation = rot.map(clean);
	}
	// Zera a rotação sem nada sair do lugar: ela passa para o que está dentro (bones e elementos; vértices, na
	// mesh). Um cubo não guarda a própria rotação de outro jeito, então fica de fora. Devolve quantos mudaram
	applyRotation(ids) {
		let done = 0;
		// De cima para baixo: um filho também selecionado recebe a rotação do pai antes de aplicar a dele
		for (const id of this.order().filter(x => ids.includes(x))) {
			const kind = this.kind(id);
			if ((kind !== 'group' && kind !== 'mesh') || !this.rotation(id).some(Boolean)) continue;
			const q = this.quat(id);
			if (kind === 'mesh') { const e = this.edit(id); for (const k in e.vertices) e.vertices[k] = turn(vec(e.vertices[k]), q).map(clean); }
			else this.turnInside(id, q);
			this.edit(id).rotation = [0, 0, 0];
			done++;
		}
		return done;
	}
	// Gira tudo que está dentro do bone em volta do pivô dele, sem mudar a rotação do bone
	turnInside(id, q) {
		const o = this.pivot(id);
		for (const c of this.kids.get(id)) {
			const turned = q.clone().multiply(this.quat(c)), p = this.pivot(c);
			this.shift(c, sub(add(turn(sub(p, o), q), o), p));
			if (this.get(c).type === 'locator' && !this.get(c).rotation) this.edit(c).rotation = [0, 0, 0];
			// Resto de arredondamento vira 0 (ou o número redondo)
			this.setRotation(c, eulerNear(turned, this.rotation(c), this.eulerOrder(c)).map(v => (Math.abs(v - Math.round(v)) < 3e-4 ? Math.round(v) : v)));
		}
	}
	// Rotação média dos cubos e meshes do bone, nos eixos dele; os maiores pesam mais. Sem nenhum direto nele,
	// inside usa os dos bones de dentro. null: não há geometria
	averageRotation(id, inside = true) {
		const solid = (x) => this.kind(x) === 'cube' || this.kind(x) === 'mesh';
		let ids = this.kids.get(id).filter(solid);
		if (!ids.length && inside) ids = this.order(id).filter(solid);
		const list = ids.map(x => {
			const q = this.quat(x), [a, b, c] = (this.size(x) || [0, 0, 0]).map(Math.abs);
			for (let p = this.parent.get(x); p !== id; p = this.parent.get(p)) q.premultiply(this.quat(p));
			return { q, box: this.kind(x) === 'cube', w: a * b + b * c + c * a + 1e-3 };
		});
		if (!list.length) return null;
		// Referência: a rotação mais próxima de todas as outras
		const far = (r) => list.reduce((s, x) => s + x.w * r.angleTo(x.q), 0);
		let ref = list[0].q, least = Infinity;
		for (const x of list) { const d = far(x.q); if (d < least - 1e-9) { least = d; ref = x.q; } }
		// Uma caixa girada 90° tem as mesmas arestas: vale o giro equivalente mais perto, senão 0° e 90° dariam 45°
		for (const x of list) if (x.box && x.q.angleTo(ref) > 75 * DEG) x.q = BOX_TURNS.map(t => x.q.clone().multiply(t)).reduce((m, t) => (t.angleTo(ref) < m.angleTo(ref) - 1e-6 ? t : m));
		let mean = ref.clone();
		for (let n = 0; n < 8; n++) {
			const s = [0, 0, 0, 0];
			for (const { q, w } of list) { const k = q.dot(mean) < 0 ? -w : w; q.toArray().forEach((v, i) => { s[i] += v * k; }); }
			mean = new THREE.Quaternion(...s).normalize();
		}
		return mean;
	}
	// Gira o bone para a rotação média dos cubos dele sem nada sair do lugar: os cubos ficam com o que sobra
	// (0, 0, 0 se todos têm a mesma). chain: também os bones de dentro que têm cubos. Devolve os que mudaram
	alignRotation(ids, chain = false) {
		const all = new Set(ids), done = [];
		if (chain) for (const id of ids) for (const x of this.order(id)) if (this.isGroup(x)) all.add(x);
		for (const id of this.order().filter(x => all.has(x) && this.isGroup(x))) {
			const mean = this.averageRotation(id, !chain);
			if (!mean || mean.angleTo(new THREE.Quaternion()) < 0.01 * DEG) continue;
			const old = this.quat(id), rot = eulerNear(old.clone().multiply(mean), this.rotation(id), 'ZYX').map(v => (Math.abs(v - Math.round(v)) < 3e-4 ? Math.round(v) : v));
			this.turnInside(id, quatOf(rot).invert().multiply(old));
			this.setRotation(id, rot);
			done.push(id);
		}
		return done;
	}
	// Gira cada um no próprio pivô por uma rotação do mundo
	rotateWorld(ids, q) {
		for (const id of this.top(ids)) {
			const parent = this.worldQuat(this.parent.get(id));
			this.setRotation(id, eulerNear(parent.clone().invert().multiply(q).multiply(parent).multiply(this.quat(id)), this.rotation(id), this.eulerOrder(id)));
		}
	}
	// Muda o pivô sem mexer na geometria (transferOrigin do Blockbench). pivot no espaço do pai
	setPivot(id, pivot) {
		const kind = this.kind(id);
		if (kind === 'point') return;
		const d = sub(this.pivot(id), pivot), back = turn(d, this.quat(id).invert());
		if (!d.some(x => Math.abs(x) > 1e-7)) return;
		if (kind === 'mesh') {
			const e = this.edit(id);
			for (const k in e.vertices) e.vertices[k] = add(vec(e.vertices[k]), back);
		} else if (kind === 'group') for (const c of this.kids.get(id)) this.shift(c, sub(back, d));
		else { this.shift(id, sub(back, d)); this.autoUV(this.edit(id)); }
		this.edit(id).origin = pivot.map(clean);
	}
	// where: 'average' (Blockbench: média do que está direto no grupo), 'center' ou 'base' (caixa da geometria)
	centerPivot(ids, where = 'average') {
		let done = 0;
		// Java Block não tem bones: o pivô que vale é o dos cubos do grupo
		if (this.format === 'java_block' && where === 'average') ids = this.leaves(ids);
		// Vários elementos soltos: um centro só, o da seleção
		const loose = where === 'average' ? ids.filter(id => !this.isGroup(id) && this.kind(id) !== 'point').map(id => this.worldCenter(id)) : [];
		const shared = [0, 1, 2].map(i => (Math.min(...loose.map(c => c[i])) + Math.max(...loose.map(c => c[i]))) / 2);
		// De baixo para cima: o centro de um pai pode depender do pivô dos filhos
		for (const id of this.order().filter(x => ids.includes(x)).reverse()) {
			let p = null;
			const parent = this.parent.get(id);
			if (where === 'average') {
				const list = this.isGroup(id) ? this.kids.get(id) : [id];
				if (!list.length || this.kind(id) === 'point') continue;
				const c = this.isGroup(id) ? list.map(x => this.worldCenter(x)) : [shared];
				p = this.toLocal(parent, [0, 1, 2].map(i => c.reduce((s, x) => s + x[i], 0) / c.length));
			} else {
				const b = this.bounds(id);
				if (!b) continue;
				p = this.out(id, [0, 1, 2].map(i => (where === 'base' && i === 1 ? b.min[i] : (b.min[i] + b.max[i]) / 2)));
			}
			this.setPivot(id, p);
			done++;
		}
		return done;
	}

	// Tamanho de um cubo ou mesh num eixo. negative: cresce para o lado negativo; both: para os dois lados
	resize(id, axis, delta, negative = false, both = false) {
		const kind = this.kind(id);
		if (kind !== 'cube' && kind !== 'mesh') return;
		const e = this.edit(id);
		if (kind === 'mesh') {
			const vals = Object.values(e.vertices || {}).map(v => Number(v[axis]) || 0), lo = Math.min(...vals), hi = Math.max(...vals), size = hi - lo;
			if (!(size > 0)) return;
			const pin = both ? (lo + hi) / 2 : negative ? hi : lo, k = Math.max(0, (size + delta * (both ? 2 : 1)) / size);
			for (const key in e.vertices) e.vertices[key][axis] = clean((e.vertices[key][axis] - pin) * k + pin);
			return;
		}
		const from = vec(e.from), to = vec(e.to), before = to[axis] - from[axis];
		if (both) {
			from[axis] -= delta; to[axis] += delta;
			if (from[axis] > to[axis] && before >= 0) from[axis] = to[axis] = (from[axis] + to[axis]) / 2;
		} else if (negative) from[axis] = before >= 0 ? Math.min(to[axis], from[axis] - delta) : from[axis] - delta;
		else to[axis] = before >= 0 ? Math.max(from[axis], to[axis] + delta) : to[axis] + delta;
		e.from = from.map(clean); e.to = to.map(clean);
		if (this.isBox(e)) {
			// O canto do UV acompanha, para as faces que não mudaram continuarem no mesmo desenho
			const diff = Math.ceil(before - (e.to[axis] - e.from[axis])), uv = vec(e.uv_offset).slice(0, 2);
			if (axis === 2) { uv[0] += diff; uv[1] += diff; } else if (axis === 0 && (!negative || both)) uv[0] += diff;
			e.uv_offset = uv;
			this.boxUV(e);
		} else this.autoUV(e, { axis, direction: both ? 0 : negative ? -1 : 1 });
	}
	size(id) {
		const e = this.els.get(id);
		if (isMesh(e)) return [0, 1, 2].map(i => { const v = Object.values(e.vertices || {}).map(p => Number(p[i]) || 0); return v.length ? clean(Math.max(...v) - Math.min(...v)) : 0; });
		return e.from && e.to ? sub(vec(e.to), vec(e.from)).map(clean) : null;
	}

	// ---------------- UV (só o que acompanha a geometria) ----------------
	isBox(e) { return e.box_uv === undefined ? this.box : !!e.box_uv; }
	uvSize(face) {
		const tex = typeof (face && face.texture) === 'number' ? (this.source.textures || [])[face.texture] : (this.source.textures || []).find(t => t.uuid === (face && face.texture));
		const r = this.source.resolution || {};
		return [(tex && tex.uv_width) || r.width || 16, (tex && tex.uv_height) || r.height || 16];
	}
	boxUV(e) {
		const [x, y, z] = sub(vec(e.to), vec(e.from)).map(v => (this.format === 'modded_entity' ? v : Math.floor(v + 1e-7)));
		const f = { east: [0, z, z, y], west: [z + x, z, z, y], up: [z + x, z, -x, -z], down: [z + x * 2, 0, -x, z], south: [z * 2 + x, z, x, y], north: [z, z, x, y] };
		if (e.mirror_uv) {
			for (const k in f) { f[k][0] += f[k][2]; f[k][2] *= -1; }
			[f.east, f.west] = [f.west, f.east];
		}
		const o = vec(e.uv_offset);
		for (const k in f) if (e.faces && e.faces[k] && e.faces[k].texture !== null) e.faces[k].uv = [f[k][0] + o[0], f[k][1] + o[1], f[k][0] + f[k][2] + o[0], f[k][1] + f[k][3] + o[1]];
	}
	autoUV(e, opt = {}) {
		if (this.isBox(e) || !e.faces) return;
		const mode = Number(e.autouv) || 0, from = vec(e.from), to = vec(e.to);
		if (mode === 2) {
			const c = this.format === 'java_block' ? 0 : 8, X0 = from[0] + c, X1 = to[0] + c, Z0 = from[2] + c, Z1 = to[2] + c;
			for (const k of FACES) {
				const face = e.faces[k];
				if (!face) continue;
				const [w, h] = this.uvSize(face), v = [h - to[1], h - from[1]];
				const uv = { north: [w - X1, v[0], w - X0, v[1]], south: [X0, v[0], X1, v[1]], west: [Z0, v[0], Z1, v[1]], east: [w - Z1, v[0], w - Z0, v[1]], up: [X0, Z0, X1, Z1], down: [X0, h - Z1, X1, h - Z0] }[k];
				for (const [i, size] of [[0, w], [1, h]]) {
					const over = Math.max(uv[i], uv[i + 2]) - size;
					if (over > 0) { uv[i] -= over; uv[i + 2] -= over; }
					const under = Math.min(uv[i], uv[i + 2]);
					if (under < 0) for (const j of [i, i + 2]) uv[j] = Math.max(0, Math.min(size, uv[j] - under));
				}
				face.uv = uv.map(clean);
			}
		} else if (mode === 1) {
			const calc = (k, axes, dirs) => {
				const face = e.faces[k];
				if (!face) return;
				const uv = (face.uv || [0, 0, 0, 0]).map(Number), old = [uv[2] - uv[0], uv[3] - uv[1]], rot = Number(face.rotation) || 0;
				const size = axes.map(a => Math.round(Math.abs(to[a] - from[a]) * 100) / 100), lim = this.uvSize(face);
				if (rot === 90 || rot === 270) { size.reverse(); axes.reverse(); dirs.reverse(); }
				if (rot === 180 || rot === 270) dirs = dirs.map(d => -d);
				if (rot === 270) dirs[1] *= -1;
				const at = [uv[0], uv[1]], end = [0, 0];
				for (let i = 0; i < 2; i++) {
					size[i] = Math.min(size[i], lim[i]) * (Math.sign(old[i]) || 1);
					if (opt.axis === axes[i]) {
						if (opt.direction === 0) at[i] += (old[i] - size[i]) / 2;
						else if (opt.direction === dirs[i]) at[i] += old[i] - size[i];
					}
					if (at[i] < 0) at[i] = 0;
					end[i] = at[i] + size[i];
					if (end[i] > lim[i]) { at[i] = lim[i] - (end[i] - at[i]); end[i] = lim[i]; }
				}
				face.uv = [...at, ...end].map(clean);
			};
			calc('north', [0, 1], [1, 1]); calc('east', [2, 1], [1, 1]); calc('south', [0, 1], [-1, 1]);
			calc('west', [2, 1], [-1, 1]); calc('up', [0, 2], [-1, -1]); calc('down', [0, 2], [-1, 1]);
		}
	}
	setTexture(ids, texture) {
		for (const id of this.leaves(ids)) {
			const kind = this.kind(id);
			if (kind !== 'cube' && kind !== 'mesh') continue;
			const e = this.edit(id);
			for (const k in e.faces) if (e.faces[k].texture !== null) { if (texture === null) delete e.faces[k].texture; else e.faces[k].texture = texture; }
		}
	}

	// ---------------- Hierarquia ----------------
	detach(id) { const list = this.kids.get(this.parent.get(id)); list.splice(list.indexOf(id), 1); }
	attach(id, parent, index) {
		const list = this.kids.get(parent);
		list.splice(index === undefined || index === null || index < 0 ? list.length : Math.min(index, list.length), 0, id);
		this.parent.set(id, parent);
	}
	canMoveTo(ids, parent) { return parent === null || (this.isGroup(parent) && !ids.some(id => id === parent || this.isInside(parent, id))); }
	// Muda de pai. keep: compensa posição e rotação para nada sair do lugar (opção "Ajustar posição" do
	// Blockbench). before: id do irmão que fica logo depois (null = no fim)
	reparent(ids, parent, before = null, keep = true) {
		const list = this.top(ids);
		if (!list.length || !this.canMoveTo(list, parent)) return false;
		while (before && list.includes(before)) { const sib = this.kids.get(parent); before = sib[sib.indexOf(before) + 1] || null; }
		for (const id of list) {
			const old = this.parent.get(id);
			const world = keep && old !== parent && { at: this.toWorld(old, this.pivot(id)), q: this.worldQuat(old).multiply(this.quat(id)) };
			this.detach(id);
			this.attach(id, parent, before ? this.kids.get(parent).indexOf(before) : null);
			if (!world) continue;
			const q = this.worldQuat(parent).invert().multiply(world.q);
			this.shift(id, sub(this.toLocal(parent, world.at), this.pivot(id)));
			if (q.angleTo(this.quat(id)) > 1e-5) this.setRotation(id, eulerNear(q, this.rotation(id), this.eulerOrder(id)));
		}
		return true;
	}
	uniqueName(name) {
		const used = new Set([...this.groups.values()].map(g => g.name));
		if (!used.has(name)) return name;
		const base = name.replace(/\d+$/, '') || name;
		for (let i = 2; ; i++) if (!used.has(base + i)) return base + i;
	}
	addNode(data, parent, index) {
		if (data.children) {
			delete data.children;
			this.groups.set(data.uuid, data);
			this.entries.set(data.uuid, { uuid: data.uuid, isOpen: true });
			this.kids.set(data.uuid, []);
		} else this.els.set(data.uuid, data);
		this.owned.add(data.uuid);
		this.attach(data.uuid, parent, index);
		return data.uuid;
	}
	addGroup(parent = null, name = 'bone') {
		return this.addNode({ name: this.uniqueName(name), origin: parent ? this.pivot(parent) : [0, 0, 0], rotation: [0, 0, 0], color: 0, uuid: newId(), export: true, visibility: true, children: [] }, parent);
	}
	addCube(parent = null, texture = null) {
		const o = parent ? this.pivot(parent) : [0, 0, 0], c = this.format === 'java_block' && !parent ? 8 : 0;
		const e = { name: 'cube', box_uv: this.box, render_order: 'default', locked: false, from: [o[0] - 1 + c, o[1], o[2] - 1 + c], to: [o[0] + 1 + c, o[1] + 2, o[2] + 1 + c],
			autouv: 1, color: 0, origin: [o[0] + c, o[1], o[2] + c], faces: {}, type: 'cube', uuid: newId() };
		for (const k of FACES) e.faces[k] = { uv: [0, 0, 2, 2], ...(texture === null ? {} : { texture }) };
		if (e.box_uv) this.boxUV(e); else this.autoUV(e);
		return this.addNode(e, parent);
	}
	// Agrupa a seleção num bone novo, no lugar do primeiro item
	groupNodes(ids) {
		const list = this.top(ids);
		if (!list.length) return null;
		const parent = this.parent.get(list[0]), sib = this.kids.get(parent);
		const id = this.addGroup(parent);
		this.edit(id).origin = this.pivot(list[0]);
		this.detach(id);
		this.attach(id, parent, sib.indexOf(list[0]));
		this.reparent(list, id);
		return id;
	}
	// Desfaz o grupo: os filhos ficam no lugar dele, sem sair de onde estão
	ungroup(id) {
		if (!this.isGroup(id)) return [];
		const kids = this.kids.get(id).slice();
		this.reparent(kids, this.parent.get(id), id);
		this.remove([id]);
		return kids;
	}
	remove(ids) {
		const gone = [];
		for (const id of this.top(ids)) {
			this.detach(id);
			for (const x of [id, ...(this.isGroup(id) ? this.order(id) : [])]) gone.push(x);
		}
		for (const x of gone) for (const m of [this.els, this.groups, this.entries, this.kids, this.parent]) m.delete(x);
		return gone;
	}
	duplicate(ids) {
		const copy = (id, parent, index) => {
			const data = clone(this.get(id));
			data.uuid = newId();
			if (!this.isGroup(id)) return this.addNode(data, parent, index);
			data.name = this.uniqueName(data.name);
			copies.set(data.uuid, { from: this.nameOfCopy(id), name: data.name });
			data.children = [];
			const kids = this.kids.get(id).slice(), made = this.addNode(data, parent, index);
			for (const k of kids) copy(k, made);
			return made;
		};
		return this.top(ids).map(id => { const p = this.parent.get(id); return copy(id, p, this.kids.get(p).indexOf(id) + 1); });
	}
	rename(id, name) { this.edit(id).name = this.isGroup(id) && name !== this.get(id).name ? this.uniqueName(name) : name; return this.get(id).name; }

	// Espelha a seleção num eixo, em volta do centro do modelo ou (inPlace) de cada um
	flip(ids, axis, inPlace = false) {
		const world = this.format === 'java_block' ? 8 : 0;
		for (const top of this.top(ids)) {
			const box = this.isGroup(top) || !this.els.get(top).from ? null : this.els.get(top);
			const c = !inPlace ? world : box ? (vec(box.from)[axis] + vec(box.to || box.from)[axis]) / 2 : this.pivot(top)[axis];
			const at = (v) => { const r = vec(v); r[axis] = clean(2 * c - r[axis]); return r; };
			for (const id of [top, ...(this.isGroup(top) ? this.order(top) : [])]) {
				const n = this.edit(id);
				for (const k of ['origin', 'position']) if (n[k]) n[k] = at(n[k]);
				if (n.rotation) n.rotation = vec(n.rotation).map((r, i) => (i === axis ? r : clean(-r)));
				n.name = this.flipName(id, n.name, axis);
				if (this.isGroup(id)) continue;
				if (isMesh(n)) {
					for (const k in n.vertices) n.vertices[k][axis] = clean(-n.vertices[k][axis]);
					for (const k in n.faces) { const v = n.faces[k].vertices; if (v && v.length > 2) [v[0], v[1]] = [v[1], v[0]]; }
				} else if (n.from && n.to) {
					const from = at(n.to), to = at(n.from);
					n.from = vec(n.from); n.to = vec(n.to);
					n.from[axis] = from[axis]; n.to[axis] = to[axis];
					this.flipFaces(n, axis);
				} else if (n.from) n.from = at(n.from);
			}
		}
	}
	flipFaces(e, axis) {
		if (this.isBox(e) && axis === 0) e.mirror_uv = !e.mirror_uv;
		if (!e.faces) return;
		const [a, b] = [['west', 'east'], ['up', 'down'], ['south', 'north']][axis];
		const t = e.faces[a];
		if (e.faces[b]) e.faces[a] = e.faces[b]; else delete e.faces[a];
		if (t) e.faces[b] = t; else delete e.faces[b];
		for (const k in e.faces) {
			const f = e.faces[k];
			if (!Array.isArray(f.uv)) continue;
			const side = k !== 'up' && k !== 'down';
			let x = side ? axis !== 1 : axis === 0;
			if (f.rotation === 90 || f.rotation === 270) x = !x;
			f.uv = x ? [f.uv[2], f.uv[1], f.uv[0], f.uv[3]] : [f.uv[0], f.uv[3], f.uv[2], f.uv[1]];
		}
		if (this.isBox(e)) this.boxUV(e);
	}
	// Nome sem o número que o bone ganhou ao ser duplicado (leftLeg2, cópia de leftLeg, é leftLeg). Numa cópia de
	// outra sessão, só dá para saber se o original está ao lado; leftLeg2 dentro de leftLeg é o nome dele mesmo
	nameOfCopy(id) {
		const name = this.get(id).name, made = copies.get(id);
		if (made) return made.name === name ? made.from : name;
		const base = String(name).replace(/\d+$/, '');
		return base !== name && this.kids.get(this.parent.get(id)).some(x => x !== id && this.isGroup(x) && this.get(x).name === base) ? base : name;
	}
	// left ↔ right (X), top ↔ bottom (Y), front ↔ back (Z). Bone só troca se o nome estiver livre
	flipName(id, name, axis) {
		const own = name;
		if (this.isGroup(id)) name = this.nameOfCopy(id);
		const pairs = [[['right', 'left'], ['Right', 'Left'], ['RIGHT', 'LEFT'], ['R', 'L'], ['r', 'l']], [['top', 'bottom'], ['Top', 'Bottom'], ['TOP', 'BOTTOM']],
			[['back', 'front'], ['rear', 'front'], ['Back', 'Front'], ['Rear', 'Front'], ['BACK', 'FRONT'], ['REAR', 'FRONT']]][axis];
		for (const [p, q] of pairs) for (const [a, b] of [[p, q], [q, p]]) {
			if (!String(name).includes(a)) continue;
			let next = name.replace(a.length === 1 ? new RegExp(`(?<=^|[_. -])${a}(?=[_. -]|$)`) : a, b);
			if (next === name) continue;
			return this.isGroup(id) && [...this.groups].some(([x, g]) => x !== id && g.name === next) ? own : next;
		}
		return own;
	}

	// ---------------- Volta para o JSON ----------------
	toSource() {
		const kept = (this.source.elements || []).filter(e => this.els.has(e.uuid)).map(e => this.els.get(e.uuid));
		const known = new Set(kept.map(e => e.uuid));
		const elements = [...kept, ...[...this.els.values()].filter(e => !known.has(e.uuid))];
		// Ordem do arquivo mantida; grupo novo vai para o fim. Grupo solto (fora do outliner) fica como estava
		const orig = new Map((this.source.groups || []).map(g => [g.uuid, g]));
		const data = (id) => {
			const g = { ...this.groups.get(id) }, old = orig.get(id);
			if (old) for (const k in this.entries.get(id)) if (!(k in old)) delete g[k];
			return g;
		};
		const groups = [...(this.source.groups || []).filter(g => this.groups.has(g.uuid) || !this.initial.has(g.uuid)).map(g => (this.owned.has(g.uuid) ? data(g.uuid) : g)),
			...this.order().filter(id => this.isGroup(id) && !orig.has(id)).map(data)];
		const tree = (parent) => this.kids.get(parent).map(id => {
			if (!this.isGroup(id)) return id;
			const entry = { ...this.entries.get(id) }, data = this.groups.get(id);
			if (this.separate) { for (const k in entry) if (k in data) entry[k] = data[k]; } else Object.assign(entry, data);
			return { ...entry, uuid: id, children: tree(id) };
		});
		return { ...this.source, elements, ...(this.separate ? { groups } : {}), outliner: tree(null) };
	}
}

// Avisos do formato (os mesmos limites do Blockbench): texto ou ''
export function formatWarning(doc, id) {
	if (doc.format !== 'java_block' || doc.kind(id) !== 'cube') return '';
	const e = doc.get(id), rot = doc.rotation(id).filter(r => r);
	if ([...vec(e.from), ...vec(e.to)].some(v => v < -16 || v > 32)) return 'Fora do limite do Java Block (de −16 a 32).';
	if (rot.length > 1 || rot.some(r => Math.abs(r) > 45)) return 'Java Block (antes do 1.21.11) aceita giro em um eixo só, até 45°.';
	return '';
}
