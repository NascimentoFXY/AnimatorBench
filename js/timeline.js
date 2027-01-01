// Componente de timeline: régua de tempo, trilhas por bone/canal e keyframes
import { isMolangText } from './molang.js';

export const CHANNELS = ['rotation', 'position', 'scale'];
export const CHANNEL_LABELS = { rotation: 'Rotação', position: 'Posição', scale: 'Escala', adjust: 'Ajuste',
	'param:influence': 'Influência', 'param:poleAngle': 'Ângulo do pole', 'param:stiffness': 'Rigidez', 'param:gravity': 'Gravidade', 'param:damping': 'Amortecimento', 'param:angle': 'Ângulo',
	'param:minX': 'Mín. X', 'param:maxX': 'Máx. X', 'param:minY': 'Mín. Y', 'param:maxY': 'Máx. Y', 'param:minZ': 'Mín. Z', 'param:maxZ': 'Máx. Z', 'param:globalSpace': 'Espaço (local → global)', 'param:thighLength': 'Coxa virtual', 'param:offsetX': 'Offset X', 'param:offsetY': 'Offset Y', 'param:offsetZ': 'Offset Z',
	'param:ampX': 'Amplitude X', 'param:ampY': 'Amplitude Y', 'param:ampZ': 'Amplitude Z', 'param:frequency': 'Frequência' };
// Classe CSS do canal (parâmetros de modificador têm uma cor só)
export const channelClass = (ch) => ch && ch.startsWith('param:') ? 'param' : ch;
const NAME_WIDTH = 170;
const PAD = 10; // margem antes do tempo 0
const EDGE = 48; // faixa (px) nas bordas da trilha em que arrastar rola a timeline
const EDGE_SPEED = 1400; // px por segundo com o mouse na borda ou além dela
const TICK_STEPS = [1 / 24, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10];

