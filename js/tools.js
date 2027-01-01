// Ferramentas de produtividade do AnimatorBench (métodos misturados na instância Vue do app):
// paleta de comandos, histórico, conjuntos de seleção, breakdowner, ciclos, limpeza de curvas,
// marcadores e intervalo de preview, validador, biblioteca de poses, IK ↔ FK, caminho de movimento,
// imagem/vídeo de referência, exportar vídeo/GIF, importar animações de outro modelo (retarget),
// gerador de ciclos e animation controller do Bedrock.
import * as THREE from 'three';
import { prepareAnimation, applyAnimation, sampleChannel } from './animation.js';
import { ACTIONS, formatCombo } from './keybinds.js';
import { modelData } from './modeling.js';
import { loadModelFile, uuid } from './formats.js';
import { playerFile } from './player.js';
import { isMolangText, scaleMolangTime } from './molang.js';
import { limbTip, ikEffectorLocal, MODIFIER_TYPES } from './modifiers.js';
import { encodeGif } from './gif.js';

let ctx = null; // { viewport(), prepared(), undoLabels(), redoLabels(), dropRedo(), bridge }
export function setToolContext(c) { ctx = c; }
export function getToolContext() { return ctx; }
const vp = () => ctx.viewport();
const round = (n) => Math.round(n * 10000) / 10000;
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const POSE_KEY = 'animatorbench.poses';
const LIB_FALLBACK_KEY = 'animatorbench.animLibrary.pending';
// Animações prontas (geradas pelos papéis dos bones: pernas, braços, cabeça...)
export const ANIM_PRESETS = [
	{ id: 'walk', label: 'Caminhada', icon: '🚶', loop: 'loop', length: 1, desc: 'Ciclo de caminhada: pernas alternadas, braços opostos, corpo sobe e desce.' },
	{ id: 'run', label: 'Corrida', icon: '🏃', loop: 'loop', length: 0.7, desc: 'Ciclo de corrida: passada maior e mais rápida.' },
	{ id: 'idle', label: 'Parado', icon: '🧍', loop: 'loop', length: 2, desc: 'Respiração leve, cabeça e cauda se mexendo devagar.' },
	{ id: 'look', label: 'Olhar em volta', icon: '👀', loop: 'loop', length: 3, desc: 'A cabeça vira para um lado, para, e vira para o outro.' },
	{ id: 'jump', label: 'Pulo', icon: '⤴', loop: 'once', length: 0.9, desc: 'Agacha, salta com os braços para cima e aterrissa.' },
	{ id: 'attack', label: 'Ataque', icon: '⚔', loop: 'once', length: 0.6, desc: 'Golpe com o braço direito (sem braços: bote com a cabeça).' },
	{ id: 'hurt', label: 'Dano', icon: '💥', loop: 'once', length: 0.4, desc: 'Tranco para trás ao levar dano.' },
	{ id: 'death', label: 'Morte', icon: '💀', loop: 'hold', length: 1.2, desc: 'Tomba de lado e fica no chão.' },
	{ id: 'fly', label: 'Voar', icon: '🪽', loop: 'loop', length: 0.6, desc: 'Bate as asas (ou os braços, se não houver asas) e flutua.' },
	{ id: 'wag', label: 'Abanar a cauda', icon: '〰', loop: 'loop', length: 0.5, desc: 'Cauda balançando rápido de um lado para o outro.' },
];
const CH3 = ['rotation', 'position', 'scale'];
const numericKf = (k) => k.dataPoints.length && k.dataPoints.every(p => [p.x, p.y, p.z].every(v => Number.isFinite(Number(v))));
const kfValues = (k, last) => { const p = k.dataPoints[last ? k.dataPoints.length - 1 : 0]; return [Number(p.x), Number(p.y), Number(p.z)]; };
const channelOf = (kfs, loop) => prepareAnimation({ animators: [{ target: 'c', keyframes: kfs }], loop, length: 0, snapping: 24 }).tracks[0].channels[kfs[0].channel];

function loadGlobalPoses() {
	try { return JSON.parse(localStorage.getItem(POSE_KEY) || '[]'); } catch (e) { return []; }
}

