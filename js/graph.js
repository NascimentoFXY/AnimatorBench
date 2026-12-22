// Editor de curvas (Graph Editor): valor × tempo de cada eixo dos canais dos bones selecionados.
// Arrastar pontos muda tempo e valor; keyframes Bézier mostram alças (Alt solta a ligação entre elas).
// Roda: zoom no valor · Ctrl+roda: zoom no tempo · Shift+roda ou botão do meio: mover a vista · F: enquadrar.
import { prepareAnimation, sampleChannel, bezierHandles } from './animation.js';
import { CHANNEL_LABELS, channelClass } from './timeline.js';

const AXES = ['X', 'Y', 'Z'];
const AXIS_COLORS = ['#ff5a66', '#5bd16a', '#4a9dff'];
const LEFT = 190; // largura da lista de canais
const numeric = (k) => k.dataPoints.length && k.dataPoints.every(p => [p.x, p.y, p.z].every(v => Number.isFinite(Number(v))));
const val = (k, a, last) => Number(k.dataPoints[last ? k.dataPoints.length - 1 : 0][['x', 'y', 'z'][a]]);

export default {
	name: 'graph-panel',
	props: ['animation', 'rows', 'time', 'selectedBones', 'selectedKeyframes', 'markers', 'previewRange'],
	data: () => ({
		width: 800, height: 200,
		view: { t0: -0.1, pps: 200, vc: 0, vpx: 3 },
		hidden: {}, // 'alvo|canal|eixo' escondidos
		box: null,
		fitted: false,
		left: LEFT,
		labels: CHANNEL_LABELS,
		axisColors: AXIS_COLORS,
		axes: AXES,
	}),
	computed: {
		selectedSet() { return new Set(this.selectedKeyframes); },
		// Canais mostrados: dos bones selecionados (ou de todos da timeline, se nenhum)
		channels() {
			if (!this.animation) return [];
			const sel = new Set(this.selectedBones);
			const rows = this.rows.filter(r => r.animator && (!sel.size || sel.has(r.target)));
			const out = [];
			for (const row of rows) {
				for (const ch of row.channels || ['rotation', 'position', 'scale']) {
					const kfs = row.animator.keyframes.filter(k => k.channel === ch).sort((a, b) => a.time - b.time);
					if (!kfs.length || !kfs.every(numeric)) continue;
					const single = ch.startsWith('param:') ? [0] : [0, 1, 2];
					out.push({ key: row.target + '|' + ch, target: row.target, name: row.name, ch, kfs, axes: single });
				}
			}
			return out;
		},
		curves() {
			void this.view;
			const list = [];
			const end = Math.max(this.animation ? this.animation.length || 0 : 0, ...this.channels.map(c => c.kfs[c.kfs.length - 1].time));
			for (const c of this.channels) {
				const prep = prepareAnimation({ animators: [{ target: 't', keyframes: c.kfs }], loop: this.animation && this.animation.loop, length: end, snapping: 24 }).tracks[0].channels[c.ch];
				for (const a of c.axes) {
					const id = c.key + '|' + a;
					if (this.hidden[id]) continue;
					const tA = this.tOf(0), tB = this.tOf(this.width);
					const step = Math.max(1 / 240, 3 / this.view.pps);
					let d = '';
					for (let t = Math.max(tA, -0.5); t <= tB + step; t += step) {
						const v = sampleChannel(prep, t);
						if (!v) break;
						d += (d ? 'L' : 'M') + this.x(t).toFixed(1) + ' ' + this.y(v[a]).toFixed(1);
					}
					const color = c.axes.length === 1 ? '#c792ea' : AXIS_COLORS[a];
					const points = c.kfs.map((k, i) => {
						const p = { kf: k, ch: c, a, x: this.x(k.time), y: this.y(val(k, a)), selected: this.selectedSet.has(k.uuid), handles: null };
						if (k.interpolation === 'bezier' && p.selected) {
							const h = bezierHandles(k, c.kfs[i - 1] && c.kfs[i - 1].time, c.kfs[i + 1] && c.kfs[i + 1].time);
							p.handles = { lx: this.x(k.time + h.lt[a]), ly: this.y(val(k, a) + h.lv[a]), rx: this.x(k.time + h.rt[a]), ry: this.y(val(k, a, true) + h.rv[a]), i };
						}
						return p;
					});
					list.push({ id, d, color, points, c, a });
				}
			}
			return list;
		},
		gridLines() {
			void this.view;
			const tStep = [1 / 24, 0.05, 0.1, 0.25, 0.5, 1, 2, 5].find(s => s * this.view.pps >= 50) || 10;
			const vStep = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 45, 90, 180, 360].find(s => s * this.view.vpx >= 28) || 720;
			const vs = [], ts = [];
			for (let t = Math.ceil(this.tOf(0) / tStep) * tStep; t <= this.tOf(this.width); t += tStep) ts.push({ x: this.x(t), label: Math.round(t * 1000) / 1000 + 's' });
			for (let v = Math.ceil(this.vOf(this.height) / vStep) * vStep; v <= this.vOf(0); v += vStep) vs.push({ y: this.y(v), label: Math.round(v * 100) / 100, zero: Math.abs(v) < 1e-9 });
			return { ts, vs };
		},
	},
	watch: {
		selectedBones() { this.fitted = false; this.$nextTick(() => this.fitIfNeeded()); },
		animation() { this.fitted = false; this.$nextTick(() => this.fitIfNeeded()); },
	},
	mounted() {
		this.resizeObserver = new ResizeObserver(() => {
			const el = this.$refs.canvas;
			if (!el) return;
			this.width = el.clientWidth || 800;
			this.height = el.clientHeight || 200;
			this.fitIfNeeded();
		});
		this.resizeObserver.observe(this.$refs.canvas);
		this.onKey = (e) => {
			if (!this.$el.matches(':hover') || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
			if (e.key === 'f' || e.key === 'F' || e.key === 'Home') { e.preventDefault(); e.stopImmediatePropagation(); this.fit(); }
		};
		window.addEventListener('keydown', this.onKey, true);
	},
	beforeDestroy() {
		this.resizeObserver.disconnect();
		window.removeEventListener('keydown', this.onKey, true);
	},
	methods: {
		x(t) { return (t - this.view.t0) * this.view.pps; },
		y(v) { return this.height / 2 - (v - this.view.vc) * this.view.vpx; },
		tOf(x) { return this.view.t0 + x / this.view.pps; },
		vOf(y) { return this.view.vc + (this.height / 2 - y) / this.view.vpx; },
		chClass(ch) { return channelClass(ch); },
		fitIfNeeded() { if (!this.fitted && this.channels.length && this.width > 50) this.fit(); },
		// Enquadra todas as curvas visíveis
		fit() {
			let tMin = 0, tMax = Math.max(0.5, this.animation ? this.animation.length || 0 : 0), vMin = Infinity, vMax = -Infinity;
			for (const c of this.channels) for (const a of c.axes) {
				if (this.hidden[c.key + '|' + a]) continue;
				const prep = prepareAnimation({ animators: [{ target: 't', keyframes: c.kfs }], loop: this.animation && this.animation.loop, length: tMax, snapping: 24 }).tracks[0].channels[c.ch];
				for (let i = 0; i <= 80; i++) { const v = sampleChannel(prep, tMin + (tMax - tMin) * i / 80)[a]; if (v < vMin) vMin = v; if (v > vMax) vMax = v; }
				for (const k of c.kfs) tMax = Math.max(tMax, k.time);
			}
			if (!Number.isFinite(vMin)) { vMin = -10; vMax = 10; }
			if (vMax - vMin < 2) { vMin -= 1; vMax += 1; }
			const w = Math.max(100, this.width), h = Math.max(60, this.height);
			this.view = { t0: tMin - (tMax - tMin) * 0.04, pps: w / ((tMax - tMin) * 1.08), vc: (vMin + vMax) / 2, vpx: (h - 30) / (vMax - vMin) };
			this.fitted = true;
		},
		toggleCurve(c, a) {
			const id = c.key + '|' + a;
			this.$set(this.hidden, id, !this.hidden[id]);
		},
		soloChannel(c) {
			// Clique duplo: mostra só este canal
			for (const o of this.channels) for (const a of o.axes) this.$set(this.hidden, o.key + '|' + a, o.key !== c.key);
		},
		onWheel(e) {
			e.preventDefault();
			const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
			const r = this.$refs.canvas.getBoundingClientRect();
			const mx = e.clientX - r.left, my = e.clientY - r.top;
			if (e.shiftKey) { this.view = Object.assign({}, this.view, { t0: this.view.t0 + (e.deltaY > 0 ? 40 : -40) / this.view.pps }); return; }
			if (e.ctrlKey) {
				const t = this.tOf(mx);
				const pps = Math.min(5000, Math.max(10, this.view.pps * f));
				this.view = Object.assign({}, this.view, { pps, t0: t - mx / pps });
			} else {
				const v = this.vOf(my);
				const vpx = Math.min(500, Math.max(0.01, this.view.vpx * f));
				this.view = Object.assign({}, this.view, { vpx, vc: v - (this.height / 2 - my) / vpx });
			}
		},
		track(e, move, up) {
			const mv = (ev) => move(ev);
			const u = (ev) => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', u); if (up) up(ev); };
			window.addEventListener('mousemove', mv);
			window.addEventListener('mouseup', u);
		},
		// Fundo: botão do meio (ou Alt) move a vista; clique muda o tempo; arrastar faz caixa de seleção
		onBackground(e) {
			const r = this.$refs.canvas.getBoundingClientRect();
			if (e.button === 1 || (e.button === 0 && e.altKey)) {
				e.preventDefault();
				const v0 = Object.assign({}, this.view), sx = e.clientX, sy = e.clientY;
				this.track(e, (ev) => { this.view = Object.assign({}, v0, { t0: v0.t0 - (ev.clientX - sx) / v0.pps, vc: v0.vc + (ev.clientY - sy) / v0.vpx }); });
				return;
			}
			if (e.button !== 0) return;
			const additive = e.shiftKey || e.ctrlKey;
			const sx = e.clientX - r.left, sy = e.clientY - r.top;
			let moved = false;
			this.track(e, (ev) => {
				const px = ev.clientX - r.left, py = ev.clientY - r.top;
				if (!moved && Math.hypot(px - sx, py - sy) < 4) return;
				moved = true;
				this.box = { x1: Math.min(sx, px), y1: Math.min(sy, py), x2: Math.max(sx, px), y2: Math.max(sy, py) };
				const ids = new Set();
				for (const cv of this.curves) for (const p of cv.points) if (p.x >= this.box.x1 && p.x <= this.box.x2 && p.y >= this.box.y1 && p.y <= this.box.y2) ids.add(p.kf.uuid);
				this.$emit('box-select', [...ids], additive);
			}, () => {
				this.box = null;
				if (!moved) {
					this.$emit('seek', Math.max(0, this.tOf(sx)), e.ctrlKey);
					if (!additive) this.$emit('select-keyframe', null, false);
				} else this.$emit('box-end');
			});
		},
		// Ponto: seleciona; arrastar move no tempo (todos os selecionados) e no valor (o eixo do ponto,
		// em todos os selecionados do mesmo tipo de canal). Shift trava o tempo; Ctrl trava o valor.
		onPoint(e, p) {
			if (e.button !== 0) return;
			e.stopPropagation();
			if (e.shiftKey && !this.selectedSet.has(p.kf.uuid)) { this.$emit('select-keyframe', p.kf.uuid, true); return; }
			if (!this.selectedSet.has(p.kf.uuid)) this.$emit('select-keyframe', p.kf.uuid, false);
			this.$emit('select-bone', p.ch.target);
			const sx = e.clientX, sy = e.clientY;
			let started = false, starts = null;
			this.track(e, (ev) => {
				const dx = ev.clientX - sx, dy = ev.clientY - sy;
				if (!started && Math.hypot(dx, dy) < 3) return;
				if (!started) {
					started = true;
					this.$emit('drag-start');
					const kind = p.ch.ch.startsWith('param:') ? p.ch.ch : p.ch.ch;
					starts = [];
					for (const cv of this.curves) {
						if (cv.a !== p.a || cv.c.ch !== kind) continue;
						for (const q of cv.points) if (this.selectedSet.has(q.kf.uuid) || q.kf === p.kf) starts.push({ kf: q.kf, a: q.a, vals: q.kf.dataPoints.map(d => Number(d[['x', 'y', 'z'][q.a]])) });
					}
					if (!starts.some(s => s.kf === p.kf)) starts.push({ kf: p.kf, a: p.a, vals: p.kf.dataPoints.map(d => Number(d[['x', 'y', 'z'][p.a]])) });
				}
				const lockTime = ev.shiftKey, lockValue = ev.ctrlKey;
				if (!lockTime) this.$emit('drag-keyframes', dx / this.view.pps, p.kf);
				else this.$emit('drag-keyframes', 0, p.kf);
				const dv = lockValue ? 0 : -dy / this.view.vpx;
				const key = ['x', 'y', 'z'][p.a];
				for (const s of starts) s.kf.dataPoints.forEach((d, i) => { d[key] = Math.round((s.vals[i] + dv) * 1000) / 1000; });
				this.$emit('changed');
			}, () => { if (started) this.$emit('drag-end'); });
		},
		// Alças Bézier: linked (padrão) mantém as duas alinhadas; Alt solta
		onHandle(e, p, side) {
			if (e.button !== 0) return;
			e.stopPropagation();
			const k = p.kf, a = p.a, c = p.ch;
			const r = this.$refs.canvas.getBoundingClientRect();
			let started = false;
			this.track(e, (ev) => {
				if (!started) {
					started = true;
					this.$emit('edit-start', 'Editar alça Bézier');
					if (!k.bezier) {
						const i = c.kfs.indexOf(k);
						const h = bezierHandles(k, c.kfs[i - 1] && c.kfs[i - 1].time, c.kfs[i + 1] && c.kfs[i + 1].time);
						this.$set(k, 'bezier', JSON.parse(JSON.stringify(h)));
					}
				}
				const b = k.bezier;
				const t = this.tOf(ev.clientX - r.left), v = this.vOf(ev.clientY - r.top);
				const dt = side === 'l' ? Math.min(-1e-3, t - k.time) : Math.max(1e-3, t - k.time);
				const dv = v - val(k, a, side === 'r');
				const T = side === 'l' ? 'lt' : 'rt', V = side === 'l' ? 'lv' : 'rv', T2 = side === 'l' ? 'rt' : 'lt', V2 = side === 'l' ? 'rv' : 'lv';
				b[T].splice(a, 1, Math.round(dt * 10000) / 10000);
				b[V].splice(a, 1, Math.round(dv * 1000) / 1000);
				if (!ev.altKey) {
					// Alça oposta: mesma direção, mantém o comprimento (em pixels)
					const len2 = Math.hypot(b[T2][a] * this.view.pps, b[V2][a] * this.view.vpx);
					const len1 = Math.hypot(dt * this.view.pps, dv * this.view.vpx) || 1;
					b[T2].splice(a, 1, Math.round(-dt * this.view.pps / len1 * len2 / this.view.pps * 10000) / 10000);
					b[V2].splice(a, 1, Math.round(-dv * this.view.vpx / len1 * len2 / this.view.vpx * 1000) / 1000);
				}
				this.$emit('changed');
			}, () => { if (started) this.$emit('edit-end'); });
		},
		markerX(m) { return this.x(m.time); },
	},
	template: `
	<div class="graph-editor">
		<div class="ge-list" :style="{ width: left + 'px' }">
			<p class="ge-empty" v-if="!channels.length">{{ animation ? 'Selecione bones com keyframes (numéricos) para ver as curvas.' : 'Nenhuma animação.' }}</p>
			<div v-for="c in channels" :key="c.key" class="ge-ch" @dblclick="soloChannel(c)" title="Clique nos eixos para mostrar/esconder · duplo clique: só este canal">
				<span class="ge-ch-name" :class="chClass(c.ch)">{{ c.name }} · {{ labels[c.ch] || c.ch }}</span>
				<span class="ge-axes">
					<button v-for="a in c.axes" :key="a" class="ge-axis" :class="{ off: hidden[c.key + '|' + a] }" :style="{ color: c.axes.length === 1 ? '#c792ea' : axisColors[a] }" @click="toggleCurve(c, a)">{{ c.axes.length === 1 ? '●' : axes[a] }}</button>
				</span>
			</div>
			<button class="tool small ge-fit" @click="fit" title="Enquadrar as curvas (F)">Enquadrar</button>
		</div>
		<div class="ge-canvas" ref="canvas" @wheel="onWheel" @mousedown="onBackground" @contextmenu.prevent>
			<svg :width="width" :height="height">
				<rect v-if="previewRange" class="ge-range" :x="x(previewRange.start)" y="0" :width="Math.max(0, x(previewRange.end) - x(previewRange.start))" :height="height"></rect>
				<g class="ge-grid">
					<line v-for="g in gridLines.ts" :key="'t' + g.label" :x1="g.x" :x2="g.x" y1="0" :y2="height"></line>
					<line v-for="g in gridLines.vs" :key="'v' + g.label" x1="0" :x2="width" :y1="g.y" :y2="g.y" :class="{ zero: g.zero }"></line>
					<text v-for="g in gridLines.ts" :key="'tl' + g.label" :x="g.x + 3" y="11">{{ g.label }}</text>
					<text v-for="g in gridLines.vs" :key="'vl' + g.label" x="3" :y="g.y - 3">{{ g.label }}</text>
				</g>
				<line v-if="animation && animation.length" class="ge-end" :x1="x(animation.length)" :x2="x(animation.length)" y1="0" :y2="height"></line>
				<g v-for="m in markers || []" :key="m.id" class="ge-marker"><line :x1="markerX(m)" :x2="markerX(m)" y1="0" :y2="height"></line><text :x="markerX(m) + 3" :y="height - 4">{{ m.name }}</text></g>
				<path v-for="cv in curves" :key="cv.id" :d="cv.d" :stroke="cv.color" class="ge-curve"></path>
				<template v-for="cv in curves">
					<g v-for="p in cv.points" :key="cv.id + p.kf.uuid">
						<template v-if="p.handles">
							<line class="ge-handle-line" :x1="p.handles.lx" :y1="p.handles.ly" :x2="p.x" :y2="p.y"></line>
							<line class="ge-handle-line" :x1="p.handles.rx" :y1="p.handles.ry" :x2="p.x" :y2="p.y"></line>
							<circle class="ge-handle" :cx="p.handles.lx" :cy="p.handles.ly" r="4" @mousedown="onHandle($event, p, 'l')"></circle>
							<circle class="ge-handle" :cx="p.handles.rx" :cy="p.handles.ry" r="4" @mousedown="onHandle($event, p, 'r')"></circle>
						</template>
						<rect class="ge-point" :class="{ selected: p.selected }" :x="p.x - 4" :y="p.y - 4" width="8" height="8" :transform="'rotate(45 ' + p.x + ' ' + p.y + ')'"
							:stroke="cv.color" @mousedown="onPoint($event, p)"><title>{{ p.kf.time.toFixed(3) }}s · {{ Math.round(Number(p.kf.dataPoints[0][['x','y','z'][p.a]]) * 1000) / 1000 }}</title></rect>
					</g>
				</template>
				<line class="ge-playhead" :x1="x(time)" :x2="x(time)" y1="0" :y2="height"></line>
				<rect v-if="box" class="ge-box" :x="box.x1" :y="box.y1" :width="box.x2 - box.x1" :height="box.y2 - box.y1"></rect>
			</svg>
		</div>
	</div>`,
};