export default {
	name: 'timeline-panel',
	// rows: [{ target, name, animator, channels }] (channels: canais com keyframes, mostrados na trilha)
	props: ['animation', 'label', 'rows', 'time', 'selectedBone', 'selectedBones', 'selectedKeyframes', 'onionTime', 'markers', 'previewRange', 'pinned', 'emptyText'],
	data: () => ({
		pps: 160, // pixels por segundo
		viewWidth: 800,
		zoomSpan: 0, // tempo na borda direita depois do último zoom: garante espaço para rolar até o ponto do mouse
		channels: CHANNELS,
		labels: CHANNEL_LABELS,
		nameWidth: NAME_WIDTH,
		pad: PAD,
		box: null, // caixa de seleção { x1, y1, x2, y2 } em coordenadas do conteúdo
	}),
	computed: {
		selectedSet() {
			return new Set(this.selectedKeyframes);
		},
		lastKeyframeTime() {
			let max = 0;
			if (this.animation) for (const a of this.animation.animators) for (const kf of a.keyframes) max = Math.max(max, kf.time);
			return max;
		},
		duration() {
			const content = Math.max(this.animation ? this.animation.length || 0 : 0, this.lastKeyframeTime) + 1;
			return Math.max(content, this.zoomSpan, (this.viewWidth - NAME_WIDTH - 20) / this.pps);
		},
		trackWidth() {
			return this.duration * this.pps + PAD;
		},
		boxStyle() {
			if (!this.box) return null;
			const { x1, y1, x2, y2 } = this.box;
			return { left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px', width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px' };
		},
		ticks() {
			const minor = TICK_STEPS.find(s => s * this.pps >= 8) || 10;
			const major = TICK_STEPS.find(s => s * this.pps >= 60) || 10;
			const ticks = [];
			const count = Math.ceil(this.duration / minor);
			for (let i = 0; i <= count; i++) {
				const t = i * minor;
				const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
				ticks.push({ time: t, major: isMajor, label: isMajor ? Math.round(t * 1000) / 1000 + 's' : '' });
			}
			return ticks;
		},
	},
	watch: {
		// Ao selecionar um bone, a timeline rola até ele
		selectedBone(uuid) {
			if (uuid) this.$nextTick(() => this.scrollToBone(uuid));
		},
	},
	mounted() {
		this.resizeObserver = new ResizeObserver(() => {
			requestAnimationFrame(() => { if (this.$refs.scroller) this.viewWidth = this.$refs.scroller.clientWidth; });
		});
		this.resizeObserver.observe(this.$refs.scroller);
	},
	beforeDestroy() {
		this.resizeObserver.disconnect();
	},
	methods: {
		rowChannels(row) {
			return row.channels || CHANNELS;
		},
		chClass(ch) {
			return channelClass(ch);
		},
		// Algum eixo com expressão: o keyframe ganha um M
		hasMolang(kf) { return kf.dataPoints.some(p => isMolangText(p.x) || isMolangText(p.y) || isMolangText(p.z)); },
		keyframesOf(row, channel) {
			return row.animator ? row.animator.keyframes.filter(kf => kf.channel === channel) : [];
		},
		// track: elemento da trilha. O retângulo é lido na hora porque a timeline pode rolar durante o arraste
		timeFromEvent(e, track) {
			return Math.max(0, (this.visibleX(e) - track.getBoundingClientRect().left - PAD) / this.pps);
		},
		// Posição do mouse presa à parte visível da trilha: o que é arrastado não some além da borda
		visibleX(e) {
			const scroller = this.$refs.scroller, left = scroller.getBoundingClientRect().left;
			return Math.min(left + scroller.clientWidth, Math.max(left + NAME_WIDTH, e.clientX));
		},
		// Arraste com o botão pressionado: move(ev, dx), com dx já somando o que a timeline rolou.
		// Levar o mouse até uma borda da trilha rola para aquele lado, mais rápido quanto mais perto da borda.
		trackDrag(e, move, up) {
			const scroller = this.$refs.scroller;
			const startX = e.clientX, startScroll = scroller.scrollLeft;
			let last = null, frame = 0, before = 0, rest = 0;
			const run = () => move(last, this.visibleX(last) - startX + scroller.scrollLeft - startScroll);
			// -1 a 1: lado e força. Só rola se o mouse foi para aquele lado, para pegar algo já perto da borda sem disparar
			const pull = () => {
				const r = scroller.getBoundingClientRect(), x = last.clientX;
				const left = r.left + NAME_WIDTH, right = r.left + scroller.clientWidth;
				const force = (d) => Math.min(1, Math.max(0, d / EDGE)) ** 2;
				if (x > startX + 3) return force(x - (right - EDGE));
				if (x < startX - 3) return -force(left + EDGE - x);
				return 0;
			};
			const step = (now) => {
				frame = 0;
				const p = pull();
				if (!p) return;
				rest += p * EDGE_SPEED * Math.min(0.05, (now - before) / 1000);
				before = now;
				const px = Math.trunc(rest), old = scroller.scrollLeft;
				rest -= px;
				// Limite pelo conteúdo, não pelo scrollWidth: o ponteiro no fim alargaria a área a cada quadro
				const max = Math.max(0, NAME_WIDTH + this.trackWidth - scroller.clientWidth);
				if (px) scroller.scrollLeft = Math.max(0, px > 0 ? Math.max(old, Math.min(max, old + px)) : old + px);
				if (scroller.scrollLeft !== old) run();
				frame = requestAnimationFrame(step);
			};
			const onMove = (ev) => {
				last = ev;
				run();
				if (!frame && pull()) { before = performance.now(); rest = 0; frame = requestAnimationFrame(step); }
			};
			const stop = () => { cancelAnimationFrame(frame); frame = 0; };
			const onUp = (ev) => {
				stop();
				window.removeEventListener('mousemove', onMove);
				window.removeEventListener('mouseup', onUp);
				window.removeEventListener('blur', stop);
				if (up) up(ev);
			};
			window.addEventListener('mousemove', onMove);
			window.addEventListener('mouseup', onUp);
			window.addEventListener('blur', stop);
		},
		// Ponteiro do onion skin (triângulo branco na régua)
		startOnionDrag(e) {
			if (e.button !== 0) return;
			const track = e.currentTarget.parentElement;
			this.trackDrag(e, (ev) => this.$emit('onion', this.timeFromEvent(ev, track)));
		},
		// Marcador laranja: arrastar muda a duração da animação
		startLengthDrag(e) {
			if (e.button !== 0) return;
			const track = e.currentTarget.parentElement;
			this.$emit('length-start');
			this.trackDrag(e, (ev) => this.$emit('set-length', this.timeFromEvent(ev, track)));
		},
		startScrub(e) {
			if (e.button !== 0) return;
			const track = e.currentTarget;
			// Ctrl: ignora o snapping de fps (tempo livre entre quadros)
			this.$emit('seek', this.timeFromEvent(e, track), e.ctrlKey);
			if (!e.ctrlKey && !e.shiftKey) this.$emit('select-keyframe', null, false);
			this.trackDrag(e, (ev) => this.$emit('seek', this.timeFromEvent(ev, track), ev.ctrlKey));
		},
		scrollToBone(uuid) {
			const scroller = this.$refs.scroller;
			const row = scroller && scroller.querySelector('[data-bone="' + uuid + '"]');
			if (!row) return;
			const top = row.offsetTop - 24; // altura da régua fixa
			const bottom = row.offsetTop + 22 * 4;
			if (top < scroller.scrollTop) scroller.scrollTop = top;
			else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, bottom - scroller.clientHeight);
		},
		// Arrastar numa área vazia das trilhas desenha uma caixa de seleção; um clique simples move o ponteiro
		startBox(e) {
			if (e.button !== 0) return;
			const content = this.$refs.content;
			const crect = content.getBoundingClientRect();
			const track = e.currentTarget;
			const additive = e.ctrlKey || e.shiftKey || e.metaKey;
			const start = [e.clientX - crect.left, e.clientY - crect.top];
			let moved = false;
			const move = (ev) => {
				const r = this.$refs.content.getBoundingClientRect();
				const p = [ev.clientX - r.left, ev.clientY - r.top];
				if (!moved && Math.hypot(p[0] - start[0], p[1] - start[1]) < 4) return;
				moved = true;
				this.box = { x1: start[0], y1: start[1], x2: p[0], y2: p[1] };
				const minX = Math.min(ev.clientX, start[0] + r.left), maxX = Math.max(ev.clientX, start[0] + r.left);
				const minY = Math.min(ev.clientY, start[1] + r.top), maxY = Math.max(ev.clientY, start[1] + r.top);
				const ids = [];
				this.$refs.content.querySelectorAll('.kf').forEach(el => {
					const k = el.getBoundingClientRect();
					const cx = k.left + k.width / 2, cy = k.top + k.height / 2;
					if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) ids.push(el.dataset.uuid);
				});
				this.$emit('box-select', ids, additive);
			};
			const up = () => {
				this.box = null;
				if (!moved) {
					this.$emit('seek', this.timeFromEvent(e, track), e.ctrlKey);
					if (!additive) this.$emit('select-keyframe', null, false);
				} else {
					this.$emit('box-end');
				}
			};
			this.trackDrag(e, move, up);
		},
		startKeyframeDrag(e, row, kf) {
			if (e.button !== 0) return;
			// Shift + clique: adiciona/remove da seleção
			if (e.shiftKey) {
				this.$emit('select-keyframe', kf.uuid, true);
				return;
			}
			// Ctrl: clique soma/remove da seleção; Ctrl + arrastar estica/encolhe os keyframes selecionados
			if (e.ctrlKey || e.metaKey) {
				let scaling = false;
				const move = (ev, dx) => {
					if (!scaling && Math.abs(dx) < 3) return;
					if (!scaling) {
						scaling = true;
						if (!this.selectedSet.has(kf.uuid)) this.$emit('select-keyframe', kf.uuid, true);
						this.$emit('drag-start');
					}
					this.$emit('scale-keyframes', dx / this.pps, kf);
				};
				const up = () => {
					if (scaling) this.$emit('drag-end');
					else this.$emit('select-keyframe', kf.uuid, true);
				};
				this.trackDrag(e, move, up);
				return;
			}
			if (!this.selectedSet.has(kf.uuid)) this.$emit('select-keyframe', kf.uuid, false);
			this.$emit('select-bone', row.target);
			this.$emit('seek', kf.time);
			let dragging = false;
			const move = (ev, dx) => {
				if (!dragging && Math.abs(dx) < 3) return;
				if (!dragging) { dragging = true; this.$emit('drag-start'); }
				this.$emit('drag-keyframes', dx / this.pps, kf);
			};
			const up = () => {
				if (dragging) this.$emit('drag-end');
			};
			this.trackDrag(e, move, up);
		},
		// Marcador: arrastar move; duplo clique renomeia/exclui
		startMarkerDrag(e, m) {
			if (e.button !== 0) return;
			const track = e.currentTarget.parentElement;
			let started = false;
			const sx = e.clientX;
			const move = (ev) => {
				if (!started && Math.abs(ev.clientX - sx) < 3) return;
				this.$emit('marker-move', m.id, this.timeFromEvent(ev, track), !started);
				started = true;
			};
			const up = () => {
				if (!started) this.$emit('seek', m.time);
			};
			this.trackDrag(e, move, up);
		},
		onWheel(e) {
			if (!e.ctrlKey) return;
			e.preventDefault();
			const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
			const pps = Math.min(2000, Math.max(20, this.pps * factor));
			if (pps === this.pps) return;
			// O tempo sob o mouse continua sob o mouse (sobre os nomes, vale a borda esquerda da trilha)
			const scroller = this.$refs.scroller;
			const mouse = Math.max(NAME_WIDTH, e.clientX - scroller.getBoundingClientRect().left) - NAME_WIDTH - PAD;
			const time = (scroller.scrollLeft + mouse) / this.pps;
			const left = Math.max(0, time * pps - mouse);
			this.pps = pps;
			this.zoomSpan = left > 0 ? (left + scroller.clientWidth - NAME_WIDTH) / pps : 0;
			this.$nextTick(() => { scroller.scrollLeft = left; });
		},
	},
	template: `
	<div class="timeline-tracks" ref="scroller" @wheel="onWheel">
		<div class="tl-content" ref="content" :style="{ width: (nameWidth + trackWidth) + 'px' }">
			<div class="tl-row tl-ruler">
				<div class="tl-name tl-corner" :title="animation && animation.name">{{ animation ? label || animation.name : 'Nenhuma animação' }}</div>
				<div class="tl-track" @mousedown="startScrub">
					<div v-for="tick in ticks" :key="tick.time" class="tick" :class="{ major: tick.major }" :style="{ left: pad + tick.time * pps + 'px' }">
						<span v-if="tick.label">{{ tick.label }}</span>
					</div>
					<div v-if="onionTime !== null && onionTime !== undefined" class="tl-onion" :style="{ left: pad + onionTime * pps + 'px' }"
						title="Onion skin: arraste para escolher o momento mostrado em contorno" @mousedown.stop="startOnionDrag"></div>
					<div v-if="previewRange" class="tl-range-bar" :style="{ left: pad + previewRange.start * pps + 'px', width: (previewRange.end - previewRange.start) * pps + 'px' }" title="Intervalo de preview (Alt+P limpa)"></div>
					<div v-for="m in markers || []" :key="m.id" class="tl-marker" :style="{ left: pad + m.time * pps + 'px' }" :title="m.name + ' · ' + m.time.toFixed(2) + 's (arraste para mover, duplo clique para renomear)'"
						@mousedown.stop="startMarkerDrag($event, m)" @dblclick.stop="$emit('marker-edit', m.id)"><span>{{ m.name }}</span></div>
					<div v-if="animation && animation.length" class="tl-end" :style="{ left: pad + animation.length * pps + 'px' }" title="Fim da animação: arraste para mudar a duração (não passa para antes do último keyframe)" @mousedown.stop="startLengthDrag"></div>
				</div>
			</div>
			<template v-for="row in rows">
				<div class="tl-row tl-bone" :class="{ ['mod-' + row.modType]: row.modifier, selected: row.target === selectedBone, 'multi-selected': row.target !== selectedBone && selectedBones.includes(row.target) }" :key="row.target" :data-bone="row.target">
					<div class="tl-name" :title="row.boneName ? row.name + ' em ' + row.boneName : ''" @click="$emit('select-bone', row.target, $event)">
						<span class="tl-bone-name" :class="{ 'tl-mod-name': row.modifier }">{{ row.name }}<small v-if="row.boneName" class="tl-mod-bone">{{ row.boneName }}</small></span>
						<span class="tl-actions"><span v-if="!row.modifier" class="tl-pin" :class="{ on: pinned && pinned.includes(row.target) }" :title="pinned && pinned.includes(row.target) ? 'Soltar do topo' : 'Fixar no topo da timeline'" @click.stop="$emit('pin-bone', row.target)">★</span><span class="tl-hide" title="Esconder da timeline" @click.stop="$emit('hide-bone', row.target)">×</span></span>
					</div>
					<div class="tl-track" @mousedown="startBox"></div>
				</div>
				<div v-for="ch in rowChannels(row)" class="tl-row tl-channel" :class="row.modifier ? 'mod-' + row.modType : ''" :key="row.target + ch">
					<div class="tl-name sub" :class="chClass(ch)" @click="$emit('select-bone', row.target, $event)" :title="ch === 'adjust' ? 'Rotação somada por cima do modificador (física/IK). Gire o bone com o gizmo para criar.' : ''">{{ labels[ch] }}</div>
					<div class="tl-track" @mousedown="startBox">
						<div v-for="kf in keyframesOf(row, ch)" :key="kf.uuid" :data-uuid="kf.uuid" class="kf" :class="[chClass(ch), kf.interpolation, { selected: selectedSet.has(kf.uuid), molang: hasMolang(kf) }]"
							:style="{ left: pad + kf.time * pps + 'px' }" :title="kf.time.toFixed(3) + 's' + (hasMolang(kf) ? ' · tem Molang' : '')"
							@mousedown.stop="startKeyframeDrag($event, row, kf)"></div>
					</div>
				</div>
			</template>
			<p class="tl-empty" v-if="!rows.length">{{ emptyText ? emptyText : animation ? 'Selecione um bone e use o gizmo ou Q para criar keyframes.' : 'Crie uma animação ou selecione um bone e pressione Q.' }}</p>
			<div class="tl-box" v-if="box" :style="boxStyle"></div>
			<template v-if="previewRange">
				<div class="tl-range-out" :style="{ left: nameWidth + 'px', width: pad + previewRange.start * pps + 'px' }"></div>
				<div class="tl-range-out" :style="{ left: (nameWidth + pad + previewRange.end * pps) + 'px', right: 0 }"></div>
			</template>
			<div v-for="m in markers || []" :key="'ml' + m.id" class="tl-marker-line" :style="{ left: (nameWidth + pad + m.time * pps) + 'px' }"></div>
			<div class="tl-playhead" :style="{ left: (nameWidth + pad + time * pps) + 'px' }"></div>
		</div>
	</div>`,
};