// Comandos extras da paleta (os ACTIONS entram todos)
export const toolData = (settings) => ({
	paletteOpen: false,
	historyOpen: false,
	timelineView: settings.timelineView === 'graph' ? 'graph' : 'dope',
	paletteQuery: '',
	paletteIndex: 0,
	paletteRecent: Array.isArray(settings.paletteRecent) ? settings.paletteRecent : [],
	historyTick: 0,
	breakdown: null,
	toolDialog: null, // { title, text, fields: [{ key, label, type, value, ... }], ok, run(values) }
	validatorOpen: false,
	validatorItems: [],
	showMotionPath: false,
	reference: null, // { url, type, name, opacity, scale, x, y, offset, visible }
	ortho: false,
	exportProgress: null,
	retarget: null,
	globalPoses: loadGlobalPoses(),
	poseScope: 'project',
	newAnimDialog: null, // janela Nova animação: { name, length, loop, from, chosen: { uuid: bool } }
	animLibrary: [], // biblioteca de animações (userData/animation-library.json)
	animLibTab: 'presets',
	animLibQuery: '',
	transition: null, // prévia de transição { a, b, blend, hold, t }
	fileChanged: null, // { path, name, tab } arquivo aberto alterado no disco
	recoveryOffer: null, // estado salvo antes de um fechamento inesperado
	transitionInfo: '',
});
const outlinerIds = (project) => {
	const out = [];
	const walk = (nodes) => (nodes || []).forEach(n => { out.push(n.uuid); if (n.children) walk(n.children); });
	walk(project.outliner);
	return out;
};
const samePath = (a, b) => String(a || '').replace(/\//g, '\\').toLowerCase() === String(b || '').replace(/\//g, '\\').toLowerCase();

export const toolComputed = {
	paletteItems() {
		const words = norm(this.paletteQuery).split(/\s+/).filter(Boolean);
		const list = ACTIONS.filter(a => a.mode !== 'model' || this.modeling).map(a => ({ id: a.id, label: a.label, category: a.category, kbd: formatCombo(this.keybinds[a.id]) }));
		let items = list.filter(a => { const t = norm(a.label + ' ' + a.category + ' ' + a.id); return words.every(w => t.includes(w)); });
		if (!words.length) {
			const recent = this.paletteRecent.map(id => items.find(i => i.id === id)).filter(Boolean);
			items = [...recent.map(r => Object.assign({}, r, { recent: true })), ...items.filter(i => !this.paletteRecent.includes(i.id))];
		}
		return items.slice(0, 60);
	},
	historyList() {
		void this.historyTick; void this.canUndo; void this.canRedo;
		if (!ctx || !this.project) return [];
		const undo = ctx.undoLabels(), redo = ctx.redoLabels();
		const items = undo.map((l, i) => ({ i, label: l.label, time: l.time, state: 'done' }));
		items.push({ i: undo.length, label: 'Estado atual', state: 'current' });
		redo.slice().reverse().forEach((l, k) => items.push({ i: undo.length + 1 + k, label: l.label, time: l.time, state: 'undone' }));
		return items;
	},
	selectionSets() {
		return (this.project && this.project.selectionSets) || [];
	},
	projectPoses() {
		return (this.project && this.project.poses) || [];
	},
	shownPoses() {
		return this.poseScope === 'global' ? this.globalPoses : this.projectPoses;
	},
	markers() {
		return (this.animation && this.animation.markers) || [];
	},
	shownLibrary() {
		const q = norm(this.animLibQuery).trim();
		return q ? this.animLibrary.filter(e => norm(e.name + ' ' + (e.tags || '') + ' ' + (e.model || '')).includes(q)) : this.animLibrary;
	},
	shownPresets() {
		const q = norm(this.animLibQuery).trim();
		return q ? ANIM_PRESETS.filter(p => norm(p.label + ' ' + p.id + ' ' + p.desc).includes(q)) : ANIM_PRESETS;
	},
	// Modificadores da animação de origem escolhida na janela Nova animação
	newAnimSourceMods() {
		const d = this.newAnimDialog;
		const from = d && this.project && this.project.animations.find(a => a.uuid === d.from);
		return (from && from.modifiers) || [];
	},
	pinnedBones() {
		return (this.project && this.project.pinnedBones) || [];
	},
	additiveBase() {
		const id = this.animation && this.animation.additiveOf;
		return id && this.project ? this.project.animations.find(a => a.uuid === id) || null : null;
	},
	openPaths() {
		return this.tabs.map((t, i) => { const p = this.tabProject(i); return p && p.path; }).filter(p => p && /[\\/]/.test(p)).join('|');
	},
};

export const toolMethods = {
	// ======================= Paleta de comandos (F3) =======================
	openPalette() {
		this.ctxMenu = null;
		this.openMenu = null;
		this.paletteOpen = true;
		this.paletteQuery = '';
		this.paletteIndex = 0;
		this.$nextTick(() => this.$refs.paletteInput && this.$refs.paletteInput.focus());
	},
	runPaletteItem(item) {
		if (!item) return;
		this.paletteOpen = false;
		this.paletteRecent = [item.id, ...this.paletteRecent.filter(id => id !== item.id)].slice(0, 8);
		this.saveSettings();
		this.$nextTick(() => this.runAction(item.id));
	},
	paletteKey(e) {
		const n = this.paletteItems.length;
		if (e.key === 'ArrowDown') { e.preventDefault(); this.paletteIndex = n ? (this.paletteIndex + 1) % n : 0; this.scrollPalette(); }
		else if (e.key === 'ArrowUp') { e.preventDefault(); this.paletteIndex = n ? (this.paletteIndex - 1 + n) % n : 0; this.scrollPalette(); }
		else if (e.key === 'Enter') { e.preventDefault(); this.runPaletteItem(this.paletteItems[this.paletteIndex]); }
		else if (e.key === 'Escape') { e.preventDefault(); this.paletteOpen = false; }
	},
	scrollPalette() {
		this.$nextTick(() => {
			const el = this.$refs.paletteList && this.$refs.paletteList.querySelector('.active');
			if (el) el.scrollIntoView({ block: 'nearest' });
		});
	},

	// ======================= Histórico (Undo History) =======================
	// Clica numa linha: desfaz/refaz até aquele ponto
	gotoHistory(item) {
		const undoLen = ctx.undoLabels().length;
		if (item.state === 'done') for (let k = undoLen; k > item.i; k--) this.undo();
		else if (item.state === 'undone') for (let k = undoLen + 1; k <= item.i; k++) this.redo();
		this.historyTick++;
	},

	// ======================= Conjuntos de seleção =======================
	addSelectionSet() {
		const bones = this.selection.filter(id => this.boneNames[id] !== undefined);
		if (!bones.length) { this.flash('Selecione os bones do conjunto antes.'); return; }
		if (!this.project.selectionSets) this.$set(this.project, 'selectionSets', []);
		const n = this.project.selectionSets.length + 1;
		const guess = bones.length === 1 ? this.boneNames[bones[0]] : 'Conjunto ' + n;
		this.project.selectionSets.push({ id: uuid(), name: guess, bones });
		this.flash('Conjunto criado (' + bones.length + ' bones). ' + (n <= 9 ? 'Alt+' + n + ' seleciona.' : ''), 'info');
	},
	selectSet(set, additive) {
		const bones = set.bones.filter(id => this.boneNames[id] !== undefined);
		if (!bones.length) { this.flash('Os bones deste conjunto não existem mais.'); return; }
		if (!additive) this.select(bones[0]);
		for (const b of bones) if (!this.selection.includes(b)) this.toggleSelect(b);
	},
	selectSetIndex(i) {
		const set = this.selectionSets[i];
		if (set) this.selectSet(set, false); else this.flash('Não existe o conjunto ' + (i + 1) + '.');
	},
	updateSet(set) {
		const bones = this.selection.filter(id => this.boneNames[id] !== undefined);
		if (!bones.length) { this.flash('Selecione os bones para atualizar o conjunto.'); return; }
		set.bones = bones;
		this.flash('Conjunto "' + set.name + '" atualizado (' + bones.length + ' bones).', 'info');
	},
	removeSet(set) {
		this.project.selectionSets = this.project.selectionSets.filter(s => s !== set);
	},

	// ======================= Breakdowner (Shift+E) =======================
	// Pose intermediária entre o keyframe anterior e o próximo de cada canal dos bones selecionados.
	// Arraste o mouse: 0% = anterior, 100% = próximo (passa um pouco dos dois lados). Clique/Enter confirma.
	startBreakdown() {
		const anim = this.animation;
		const bones = this.selectedBones.filter(b => this.boneNames[b] !== undefined);
		if (!anim || !bones.length) { this.flash('Selecione bones com keyframes para criar a intermediária.'); return; }
		const t = this.snapTime(this.time);
		const entries = [];
		for (const bone of bones) {
			const animator = anim.animators.find(a => a.target === bone);
			if (!animator) continue;
			for (const ch of CH3) {
				const kfs = animator.keyframes.filter(k => k.channel === ch && numericKf(k)).sort((a, b) => a.time - b.time);
				const prev = [...kfs].reverse().find(k => k.time < t - 1e-4);
				const next = kfs.find(k => k.time > t + 1e-4);
				if (prev && next) entries.push({ bone, ch, a: kfValues(prev, true), b: kfValues(next, false) });
			}
		}
		if (!entries.length) { this.flash('Nenhum bone selecionado tem keyframes antes e depois do tempo atual.'); return; }
		this.playing = false;
		this.pushUndo('Intermediária (breakdown)');
		this.time = t;
		const x0 = (vp().lastPointer || [window.innerWidth / 2])[0];
		this.breakdown = { factor: 0.5, entries, x0, startFactor: 0.5 };
		this.applyBreakdown(0.5);
		const move = (e) => {
			if (!this.breakdown) return;
			const k = e.shiftKey ? 0.2 : 1;
			this.applyBreakdown(Math.max(-0.5, Math.min(1.5, 0.5 + (e.clientX - this.breakdown.x0) / 300 * k)));
		};
		const down = (e) => { e.preventDefault(); e.stopImmediatePropagation(); this.endBreakdown(e.button !== 0); };
		const context = (e) => e.preventDefault();
		this.breakdown.listeners = { move, down, context };
		window.addEventListener('pointermove', move, true);
		window.addEventListener('pointerdown', down, true);
		window.addEventListener('contextmenu', context, true);
	},
	applyBreakdown(f) {
		const b = this.breakdown;
		b.factor = f;
		const edits = b.entries.map(e => ({ bone: e.bone, kf: this.setKeyframe(e.bone, e.ch, this.time, e.a.map((v, i) => round(v + (e.b[i] - v) * f))) }));
		this.applyMirror(edits);
		this.selectedKeyframes = edits.map(e => e.kf.uuid);
		this.refreshPose();
	},
	endBreakdown(cancel) {
		const b = this.breakdown;
		if (!b) return;
		window.removeEventListener('pointermove', b.listeners.move, true);
		window.removeEventListener('pointerdown', b.listeners.down, true);
		setTimeout(() => window.removeEventListener('contextmenu', b.listeners.context, true), 0);
		this.breakdown = null;
		if (cancel) { this.undo(); ctx.dropRedo(); }
		else this.flash('Intermediária: ' + Math.round(b.factor * 100) + '% entre o keyframe anterior e o próximo.', 'info');
	},
	breakdownKey(e) {
		e.preventDefault(); e.stopPropagation();
		if (e.key === 'Escape') this.endBreakdown(true);
		else if (e.key === 'Enter' || e.key === ' ') this.endBreakdown(false);
		else if (/^[0-9]$/.test(e.key)) this.applyBreakdown(Number(e.key) / 10); // 0–9: 0%–90%
	},

	// ======================= Ciclos =======================
	// Canais (animator + canal numérico) dos bones selecionados, ou de todos os bones da animação
	cycleChannels() {
		const anim = this.animation;
		if (!anim) return [];
		const bones = this.selectedBones.filter(b => this.boneNames[b] !== undefined);
		const out = [];
		for (const animator of anim.animators) {
			if (this.boneNames[animator.target] === undefined) continue;
			if (bones.length && !bones.includes(animator.target)) continue;
			for (const ch of [...CH3, 'adjust']) {
				const kfs = animator.keyframes.filter(k => k.channel === ch).sort((a, b) => a.time - b.time);
				if (kfs.length && kfs.every(numericKf)) out.push({ animator, ch, kfs });
			}
		}
		return out;
	},
	// Fechar loop: o primeiro keyframe de cada canal é copiado para o fim da animação
	closeLoop() {
		const anim = this.animation;
		if (!anim || !(anim.length > 0)) { this.flash('A animação precisa de uma duração para fechar o loop.'); return; }
		const chans = this.cycleChannels();
		if (!chans.length) { this.flash('Nenhum keyframe para fechar o loop.'); return; }
		this.pushUndo('Fechar loop');
		let n = 0;
		for (const { animator, ch, kfs } of chans) {
			const first = kfs[0];
			if (first.time >= anim.length - 1e-4) continue;
			const at = kfs.find(k => Math.abs(k.time - anim.length) < 1e-4);
			if (at) at.dataPoints = JSON.parse(JSON.stringify(first.dataPoints));
			else animator.keyframes.push({ uuid: uuid(), channel: ch, time: anim.length, interpolation: first.interpolation, dataPoints: JSON.parse(JSON.stringify(first.dataPoints)) });
			n++;
		}
		if (anim.loop !== 'loop') anim.loop = 'loop';
		this.refreshPose();
		this.flash('Loop fechado em ' + n + ' canal(is): o último quadro repete o primeiro.', 'info');
	},
	// Velocidade: aproxima ou afasta tudo no tempo (2 = duas vezes mais rápida) e muda o FPS junto, então cada
	// keyframe continua no mesmo quadro
	askSpeed() {
		const anim = this.animation;
		if (!anim) { this.flash('Selecione uma animação para mudar a velocidade.'); return; }
		const fps = anim.snapping || 24, L = anim.length || 0, sec = (v) => +v.toFixed(3) + ' s';
		this.openToolDialog({
			title: 'Velocidade da animação',
			text: '0.5 deixa 2× mais lenta; 2 deixa 2× mais rápida. Os keyframes se afastam ou se aproximam, e a duração e o FPS mudam junto.',
			fields: [{ key: 'speed', label: 'Velocidade', type: 'number', value: 1, step: 0.1, min: 0.1, max: 10 }],
			info: (v) => {
				const s = Number(v.speed);
				if (!(s >= 0.1 && s <= 10)) return 'Use um valor entre 0.1 e 10.';
				return 'Duração: ' + sec(L) + ' → ' + sec(L / s) + ' · FPS: ' + fps + ' → ' + Math.max(1, Math.round(fps * s));
			},
			ok: 'Aplicar',
			run: (v) => this.changeSpeed(Number(v.speed)),
		});
	},
	changeSpeed(s) {
		if (!this.animation) return;
		if (!(s >= 0.1 && s <= 10)) { this.flash('A velocidade vai de 0.1 a 10.'); return; }
		if (Math.abs(s - 1) < 1e-6) return;
		// Camada de ajuste toca junto com a base: mudam as duas
		const base = this.animation.additiveOf || this.animation.uuid;
		const list = this.project.animations.filter(a => a === this.animation || a.uuid === base || a.additiveOf === base);
		this.playing = false;
		this.pushUndo('Velocidade ' + s + '×');
		this.skipMirror(true);
		let sims = false;
		const t0 = this.time;
		for (const anim of list) {
			const old = anim.snapping || 24, exact = old * s, fps = Math.max(1, Math.round(exact)), whole = Math.abs(exact - fps) < 1e-6;
			// Estava num quadro e o FPS novo é inteiro: cai exatamente no mesmo quadro
			const at = (t) => { const f = t * old; return round(whole && Math.abs(f - Math.round(f)) < 0.01 ? Math.round(f) / fps : t / s); };
			const rate = new Set((anim.modifiers || []).filter(m => m.type === 'noise').map(m => m.uuid));
			for (const a of anim.animators) for (const k of a.keyframes) {
				k.time = at(k.time);
				if (k.bezier) for (const h of ['lt', 'rt']) if (k.bezier[h]) k.bezier[h] = k.bezier[h].map(v => round(v / s));
				const faster = k.channel === 'param:frequency' && rate.has(a.target);
				for (const p of k.dataPoints || []) for (const c of ['x', 'y', 'z']) {
					if (isMolangText(p[c])) p[c] = scaleMolangTime(p[c], s);
					if (faster && c === 'x') p[c] = isMolangText(p[c]) ? '(' + p[c] + ') * ' + s : round((Number(p[c]) || 0) * s);
				}
				if (faster && k.bezier) for (const h of ['lv', 'rv']) if (k.bezier[h]) k.bezier[h] = k.bezier[h].map(v => round(v * s));
			}
			for (const m of anim.modifiers || []) {
				if (m.type === 'noise') { m.frequency = round((Number(m.frequency) || 0) * s); m.delay = round((Number(m.delay) || 0) / s); }
				if (m.type === 'rigidbody') m.start = round((Number(m.start) || 0) / s);
				if (m.enabled && (m.type === 'physics' || m.type === 'rigidbody')) sims = true;
			}
			for (const m of anim.markers || []) m.time = at(m.time);
			if (anim.previewRange) this.$set(anim, 'previewRange', { start: at(anim.previewRange.start), end: at(anim.previewRange.end) });
			// Sons e partículas: os importados do Bedrock mudam aqui; os do .bbmodel, ao salvar (timeScale)
			const fx = anim.bedrock && anim.bedrock.effects;
			if (fx) for (const key of Object.keys(fx)) fx[key] = Object.fromEntries(Object.entries(fx[key] || {}).map(([t, v]) => [String(round((parseFloat(t) || 0) / s)), v]));
			this.$set(anim, 'timeScale', (anim.timeScale || 1) * s);
			anim.length = at(anim.length || 0);
			anim.snapping = fps;
			if (anim === this.animation) this.time = at(t0);
		}
		this.refreshPose();
		const a = this.animation;
		this.flash('Velocidade ' + s + '×: ' + +a.length.toFixed(3) + ' s a ' + a.snapping + ' FPS.' +
			(list.length > 1 ? ' A base e as camadas de ajuste mudaram juntas.' : '') +
			(sims ? ' A física é recalculada no tempo novo, então pode balançar diferente.' : ''), 'info');
	},
	askPhaseShift() {
		if (!this.animation) return;
		this.openToolDialog({
			title: 'Deslocar fase do ciclo',
			text: 'Empurra a animação dos bones selecionados (ou de todos) dentro do loop, dando a volta no fim. Ex.: cauda e orelhas atrasadas, ou um lado do passo meio ciclo depois.',
			fields: [{ key: 'frames', label: 'Quadros (negativo adianta)', type: 'number', value: 2, step: 1 }],
			ok: 'Deslocar',
			run: (v) => this.phaseShift(Number(v.frames) || 0),
		});
	},
	phaseShift(frames) {
		const anim = this.animation;
		const L = anim && anim.length;
		if (!L || !frames) return;
		const d = frames / (anim.snapping || 24);
		const chans = this.cycleChannels();
		if (!chans.length) { this.flash('Nenhum keyframe para deslocar.'); return; }
		this.pushUndo('Deslocar fase');
		const wrap = (t) => ((t % L) + L) % L;
		for (const { animator, ch, kfs } of chans) {
			const prep = channelOf(kfs, anim.loop);
			const hasZero = kfs.some(k => Math.abs(k.time) < 1e-4);
			const moved = kfs.filter(k => !(hasZero && Math.abs(k.time - L) < 1e-4)).map(k => Object.assign({}, k, { time: round(wrap(k.time + d)) }));
			const edgeVal = sampleChannel(prep, wrap(-d)).map(round);
			const interp = (moved.find(k => k.interpolation === 'catmullrom') || moved[0]).interpolation;
			const list = moved.filter(k => k.time > 1e-4 && k.time < L - 1e-4);
			const seen = new Set();
			const uniq = list.filter(k => { const key = Math.round(k.time * 1e4); if (seen.has(key)) return false; seen.add(key); return true; });
			const edge = (t) => ({ uuid: uuid(), channel: ch, time: t, interpolation: interp, dataPoints: [{ x: edgeVal[0], y: edgeVal[1], z: edgeVal[2] }] });
			animator.keyframes = [...animator.keyframes.filter(k => k.channel !== ch), edge(0), ...uniq, edge(L)];
		}
		this.selectedKeyframes = [];
		this.refreshPose();
		this.flash('Fase deslocada ' + frames + ' quadro(s) em ' + chans.length + ' canal(is).', 'info');
	},

	// ======================= Limpar / Decimar / Suavizar =======================
	// Canais alvo: dos keyframes selecionados; senão dos bones selecionados; senão todos
	editChannels() {
		const anim = this.animation;
		if (!anim) return [];
		const sel = new Set(this.selectedKeyframes);
		const out = [];
		for (const animator of anim.animators) {
			const byCh = {};
			for (const k of animator.keyframes) (byCh[k.channel] = byCh[k.channel] || []).push(k);
			for (const ch in byCh) {
				const kfs = byCh[ch].sort((a, b) => a.time - b.time);
				if (!kfs.every(numericKf)) continue;
				const picked = sel.size ? kfs.filter(k => sel.has(k.uuid)) : null;
				if (sel.size && !picked.length) continue;
				if (!sel.size && this.selectedBones.length && !this.selectedBones.includes(animator.target)) continue;
				out.push({ animator, ch, kfs, picked });
			}
		}
		return out;
	},
	// Remove keyframes que a interpolação já reproduz (erro máximo < tol, em graus ou px)
	simplifyKeys(tol, label) {
		const chans = this.editChannels();
		if (!chans.length) { this.flash('Nenhum keyframe para simplificar.'); return 0; }
		this.pushUndo(label);
		const fps = (this.animation && this.animation.snapping) || 24;
		let removed = 0;
		for (const { animator, ch, kfs, picked } of chans) {
			const ref = channelOf(kfs, this.animation.loop);
			let list = kfs.slice();
			const can = picked ? new Set(picked.map(k => k.uuid)) : null;
			let changed = true;
			while (changed) {
				changed = false;
				for (let i = 1; i < list.length - 1; i++) {
					const k = list[i];
					if (can && !can.has(k.uuid)) continue;
					const trial = list.filter((_, j) => j !== i);
					const test = channelOf(trial, this.animation.loop);
					const t0 = list[i - 1].time, t1 = list[i + 1].time;
					let err = 0;
					for (let t = t0; t <= t1 + 1e-6; t += 1 / (fps * 2)) {
						const a = sampleChannel(ref, t), b = sampleChannel(test, t);
						err = Math.max(err, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
						if (err >= tol) break;
					}
					if (err < tol) { list = trial; removed++; changed = true; i--; }
				}
			}
			const keep = new Set(list.map(k => k.uuid));
			animator.keyframes = animator.keyframes.filter(k => k.channel !== ch || keep.has(k.uuid));
		}
		const alive = new Set(this.animation.animators.flatMap(a => a.keyframes.map(k => k.uuid)));
		this.selectedKeyframes = this.selectedKeyframes.filter(id => alive.has(id));
		this.refreshPose();
		return removed;
	},
	cleanChannels() {
		const n = this.simplifyKeys(0.01, 'Limpar canais');
		this.flash(n ? n + ' keyframe(s) redundante(s) removido(s) (o movimento não muda).' : 'Nenhum keyframe redundante.', 'info');
	},
	askDecimate() {
		this.openToolDialog({
			title: 'Decimar keyframes',
			text: 'Remove keyframes enquanto a curva se afastar menos que a tolerância (graus na rotação, px na posição). Vale para os keyframes selecionados, ou os bones selecionados, ou tudo.',
			fields: [{ key: 'tol', label: 'Tolerância', type: 'number', value: 0.5, step: 0.1, min: 0 }],
			ok: 'Decimar',
			run: (v) => { const n = this.simplifyKeys(Math.max(0.01, Number(v.tol) || 0.5), 'Decimar keyframes'); this.flash(n + ' keyframe(s) removido(s).', 'info'); },
		});
	},
	askSmooth() {
		if (!this.selectedKeyframes.length) { this.flash('Selecione os keyframes para suavizar.'); return; }
		this.openToolDialog({
			title: 'Suavizar keyframes',
			text: 'Aproxima cada keyframe selecionado da média dos vizinhos (tira tremidas e picos).',
			fields: [{ key: 's', label: 'Intensidade (0–1)', type: 'number', value: 0.5, step: 0.1, min: 0, max: 1 }, { key: 'passes', label: 'Passadas', type: 'number', value: 1, step: 1, min: 1, max: 10 }],
			ok: 'Suavizar',
			run: (v) => this.smoothKeys(Math.max(0, Math.min(1, Number(v.s))), Math.max(1, Math.round(Number(v.passes) || 1))),
		});
	},
	smoothKeys(s, passes = 1) {
		const chans = this.editChannels().filter(c => c.picked);
		if (!chans.length) return;
		this.pushUndo('Suavizar keyframes');
		let n = 0;
		for (let p = 0; p < passes; p++) {
			for (const { kfs, picked } of chans) {
				const vals = kfs.map(k => kfValues(k));
				const sel = new Set(picked.map(k => k.uuid));
				kfs.forEach((k, i) => {
					if (!sel.has(k.uuid) || i === 0 || i === kfs.length - 1) return;
					const v = vals[i].map((x, a) => round(x + s * ((vals[i - 1][a] + vals[i + 1][a]) / 2 - x)));
					k.dataPoints = [{ x: v[0], y: v[1], z: v[2] }];
					if (p === 0) n++;
				});
			}
		}
		this.refreshPose();
		this.flash(n + ' keyframe(s) suavizado(s).', 'info');
	},

	// ======================= Marcadores e intervalo de preview =======================
	addMarker() {
		if (!this.animation) { this.flash('Crie uma animação antes.'); return; }
		const t = this.snapTime(this.time);
		// M de novo no mesmo tempo: remove o marcador que já está ali
		const existing = (this.animation.markers || []).find(m => Math.abs(m.time - t) < 1e-4);
		if (existing) { this.removeMarker(existing.id); this.flash('Marcador "' + existing.name + '" removido.', 'info'); return; }
		this.pushUndo('Adicionar marcador');
		if (!this.animation.markers) this.$set(this.animation, 'markers', []);
		this.animation.markers.push({ id: uuid(), time: t, name: 'M' + (this.animation.markers.length + 1) });
		this.animation.markers.sort((a, b) => a.time - b.time);
	},
	moveMarker(id, time, start) {
		const m = this.markers.find(x => x.id === id);
		if (!m) return;
		if (start) this.pushUndo('Mover marcador');
		m.time = round(this.snapTime(Math.max(0, time)));
	},
	renameMarker(id) {
		const m = this.markers.find(x => x.id === id);
		if (!m) return;
		this.openToolDialog({
			title: 'Marcador em ' + m.time.toFixed(2) + 's',
			fields: [{ key: 'name', label: 'Nome', type: 'text', value: m.name }],
			ok: 'Salvar', extra: { label: 'Excluir', run: () => this.removeMarker(id) },
			run: (v) => { this.pushUndo('Renomear marcador'); m.name = String(v.name || '').slice(0, 40) || m.name; },
		});
	},
	removeMarker(id) {
		this.pushUndo('Excluir marcador');
		this.animation.markers = this.markers.filter(m => m.id !== id);
	},
	jumpMarker(dir) {
		const t = this.time;
		const list = this.markers.map(m => m.time).sort((a, b) => a - b);
		const next = dir > 0 ? list.find(x => x > t + 1e-4) : [...list].reverse().find(x => x < t - 1e-4);
		if (next !== undefined) this.seek(next);
	},
	setPreviewRange(start, end) {
		if (!this.animation) return;
		const a = Math.max(0, Math.min(start, end)), b = Math.max(start, end);
		if (b - a < 1e-3) { this.clearPreviewRange(); return; }
		this.$set(this.animation, 'previewRange', { start: round(this.snapTime(a)), end: round(this.snapTime(b)) });
	},
	previewFromSelection() {
		const list = this.selectedKeyframeObjects;
		if (list.length < 2) {
			// Sem keyframes: entre os dois marcadores em volta do ponteiro
			const ms = this.markers.map(m => m.time).sort((a, b) => a - b);
			const a = [...ms].reverse().find(x => x <= this.time + 1e-4), b = ms.find(x => x > this.time + 1e-4);
			if (a === undefined || b === undefined) { this.flash('Selecione 2+ keyframes (ou fique entre dois marcadores) para definir o intervalo.'); return; }
			this.setPreviewRange(a, b);
		} else this.setPreviewRange(Math.min(...list.map(e => e.kf.time)), Math.max(...list.map(e => e.kf.time)));
		if (this.animation.previewRange) this.flash('Intervalo de preview: ' + this.animation.previewRange.start.toFixed(2) + 's – ' + this.animation.previewRange.end.toFixed(2) + 's (Alt+P limpa).', 'info');
	},
	clearPreviewRange() {
		if (this.animation && this.animation.previewRange) this.$set(this.animation, 'previewRange', null);
	},

	// ======================= Validador (Minecraft / Bedrock) =======================
	runValidator() {
		if (!this.project) return;
		const items = [];
		const add = (level, text, extra = {}) => items.push(Object.assign({ level, text }, extra));
		// Nomes de bones repetidos
		const counts = {};
		for (const b of this.boneList) if (!b.locator) counts[b.name] = (counts[b.name] || 0) + 1;
		for (const n in counts) if (counts[n] > 1) add('erro', 'Há ' + counts[n] + ' bones chamados "' + n + '": no Bedrock as animações deles se misturam.');
		this.project.animations.forEach((anim, ai) => {
			const label = '"' + anim.name + '"';
			if (!/^animation\./.test(anim.name)) add('aviso', 'Animação ' + label + ': nomes no Bedrock costumam começar com "animation."', { anim: ai });
			let kcount = 0, beyond = 0, broken = 0, bez = 0;
			for (const a of anim.animators) for (const k of a.keyframes) {
				kcount++;
				if (anim.length && k.time > anim.length + 1e-4) beyond++;
				if (!k.dataPoints.length || k.dataPoints.some(p => [p.x, p.y, p.z].some(v => v === '' || v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))))) broken++;
				if (k.interpolation === 'bezier') bez++;
			}
			if (kcount && !(anim.length > 0)) add('aviso', 'Animação ' + label + ' tem keyframes mas duração 0.', { anim: ai });
			if (beyond) add('aviso', 'Animação ' + label + ': ' + beyond + ' keyframe(s) depois do fim (' + anim.length + 's) não tocam no jogo.', { anim: ai });
			if (broken) add('erro', 'Animação ' + label + ': ' + broken + ' keyframe(s) com valor vazio ou inválido.', { anim: ai });
			if (bez) add('info', 'Animação ' + label + ': ' + bez + ' keyframe(s) Bézier viram keyframes lineares no .animation.json (o .bbmodel guarda as curvas).', { anim: ai });
			const prep = prepareAnimation(anim);
			if (prep.molangCount) add('erro', 'Animação ' + label + ': ' + prep.molangCount + ' expressão(ões) Molang com erro.', { anim: ai });
			const mods = (anim.modifiers || []).filter(m => m.enabled);
			if (mods.length) add('info', 'Animação ' + label + ': ' + mods.length + ' modificador(es) ativo(s) serão cozinhados em keyframes ao exportar.', { anim: ai });
			// Loop que não fecha: valor no início ≠ valor no fim
			if (anim.loop === 'loop' && anim.length > 0) {
				for (const track of prep.tracks) {
					if (this.boneNames[track.target] === undefined) continue;
					for (const ch of CH3) {
						const c = track.channels[ch];
						if (!c || c.length < 2) continue;
						try {
							const a = sampleChannel(c, 0), b = sampleChannel(c, anim.length);
							const diff = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
							if (diff > 0.5) add('aviso', 'Loop ' + label + ' não fecha em ' + this.boneNames[track.target] + ' · ' + (CH_LABEL[ch] || ch) + ' (diferença ' + diff.toFixed(1) + '). Use "Fechar loop".', { anim: ai, bone: track.target, time: anim.length });
						} catch (e) { /* Molang */ }
					}
				}
			}
		});
		if (!this.project.animations.length) add('info', 'O projeto ainda não tem animações.');
		if (!items.some(i => i.level !== 'info')) add('ok', 'Nenhum problema encontrado para o Minecraft.');
		this.validatorItems = items;
		this.validatorOpen = true;
	},
	gotoValidatorItem(it) {
		if (it.anim !== undefined && it.anim !== this.activeAnimation) this.selectAnimation(it.anim);
		if (it.bone) this.select(it.bone);
		if (it.time !== undefined) this.seek(it.time);
	},

	// ======================= Biblioteca de poses =======================
	// Valores dos keyframes (sem modificadores) de cada bone no tempo atual, por NOME (vale entre modelos)
	captureBonePose(bones) {
		const p = ctx.prepared();
		const out = {};
		for (const b of bones) {
			const name = this.boneNames[b];
			if (name === undefined) continue;
			const track = p && p.tracks.find(t => t.target === b);
			const get = (ch, def) => { const c = track && track.channels[ch]; const v = c && sampleChannel(c, this.time); return v && v.every(Number.isFinite) ? v.map(round) : def; };
			out[name] = { rotation: get('rotation', [0, 0, 0]), position: get('position', [0, 0, 0]), scale: get('scale', [1, 1, 1]) };
		}
		return out;
	},
	poseThumbnail() {
		const v = vp();
		try {
			v.renderer.render(v.scene, v.camera);
			const src = v.renderer.domElement;
			const c = document.createElement('canvas');
			const h = 96, w = Math.round(h * src.width / src.height);
			c.width = 96; c.height = 96;
			c.getContext('2d').drawImage(src, (96 - w) / 2, 0, w, h);
			return c.toDataURL('image/jpeg', 0.8);
		} catch (e) { return ''; }
	},
	savePose(scope) {
		if (!this.project) return;
		const bones = this.selectedBones.filter(b => this.boneNames[b] !== undefined);
		const list = bones.length ? bones : this.boneList.filter(b => !b.locator).map(b => b.uuid);
		const pose = { id: uuid(), name: (bones.length === 1 ? this.boneNames[bones[0]] : 'Pose') + ' ' + ((scope === 'global' ? this.globalPoses : this.projectPoses).length + 1), thumb: this.poseThumbnail(), bones: this.captureBonePose(list) };
		if (scope === 'global') { this.globalPoses = [...this.globalPoses, pose]; this.saveGlobalPoses(); }
		else { if (!this.project.poses) this.$set(this.project, 'poses', []); this.project.poses.push(pose); }
		this.poseScope = scope;
		this.flash('Pose salva (' + Object.keys(pose.bones).length + ' bones).', 'info');
	},
	saveGlobalPoses() {
		try { localStorage.setItem(POSE_KEY, JSON.stringify(this.globalPoses)); } catch (e) { this.flash('Não foi possível salvar a biblioteca global.'); }
	},
	// Aplica a pose no tempo atual (keyframes); mirrored: troca left ↔ right e espelha os valores.
	// Com bones selecionados, só neles.
	applyPose(pose, mirrored) {
		if (!this.project) return;
		const byName = new Map(this.boneList.filter(b => !b.locator).map(b => [b.name, b.uuid]));
		const only = new Set(this.selectedBones);
		this.playing = false;
		this.pushUndo('Aplicar pose "' + pose.name + '"' + (mirrored ? ' (espelhada)' : ''));
		this.ensureAnimation();
		this.time = this.snapTime(this.time);
		let n = 0;
		for (const name in pose.bones) {
			const targetName = mirrored ? this.mirrorName(name) || name : name;
			const id = byName.get(targetName);
			if (!id || (only.size && !only.has(id))) continue;
			const vals = pose.bones[name];
			for (const ch of CH3) {
				const v = vals[ch];
				if (!v) continue;
				const isRest = ch === 'scale' ? v.every(x => x === 1) : v.every(x => x === 0);
				const animator = this.animation.animators.find(a => a.target === id);
				if (isRest && !(animator && animator.keyframes.some(k => k.channel === ch))) continue;
				this.setKeyframe(id, ch, this.time, mirrored ? this.mirrorValues(ch, v) : v.slice());
			}
			this.ensureTimelineBone(id);
			n++;
		}
		this.refreshPose();
		this.flash(n ? 'Pose aplicada em ' + n + ' bone(s).' : 'Nenhum bone deste modelo tem os nomes da pose.', n ? 'info' : undefined);
	},
	removePose(pose) {
		if (this.poseScope === 'global') { this.globalPoses = this.globalPoses.filter(p => p !== pose); this.saveGlobalPoses(); }
		else this.project.poses = this.projectPoses.filter(p => p !== pose);
	},
	renamePose(pose, name) {
		pose.name = String(name || '').slice(0, 40) || pose.name;
		if (this.poseScope === 'global') this.saveGlobalPoses();
	},
	copyPoseTo(pose, scope) {
		const copy = JSON.parse(JSON.stringify(pose));
		copy.id = uuid();
		if (scope === 'global') { this.globalPoses = [...this.globalPoses, copy]; this.saveGlobalPoses(); this.flash('Pose copiada para a biblioteca global (todos os modelos).', 'info'); }
		else { if (!this.project.poses) this.$set(this.project, 'poses', []); this.project.poses.push(copy); this.flash('Pose copiada para o projeto.', 'info'); }
	},

	// ======================= IK ↔ FK =======================
	// IK → FK: cozinha o IK em keyframes de rotação e desliga o modificador (a pose fica igual)
	ikToFK(mod) {
		this.bakeModifiers(mod);
	},
	// FK → IK: liga o IK com o alvo no pé (bone final) em cada keyframe da cadeia: a pose não salta
	fkToIK(mod) {
		if (!this.animation) { this.flash('Selecione uma animação.'); return; }
		const v = vp();
		const chain = new Set([mod.bone, ...this.chainBones(mod).map(b => b.uuid)]);
		const times = new Set([0, this.snapTime(this.time)]);
		for (const a of this.animation.animators) if (chain.has(a.target)) for (const k of a.keyframes) if (k.channel === 'rotation' || k.channel === 'position') times.add(round(k.time));
		this.playing = false;
		this.pushUndo('FK → IK');
		this.skipMirror(true);
		const was = mod.enabled;
		mod.enabled = false;
		v.syncLocators();
		const p = ctx.prepared();
		const end = v.objectsByUuid.get(mod.bone), loc = v.objectsByUuid.get(mod.target);
		const values = [];
		for (const t of [...times].sort((a, b) => a - b)) {
			applyAnimation(p, t, v);
			v.modelRoot.updateMatrixWorld(true);
			const world = end.localToWorld(ikEffectorLocal(v, mod, end));
			loc.position.copy(v.modelRoot.worldToLocal(world));
			values.push([t, this.poseValues(loc, 'position').map(round)]);
		}
		for (const [t, val] of values) this.setKeyframe(mod.target, 'position', t, val);
		this.releaseEndRotation(mod, [...times]);
		mod.enabled = true;
		v.syncLocators();
		this.refreshPose();
		this.flash('IK ligado: o alvo ganhou ' + values.length + ' keyframe(s) seguindo a pose FK' + (was ? '' : ' (o modificador estava desligado)') + '.', 'info');
	},

	// ======================= Caminho de movimento =======================
	toggleMotionPath() {
		this.showMotionPath = !this.showMotionPath;
		this.updateMotionPath();
		if (this.showMotionPath && !this.selectedBones.length) this.flash('Caminho de movimento: selecione os bones para ver a trajetória da ponta deles.', 'info');
	},
	updateMotionPath() {
		const v = vp();
		if (!v) return;
		const p = ctx.prepared();
		if (!this.showMotionPath || !p || !this.animation || !(this.animation.length > 0)) { v.setMotionPaths([]); return; }
		const bones = this.selectedBones.filter(b => this.boneNames[b] !== undefined).slice(0, 6);
		if (!bones.length) { v.setMotionPaths([]); return; }
		const fps = this.animation.snapping || 24;
		const L = this.animation.length;
		const steps = Math.min(400, Math.max(2, Math.round(L * fps)));
		const paths = bones.map(b => ({ bone: b, points: [], keys: [] }));
		const keyTimes = bones.map(b => {
			const a = this.animation.animators.find(x => x.target === b);
			return new Set(a ? a.keyframes.map(k => Math.round(k.time * fps)) : []);
		});
		for (let i = 0; i <= steps; i++) {
			const t = L * i / steps;
			applyAnimation(p, t, v);
			v.modelRoot.updateMatrixWorld(true);
			bones.forEach((b, k) => {
				const obj = v.objectsByUuid.get(b);
				if (!obj) return;
				paths[k].points.push(obj.localToWorld(limbTip(obj).clone()));
				if (keyTimes[k].has(Math.round(t * fps))) paths[k].keys.push(paths[k].points.length - 1);
			});
		}
		applyAnimation(p, this.time, v);
		v.setMotionPaths(paths.filter(x => x.points.length > 1));
	},

	// ======================= Referência (imagem/vídeo) no viewport =======================
	loadReference() {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = 'image/*,video/*';
		input.onchange = () => {
			const file = input.files && input.files[0];
			if (!file) return;
			this.setReferenceFile(file);
		};
		input.click();
	},
	setReferenceFile(file) {
		if (this.reference && this.reference.url) URL.revokeObjectURL(this.reference.url);
		const type = /^video\//.test(file.type) ? 'video' : 'image';
		this.reference = { url: URL.createObjectURL(file), type, name: file.name, opacity: 0.45, scale: 1, x: 0, y: 0, offset: 0, visible: true };
		this.flash('Referência carregada: ' + file.name + (type === 'video' ? ' (o vídeo segue a timeline; ajuste o deslocamento no painel).' : '.'), 'info');
		this.$nextTick(() => this.syncReferenceVideo());
	},
	removeReference() {
		if (this.reference && this.reference.url) URL.revokeObjectURL(this.reference.url);
		this.reference = null;
	},
	syncReferenceVideo() {
		const el = this.$refs.referenceVideo;
		if (!el || !this.reference || this.reference.type !== 'video') return;
		const t = Math.max(0, this.time + Number(this.reference.offset || 0));
		if (Math.abs(el.currentTime - t) > 0.01 && !el.seeking) el.currentTime = t;
	},

	// ======================= Vista ortográfica =======================
	toggleOrtho() {
		this.ortho = !this.ortho;
		vp().setOrtho(this.ortho);
		this.flash(this.ortho ? 'Vista ortográfica (sem perspectiva).' : 'Vista em perspectiva.', 'info');
	},

	// ======================= Diálogo genérico de ferramenta =======================
	openToolDialog(d) {
		this.toolDialog = Object.assign({ fields: [], ok: 'OK' }, d, { values: Object.fromEntries((d.fields || []).map(f => [f.key, f.value])) });
		this.$nextTick(() => { const el = document.querySelector('.tool-dialog input, .tool-dialog select'); if (el) { el.focus(); if (el.select) el.select(); } });
	},
	submitToolDialog() {
		const d = this.toolDialog;
		if (!d) return;
		this.toolDialog = null;
		// O step é só o passo das setas: qualquer valor vale, dentro dos limites (step 1 = inteiro; vazio = o inicial)
		for (const f of d.fields) {
			if (f.type !== 'number') continue;
			const x = d.values[f.key];
			let n = x === '' || x === null || !Number.isFinite(Number(x)) ? f.value : Number(x);
			if (f.step === 1) n = Math.round(n);
			d.values[f.key] = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, n));
		}
		d.run(d.values);
	},
	toolDialogExtra() {
		const d = this.toolDialog;
		this.toolDialog = null;
		if (d && d.extra) d.extra.run();
	},

	// ======================= Exportar vídeo / GIF =======================
	askExportVideo() {
		if (!this.animation) { this.flash('Selecione uma animação para exportar.'); return; }
		const range = this.animation.previewRange;
		this.openToolDialog({
			title: 'Exportar vídeo da animação',
			text: 'Grava o viewport como está (câmera atual). O gizmo, a grade e os ajudantes podem ser escondidos.',
			fields: [
				{ key: 'format', label: 'Formato', type: 'select', value: 'gif', options: [['gif', 'GIF animado'], ['webm', 'Vídeo WebM']] },
				{ key: 'width', label: 'Largura (px)', type: 'number', value: 480, step: 16, min: 64, max: 1920 },
				{ key: 'fps', label: 'Quadros por segundo', type: 'number', value: Math.min(30, this.animation.snapping || 24), step: 1, min: 5, max: 60 },
				{ key: 'loops', label: 'Repetições', type: 'number', value: 1, step: 1, min: 1, max: 10 },
				{ key: 'range', label: 'Trecho', type: 'select', value: range ? 'preview' : 'all', options: [['all', 'Animação inteira'], ...(range ? [['preview', 'Intervalo de preview']] : [])] },
				{ key: 'clean', label: 'Esconder grade, gizmo e ajudantes', type: 'checkbox', value: true },
			],
			ok: 'Exportar…',
			run: (v) => this.exportVideo(v),
		});
	},
	async exportVideo(opts) {
		const v = vp(), anim = this.animation;
		const fps = Math.max(5, Math.min(60, Number(opts.fps) || 24));
		const range = opts.range === 'preview' && anim.previewRange ? anim.previewRange : { start: 0, end: anim.length || 1 };
		const dur = Math.max(1 / fps, range.end - range.start);
		const frames = Math.max(1, Math.round(dur * fps)) * Math.max(1, Number(opts.loops) || 1);
		const base = (this.project.path || this.project.name).replace(/(\.geo)?\.(abmodel|bbmodel|json)$/i, '') + '_' + anim.name.replace(/^animation\./, '').replace(/[^\w.-]+/g, '_');
		const format = opts.format === 'webm' ? 'webm' : 'gif';
		const target = await ctx.bridge.saveDialog(base + '.' + format, format);
		if (!target) return;
		const src = v.renderer.domElement;
		const W = Math.max(64, Math.round((Number(opts.width) || 480) / 2) * 2), H = Math.max(2, Math.round(W * src.height / src.width / 2) * 2);
		const canvas = document.createElement('canvas');
		canvas.width = W; canvas.height = H;
		const g = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
		const time = this.time, wasPlaying = this.playing;
		this.playing = false;
		const hidden = opts.clean ? v.hideHelpers() : null;
		this.exportProgress = { done: 0, total: frames };
		const p = ctx.prepared();
		const renderFrame = (i) => {
			const t = range.start + (i % Math.round(dur * fps)) / fps;
			applyAnimation(p, t, v);
			v.renderer.render(v.scene, v.camera);
			g.drawImage(src, 0, 0, W, H);
		};
		try {
			let bytes;
			if (format === 'gif') {
				const images = [];
				for (let i = 0; i < frames; i++) {
					renderFrame(i);
					images.push(g.getImageData(0, 0, W, H).data);
					this.exportProgress = { done: i + 1, total: frames };
					if (i % 4 === 0) await new Promise(r => setTimeout(r, 0));
				}
				bytes = encodeGif(images, W, H, Math.round(100 / fps));
			} else {
				const stream = canvas.captureStream(0);
				const track = stream.getVideoTracks()[0];
				const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 6e6 });
				const chunks = [];
				rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
				const stopped = new Promise(r => { rec.onstop = r; });
				rec.start();
				const t0 = performance.now();
				for (let i = 0; i < frames; i++) {
					renderFrame(i);
					track.requestFrame();
					this.exportProgress = { done: i + 1, total: frames };
					const wait = t0 + (i + 1) * 1000 / fps - performance.now();
					await new Promise(r => setTimeout(r, Math.max(0, wait)));
				}
				rec.stop();
				await stopped;
				bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
			}
			let bin = '';
			for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
			const saved = await ctx.bridge.saveBinary(target, btoa(bin));
			this.flash('Exportado: ' + saved.name + ' (' + frames + ' quadros, ' + W + '×' + H + ', ' + Math.round(bytes.length / 1024) + ' KB).', 'info');
		} catch (err) {
			console.error(err);
			this.flash('Erro ao exportar o vídeo: ' + (err.message || err));
		} finally {
			if (hidden) v.restoreHelpers(hidden);
			this.exportProgress = null;
			this.time = time;
			this.playing = wasPlaying;
			this.refreshPose();
		}
	},

	// ======================= Importar animações de outro modelo (retarget) =======================
	async importFromModel() {
		if (!this.project) { this.flash('Abra o modelo que vai receber as animações.'); return; }
		const file = await ctx.bridge.pickModel();
		if (file) await this.prepareRetarget(file);
	},
	// Lê o modelo de origem e abre a janela de correspondência de bones
	async prepareRetarget(file) {
		let src;
		try { src = await loadModelFile(file, ctx.bridge); } catch (err) { this.flash('Não foi possível ler ' + file.name + ': ' + (err.message || err)); return; }
		let animations = [], names = new Map();
		if (src.kind === 'bedrock_animations') {
			// .animation.json: bones pelo nome
			for (const [name, a] of Object.entries((src.json && src.json.animations) || {})) {
				animations.push({ name, bedrock: a, bones: Object.keys(a.bones || {}) });
			}
		} else {
			const walk = (nodes) => (nodes || []).forEach(n => { if (n.kind === 'group') { names.set(n.uuid, n.name); walk(n.children); } });
			walk(src.outliner);
			animations = (src.animations || []).map(a => ({ name: a.name, anim: a, bones: [...new Set(a.animators.map(x => names.get(x.target) || x.name).filter(Boolean))] }));
		}
		animations = animations.filter(a => a.bones.length);
		if (!animations.length) { this.flash(file.name + ' não tem animações de bones.'); return; }
		const sourceBones = [...new Set(animations.flatMap(a => a.bones))].sort();
		const targets = this.boneList.filter(b => !b.locator);
		// Primeiro os nomes iguais; depois os parecidos, sem repetir um bone de destino
		const map = {}, used = new Set();
		for (const s of sourceBones) { const id = this.guessBone(s, targets, true); map[s] = id; if (id) used.add(id); }
		for (const s of sourceBones) if (!map[s]) { const id = this.guessBone(s, targets.filter(t => !used.has(t.uuid))); map[s] = id; if (id) used.add(id); }
		this.retarget = { file: file.name, animations: animations.map(a => Object.assign(a, { on: true })), sourceBones, map, names };
	},
	// Bone deste modelo com o nome mais parecido (igual, sem _/./-, ou com a maior parte em comum)
	guessBone(name, targets, exactOnly) {
		const simple = (s) => norm(s).replace(/[^a-z0-9]/g, '');
		const exact = targets.find(t => t.name === name) || targets.find(t => norm(t.name) === norm(name)) || targets.find(t => simple(t.name) === simple(name));
		if (exact) return exact.uuid;
		if (exactOnly) return '';
		const a = simple(name);
		let best = null, score = 0;
		for (const t of targets) {
			const b = simple(t.name);
			// maior trecho em comum
			let common = 0;
			for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) { let k = 0; while (a[i + k] && a[i + k] === b[j + k]) k++; if (k > common) common = k; }
			const s = common / Math.max(a.length, b.length);
			if (s > score) { score = s; best = t.uuid; }
		}
		return score >= 0.6 ? best : '';
	},
	applyRetarget() {
		const r = this.retarget;
		if (!r) return;
		const chosen = r.animations.filter(a => a.on);
		if (!chosen.length) { this.flash('Marque ao menos uma animação.'); return; }
		this.pushUndo('Importar animações de ' + r.file);
		let n = 0;
		for (const item of chosen) {
			let anim;
			if (item.bedrock) {
				// Renomeia os bones do .animation.json para os deste modelo e usa o importador do Bedrock
				const bones = {};
				for (const [name, data] of Object.entries(item.bedrock.bones || {})) { const id = r.map[name]; if (id) bones[this.boneNames[id]] = data; }
				const json = { format_version: '1.8.0', animations: { [item.name]: Object.assign({}, item.bedrock, { bones }) } };
				anim = ctx.parseBedrock(json, this.project).animations[0];
				if (!anim) continue;
			} else {
				anim = JSON.parse(JSON.stringify(item.anim));
				anim.uuid = uuid();
				// Dois bones de origem no mesmo destino: fica o primeiro
				const taken = new Set();
				anim.animators = anim.animators.map(a => {
					const id = r.map[r.names.get(a.target) || a.name];
					if (!id || taken.has(id)) return null;
					taken.add(id);
					return Object.assign(a, { target: id, name: this.boneNames[id] });
				}).filter(Boolean);
				for (const a of anim.animators) for (const k of a.keyframes) k.uuid = uuid();
			}
			delete anim.path; // o arquivo de animações é o do outro modelo
			delete anim.saved;
			anim.modifiers = this.inheritedIK(true);
			let name = anim.name;
			while (this.project.animations.some(a => a.name === name)) name = anim.name + ' (importada' + (name === anim.name ? '' : ' 2') + ')';
			anim.name = name;
			this.project.animations.push(anim);
			n++;
		}
		this.retarget = null;
		this.selectAnimation(this.project.animations.length - 1);
		this.flash(n + ' animação(ões) importada(s) de ' + r.file + '.', 'info');
	},

	// ======================= Gerador de ciclos =======================
	// Papéis dos bones descobertos pelos nomes (perna/braço, esquerda/direita, frente/trás...)
	detectRoles() {
		const bones = this.boneList.filter(b => !b.locator);
		const side = (n) => /(^|[^a-z])(l|left|esq)([^a-z]|$)|left|esquerd|(^|[a-z0-9])L$|_l$|\.l$/i.test(n) ? 'L' : /(^|[^a-z])(r|right|dir)([^a-z]|$)|right|direit|(^|[a-z0-9])R$|_r$|\.r$/i.test(n) ? 'R' : null;
		const depth = (b) => this.ancestorsOf(b.uuid).length;
		const find = (re, s, extra) => {
			const list = bones.filter(b => re.test(b.name) && (!s || side(b.name) === s) && (!extra || extra(b.name)));
			// o mais alto na hierarquia (coxa, não o pé)
			list.sort((a, b) => depth(a) - depth(b));
			return list[0] ? list[0].uuid : '';
		};
		const leg = /leg|thigh|perna|coxa|foot|pe$/i, arm = /arm|braco|hand|mao/i, wing = /wing|asa/i;
		const front = (n) => /front|fore|frente|dianteir|arm/i.test(n), back = (n) => /back|hind|rear|tras|traseir/i.test(n);
		// raiz: o bone mais alto (gira o modelo inteiro)
		const top = bones.slice().sort((a, b) => depth(a) - depth(b))[0];
		return {
			legL: find(leg, 'L', n => !front(n) || back(n)), legR: find(leg, 'R', n => !front(n) || back(n)),
			armL: find(arm, 'L') || find(leg, 'L', front), armR: find(arm, 'R') || find(leg, 'R', front),
			wingL: find(wing, 'L'), wingR: find(wing, 'R'),
			body: find(/body|torso|chest|waist|corpo|tronco|hips|pelvis/i) || find(/root/i), head: find(/head|cabeca/i), tail: find(/tail|cauda|rabo/i),
			root: find(/^root$|^main$|^all$|^base$|^bone$/i) || (top ? top.uuid : ''),
		};
	},
	askGenerateCycle(type) {
		if (!this.project) return;
		const roles = this.detectRoles();
		const preset = ANIM_PRESETS.find(p => p.id === type) || ANIM_PRESETS[0];
		const opts = [['', '(nenhum)'], ...this.boneList.filter(b => !b.locator).map(b => [b.uuid, b.name])];
		const role = (key, label) => ({ key, label, type: 'select', value: roles[key], options: opts });
		this.openToolDialog({
			title: type ? 'Animação pronta: ' + preset.label : 'Gerar animação',
			text: (type ? preset.desc + ' ' : 'Cria uma animação nova como ponto de partida. ') + 'Os bones foram escolhidos pelos nomes; confira. Em quadrúpedes, "Braço" = pata da frente. Se algum movimento sair invertido, é o eixo do modelo: ajuste a amplitude para negativo.',
			fields: [
				{ key: 'type', label: 'Tipo', type: 'select', value: preset.id, options: ANIM_PRESETS.map(p => [p.id, p.label]) },
				{ key: 'quad', label: 'Quadrúpede (passo em diagonal)', type: 'checkbox', value: !!(roles.legL && roles.armL && !/arm/i.test(this.boneNames[roles.armL] || '')) },
				{ key: 'length', label: 'Duração (s) · 0 = padrão do tipo', type: 'number', value: 0, step: 0.1, min: 0 },
				{ key: 'amp', label: 'Amplitude (graus)', type: 'number', value: 30, step: 5 },
				{ key: 'bounce', label: 'Sobe e desce do corpo (px)', type: 'number', value: 0.5, step: 0.1, min: 0 },
				role('legL', 'Perna esquerda'), role('legR', 'Perna direita'), role('armL', 'Braço esquerdo'), role('armR', 'Braço direito'),
				role('wingL', 'Asa esquerda'), role('wingR', 'Asa direita'),
				role('body', 'Corpo'), role('head', 'Cabeça'), role('tail', 'Cauda'), role('root', 'Raiz (modelo inteiro)'),
			],
			ok: 'Criar animação',
			run: (v) => this.generateCycle(v),
		});
	},
	generateCycle(o) {
		const type = o.type;
		const P = ANIM_PRESETS.find(p => p.id === type) || ANIM_PRESETS[0];
		const L = Number(o.length) > 0 ? Math.max(0.1, Number(o.length)) : P.length;
		const A = (Number.isFinite(Number(o.amp)) ? Number(o.amp) : 30) * (type === 'run' ? 1.5 : 1);
		const B = Math.max(0, Number(o.bounce) || 0) * (type === 'run' ? 2 : 1);
		this.playing = false;
		this.pushUndo('Criar animação ' + P.label);
		const name = 'animation.' + (this.project.name || 'model').toLowerCase().replace(/[^\w]+/g, '_') + '.' + type;
		let finalName = name, i = 2;
		while (this.project.animations.some(a => a.name === finalName)) finalName = name + '_' + i++;
		const anim = { uuid: uuid(), name: finalName, loop: P.loop, length: round(L), snapping: 24, animators: [], modifiers: this.inheritedIK(true) };
		// keys: [[fração do tempo, [x, y, z]], ...]
		const put = (bone, ch, keys, interp = 'catmullrom') => {
			if (!bone) return;
			let a = anim.animators.find(x => x.target === bone);
			if (!a) { a = { target: bone, name: this.boneNames[bone], keyframes: [] }; anim.animators.push(a); }
			for (const [s, raw] of keys) {
				const v = raw.map(round);
				a.keyframes.push({ uuid: uuid(), channel: ch, time: round(s * L), interpolation: interp, dataPoints: [{ x: v[0], y: v[1], z: v[2] }] });
			}
		};
		const wave = (fn, n = 4) => Array.from({ length: n + 1 }, (_, k) => [k / n, fn(k / n)]);
		const sin = (s, ph = 0) => Math.sin(2 * Math.PI * s + ph);
		const ease = (s) => (1 - Math.cos(2 * Math.PI * s)) / 2;
		const z3 = [0, 0, 0];
		const arms = o.armL || o.armR;
		switch (type) {
			case 'idle':
				put(o.body, 'position', wave(s => [0, B * 0.6 * ease(s), 0], 2));
				put(o.head, 'rotation', wave(s => [-A / 15 * ease(s), 0, 0], 2));
				put(o.armL, 'rotation', wave(s => [0, 0, -A / 15 * ease(s)], 2));
				put(o.armR, 'rotation', wave(s => [0, 0, A / 15 * ease(s)], 2));
				put(o.tail, 'rotation', wave(s => [0, A / 5 * sin(s), 0]));
				break;
			case 'walk': case 'run': {
				const quad = !!o.quad, k = quad ? 1 : 0.6;
				put(o.legL, 'rotation', wave(s => [A * sin(s), 0, 0]));
				put(o.legR, 'rotation', wave(s => [-A * sin(s), 0, 0]));
				// Bípede: braços opostos às pernas; quadrúpede: diagonal (pata da frente esquerda com a de trás direita)
				put(o.armL, 'rotation', wave(s => [-k * A * sin(s), 0, 0]));
				put(o.armR, 'rotation', wave(s => [k * A * sin(s), 0, 0]));
				put(o.body, 'position', wave(s => [0, B * Math.abs(sin(s)) - B / 2, 0]));
				put(o.head, 'rotation', wave(s => [A * 0.08 * Math.cos(4 * Math.PI * s), 0, 0]));
				put(o.tail, 'rotation', wave(s => [0, A * 0.4 * sin(s, Math.PI / 2), 0]));
				put(o.wingL, 'rotation', wave(s => [0, 0, A * 0.15 * sin(s)]));
				put(o.wingR, 'rotation', wave(s => [0, 0, -A * 0.15 * sin(s)]));
				break;
			}
			case 'look':
				put(o.head, 'rotation', [[0, z3], [0.2, [0, A * 1.2, 0]], [0.42, [0, A * 1.2, 0]], [0.6, [-A / 6, -A * 1.2, 0]], [0.82, [-A / 6, -A * 1.2, 0]], [1, z3]]);
				put(o.body, 'rotation', [[0, z3], [0.2, [0, A * 0.2, 0]], [0.42, [0, A * 0.2, 0]], [0.6, [0, -A * 0.2, 0]], [0.82, [0, -A * 0.2, 0]], [1, z3]]);
				put(o.tail, 'rotation', wave(s => [0, A / 5 * sin(s), 0]));
				break;
			case 'jump': {
				const yb = Math.max(B, 0.5);
				put(o.body || o.root, 'position', [[0, z3], [0.2, [0, -yb * 2, 0]], [0.45, [0, yb * 10, 0]], [0.7, z3], [0.8, [0, -yb * 1.5, 0]], [1, z3]]);
				const legKeys = [[0, z3], [0.2, [-A * 0.6, 0, 0]], [0.45, [A * 0.4, 0, 0]], [0.7, z3], [0.8, [-A * 0.4, 0, 0]], [1, z3]];
				put(o.legL, 'rotation', legKeys); put(o.legR, 'rotation', legKeys);
				put(o.armL, 'rotation', [[0, z3], [0.2, [A * 0.8, 0, 0]], [0.45, [-A * 2.5, 0, -A * 0.3]], [0.7, [-A * 0.4, 0, 0]], [1, z3]]);
				put(o.armR, 'rotation', [[0, z3], [0.2, [A * 0.8, 0, 0]], [0.45, [-A * 2.5, 0, A * 0.3]], [0.7, [-A * 0.4, 0, 0]], [1, z3]]);
				put(o.head, 'rotation', [[0, z3], [0.2, [A * 0.3, 0, 0]], [0.45, [-A * 0.3, 0, 0]], [1, z3]]);
				put(o.tail, 'rotation', [[0, z3], [0.2, [-A * 0.5, 0, 0]], [0.45, [A * 0.8, 0, 0]], [1, z3]]);
				put(o.wingL, 'rotation', [[0, z3], [0.45, [0, 0, A * 2]], [1, z3]]);
				put(o.wingR, 'rotation', [[0, z3], [0.45, [0, 0, -A * 2]], [1, z3]]);
				break;
			}
			case 'attack':
				if (o.armR) {
					put(o.armR, 'rotation', [[0, z3], [0.3, [-A * 3.5, 0, -A * 0.3]], [0.45, [A * 1.2, 0, 0]], [0.7, [A * 0.8, 0, 0]], [1, z3]]);
					put(o.body, 'rotation', [[0, z3], [0.3, [0, A * 0.6, 0]], [0.45, [0, -A * 0.8, 0]], [1, z3]]);
				}
				// Sem braço (ou quadrúpede): bote com a cabeça
				put(o.head, 'rotation', arms && !o.quad ? [[0, z3], [0.3, [-A * 0.2, 0, 0]], [0.45, [A * 0.3, 0, 0]], [1, z3]] : [[0, z3], [0.3, [-A * 1.2, 0, 0]], [0.45, [A * 1, 0, 0]], [0.7, [A * 0.6, 0, 0]], [1, z3]]);
				if (!o.armR || o.quad) put(o.body, 'position', [[0, z3], [0.3, [0, 0, -1.5]], [0.45, [0, 0, 2]], [1, z3]]);
				break;
			case 'hurt':
				put(o.body || o.root, 'rotation', [[0, z3], [0.2, [-A * 0.6, 0, A * 0.15]], [1, z3]], 'linear');
				put(o.head, 'rotation', [[0, z3], [0.2, [-A * 0.6, 0, 0]], [1, z3]], 'linear');
				put(o.armL, 'rotation', [[0, z3], [0.2, [-A * 0.6, 0, -A * 0.5]], [1, z3]], 'linear');
				put(o.armR, 'rotation', [[0, z3], [0.2, [-A * 0.6, 0, A * 0.5]], [1, z3]], 'linear');
				put(o.tail, 'rotation', [[0, z3], [0.2, [A * 0.8, 0, 0]], [1, z3]], 'linear');
				break;
			case 'death':
				put(o.root || o.body, 'rotation', [[0, z3], [0.15, [0, 0, -A * 0.3]], [0.6, [0, 0, 95]], [0.75, [0, 0, 87]], [1, [0, 0, 90]]]);
				put(o.legL, 'rotation', [[0, z3], [0.6, [A * 0.5, 0, 0]], [1, [A * 0.4, 0, 0]]]);
				put(o.legR, 'rotation', [[0, z3], [0.6, [-A * 0.3, 0, 0]], [1, [-A * 0.2, 0, 0]]]);
				put(o.armL, 'rotation', [[0, z3], [0.6, [-A * 1.2, 0, 0]], [1, [-A, 0, 0]]]);
				put(o.armR, 'rotation', [[0, z3], [0.6, [A * 0.6, 0, 0]], [1, [A * 0.5, 0, 0]]]);
				put(o.head, 'rotation', [[0, z3], [0.6, [A * 0.6, 0, 0]], [1, [A * 0.7, 0, 0]]]);
				put(o.tail, 'rotation', [[0, z3], [0.6, [A, 0, 0]], [1, [A * 0.9, 0, 0]]]);
				break;
			case 'fly': {
				// asas (ou braços, sem asas) batendo; corpo sobe quando as asas descem
				const wl = o.wingL || o.armL, wr = o.wingR || o.armR;
				put(wl, 'rotation', wave(s => [0, 0, A * 1.5 * sin(s)], 8));
				put(wr, 'rotation', wave(s => [0, 0, -A * 1.5 * sin(s)], 8));
				put(o.body || o.root, 'position', wave(s => [0, -B * 1.5 * sin(s), 0], 8));
				put(o.tail, 'rotation', wave(s => [A * 0.3 * sin(s, Math.PI / 2), 0, 0], 8));
				const legKeys = [[0, [A * 0.6, 0, 0]], [1, [A * 0.6, 0, 0]]];
				put(o.legL, 'rotation', legKeys); put(o.legR, 'rotation', legKeys);
				break;
			}
			case 'wag':
				put(o.tail, 'rotation', wave(s => [0, A * 1.2 * sin(s), 0], 8));
				put(o.body, 'rotation', wave(s => [0, -A * 0.1 * sin(s), 0], 8));
				break;
		}
		if (!anim.animators.length) { this.flash('Nenhum dos bones que esse tipo usa foi escolhido.'); this.undo(); ctx.dropRedo(); return; }
		this.project.animations.push(anim);
		this.selectAnimation(this.project.animations.length - 1);
		this.flash('"' + finalName + '" criada com ' + anim.animators.length + ' bone(s). Ajuste amplitudes e sentido (os eixos variam por modelo).', 'info');
	},

	// ======================= Animation controller do Bedrock =======================
	askController() {
		if (!this.project || !this.project.animations.length) { this.flash('O projeto não tem animações.'); return; }
		const short = (n) => n.replace(/^animation\.[^.]*\./, '').replace(/^animation\./, '');
		const guess = (n) => /idle|parad/i.test(n) ? 'default' : /walk|move|run|andar|corr/i.test(n) ? 'q.modified_move_speed > 0.1' : /attack|ataq/i.test(n) ? 'v.attack_time > 0' : /hurt|dano/i.test(n) ? 'q.hurt_time > 0' : /death|die|morr/i.test(n) ? '!q.is_alive' : '';
		this.openToolDialog({
			title: 'Gerar animation controller',
			text: 'Um estado por animação marcada. O estado "default" é o inicial; os outros entram quando a condição Molang é verdadeira e voltam quando deixa de ser. Deixe vazio para não incluir.',
			fields: this.project.animations.map((a, i) => ({ key: 'c' + i, label: short(a.name), type: 'text', value: guess(a.name) || (i === 0 ? 'default' : '') })),
			ok: 'Exportar…',
			run: (v) => this.exportController(v),
		});
	},
	async exportController(v) {
		const short = (n) => n.replace(/^animation\.[^.]*\./, '').replace(/^animation\./, '');
		const states = this.project.animations.map((a, i) => ({ anim: a, key: short(a.name).replace(/[^\w]+/g, '_'), cond: String(v['c' + i] || '').trim() })).filter(s => s.cond);
		if (!states.length) { this.flash('Nenhuma animação com condição.'); return; }
		let def = states.find(s => s.cond === 'default') || states[0];
		const model = (this.project.name || 'model').toLowerCase().replace(/[^\w]+/g, '_');
		const ctrl = { initial_state: 'default', states: {} };
		ctrl.states.default = { animations: [def.key], transitions: states.filter(s => s !== def).map(s => ({ [s.key]: s.cond })), blend_transition: 0.2 };
		for (const s of states) {
			if (s === def) continue;
			ctrl.states[s.key] = { animations: [s.key], transitions: [{ default: '!(' + s.cond + ')' }], blend_transition: 0.2 };
		}
		const out = { format_version: '1.10.0', animation_controllers: { ['controller.animation.' + model + '.main']: ctrl } };
		const base = (this.project.path || this.project.name).replace(/(\.geo)?\.(abmodel|bbmodel|json)$/i, '');
		const target = await ctx.bridge.saveDialog(base + '.animation_controllers.json', 'controller');
		if (!target) return;
		try {
			const saved = await ctx.bridge.saveFile(target.replace(/(\.animation_controllers)?\.json$/i, '') + '.animation_controllers.json', JSON.stringify(out, null, '\t'));
			const list = states.map(s => '"' + s.key + '": "' + s.anim.name + '"').join(', ');
			this.flash('Controller salvo em ' + saved.name + '. No client entity, declare as animações { ' + list + ' } e "controller.animation.' + model + '.main".', 'info');
		} catch (err) { this.flash('Erro ao salvar: ' + (err.message || err)); }
	},
};

// ======================= Inverter trecho, bones fixos, camada aditiva, transição, disco, recuperação =======================
Object.assign(toolMethods, {
	// Inverte no tempo os keyframes selecionados (cada canal dentro do próprio trecho): "abrir" vira "fechar"
	reverseKeys() {
		const list = this.selectedKeyframeObjects;
		if (list.length < 2) { this.flash('Selecione 2 ou mais keyframes para inverter o trecho.'); return; }
		this.pushUndo('Inverter trecho');
		const groups = new Map();
		for (const { kf, animator } of list) {
			const key = animator.target + '|' + kf.channel;
			if (!groups.has(key)) groups.set(key, { animator, ch: kf.channel, kfs: [] });
			groups.get(key).kfs.push(kf);
		}
		const all = list.map(e => e.kf.time);
		const lo = Math.min(...all), hi = Math.max(...all);
		let n = 0;
		for (const { animator, ch, kfs } of groups.values()) {
			if (kfs.length < 2) continue;
			kfs.sort((a, b) => a.time - b.time);
			// A interpolação de cada trecho vai junto com ele: gira uma posição
			const interps = kfs.map(k => k.interpolation);
			kfs.forEach((k, j) => {
				k.time = round(lo + hi - k.time);
				k.interpolation = interps[(j - 1 + kfs.length) % kfs.length];
				if (k.dataPoints.length > 1) k.dataPoints.reverse(); // pre/post trocam
				if (k.bezier) { const b = k.bezier; k.bezier = { lt: b.rt.map(x => -x), lv: b.rv.slice(), rt: b.lt.map(x => -x), rv: b.lv.slice() }; }
			});
			// Keyframe não selecionado no mesmo tempo de um invertido: sai
			const moved = new Set(kfs);
			animator.keyframes = animator.keyframes.filter(k => moved.has(k) || k.channel !== ch || !kfs.some(m => Math.abs(m.time - k.time) < 1e-4));
			n += kfs.length;
		}
		this.refreshPose();
		this.flash(n ? n + ' keyframe(s) invertidos entre ' + lo.toFixed(2) + 's e ' + hi.toFixed(2) + 's.' : 'Selecione 2+ keyframes do mesmo canal.', 'info');
	},

	// Bones fixos no topo da timeline
	isPinned(id) { return this.pinnedBones.includes(id); },
	togglePin(id) {
		if (!this.project) return;
		if (!this.project.pinnedBones) this.$set(this.project, 'pinnedBones', []);
		const list = this.project.pinnedBones;
		const i = list.indexOf(id);
		if (i >= 0) list.splice(i, 1); else { list.push(id); this.ensureTimelineBone(id); }
	},
	togglePinSelected() {
		const bones = this.selectedBones.filter(b => this.boneNames[b] !== undefined);
		if (!bones.length) { this.flash('Selecione os bones para fixar no topo da timeline.'); return; }
		const pin = !bones.every(b => this.isPinned(b));
		for (const b of bones) if (this.isPinned(b) !== pin) this.togglePin(b);
		this.flash(pin ? bones.length + ' bone(s) fixado(s) no topo da timeline.' : 'Bone(s) soltos do topo da timeline.', 'info');
	},

	// Camada de ajuste: animação nova que toca por cima da base (valores somados). O gizmo grava só a
	// diferença; "Achatar" soma tudo na base e apaga a camada.
	createAdditiveLayer() {
		const base = this.animation;
		if (!base) { this.flash('Selecione a animação base.'); return; }
		if (base.additiveOf) { this.flash('Esta já é uma camada de ajuste. Selecione a animação base.'); return; }
		this.pushUndo('Criar camada de ajuste');
		let name = base.name + '_ajuste', i = 2;
		while (this.project.animations.some(a => a.name === name)) name = base.name + '_ajuste' + i++;
		const layer = { uuid: uuid(), name, loop: base.loop, length: base.length, snapping: base.snapping || 24, animators: [], modifiers: [], additiveOf: base.uuid };
		const idx = this.project.animations.indexOf(base);
		this.project.animations.splice(idx + 1, 0, layer);
		this.selectAnimation(idx + 1);
		this.flash('Camada de ajuste criada: "' + base.name + '" toca por baixo e o que você animar aqui é somado por cima, sem mexer nos keyframes da base. Use "Achatar na base" quando terminar.', 'info');
	},
	// Valor da base no tempo atual (para o gizmo gravar só a diferença)
	additiveBaseValue(boneUuid, channel) {
		const base = this.additiveBase;
		const p = ctx.prepared();
		if (!base || !p || !p.layers || this.layersOff) return null;
		const layer = p.layers.find(l => l.prepared.animation === base);
		if (!layer) return null;
		const track = layer.prepared.tracks.find(t => t.target === boneUuid);
		const c = track && track.channels[channel];
		if (!c) return null;
		const len = layer.length || 0;
		const t = len <= 0 ? 0 : layer.loop === 'loop' ? this.time % len : Math.min(this.time, len);
		const v = sampleChannel(c, t);
		return v && v.every(Number.isFinite) ? v : null;
	},
	flattenLayer() {
		const layer = this.animation, base = this.additiveBase;
		if (!layer || !base) return;
		this.playing = false;
		this.pushUndo('Achatar camada de ajuste');
		this.skipMirror(true);
		let n = 0;
		for (const la of layer.animators) {
			if (this.boneNames[la.target] === undefined) continue;
			let ba = base.animators.find(a => a.target === la.target);
			if (!ba) { ba = { target: la.target, name: la.name, keyframes: [] }; base.animators.push(ba); }
			for (const ch of CH3) {
				const lk = la.keyframes.filter(k => k.channel === ch && numericKf(k)).sort((a, b) => a.time - b.time);
				if (!lk.length) continue;
				const bk = ba.keyframes.filter(k => k.channel === ch).sort((a, b) => a.time - b.time);
				if (bk.length && !bk.every(numericKf)) continue; // base com Molang: não mistura
				const lc = channelOf(lk), bc = bk.length ? channelOf(bk) : null;
				const times = [...new Set([...lk, ...bk].map(k => round(k.time)))].sort((a, b) => a - b);
				const values = times.map(t => {
					const a = bc ? sampleChannel(bc, t) : (ch === 'scale' ? [1, 1, 1] : [0, 0, 0]);
					const b = sampleChannel(lc, t);
					return a.map((v, i) => round(ch === 'scale' ? v * b[i] : v + b[i]));
				});
				times.forEach((t, i) => {
					const v = values[i];
					const at = ba.keyframes.find(k => k.channel === ch && Math.abs(k.time - t) < 1e-4);
					const point = { x: v[0], y: v[1], z: v[2] };
					if (at) at.dataPoints = [point];
					else {
						const src = lk.find(k => Math.abs(k.time - t) < 1e-4) || lk[0];
						ba.keyframes.push({ uuid: uuid(), channel: ch, time: t, interpolation: src.interpolation, dataPoints: [point] });
					}
					n++;
				});
			}
		}
		const bi = this.project.animations.indexOf(base);
		this.project.animations.splice(this.project.animations.indexOf(layer), 1);
		this.selectAnimation(this.project.animations.indexOf(base) >= 0 ? this.project.animations.indexOf(base) : bi);
		this.flash('Camada achatada em "' + base.name + '" (' + n + ' keyframes) e removida.', 'info');
	},

	// Prévia de transição A → B, com o crossfade do blend_transition do Bedrock
	askTransition() {
		const anims = this.project && this.project.animations;
		if (!anims || anims.length < 2) { this.flash('São precisas 2 animações para ver a transição.'); return; }
		const opts = anims.map((a, i) => [i, this.animLabel(a)]);
		const a = Math.max(0, this.activeAnimation), b = a === 0 ? 1 : 0;
		this.openToolDialog({
			title: 'Prévia de transição',
			text: 'Toca a animação de origem, troca para a de destino misturando as duas durante o blend (como o blend_transition do animation controller) e repete. Esc para parar.',
			fields: [
				{ key: 'a', label: 'De', type: 'select', value: a, options: opts },
				{ key: 'b', label: 'Para', type: 'select', value: b, options: opts },
				{ key: 'blend', label: 'Blend (s)', type: 'number', value: 0.2, step: 0.05, min: 0 },
				{ key: 'hold', label: 'Trocar depois de (s)', type: 'number', value: Math.max(0.5, anims[a].length || 1), step: 0.1, min: 0 },
			],
			ok: 'Tocar',
			run: (v) => this.startTransition(Number(v.a), Number(v.b), Math.max(0, Number(v.blend) || 0), Math.max(0, Number(v.hold) || 0)),
		});
	},
	startTransition(ai, bi, blend, hold) {
		const A = this.project.animations[ai], B = this.project.animations[bi];
		if (!A || !B || A === B) { this.flash('Escolha duas animações diferentes.'); return; }
		this.playing = false;
		const prep = (anim) => { const p = prepareAnimation(anim, this.project.invertAnimationAxes); p.rotationMode = this.rotationMode; return p; };
		this.transition = { a: A, b: B, pa: prep(A), pb: prep(B), blend, hold, t: 0 };
	},
	stopTransition() {
		this.transition = null;
		this.refreshPose();
	},
	tickTransition(delta) {
		const tr = this.transition, v = vp();
		tr.t += delta * this.speed;
		const lenB = Math.max(0.5, tr.b.length || 1);
		if (tr.t > tr.hold + Math.max(tr.blend, 0) + lenB + 0.4) tr.t = 0;
		const wrap = (anim, t) => { const L = anim.length || 0; return L <= 0 ? 0 : anim.loop === 'loop' ? t % L : Math.min(t, L); };
		const w = tr.blend > 0 ? Math.max(0, Math.min(1, (tr.t - tr.hold) / tr.blend)) : (tr.t >= tr.hold ? 1 : 0);
		// Modificadores só na animação ativa (os alvos/física são dela)
		const keep = v.afterPose;
		const pose = (p, anim, t) => {
			v.afterPose = anim === this.animation ? keep : null;
			applyAnimation(p, wrap(anim, t), v);
			v.afterPose = keep;
		};
		const bones = v.bones;
		if (w < 1) pose(tr.pa, tr.a, tr.t);
		if (w > 0 && w < 1) {
			const snap = bones.map(b => [b.quaternion.clone(), b.position.clone(), b.scale.clone()]);
			pose(tr.pb, tr.b, Math.max(0, tr.t - tr.hold));
			bones.forEach((b, i) => {
				const [q, p, s] = snap[i];
				b.quaternion.copy(q.slerp(b.quaternion, w));
				b.position.copy(p.lerp(b.position, w));
				b.scale.copy(s.lerp(b.scale, w));
			});
			v.modelRoot.updateMatrixWorld(true);
		} else if (w >= 1) pose(tr.pb, tr.b, tr.t - tr.hold);
		tr.w = w;
		this.transitionInfo = (w <= 0 ? this.animLabel(tr.a) : w >= 1 ? this.animLabel(tr.b) : 'misturando ' + Math.round(w * 100) + '%') + ' · ' + tr.t.toFixed(2) + 's';
	},

	// Arquivo aberto alterado no disco
	syncWatchedFiles() {
		if (ctx && ctx.bridge.watchFiles) ctx.bridge.watchFiles(this.openPaths ? this.openPaths.split('|') : []);
	},
	onFileChanged(filePath) {
		const tab = this.tabs.findIndex((t, i) => { const p = this.tabProject(i); return p && samePath(p.path, filePath); });
		if (tab < 0) return;
		const p = this.tabProject(tab);
		this.fileChanged = { path: p.path, name: p.name, tab, dirty: this.isDirty(p) };
	},
	// mode: 'all' (recarrega tudo do arquivo) | 'model' (recarrega o modelo e mantém as animações daqui)
	async reloadChanged(mode) {
		const fc = this.fileChanged;
		this.fileChanged = null;
		if (!fc) return;
		if (fc.tab !== this.activeTab) await this.switchTab(fc.tab);
		if (!this.project || !samePath(this.project.path, fc.path)) return;
		const file = await ctx.bridge.rereadFile(this.project.path);
		if (!file) { this.flash('Não foi possível reler ' + fc.name + '.'); return; }
		const old = this.project;
		const oldNames = new Map(this.boneList.map(b => [b.uuid, b.name]));
		const state = mode === 'model' ? JSON.stringify({ animations: old.animations, active: this.activeAnimation, bones: this.timelineBones, hitboxes: old.hitboxes || {}, controls: old.controls || {} }) : null;
		const extras = { selectionSets: old.selectionSets, poses: old.poses, pinnedBones: old.pinnedBones };
		const time = this.time;
		await this.openFile(file, { replace: true });
		if (!this.project || this.project === old) return;
		if (state) {
			// Bones que mudaram de id (ex.: .geo.json): troca pelo bone de mesmo nome
			const now = new Set(outlinerIds(this.project));
			const byName = new Map(this.boneList.map(b => [b.name, b.uuid]));
			let s = state;
			for (const [id, name] of oldNames) if (!now.has(id) && byName.has(name)) s = s.split(id).join(byName.get(name));
			this.restore(s);
			for (const k in extras) if (extras[k]) this.$set(this.project, k, extras[k]);
		}
		this.seek(time);
		this.flash(mode === 'model' ? 'Modelo recarregado de ' + fc.name + ' (animações daqui mantidas; Ctrl+Z não volta o modelo antigo).' : fc.name + ' recarregado do disco.', 'info');
	},

	// Recuperação: grava o estado das abas com alterações não salvas a cada 30 s
	recoveryTick() {
		if (!ctx || !ctx.bridge.recoverySave || !this.tabs) return;
		try {
			const dirty = this.dirtyTabs();
			if (!dirty.length) { if (this.recoveryWritten) { ctx.bridge.recoveryClear(); this.recoveryWritten = false; } return; }
			const tabs = dirty.map(i => {
				const p = this.tabProject(i), st = this.tabs[i].state || {};
				const active = i === this.activeTab ? this.activeAnimation : st.activeAnimation;
				const bones = i === this.activeTab ? this.timelineBones : st.timelineBones || [];
				return { path: p.path, builtin: p.builtin, name: p.name, ids: outlinerIds(p),
					state: JSON.stringify({ animations: p.animations, active, bones, hitboxes: p.hitboxes || {}, controls: p.controls || {}, modelData: modelData(p) }),
					extras: { selectionSets: p.selectionSets || [], poses: p.poses || [], pinnedBones: p.pinnedBones || [] } };
			}).filter(t => t.path || t.builtin);
			if (!tabs.length) return;
			ctx.bridge.recoverySave(JSON.stringify({ time: Date.now(), tabs }));
			this.recoveryWritten = true;
		} catch (e) { console.error(e); }
	},
	async checkRecovery() {
		if (!ctx || !ctx.bridge.recoveryLoad) return;
		const data = await ctx.bridge.recoveryLoad();
		if (data && Array.isArray(data.tabs) && data.tabs.length) this.recoveryOffer = data;
	},
	async acceptRecovery() {
		const data = this.recoveryOffer;
		this.recoveryOffer = null;
		if (!data) return;
		let n = 0;
		for (const t of data.tabs) {
			const file = t.path ? await ctx.bridge.recoveryRead(t.path) : playerFile();
			if (!file) continue;
			await this.openFile(file);
			if (!this.project || (t.path ? !samePath(this.project.path, t.path) : this.project.builtin !== t.builtin)) continue;
			const now = outlinerIds(this.project);
			let state = t.state;
			if (!JSON.parse(state).modelData) (t.ids || []).forEach((old, i) => { if (now[i] && old !== now[i]) state = state.split(old).join(now[i]); });
			this.pushUndo('Recuperar alterações');
			this.restore(state);
			for (const k in t.extras || {}) if (t.extras[k] && t.extras[k].length) this.$set(this.project, k, t.extras[k]);
			n++;
		}
		this.flash(n ? n + ' aba(s) recuperada(s). Salve para manter as alterações.' : 'Os arquivos da recuperação não existem mais.', n ? 'info' : undefined);
	},
	discardRecovery() {
		this.recoveryOffer = null;
		if (ctx && ctx.bridge.recoveryClear) ctx.bridge.recoveryClear();
	},
});

// ======================= Nova animação (com escolha de modificadores) =======================
Object.assign(toolMethods, {
	askNewAnimation() {
		if (!this.project) return;
		const anims = this.project.animations;
		const from = this.animation || anims[anims.length - 1] || null;
		const names = new Set(anims.map(a => a.name));
		const base = 'animation.' + (this.project.name || 'model').toLowerCase().replace(/[^a-z0-9_]+/g, '_') + '.new';
		let name = base;
		for (let i = 2; names.has(name); i++) name = base + i;
		this.newAnimDialog = { name, length: from ? from.length : 1, loop: from ? from.loop : 'loop', from: from ? from.uuid : '', chosen: {} };
		this.newAnimSelectAll(true);
		this.$nextTick(() => { const el = document.querySelector('.new-anim-dialog input[type=text]'); if (el) { el.focus(); el.select(); } });
	},
	// Trocou a animação de origem: marca todos os modificadores dela
	newAnimSelectAll(on) {
		const d = this.newAnimDialog;
		if (!d) return;
		const chosen = {};
		for (const m of this.newAnimSourceMods) chosen[m.uuid] = on;
		d.chosen = chosen;
	},
	newAnimModLabel(m) {
		const type = (MODIFIER_TYPES[m.type] || {}).short || m.type;
		const bone = this.boneNames[m.bone] || this.boneNames[m.target] || '';
		return { type, name: m.name || type, bone };
	},
	submitNewAnimation() {
		const d = this.newAnimDialog;
		if (!d) return;
		const name = String(d.name || '').trim();
		if (name && this.project.animations.some(a => a.name === name)) { this.flash('Já existe uma animação com esse nome.'); return; }
		const modifiers = this.newAnimSourceMods.filter(m => d.chosen[m.uuid]).map(m => { const copy = JSON.parse(JSON.stringify(m)); delete copy.endBaked; return copy; });
		this.newAnimDialog = null;
		this.createAnimation(true, { name, length: Math.max(0.05, Number(d.length) || 1), loop: d.loop, modifiers });
	},
});

// ======================= Biblioteca de animações =======================
// Entradas guardam os keyframes pelo NOME do bone e pelo papel (perna esquerda, cabeça...), para
// funcionar em outros modelos: primeiro o mesmo nome, depois o mesmo papel, depois o nome mais parecido.
const shortAnimName = (n) => String(n || '').replace(/^animation\.[^.]*\./, '').replace(/^animation\./, '');
Object.assign(toolMethods, {
	// O arquivo do app é o principal; se não der para usá-lo, a biblioteca fica guardada na interface
	// (localStorage) e passa para o arquivo na próxima vez que ele funcionar.
	async loadAnimLibrary() {
		let fallback = [];
		try { fallback = JSON.parse(localStorage.getItem(LIB_FALLBACK_KEY) || '[]'); } catch (e) { fallback = []; }
		let list = null;
		try { if (ctx && ctx.bridge.libraryLoad) list = await ctx.bridge.libraryLoad(); } catch (e) { list = null; }
		if (!list) { this.animLibrary = fallback; return; }
		const ids = new Set(list.map(e => e.id));
		const pending = fallback.filter(e => !ids.has(e.id));
		this.animLibrary = [...pending, ...list];
		if (pending.length) this.saveAnimLibrary();
		else localStorage.removeItem(LIB_FALLBACK_KEY);
	},
	async saveAnimLibrary() {
		const json = JSON.stringify({ version: 1, animations: this.animLibrary });
		try {
			if (!ctx || !ctx.bridge.librarySave) throw new Error('indisponível');
			await ctx.bridge.librarySave(json);
			localStorage.removeItem(LIB_FALLBACK_KEY);
		} catch (err) {
			try { localStorage.setItem(LIB_FALLBACK_KEY, JSON.stringify(this.animLibrary)); }
			catch (e) { this.flash('Não foi possível salvar a biblioteca: ' + (err.message || err)); }
		}
	},
	// Miniatura num quadro do meio da animação
	animThumbnail(anim) {
		const t0 = this.time;
		try {
			this.seek(round((anim.length || 0) * 0.3));
			return this.poseThumbnail();
		} finally { this.seek(t0); }
	},
	libraryEntryFrom(anim) {
		const roles = this.detectRoles();
		const roleOf = new Map(Object.entries(roles).filter(([, id]) => id).map(([k, id]) => [id, k]));
		const animators = anim.animators.filter(a => this.boneNames[a.target] !== undefined && a.keyframes.length).map(a => ({
			bone: this.boneNames[a.target], role: roleOf.get(a.target) || '',
			keyframes: JSON.parse(JSON.stringify(a.keyframes)).map(k => { delete k.uuid; return k; }),
		}));
		return { id: uuid(), name: shortAnimName(anim.name) || 'animação', tags: '', model: this.project.name || '', loop: anim.loop, length: anim.length, snapping: anim.snapping || 24, animators, created: Date.now() };
	},
	saveAnimationToLibrary(anim) {
		anim = anim || this.animation;
		if (!anim) { this.flash('Selecione a animação para salvar na biblioteca.'); return; }
		const entry = this.libraryEntryFrom(anim);
		if (!entry.animators.length) { this.flash('Essa animação não tem keyframes de bones.'); return; }
		if (anim === this.animation) entry.thumb = this.animThumbnail(anim);
		let name = entry.name, i = 2;
		while (this.animLibrary.some(e => e.name === name)) name = entry.name + ' ' + i++;
		entry.name = name;
		this.animLibrary = [entry, ...this.animLibrary];
		this.saveAnimLibrary();
		this.animLibTab = 'mine';
		if (this.activePropsTab !== 'anims') this.propsTab = 'anims';
		this.flash('"' + entry.name + '" salva na biblioteca (' + entry.animators.length + ' bones). Vale para qualquer modelo.', 'info');
	},
	// Bone deste modelo para cada animador da entrada
	mapLibraryBones(entry, mirrored) {
		const targets = this.boneList.filter(b => !b.locator);
		const roles = this.detectRoles();
		const flipRole = (r) => r.endsWith('L') ? r.slice(0, -1) + 'R' : r.endsWith('R') ? r.slice(0, -1) + 'L' : r;
		const flipName = (n) => this.mirrorName(n) || n.replace(/([._-])([lr])$/i, (m, sep, c) => sep + (c === 'l' ? 'r' : c === 'L' ? 'R' : c === 'r' ? 'l' : 'L'));
		const used = new Set(), map = new Map();
		const pass = (pick) => entry.animators.forEach((a, i) => {
			if (map.has(i)) return;
			const id = pick(a, mirrored ? flipName(a.bone) : a.bone, mirrored ? flipRole(a.role || '') : a.role);
			if (id && !used.has(id)) { map.set(i, id); used.add(id); }
		});
		pass((a, name) => this.guessBone(name, targets, true));
		pass((a, name, role) => role ? roles[role] : '');
		pass((a, name) => this.guessBone(name, targets.filter(t => !used.has(t.uuid))));
		return map;
	},
	addLibraryAnimation(entry, mirrored) {
		if (!this.project) { this.flash('Abra um modelo para receber a animação.'); return; }
		const map = this.mapLibraryBones(entry, mirrored);
		if (!map.size) { this.flash('Nenhum bone deste modelo corresponde aos de "' + entry.name + '".'); return; }
		this.playing = false;
		this.pushUndo('Adicionar "' + entry.name + '" da biblioteca');
		const model = (this.project.name || 'model').toLowerCase().replace(/[^\w]+/g, '_');
		const base = 'animation.' + model + '.' + entry.name.toLowerCase().replace(/[^\w]+/g, '_') + (mirrored ? '_mirror' : '');
		let name = base, i = 2;
		while (this.project.animations.some(a => a.name === name)) name = base + '_' + i++;
		const mv = (ch, p) => {
			const v = [p.x, p.y, p.z].map(Number);
			if (!mirrored || !v.every(Number.isFinite) || (ch !== 'rotation' && ch !== 'position' && ch !== 'adjust')) return p;
			const m = this.mirrorValues(ch, v);
			return { x: m[0], y: m[1], z: m[2] };
		};
		const animators = [];
		entry.animators.forEach((a, idx) => {
			const id = map.get(idx);
			if (!id) return;
			animators.push({ target: id, name: this.boneNames[id], keyframes: a.keyframes.map(k0 => {
				const k = JSON.parse(JSON.stringify(k0));
				k.uuid = uuid();
				k.dataPoints = k.dataPoints.map(p => mv(k.channel, p));
				if (mirrored && k.bezier && (k.channel === 'rotation' || k.channel === 'position')) {
					k.bezier.lv = this.mirrorValues(k.channel, k.bezier.lv); k.bezier.rv = this.mirrorValues(k.channel, k.bezier.rv);
				}
				return k;
			}) });
		});
		this.project.animations.push({ uuid: uuid(), name, loop: entry.loop || 'loop', length: entry.length || 1, snapping: entry.snapping || 24, animators, modifiers: this.inheritedIK(true) });
		this.selectAnimation(this.project.animations.length - 1);
		const miss = entry.animators.length - map.size;
		this.flash('"' + name + '" adicionada (' + map.size + ' de ' + entry.animators.length + ' bones' + (miss ? '; ' + miss + ' sem correspondência neste modelo' : '') + ').', miss ? undefined : 'info');
	},
	renameLibraryEntry(entry, name) {
		entry.name = String(name || '').trim().slice(0, 60) || entry.name;
		this.saveAnimLibrary();
	},
	setLibraryTags(entry, tags) {
		entry.tags = String(tags || '').trim().slice(0, 80);
		this.saveAnimLibrary();
	},
	removeLibraryEntry(entry) {
		this.animLibrary = this.animLibrary.filter(e => e !== entry);
		this.saveAnimLibrary();
		this.flash('"' + entry.name + '" removida da biblioteca.', 'info');
	},
	// Troca a animação da biblioteca pela versão atual (mesmo nome curto)
	updateLibraryEntry(entry) {
		if (!this.animation) { this.flash('Selecione a animação com a versão nova.'); return; }
		const fresh = this.libraryEntryFrom(this.animation);
		if (!fresh.animators.length) return;
		Object.assign(entry, { animators: fresh.animators, loop: fresh.loop, length: fresh.length, snapping: fresh.snapping, model: fresh.model, thumb: this.animThumbnail(this.animation) });
		this.animLibrary = this.animLibrary.slice();
		this.saveAnimLibrary();
		this.flash('"' + entry.name + '" atualizada com "' + this.animation.name + '".', 'info');
	},
	async exportAnimLibrary() {
		if (!this.animLibrary.length) { this.flash('A biblioteca está vazia.'); return; }
		const target = await ctx.bridge.saveDialog('animacoes.ablib', 'library');
		if (!target) return;
		try {
			const saved = await ctx.bridge.saveFile(/\.ablib$/i.test(target) ? target : target + '.ablib', JSON.stringify({ animatorbenchLibrary: 1, animations: this.animLibrary }));
			this.flash(this.animLibrary.length + ' animação(ões) exportada(s) para ' + saved.name + '.', 'info');
		} catch (err) { this.flash('Erro ao exportar: ' + (err.message || err)); }
	},
	async importAnimLibrary(picked) {
		const file = picked || await ctx.bridge.pickLibrary();
		if (!file) return;
		let list;
		try { const data = JSON.parse(file.content); list = data && data.animatorbenchLibrary && Array.isArray(data.animations) ? data.animations : null; } catch (e) { list = null; }
		if (!list) { this.flash(file.name + ' não é uma biblioteca do AnimatorBench.'); return; }
		const ok = list.filter(e => e && Array.isArray(e.animators) && e.name);
		const names = new Set(this.animLibrary.map(e => e.name));
		const added = ok.map(e => { const c = JSON.parse(JSON.stringify(e)); c.id = uuid(); let n = c.name, i = 2; while (names.has(n)) n = c.name + ' ' + i++; c.name = n; names.add(n); return c; });
		this.animLibrary = [...added, ...this.animLibrary];
		this.saveAnimLibrary();
		this.animLibTab = 'mine';
		this.flash(added.length + ' animação(ões) importada(s) de ' + file.name + '.', 'info');
	},
});

const CH_LABEL = { rotation: 'Rotação', position: 'Posição', scale: 'Escala' };
