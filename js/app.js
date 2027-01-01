// Interface (Vue 2) do AnimatorBench
import Vue from 'vue';
import * as THREE from 'three';
import { Viewport } from './viewport.js';
import { loadModelFile, countElements, uuid, serializeProject } from './formats.js';
import { playerFile } from './player.js';
import { parseBedrockAnimations, toBedrockAnimationFile } from './bedrock.js';
import { dirOf, fileName, resolvePath, relativePath, samePath, isBedrockFormat, hasBlockbenchIK, mergeAnimations, mergeGeometry, unsupportedElements } from './pack-files.js';
import { prepareAnimation, applyAnimation, advanceTime, sampleChannel, bezierHandles, quatToRotation, rotationToQuat, eulerSlerpError, slerpRotationValues } from './animation.js';
import GraphPanel from './graph.js';
import TimelinePanel, { CHANNELS, CHANNEL_LABELS, channelClass } from './timeline.js';
import { MODIFIER_TYPES, createFakeParent, canFakeParent, inputBones, withoutFakeParent, POLE_DIRECTIONS, createIK, endIsFree, ikEndBase, limbTip, ikEffectorLocal, virtualThighLength, createPhysics, createLookAt, LOOK_AXES, createLimitRotation, createNoise, globalAngles, SIM_TYPES, evaluationOrder, simulatePhysics, affectedBones, adjustableBones, boneAngles, ANIMATABLE_PARAMS, paramAt } from './modifiers.js';
import { fitRotationCurves } from './bake-fit.js';
import { createRigidBody, simulateRigidBody, boneHitbox } from './rigidbody.js';
import { CONTROL_SHAPES, CONTROL_COLORS, defaultControl, shapeIconPath, sideColor } from './controls.js';
import { addToValue, compileMolang, evalMolang, isMolangText, pointWithValues, MOLANG_PRESETS } from './molang.js';
import { installMolangAutocomplete } from './molang-autocomplete.js';
import { MolangField } from './molang-field.js';
import { buildStyleSkill } from './stylegen.js';
import { toolData, toolComputed, toolMethods, setToolContext } from './tools.js';
import { modelingData, modelingComputed, modelingMethods, setModelContext, modelData } from './modeling.js';
import { ACTIONS, loadKeybinds, saveKeybinds, defaultKeybinds, eventToCombo, formatCombo } from './keybinds.js';

const bridge = window.animatorbench;
const DEG = Math.PI / 180;
// uuids do outliner em ordem (para reencontrar os mesmos elementos depois de recarregar)
function outlinerIds(project) {
	const out = [];
	const walk = (nodes) => (nodes || []).forEach(n => { out.push(n.uuid); if (n.children) walk(n.children); });
	walk(project.outliner);
	return out;
}
// Pose absoluta copiada: [{ id, matrix (espaço do modelo) }]
let worldPoseClipboard = [];
const SETTINGS_KEY = 'animatorbench.settings';
let viewport = null;
let prepared = null;
// Conteúdo de cada projeto no último salvamento/abertura (para saber se há alterações não salvas)
const savedContent = new WeakMap();
const projectContent = (p) => JSON.stringify({ animations: p.animations, hitboxes: p.hitboxes || {}, controls: p.controls || {}, model: p.modelRev || 0 });
// Arquivos do resource pack por projeto: { geoRev: modelo que está no .geo.json, anims: Map(uuid -> { sig, name, path }) }
const packStore = new WeakMap();
const packSig = (a) => JSON.stringify({ ...a, path: undefined, saved: undefined });
// .geo.json de cada .bbmodel (o formato não guarda o caminho; o Blockbench também lembra por fora)
const GEO_KEY = 'animatorbench.geoPaths';
const geoPaths = () => { try { return JSON.parse(localStorage.getItem(GEO_KEY) || '{}') || {}; } catch (e) { return {}; } };
let modifierClipboard = null; // modificador copiado (Ctrl+C com o card focado), colado em outros bones
let keyframeClipboard = null; // keyframes copiados (Ctrl+C) // animação preparada (fora da reatividade do Vue)
let parentGroupOf = new Map(); // uuid do elemento -> uuid do grupo pai
let undoStack = [];
// Espelhamento automático de tudo: como estavam os keyframes antes da edição atual (tirado no pushUndo)
// { anim, keys: Map(bone -> keyframes), seen: Map(bone -> assinatura já espelhada), out: Map(outro lado -> assinatura gravada) }
let mirrorBase = null;
// Loop com início e fim iguais: keyframes antes da edição atual (tirado no pushUndo)
// { anim, length, chans: Map(alvo|canal -> { was: keyframes antes, sig, length, made, dir, out }) }
let loopBase = null;
const mirrorKeys = (animator) => (animator ? animator.keyframes.filter(k => MIRROR_CHANNELS.includes(k.channel)) : []);
const mirrorKeySig = (k) => JSON.stringify([k.channel, Math.round(k.time * 1e4), k.interpolation, k.dataPoints, k.bezier || null]);
const mirrorSig = (keys) => keys.map(mirrorKeySig).sort().join('|');
let redoStack = [];
// Nomes dos passos (painel Histórico), paralelos às pilhas
let undoLabels = [];
let redoLabels = [];
let undoHint = null;
let altHeld = false; // Alt segurado (mover um pai leva junto alvo/pole do IK dos filhos)
let dragStartTimes = null; // tempos iniciais dos keyframes sendo arrastados
let tabCounter = 0;

Vue.config.productionTip = false;
Vue.config.devtools = false;
Vue.component('timeline-panel', TimelinePanel);
Vue.component('graph-panel', GraphPanel);
Vue.component('molang-field', MolangField);

Vue.component('outliner-node', {
	name: 'outliner-node',
	props: ['node', 'depth', 'selected', 'selection'],
	// Ao abrir o campo de renomear, o nome já vem todo selecionado: é só digitar
	directives: { selectText: { inserted(el) { el.focus({ preventScroll: true }); el.select(); } } },
	computed: {
		// Guardado no próprio nó: recolher/expandir todos funciona e o estado sobrevive à troca de aba
		open() { return this.node.open !== false; },
		icon() {
			return { group: 'folder', cube: 'cube', mesh: 'mesh', point: 'point' }[this.node.kind] || 'cube';
		},
		ui() { return this.$root; },
		dropClass() { const d = this.ui.modelDrop; return d && d.id === this.node.uuid ? 'drop-' + d.where : ''; },
	},
	template: `
		<li v-if="node.kind !== 'point' || ui.modeling">
			<div class="outliner-row" :data-uuid="node.uuid" @mousedown.left="ui.modelDragRow(node, $event)"
				@dblclick="ui.modeling && (ui.modelRenaming = node.uuid)" @contextmenu.prevent="ui.openOutlinerMenu(node.uuid, $event)"
				:class="[dropClass, { selected: selected === node.uuid, 'multi-selected': selected !== node.uuid && selection && selection.includes(node.uuid), hidden: !node.visible }]"
				:style="{ paddingLeft: (6 + depth * 14) + 'px' }"
				@click="$emit('select', node.uuid, $event)">
				<span class="twisty" v-if="node.kind === 'group'" @click.stop="$set(node, 'open', !open)">{{ open ? '▾' : '▸' }}</span>
				<span class="twisty" v-else></span>
				<span class="node-icon" :class="'icon-' + icon"></span>
				<input v-if="ui.modelRenaming === node.uuid" v-select-text class="rename" type="text" :value="node.name" spellcheck="false" @click.stop @dblclick.stop @mousedown.stop
					@keydown.enter="$event.target.blur()" @keydown.esc="$event.target.value = node.name; $event.target.blur()" @blur="ui.modelRename(node.uuid, $event.target.value)">
				<span v-else class="node-name">{{ node.name }}</span>
				<span class="eye" :title="node.visible ? 'Ocultar' : 'Mostrar'" @click.stop="$emit('toggle-visibility', node)">{{ node.visible ? '●' : '○' }}</span>
			</div>
			<ul v-if="node.kind === 'group' && open">
				<outliner-node v-for="child in node.children" :key="child.uuid" :node="child" :depth="depth + 1"
					:selected="selected" :selection="selection" @select="(u, e) => $emit('select', u, e)" @toggle-visibility="$emit('toggle-visibility', $event)" />
			</ul>
		</li>`,
});

const round = (n) => Math.round(n * 10000) / 10000;
const LOOP_CHANNEL = /^(rotation|position|scale|adjust|param:.+)$/;
const MIRROR_CHANNELS = ['rotation', 'position', 'scale', 'adjust'];
// Valor com o sinal trocado; Molang vira -(expr), e -(expr) volta a ser expr
function negateValue(v) {
	if (typeof v === 'number') return v === 0 ? 0 : -v;
	const s = String(v).trim();
	if (s === '' || s === '0') return v;
	const n = Number(s);
	if (Number.isFinite(n)) return n === 0 ? 0 : -n;
	if (s.startsWith('-(') && s.endsWith(')')) {
		let depth = 0, i = 1;
		for (; i < s.length; i++) { if (s[i] === '(') depth++; else if (s[i] === ')' && --depth === 0) break; }
		if (i === s.length - 1) return s.slice(2, -1); // os parênteses envolvem a expressão inteira
	}
	return '-(' + s + ')';
}
// Keyframe que não muda a curva do canal (list, em ordem) no tempo t; sem keyframes, o repouso
function curveKeyframe(anim, list, channel, t, rest) {
	const same = list.find(k => Math.abs(k.time - t) < 1e-4);
	if (same) return same;
	const point = (v) => ({ x: v[0], y: v[1], z: v[2] });
	if (!list.length) return { uuid: '', channel, time: t, interpolation: 'linear', dataPoints: [point(rest)] };
	const curve = prepareAnimation({ ...anim, animators: [{ target: '', keyframes: list }] }).tracks[0].channels[channel];
	const i = list.findIndex(k => k.time > t), next = list[i], prev = i < 0 ? list[list.length - 1] : list[i - 1];
	const v = sampleChannel(curve, t);
	const values = ['x', 'y', 'z'].map((a, k) => {
		const p = prev && prev.dataPoints[prev.dataPoints.length - 1][a], n = next && next.dataPoints[0][a];
		if (isMolangText(p) && (!next || p === n || prev.interpolation === 'step')) return p;
		if (!prev && isMolangText(n)) return n;
		return round(v[k]);
	});
	const kf = { uuid: '', channel, time: t, interpolation: prev ? prev.interpolation : 'linear', dataPoints: [point(values)] };
	if (prev && next && prev.interpolation !== 'step' && (prev.interpolation === 'bezier' || next.interpolation === 'bezier')) {
		// Alças na inclinação da curva, para o corte não criar uma parada
		const h = 1e-3, a = sampleChannel(curve, t - h), b = sampleChannel(curve, t + h), slope = v.map((_, k) => (b[k] - a[k]) / (2 * h));
		const l = (t - prev.time) / 3, r = (next.time - t) / 3;
		kf.interpolation = 'bezier';
		kf.bezier = { lt: [-l, -l, -l], lv: slope.map(s => round(-s * l)), rt: [r, r, r], rv: slope.map(s => round(s * r)) };
	}
	return kf;
}
// Trechos com interpolação Bézier viram keyframes lineares (1 por quadro) para exportar ao Bedrock
function bakeBezierForBedrock(animations) {
	let count = 0;
	for (const anim of animations) {
		const fps = anim.snapping || 24;
		for (const animator of anim.animators) {
			const byCh = {};
			for (const k of animator.keyframes) (byCh[k.channel] = byCh[k.channel] || []).push(k);
			for (const ch in byCh) {
				const kfs = byCh[ch].sort((a, b) => a.time - b.time);
				if (!kfs.some(k => k.interpolation === 'bezier') || kfs.some(k => k.dataPoints.some(p => [p.x, p.y, p.z].some(v => typeof v === 'string' && isNaN(Number(v)))))) continue;
				const prep = prepareAnimation({ animators: [{ target: 'x', keyframes: kfs }], loop: anim.loop, length: anim.length, snapping: fps }).tracks[0].channels[ch];
				const extra = [];
				for (let i = 0; i < kfs.length - 1; i++) {
					const a = kfs[i], b = kfs[i + 1];
					if (a.interpolation !== 'bezier' && b.interpolation !== 'bezier') continue;
					count++;
					for (let t = a.time + 1 / fps; t < b.time - 1e-4; t += 1 / fps) {
						const v = sampleChannel(prep, t);
						extra.push({ uuid: uuid(), channel: ch, time: round(t), interpolation: 'linear', dataPoints: [{ x: round(v[0]), y: round(v[1]), z: round(v[2]) }] });
					}
				}
				for (const k of kfs) if (k.interpolation === 'bezier') { k.interpolation = 'linear'; delete k.bezier; }
				animator.keyframes.push(...extra);
			}
		}
	}
	return count;
}
const ZERO_EULER = new THREE.Euler(0, 0, 0, 'ZYX');

function loadSettings() {
	const defaults = { rotationSnap: 0, positionSnap: 0 };
	try { return Object.assign(defaults, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (e) { return defaults; }
}

// Bakes prontos por projeto: uuid da animação → { key, result }. Só a animação que mudou é refeita ao salvar
const bakeStore = new WeakMap();
// Devolve o controle à interface por um instante (setTimeout atrasa 1 s com a janela minimizada ou encoberta)
const breathe = () => new Promise(done => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
const plainEuler = (e) => ({ x: e.x, y: e.y, z: e.z });
// Ajuste das curvas em workers. Se eles não puderem ser criados, a conta é feita aqui mesmo
let fitWorkers = null, fitId = 0;
const fitJobs = new Map(); // id → { run, done, fail, worker }
function dropWorkers() {
	const jobs = [...fitJobs.values()];
	fitJobs.clear();
	(fitWorkers || []).forEach(w => w.terminate());
	fitWorkers = [];
	for (const j of jobs) { try { j.done(j.run()); } catch (e) { j.fail(e); } }
}
function fitInBackground(tracks, tolerance, opts) {
	if (!fitWorkers) {
		fitWorkers = [];
		try {
			const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
			for (let i = 0; i < count; i++) {
				const w = new Worker(new URL('./bake-worker.js', import.meta.url), { type: 'module' });
				w.jobs = 0;
				w.onmessage = ({ data }) => {
					const j = fitJobs.get(data.id);
					if (!j) return;
					fitJobs.delete(data.id);
					w.jobs--;
					if (data.error) j.fail(new Error(data.error)); else j.done(data.fitted);
				};
				w.onerror = (e) => { e.preventDefault(); console.warn('Worker do bake indisponível: ' + e.message); dropWorkers(); };
				fitWorkers.push(w);
			}
		} catch (e) { console.warn(e); dropWorkers(); }
	}
	const run = () => fitRotationCurves(tracks, tolerance, opts);
	return new Promise((done, fail) => {
		if (!fitWorkers.length) { try { done(run()); } catch (e) { fail(e); } return; }
		const id = ++fitId, w = fitWorkers.reduce((x, y) => (y.jobs < x.jobs ? y : x));
		fitJobs.set(id, { run, done, fail });
		w.jobs++;
		w.postMessage({ id, tracks, tolerance, opts });
	});
}

// Lê e analisa a pasta de referência num worker que existe só durante a atualização
function styleInBackground(args) {
	return new Promise((done, fail) => {
		let w = null;
		const here = () => { if (w) w.terminate(); buildStyleSkill(...args).then(done, fail); }; // sem worker: aqui mesmo
		try {
			w = new Worker(new URL('./style-worker.js', import.meta.url), { type: 'module' });
			w.onmessage = ({ data }) => { w.terminate(); if (data.error) fail(new Error(data.error)); else done(data.result); };
			w.onerror = (e) => { e.preventDefault(); console.warn('Worker da skill indisponível: ' + e.message); here(); };
			w.postMessage(args);
		} catch (e) { console.warn(e); here(); }
	});
}

function newTab() {
	return { id: ++tabCounter, name: 'Nova Aba', project: null, state: null };
}

const settings = loadSettings();

// Autocomplete de Molang (v-molang) nos campos de keyframe; as variáveis sugeridas vêm das expressões do projeto
installMolangAutocomplete(Vue, () => {
	const app = window.animatorbenchDebug && window.animatorbenchDebug.app;
	const anims = (app && app.project && app.project.animations) || [];
	const texts = [];
	for (const a of anims) for (const an of a.animators || []) for (const k of an.keyframes || []) for (const p of k.dataPoints || []) for (const v of [p.x, p.y, p.z]) if (typeof v === 'string') texts.push(v);
	return texts;
});

new Vue({
	el: '#app',
	data: {
		...toolData(settings),
		...modelingData(settings),
		// abas
		tabs: [newTab()],
		activeTab: 0,
		// estado da aba atual
		project: null,
		selected: null, // elemento principal (recebe o gizmo)
		selection: [], // todos os elementos selecionados (Ctrl+clique)
		selectedKeyframes: [],
		activeAnimation: -1,
		time: 0,
		timelineBones: [],
		timelineLimit: Number(settings.timelineLimit) || 0, // elementos visíveis na timeline: 0 = todos, -1 = só o selecionado, N = até N
		timelineFilter: '', // keyframes visíveis na timeline: '' = todos, 'mods' = só os de modificadores, ou um canal ('param:influence', 'adjust')
		filterHidden: [], // linhas escondidas com o × enquanto o filtro está ligado (trocar o filtro as traz de volta)
		timelineRecent: [], // últimos bones selecionados (o mais recente primeiro): quem fica quando há limite
		hiddenModRows: [], // linhas de modificador escondidas com o × (voltam com "Mostrar todos" ou ao animar o parâmetro)
		// interface
		loading: false,
		error: null,
		notice: null,
		noticeId: 0,
		showGrid: true,
		showGround: !!settings.showGround, // chão infinito com grade de 1 bloco
		dragging: false,
		playing: false,
		speed: 1,
		molangWarning: 0,
		molangExpr: '', // expressão Molang do painel do keyframe
		molangPresets: MOLANG_PRESETS,
		tool: 'rotate',
		space: settings.space || 'local',
		autoMirror: settings.autoMirror !== false,
		// Defasagem do espelhamento (como o "Phase Offset" do Blockbench): off, half (180°) ou custom (%)
		mirrorAuto: ['all', 'after', 'before'].includes(settings.mirrorAuto) ? settings.mirrorAuto : 'off', // troca o outro lado a cada edição
		loopEnds: !!settings.loopEnds, // em loop, o primeiro e o último keyframe de cada canal andam juntos
		mirrorPhaseMode: ['off', 'half', 'custom'].includes(settings.mirrorPhaseMode) ? settings.mirrorPhaseMode : 'off',
		mirrorPhaseCustom: Number.isFinite(settings.mirrorPhaseCustom) ? settings.mirrorPhaseCustom : 25,
		// Interpolação dos keyframes novos (o dropdown da barra da timeline muda isto quando nada está selecionado)
		defaultInterpolation: ['linear', 'catmullrom', 'step', 'bezier'].includes(settings.defaultInterpolation) ? settings.defaultInterpolation : 'linear',
		mirrorMenuOpen: false,
		mirrorPopStyle: null,
		collapsedMods: {}, // cards de modificador recolhidos (só na interface)
		modMenuStyle: null,
		layerAnims: [], // uuids das outras animações tocando junto com a ativa
		// Tamanhos dos painéis (arrastáveis, como no Blender)
		panelSizes: Object.assign({ left: 260, right: 270, timeline: 260, textures: 220 }, settings.panelSizes || {}),
		bakeTolerance: settings.bakeTolerance || 0.5, // precisão do bake (graus): menor = mais keyframes
		hasClipboard: false,
		focusedMod: null, // uuid do card de modificador clicado por último (Ctrl+C copia ele)
		clipboardKind: null, // 'keyframes' | 'modifier': o que o Ctrl+V cola (o último copiado)
		hasWorldPose: false, // há pose absoluta copiada (Ctrl+Shift+C)
		addModifierOpen: false,
		poseTick: 0, // muda a cada pose aplicada (para mostrar ângulos atuais no painel)
		rotationMode: settings.rotationMode === 'quaternion' ? 'quaternion' : 'euler',
		onionEnabled: false,
		onionTime: 0,
		showHitboxes: !!settings.showHitboxes,
		paramDrafts: {}, // valores dos sliders de modificador durante o arraste (aplicados ao soltar)
		propsTab: settings.propsTab || 'modifiers', // aba do editor de propriedades (painel direito)
		showControls: settings.showControls !== false, // controles (formas) dos bones no viewport
		styleFolder: settings.styleFolder || '', // pasta de referência da skill de estilo
		styleAutoUpdate: settings.styleAutoUpdate !== false, // atualiza a skill ao salvar um arquivo dessa pasta
		styleBusy: false,
		updateInfo: null, // atualização automática (branch main do GitHub)
		styleInfo: null, // { path, mtime, animations, files }
		showLimitFans: settings.showLimitFans !== false, // leques do Limit Rotation do bone selecionado
		controlShapes: Object.keys(CONTROL_SHAPES).map(id => ({ id, label: CONTROL_SHAPES[id].label, icon: shapeIconPath(id) })),
		controlColors: CONTROL_COLORS,
		grabbing: false,
		ctxMenu: null, // menu do botão direito (estilo Blender): { kind, title, items, x, y, ready, active, sub }
		ctxLast: Object.assign({}, settings.ctxLast || {}), // último item usado em cada menu (abre com ele sob o cursor)
		grabInfo: null, // estado do G (eixo/plano travado, valor digitado) para o texto no viewport
		recentFiles: [],
		openLastOnStart: !!settings.openLastOnStart,
		confirmUnsaved: settings.confirmUnsaved !== false, // perguntar antes de sair/fechar aba com alterações não salvas
		autosaveMinutes: settings.autosaveMinutes ?? 5, // salvamento automático (0 = desligado)
		closePrompt: null, // { title, names, saveLabel, resolve }
		lastAutosave: '',
		settingsTab: 'general',
		canUndo: false,
		canRedo: false,
		channelLabels: CHANNEL_LABELS,
		rotationSnap: settings.rotationSnap,
		positionSnap: settings.positionSnap,
		openMenu: null,
		// configurações / atalhos
		keybinds: loadKeybinds(),
		actions: ACTIONS,
		settingsOpen: false,
		capturingAction: null,
		aboutOpen: false,
	},
	computed: {
		...toolComputed,
		...modelingComputed,
		// Valor do dropdown de interpolação: o comum aos keyframes selecionados ('' se forem misturados)
		// ou, sem seleção, o dos keyframes novos
		interpolationValue() {
			const list = this.selectedKeyframeObjects;
			if (!list.length) return this.defaultInterpolation;
			const first = list[0].kf.interpolation || 'linear';
			return list.every(({ kf }) => (kf.interpolation || 'linear') === first) ? first : '';
		},
		elementCount() {
			return this.project ? countElements(this.project.outliner) : 0;
		},
		// Abas do editor de propriedades (como as do Blender): só as que valem para a seleção
		limitFanMods() {
			if (!this.showLimitFans || !this.project || this.modeling) return [];
			const bones = new Set(this.selectedBones);
			return this.modifiers.filter(m => m.type === 'limitrot' && m.enabled && (m.useX || m.useY || m.useZ) && (bones.has(m.bone) || this.focusedMod === m.uuid));
		},
		propsTabs() {
			const P = (d) => d;
			const bone = this.selectedBone && !this.selectedLocator ? this.selectedBone : null;
			const tabs = [{ key: 'project', title: 'Projeto', icon: P('<path d="M6 3h8l4 4v14H6z M14 3v4h4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9 12h6M9 15.5h6" stroke="currentColor" stroke-width="1.7"/>') }];
			if (this.project) {
				tabs.push({ key: 'anims', title: 'Biblioteca de animações (' + this.combo('open_anim_library') + ')', icon: P('<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor"/><path d="M7 5v14M17 5v14" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1.6 1.6"/>'), count: this.animLibrary.length || undefined });
				tabs.push({ key: 'poses', title: 'Biblioteca de poses', icon: P('<circle cx="12" cy="5" r="2.2" fill="currentColor"/><path d="M12 8v7M7 10l5 1.5 5-1.5M9 21l3-6 3 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'), count: this.projectPoses.length || undefined });
				tabs.push({ key: 'sets', title: 'Conjuntos de seleção (Alt+1…9)', icon: P('<rect x="3" y="4" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="14" y="4" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="3" y="14" width="7" height="7" rx="1.5" fill="currentColor"/><rect x="14" y="14" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/>'), count: this.selectionSets.length || undefined });
			}
			if (bone && this.boneOf(bone) === bone) tabs.push({ key: 'control', title: 'Controle (forma do bone no viewport)', icon: P('<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/>') });
			if (bone) tabs.push({ key: 'hitbox', title: 'Hitbox (colisão do corpo rígido)', icon: P('<rect x="8" y="3" width="8" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 12h8" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2"/>') });
			if (this.selectedBone) {
				const icons = {
					constraints: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
					modifiers: '<path d="M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5a4 4 0 0 0 5.2-5.2l-2.4 2.4-2.6-.4-.4-2.6z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
				};
				for (const g of this.modGroups) tabs.push({ key: g.key, title: g.title, icon: icons[g.key] || icons.modifiers, count: this.groupMods(g).length });
			}
			return tabs;
		},
		activePropsTab() {
			const tabs = this.propsTabs;
			return (tabs.find(t => t.key === this.propsTab) || tabs[tabs.length - 1] || {}).key;
		},
		selectedNode() {
			return this.findNode(this.selected);
		},
		// Bone (grupo) controlado pelo gizmo: o próprio grupo selecionado ou o grupo pai do elemento
		selectedBone() {
			return this.boneOf(this.selected);
		},
		// Todos os bones selecionados (o principal por último)
		selectedBones() {
			const bones = [];
			for (const id of this.selection) {
				const bone = this.boneOf(id);
				if (bone && !bones.includes(bone)) bones.push(bone);
			}
			if (this.selectedBone) {
				const i = bones.indexOf(this.selectedBone);
				if (i >= 0) bones.splice(i, 1);
				bones.push(this.selectedBone);
			}
			return bones;
		},
		boneList() {
			const list = [];
			const walk = (nodes) => nodes.forEach(n => { if (n.kind === 'group') { list.push({ uuid: n.uuid, name: n.name }); walk(n.children); } });
			if (this.project) walk(this.project.outliner);
			// Alvos dos modificadores também são animáveis (keyframes de posição)
			for (const mod of this.modifiers) {
				if (mod.type !== 'ik' && mod.type !== 'lookat') continue;
				list.push({ uuid: mod.target, name: mod.targetName, locator: true });
				if (mod.poleTarget) list.push({ uuid: mod.poleTarget, name: mod.poleName, locator: true });
			}
			return list;
		},
		modifiers() {
			// Cada animação tem os seus modificadores; project.modifiers aponta para os da animação ativa
			return (this.animation && this.animation.modifiers) || [];
		},
		modifierTypes: () => MODIFIER_TYPES,
		// Painéis: Constraints (prendem/orientam o bone, como no Blender) e Modificadores (resolvem cadeias e simulam)
		modGroups: () => [
			{ key: 'constraints', title: 'Constraints', addLabel: 'Adicionar constraint', types: ['limitrot', 'lookat'],
				tip: 'Constraints do bone nesta animação (cada animação tem as suas)',
				addTip: 'Limit Rotation (limita os ângulos) ou Look At (olha para um ponto)',
				empty: 'Nenhuma constraint neste bone nesta animação. Limit Rotation limita os ângulos do bone por eixo (local ou global; o IK também respeita); Look At faz o bone olhar para um ponto.',
				menu: [
					{ title: 'Transformação', items: [{ type: 'limitrot', label: 'Limit Rotation', hint: 'Limita os ângulos do bone por eixo' }] },
					{ title: 'Rastreamento', items: [{ type: 'lookat', label: 'Look At', hint: 'O bone olha para um ponto' }] },
				] },
			{ key: 'modifiers', title: 'Modificadores', addLabel: 'Adicionar modificador', types: ['ik', 'fakeparent', 'physics', 'rigidbody', 'noise'],
				tip: 'Modificadores do bone nesta animação (cada animação tem os seus)',
				addTip: 'IK, Falso Parente, Física, Corpo rígido ou Ruído',
				empty: 'Nenhum modificador neste bone nesta animação. IK: selecione o bone final da cadeia (ex.: o pé). Falso Parente: o bone acompanha outro bone sem mudar o modelo (ex.: a perna segue o tronco). Física: selecione o primeiro bone (ex.: o início da cauda; ela desce pelos filhos). Corpo rígido: cai e colide com o chão e com o modelo.',
				menu: [
					{ title: 'Rastreamento', items: [{ type: 'ik', label: 'IK', hint: 'A ponta da cadeia segue um alvo (membro de 1 bone: joelho virtual)' }] },
					{ title: 'Relação', items: [{ type: 'fakeparent', label: 'Falso Parente', hint: 'O bone acompanha outro bone sem mudar a hierarquia do modelo' }] },
					{ title: 'Física', items: [
						{ type: 'physics', label: 'Física', hint: 'Cadeia com atraso e balanço (cauda, orelha, cabelo)' },
						{ type: 'rigidbody', label: 'Corpo rígido', hint: 'Cai e colide com o chão e com o modelo' }] },
					{ title: 'Procedural', items: [{ type: 'noise', label: 'Ruído / Onda', hint: 'Respiração, tremor, balanço contínuo (em loop)' }] },
				] },
		],
		modifierMenu: () => [
			{ title: 'Relação', items: [{ type: 'fakeparent', label: 'Falso Parente', hint: 'O bone acompanha outro bone sem mudar a hierarquia do modelo' }] },
			{ title: 'Transformação', items: [{ type: 'limitrot', label: 'Limit Rotation', hint: 'Limita os ângulos do bone por eixo' }] },
			{ title: 'Rastreamento', items: [
				{ type: 'ik', label: 'IK', hint: 'A ponta da cadeia segue um alvo (membro de 1 bone: joelho virtual)' },
				{ type: 'lookat', label: 'Look At', hint: 'O bone olha para um ponto' }] },
			{ title: 'Física', items: [
				{ type: 'physics', label: 'Física', hint: 'Cadeia com atraso e balanço (cauda, orelha, cabelo)' },
				{ type: 'rigidbody', label: 'Corpo rígido', hint: 'Cai e colide com o chão e com o modelo' }] },
		],
		poleDirections: () => POLE_DIRECTIONS,
		lookAxes: () => LOOK_AXES,
		// Modificadores do bone selecionado (ou do alvo IK selecionado)
		selectedModifiers() {
			const sel = this.selected;
			if (!sel) return [];
			return this.modifiers.filter(m => m.bone === this.selectedBone || m.target === sel || m.poleTarget === sel ||
				(SIM_TYPES.has(m.type) && this.physicsChainIds(m).includes(this.selectedBone)));
		},
		// Modificador dono do alvo/pole selecionado
		// Canal que a ferramenta ativa grava (alvos e poles não têm escala)
		toolChannel() {
			return this.tool === 'translate' || (this.tool === 'scale' && this.selectedLocator) ? 'position' : this.tool === 'scale' ? 'scale' : 'rotation';
		},
		selectedLocator() {
			return this.modifiers.find(m => m.target === this.selected || (m.poleTarget && m.poleTarget === this.selected)) || null;
		},
		selectedLocatorKind() {
			const m = this.selectedLocator;
			if (!m) return null;
			if (m.type === 'lookat') return 'ponto do Look At';
			return m.target === this.selected ? 'alvo IK' : 'pole IK';
		},
		// Alvos e poles de modificadores desativados (já cozinhados) não aparecem
		hiddenHelpers() {
			const set = new Set();
			for (const m of this.modifiers) if (!m.enabled) { set.add(m.target); if (m.poleTarget) set.add(m.poleTarget); }
			return set;
		},
		boneNames() {
			return Object.fromEntries(this.boneList.map(b => [b.uuid, b.name]));
		},
		// Começo igual em todas as animações, até o último ponto (ou dois-pontos): some na interface, como no Blockbench
		animationPrefix() {
			const names = ((this.project && this.project.animations) || []).map(a => String(a.name || ''));
			if (!names.length) return '';
			let prefix = (names[0].match(/^.*[.:](?=.)/) || [''])[0];
			while (prefix && !names.every(n => n.startsWith(prefix) && n.length > prefix.length)) {
				prefix = (prefix.slice(0, -1).match(/^.*[.:]/) || [''])[0];
			}
			return prefix;
		},
		animation() {
			return this.project && this.activeAnimation >= 0 ? this.project.animations[this.activeAnimation] || null : null;
		},
		// Bones da timeline depois do filtro (todos / só o selecionado / até N). Os fixos ficam sempre, fora da conta
		timelineShown() {
			const all = this.timelineBones.filter(id => this.boneNames[id] !== undefined && !this.hiddenHelpers.has(id));
			if (!this.timelineLimit) return all;
			const selected = this.selectedBones.filter(id => all.includes(id));
			const recent = this.timelineRecent.filter(id => all.includes(id));
			const keep = new Set(selected);
			if (this.timelineLimit < 0) { if (!keep.size && recent.length) keep.add(recent[0]); } // nada selecionado: fica o último
			else for (const id of [...recent, ...all]) { if (keep.size >= this.timelineLimit) break; if (!this.pinnedBones.includes(id)) keep.add(id); }
			return all.filter(id => keep.has(id) || this.pinnedBones.includes(id));
		},
		timelineLimitOptions() {
			const list = [2, 3, 5, 8, 12];
			if (this.timelineLimit > 0 && !list.includes(this.timelineLimit)) list.push(this.timelineLimit);
			return list.sort((a, b) => a - b);
		},
		// Canais de modificador com keyframes nesta animação (opções do filtro), com a quantidade de keyframes
		timelineFilterOptions() {
			const mods = new Map(this.modifiers.map(m => [m.uuid, m]));
			const count = new Map();
			for (const a of (this.animation ? this.animation.animators : [])) {
				const mod = mods.get(a.target);
				const params = mod ? ANIMATABLE_PARAMS[mod.type] || [] : [];
				for (const k of a.keyframes) {
					const ok = k.channel === 'adjust' ? this.boneNames[a.target] !== undefined : k.channel.startsWith('param:') && params.includes(k.channel.slice(6));
					if (ok) count.set(k.channel, (count.get(k.channel) || 0) + 1);
				}
			}
			if (this.timelineFilter && this.timelineFilter !== 'mods' && !count.has(this.timelineFilter)) count.set(this.timelineFilter, 0);
			const order = Object.keys(CHANNEL_LABELS);
			const pos = (ch) => ch === 'adjust' ? 1e9 : order.indexOf(ch);
			return [...count].map(([id, n]) => ({ id, n, label: CHANNEL_LABELS[id] || id })).sort((a, b) => pos(a.id) - pos(b.id));
		},
		// Linhas com o filtro de modificadores: todos os da animação, mesmo os de bones que não estão na timeline
		filteredRows() {
			const filter = this.timelineFilter;
			if (!filter || !this.animation) return [];
			const wanted = (ch) => filter === 'mods' || ch === filter;
			const animators = new Map(this.animation.animators.map(a => [a.target, a]));
			const channelsOf = (id, list) => { const a = animators.get(id); return a ? list.filter(ch => wanted(ch) && a.keyframes.some(k => k.channel === ch)) : []; };
			let rows = [];
			for (const { uuid: id, name } of this.boneList) {
				const channels = channelsOf(id, ['adjust']);
				if (channels.length) rows.push({ target: id, name, modifier: false, animator: animators.get(id), channels, bone: id });
			}
			for (const mod of this.modifiers) {
				const channels = channelsOf(mod.uuid, (ANIMATABLE_PARAMS[mod.type] || []).map(p => 'param:' + p));
				if (channels.length) rows.push({ target: mod.uuid, name: mod.name, modifier: true, modType: mod.type, animator: animators.get(mod.uuid), channels, bone: mod.bone, boneName: this.boneNames[mod.bone] });
			}
			rows = rows.filter(r => !this.filterHidden.includes(r.target));
			if (this.timelineLimit < 0 && this.selectedBones.length) rows = rows.filter(r => this.selectedBones.includes(r.bone));
			if (this.timelineLimit > 0) {
				const rank = (r) => { const i = this.timelineRecent.indexOf(r.bone); return i < 0 ? 1e9 : i; };
				rows = rows.slice().sort((a, b) => rank(a) - rank(b)).slice(0, this.timelineLimit);
			}
			const order = new Map(this.boneList.map((b, i) => [b.uuid, i]));
			const pos = (r) => order.has(r.bone) ? order.get(r.bone) : 1e9;
			return rows.sort((a, b) => pos(a) - pos(b));
		},
		timelineEmptyText() {
			if (!this.timelineFilter || !this.animation) return '';
			const what = this.timelineFilter === 'mods' ? 'de modificadores' : 'de ' + (CHANNEL_LABELS[this.timelineFilter] || this.timelineFilter);
			return 'Nenhum keyframe ' + what + (this.timelineLimit < 0 && this.selectedBones.length ? ' no que está selecionado.' : ' nesta animação.') + ' Escolha "Todos os keyframes" no funil para ver o resto.';
		},
		timelineRows() {
			if (this.timelineFilter) return this.filteredRows;
			const modById = new Map(this.modifiers.map(m => [m.uuid, m]));
			const animatorOf = (id) => this.animation ? this.animation.animators.find(a => a.target === id) || null : null;
			const boneRow = (id) => {
				const animator = animatorOf(id);
				// Só os canais que têm keyframes (organização); bone sem nenhum keyframe mostra só o nome
				return { target: id, name: this.boneNames[id], modifier: false, animator,
					channels: [...CHANNELS, 'adjust'].filter(ch => animator && animator.keyframes.some(k => k.channel === ch)) };
			};
			// Modificador com parâmetros animados: linha própria com um canal por parâmetro
			const modRow = (mod) => {
				const animator = animatorOf(mod.uuid);
				const channels = (ANIMATABLE_PARAMS[mod.type] || []).map(p => 'param:' + p).filter(ch => animator && animator.keyframes.some(k => k.channel === ch));
				return channels.length ? { target: mod.uuid, name: mod.name, modifier: true, modType: mod.type, animator, channels } : null;
			};
			const pinned = this.pinnedBones;
			const bones = this.timelineShown.slice();
			// Fixos primeiro (na ordem em que foram fixados)
			if (pinned.length) bones.sort((a, b) => (pinned.includes(a) ? pinned.indexOf(a) : 1e9) - (pinned.includes(b) ? pinned.indexOf(b) : 1e9));
			const visible = new Set(bones);
			const placed = new Set();
			// A linha do modificador fica logo abaixo do bone dele (o final; senão o inicial ou o alvo),
			// então aparece e some junto com o bone
			const anchorOf = (mod) => [mod.bone, mod.chainRoot, mod.target].find(id => id && visible.has(id));
			const rows = [];
			for (const id of bones) {
				rows.push(boneRow(id));
				for (const mod of this.modifiers) {
					if (placed.has(mod.uuid) || this.hiddenModRows.includes(mod.uuid) || anchorOf(mod) !== id) continue;
					const r = modRow(mod);
					if (r) { rows.push(r); placed.add(mod.uuid); }
				}
			}
			// Modificadores cujo bone não está na timeline, mas que foram mostrados de propósito
			for (const id of this.timelineBones) {
				const mod = modById.get(id);
				if (!mod || placed.has(id) || (this.timelineLimit && !visible.has(mod.bone))) continue;
				const r = modRow(mod);
				if (r) { rows.push(r); placed.add(id); }
			}
			return rows;
		},
		selectedKeyframeObjects() {
			if (!this.animation || !this.selectedKeyframes.length) return [];
			const set = new Set(this.selectedKeyframes);
			const result = [];
			for (const animator of this.animation.animators) {
				for (const kf of animator.keyframes) if (set.has(kf.uuid)) result.push({ kf, animator });
			}
			return result;
		},
		molangAxes() {
			return this.molangAxesFor(this.selectedKeyframeObjects);
		},
		keyframeInfo() {
			const list = this.selectedKeyframeObjects;
			if (list.length !== 1) return null;
			const { kf, animator } = list[0];
			return { kf, animator, boneName: this.boneNames[animator.target] || animator.name };
		},
		formatLabel() {
			if (!this.project) return '';
			if (this.project.format === 'java_block') return 'Java Block/Item';
			const names = { free: 'Genérico', bedrock: 'Bedrock Entity', bedrock_old: 'Bedrock (legado)', java_block: 'Java Block/Item', modded_entity: 'Modded Entity', optifine_entity: 'OptiFine Entity', skin: 'Skin' };
			const kind = this.project.bedrockGeometry && /\.json$/i.test(this.project.path || '') ? 'geo.json · ' : this.project.path && /\.abmodel$/i.test(this.project.path) ? 'abmodel · ' : 'bbmodel · ';
			return kind + (names[this.project.modelFormat] || this.project.modelFormat);
		},
		menus() {
			const item = (action, label, enabled = true) => ({ action, label: label || (ACTIONS.find(a => a.id === action) || {}).label, enabled });
			const sep = { separator: true };
			const hasProject = !!this.project;
			const hasGroups = hasProject && this.project.outliner.some(n => n.kind === 'group');
			return [
				{ id: 'file', label: 'Arquivo', items: [
					item('new_tab'), item('open_model', 'Abrir modelo…'), item('open_player', 'Player (Steve): animar'), item('open_player_model', 'Player (Steve): modelar'), item('close_tab'), sep,
					item('save', null, hasProject), item('save_as', 'Salvar como…', hasProject), item('export_bbmodel', 'Exportar .bbmodel (com bake)…', hasProject), item('export_bedrock_model', 'Exportar modelo Bedrock (.geo.json)…', hasProject && isBedrockFormat(this.project)), item('export_bedrock_animations', 'Exportar animações Bedrock (.animation.json)…', hasProject && this.project.animations.length > 0), sep,
					item('import_from_model', 'Importar animações de outro modelo…', hasProject), item('export_video', 'Exportar vídeo / GIF…', !!this.animation), item('export_controller', 'Exportar animation controller…', hasProject && this.project.animations.length > 0), item('validate', 'Validar para o Minecraft', hasProject), sep,
					item('pick_style_folder', this.styleFolder ? 'Trocar pasta de referência do estilo…' : 'Pasta de referência do estilo…'), item('update_style_skill', 'Atualizar skill de estilo', !!this.styleFolder && !this.styleBusy), sep,
					item('settings', 'Configurações…'), sep, item('quit', 'Sair'),
				] },
				{ id: 'edit', label: 'Editar', items: [
					item('undo', null, this.canUndo), item('redo', null, this.canRedo), item('show_history', this.historyOpen ? 'Fechar histórico' : 'Histórico…', hasProject), item('command_palette', 'Paleta de comandos…'), sep,
					item('add_keyframe', null, hasProject), item('add_keyframe_column', 'Adicionar coluna de keyframes', hasProject),
					item('select_keyframe_column', null, !!this.animation), item('delete_keyframes', null, this.selectedKeyframes.length > 0), sep,
					item('select_all', null, !!this.animation), item('invert_selection', null, !!this.animation), item('deselect'), sep,
					item('copy', this.focusedMod ? 'Copiar modificador' : null, this.selectedKeyframes.length > 0 || !!this.focusedMod), item('cut', null, this.selectedKeyframes.length > 0),
					item('paste', this.clipboardKind === 'modifier' ? 'Colar modificador nos bones selecionados' : null, this.hasClipboard && hasProject), item('duplicate', this.selectedKeyframes.length ? 'Duplicar keyframes' : (this.animation ? 'Duplicar animação' : null), this.selectedKeyframes.length > 0 || !!this.animation), sep,
					item('copy_world_pose', 'Copiar pose absoluta', this.selectedBones.length > 0),
					item('paste_world_pose', 'Colar pose absoluta', this.hasWorldPose && hasProject),
					item('paste_world_pose_range', 'Colar pose absoluta nos quadros dos keyframes selecionados', this.hasWorldPose && this.selectedKeyframes.length > 1),
				] },
				{ id: 'tools', label: 'Ferramentas', items: [
					item('toggle_modeling', this.modeling ? 'Voltar para o modo Animar' : 'Modelar (editar o modelo)', this.canModel), sep,
					item('tool_move', 'Mover'), item('tool_rotate', 'Girar'), item('tool_scale', 'Redimensionar'), sep,
					item('grab', null, !!this.selectedBone),
					item('toggle_space', this.space === 'local' ? 'Usar eixos globais' : 'Usar eixos locais'),
					item('select_parent', null, !!this.selectedBone),
					item('add_ik', null, !!this.selectedBone && !this.selectedLocator), sep,
					item('toggle_mirror', this.autoMirror ? 'Desligar espelhamento left/right' : 'Ligar espelhamento left/right'),
					item('toggle_onion', this.onionEnabled ? 'Desligar onion skin' : 'Ligar onion skin', !!this.project), sep,
					item('add_selection_set', 'Criar conjunto de seleção', this.selectedBones.length > 0), item('save_pose', 'Salvar pose na biblioteca', hasProject),
				] },
				...(this.modeling ? [{ id: 'model', label: 'Modelo', items: [
					item('model_add_cube', 'Novo cubo'), item('model_add_group', 'Novo bone'), sep,
					item('model_center_pivot', 'Centralizar pivô', !!this.modelNode), item('model_center_pivot_box', 'Pivô no centro da caixa da geometria', !!this.modelNode), item('model_center_pivot_base', 'Pivô na base da geometria', !!this.modelNode), sep,
					item('model_apply_rotation', 'Aplicar rotação', !!this.modelNode && this.modelNode.kind !== 'cube'), item('model_align_rotation', 'Alinhar rotação aos cubos', !!this.modelNode), item('model_align_rotation_chain', 'Alinhar a cadeia aos cubos', !!this.modelNode), sep,
					item('model_group', 'Agrupar em um bone', !!this.modelNode), item('model_ungroup', 'Desagrupar', !!this.modelNode && this.modelNode.kind === 'group'), item('duplicate', 'Duplicar', !!this.modelNode), item('model_rename', 'Renomear', !!this.modelNode), item('delete_keyframes', 'Excluir', !!this.modelNode), sep,
					item('model_flip_x', 'Espelhar em X', !!this.modelNode), item('model_flip_y', 'Espelhar em Y', !!this.modelNode), item('model_flip_z', 'Espelhar em Z', !!this.modelNode),
				] }] : [{ id: 'animation', label: 'Animação', items: [
					item('new_animation', 'Nova animação', hasProject), item('duplicate_animation', 'Duplicar animação', !!this.animation), item('duplicate_animation_mirror', 'Duplicar animação espelhada', !!this.animation), item('play', null, !!this.animation), sep,
					item('prev_frame'), item('next_frame'), item('prev_keyframe'), item('next_keyframe'), item('goto_start'), item('goto_end'), sep, item('flip_x', null, !!this.animation), item('flip_y', null, !!this.animation), item('flip_z', null, !!this.animation), sep,
					item('cycle_interpolation', null, this.selectedKeyframes.length > 0),
					item('reset_keyframes', null, !!this.selectedBone || this.selectedKeyframes.length > 0), item('reset_rotation', null, !!this.selectedBone), item('reset_position', null, !!this.selectedBone), item('reset_scale', null, !!this.selectedBone), sep,
					item('toggle_rotation_mode', this.rotationMode === 'euler' ? 'Prévia de rotação: quaternion (caminho curto)' : 'Prévia de rotação: Euler (igual ao Minecraft)'),
					item('mirror_selected', 'Espelhar keyframes selecionados', !!this.animation && (this.selectedKeyframes.length > 0 || this.selection.length > 0)), item('mirror_offset', null, !!this.animation && this.selection.length > 0), item('mirror_after', null, !!this.animation && this.selection.length > 0), item('mirror_before', null, !!this.animation && this.selection.length > 0), item('mirror_ik_target', 'Espelhar alvo do IK (daqui até o fim)', !!this.animation && this.selection.length > 0), item('mirror_ik_target_all', 'Espelhar alvo do IK (animação inteira)', !!this.animation && this.selection.length > 0),
					item('bake_rotations', null, !!this.animation),
					item('bake_modifiers', null, !!this.animation && this.modifiers.some(m => m.enabled)), sep,
					item('breakdown', 'Intermediária (breakdowner)', !!this.animation && this.selectedBones.length > 0), item('set_bezier', 'Interpolação Bézier', this.selectedKeyframes.length > 0),
					item('anim_speed', 'Velocidade da animação…', !!this.animation), item('toggle_loop_ends', (this.loopEnds ? '✓ ' : '') + 'Loop: manter início e fim iguais'), item('close_loop', null, !!this.animation), item('phase_shift', 'Ciclo: deslocar fase…', !!this.animation),
					item('clean_channels', null, !!this.animation), item('decimate', 'Decimar keyframes…', !!this.animation), item('smooth_keys', 'Suavizar keyframes…', this.selectedKeyframes.length > 2),
					item('add_marker', null, !!this.animation), item('set_preview_range', 'Intervalo de preview', !!this.animation), item('clear_preview_range', null, !!(this.animation && this.animation.previewRange)),
					item('reverse_keys', 'Inverter trecho', this.selectedKeyframes.length > 1), item('toggle_pin', 'Fixar bones no topo da timeline', this.selectedBones.length > 0),
					item('add_layer', 'Criar camada de ajuste', !!this.animation && !this.additiveBase), item('flatten_layer', 'Achatar camada na base', !!this.additiveBase),
					item('preview_transition', 'Prévia de transição…', hasProject && this.project.animations.length > 1),
					item('generate_cycle', 'Gerar animação pronta…', hasProject), item('save_to_library', 'Salvar animação na biblioteca', !!this.animation), item('open_anim_library', 'Biblioteca de animações', hasProject), item('toggle_graph', this.timelineView === 'graph' ? 'Voltar para a timeline' : 'Editor de curvas'), sep,
					item('timeline_show_all', 'Mostrar na timeline todos os bones com keyframes', hasProject),
					item('timeline_hide_all', 'Esconder todos os bones da timeline', hasProject),
					item('timeline_only_selected', this.timelineLimit === -1 ? 'Timeline: mostrar todos os elementos' : 'Timeline: ver só o selecionado', hasProject),
					item('timeline_modifiers', this.timelineFilter ? 'Timeline: mostrar todos os keyframes' : 'Timeline: ver só keyframes de modificadores', hasProject),
				] }]),
				{ id: 'view', label: 'Visualizar', items: [
					item('frame_model', null, hasProject), item('frame_selected', null, this.selection.length > 0), item('center_selected', null, hasProject), item('toggle_grid'), item('toggle_ground', this.showGround ? 'Esconder chão' : 'Mostrar chão'), item('toggle_hitboxes', this.showHitboxes ? 'Esconder hitboxes' : 'Mostrar hitboxes', hasProject), item('toggle_controls', this.showControls ? 'Esconder controles' : 'Mostrar controles', hasProject), sep,
					item('expand_groups', 'Expandir todos os grupos', hasGroups), item('collapse_groups', 'Recolher todos os grupos', hasGroups), item('show_groups', 'Mostrar todos os grupos', hasGroups), item('hide_groups', 'Esconder todos os grupos', hasGroups), sep,
					item('hide_selected', 'Esconder selecionados', this.selection.length > 0), item('hide_unselected', 'Esconder todos, menos os selecionados', this.selection.length > 0), item('show_all', 'Mostrar tudo', hasProject), sep,
					item('view_front'), item('view_back'), item('view_right'), item('view_left'), item('view_top'), item('view_bottom'), item('toggle_ortho', this.ortho ? 'Vista em perspectiva' : 'Vista ortográfica'), sep,
					item('toggle_motion_path', this.showMotionPath ? 'Esconder caminho de movimento' : 'Caminho de movimento', hasProject), item('toggle_limit_fans', this.showLimitFans ? 'Esconder limites de rotação' : 'Mostrar limites de rotação', hasProject), item('load_reference', this.reference ? 'Trocar referência…' : 'Imagem / vídeo de referência…', hasProject), sep,
					item('fullscreen'), item('devtools'),
				] },
				{ id: 'help', label: 'Ajuda', items: [
					item('settings', 'Atalhos do teclado…'), item('about', 'Sobre o AnimatorBench'),
				] },
			];
		},
		actionsByCategory() {
			const groups = {};
			for (const a of ACTIONS) (groups[a.category] = groups[a.category] || []).push(a);
			return groups;
		},
		conflicts() {
			const seen = {};
			const result = {};
			for (const a of ACTIONS) {
				const combo = this.keybinds[a.id];
				if (!combo) continue;
				const key = (a.mode || '') + combo; // cada modo tem os seus atalhos
				if (seen[key]) { result[a.id] = seen[key]; result[seen[key]] = a.id; } else seen[key] = a.id;
			}
			return result;
		},
	},
	watch: {
		propsTab() { this.saveSettings(); },
		timelineLimit() { this.saveSettings(); },
		// Esconder um elemento da timeline tira da seleção os keyframes dele (nada invisível fica selecionado)
		timelineRows() {
			if (!this.selectedKeyframes.length) return;
			const visible = new Set(this.visibleKeyframes().map(e => e.kf.uuid));
			const keep = this.selectedKeyframes.filter(id => visible.has(id));
			if (keep.length !== this.selectedKeyframes.length) this.selectedKeyframes = keep;
		},
		selectedBone() {
			this.attachGizmo();
		},
		modelSnap() { this.saveSettings(); },
		modelKeep() { this.saveSettings(); },
		// Selecionar um bone o traz de volta para a timeline (e ele continua lá), inclusive depois de "Esconder todos"
		selection() {
			if (this.modeling) { this.syncModelGizmo(); return; }
			for (const bone of this.selectedBones) this.ensureTimelineBone(bone);
			const now = this.selectedBones.slice().reverse();
			if (now.length) this.timelineRecent = [...now, ...this.timelineRecent.filter(id => !now.includes(id))].slice(0, 50);
			this.updateOnion();
			this.syncControls();
			if (this.showMotionPath) this.updateMotionPath();
		},
		time() { if (this.reference) this.syncReferenceVideo(); },
		openPaths: { handler() { this.syncWatchedFiles(); } },
		showControls() { this.saveSettings(); this.syncControls(); },
		showLimitFans() { this.saveSettings(); },
		showGround() { viewport.setGroundVisible(this.showGround); this.saveSettings(); },
		styleFolder() { this.saveSettings(); },
		styleAutoUpdate() { this.saveSettings(); },
		// Leques do Limit Rotation: os dos bones selecionados e o do card em foco
		limitFanMods: { immediate: true, handler(list) { if (viewport) viewport.limitFanMods = list; } },
		rotationSnap() { this.saveSettings(); viewport.setSnaps(this.rotationSnap, this.modeling ? 0 : this.positionSnap); },
		positionSnap() { this.saveSettings(); viewport.setSnaps(this.rotationSnap, this.positionSnap); },
		autoMirror() { this.saveSettings(); },
		bakeTolerance() { this.saveSettings(); },
		confirmUnsaved() { this.saveSettings(); },
		autosaveMinutes() { this.saveSettings(); this.setupAutosave(); },
		rotationMode() { this.saveSettings(); this.refreshPose(); },
		showHitboxes() { this.saveSettings(); this.syncHitboxes(); },
		autoMirror() { this.saveSettings(); },
		mirrorAuto() { mirrorBase = null; this.saveSettings(); },
		loopEnds() { this.saveSettings(); },
		mirrorPhaseMode() { mirrorBase = null; this.saveSettings(); },
		mirrorPhaseCustom() { mirrorBase = null; this.saveSettings(); },
		defaultInterpolation() { this.saveSettings(); },
		project() { this.layerAnims = []; if (this.modeling && !this.canModel) this.setModeling(false); },
		selected() { this.syncHitboxes(); this.modelReveal(); },
		onionEnabled() { this.updateOnion(); },
		onionTime() { this.updateOnion(); },
		openLastOnStart() { this.saveSettings(); },
		space(value) { if (this.modeling) this.syncModelGizmo(); else viewport.setSpace(value); this.saveSettings(); },
	},
	mounted() {
		viewport = new Viewport(this.$refs.viewport);
		viewport.limitFanMods = this.limitFanMods;
		viewport.setGroundVisible(this.showGround);
		window.animatorbenchDebug = { viewport, app: this }; // acesso para depuração e testes
		setToolContext({
			viewport: () => viewport, prepared: () => prepared, bridge,
			undoLabels: () => undoLabels, redoLabels: () => redoLabels,
			dropRedo: () => { redoStack.pop(); redoLabels.pop(); this.updateUndoState(); },
			parseBedrock: (json, project) => parseBedrockAnimations(json, project),
		});
		setModelContext({ viewport: () => viewport, alt: () => altHeld, setParents: (map) => { parentGroupOf = map; } });
		viewport.onSelect = (uuid, mods) => this.selectFromViewport(uuid, mods);
		viewport.onFrame = (delta) => this.tick(delta);
		viewport.onGizmoStart = () => { if (this.modeling) this.modelDragStart(); else this.onGizmoStart(); };
		viewport.onGrabInfo = (info) => { this.grabInfo = info; };
		// Botão direito no viewport: clique sem arrastar abre o menu (arrastar continua movendo a câmera)
		{
			const el = viewport.renderer.domElement;
			let rightDown = null;
			el.addEventListener('pointerdown', (e) => { if (e.button === 2) rightDown = [e.clientX, e.clientY]; });
			el.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				const d = rightDown;
				rightDown = null;
				if (!d || this.grabbing || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 5) return;
				this.openViewportMenu(e);
			});
		}
		viewport.onGizmoChange = (obj, mode) => { if (this.modeling) this.modelDragChange(obj, mode); else this.onGizmoChange(obj, mode); };
		viewport.onGrabEnd = (cancel) => { if (this.modeling) { this.grabbing = false; this.modelDragEnd(cancel); return; } this.onGrabEnd(cancel); this.resumePhysics(); };
		viewport.onGizmoEnd = () => { if (this.modeling) { this.modelDragEnd(false); return; } this.dropEmptyUndo(); this.resumePhysics(); };
		viewport.onGizmoPrepare = () => this.modeling || this.suspendPhysicsFor(this.selectedBones, true);
		viewport.onGizmoCancel = () => this.modeling || this.resumePhysics();
		viewport.setTransformMode(this.tool);
		viewport.setSpace(this.space);
		viewport.setSnaps(this.rotationSnap, this.positionSnap);

		bridge.on('file:open', (file) => { this.openFile(file); this.loadRecent(); });
		bridge.on('dev:css', () => this.devReloadCss());
		bridge.on('dev:reload', () => this.devReload());
		bridge.on('dev:relaunch', () => this.devReload(true));
		bridge.on('file:changed', (p) => this.onFileChanged(p));
		this.loadAnimLibrary();
		this.loadStyleInfo();
		this.loadUpdateInfo();
		this.recoveryTimer = setInterval(() => this.recoveryTick(), 30000);
		setTimeout(() => this.checkRecovery(), 1500);
		bridge.on('app:close-request', () => this.requestQuit());
		window.addEventListener('mousedown', () => { this.mouseHeld = true; }, true);
		window.addEventListener('mouseup', () => { this.mouseHeld = false; }, true);
		this.setupAutosave();
		this.loadRecent().then(async () => {
			if (await this.devRestore()) return;
			const info = await bridge.startupInfo();
			if (this.openLastOnStart && !info.hasStartupFile && this.recentFiles.length && !this.project) {
				bridge.openRecent(this.recentFiles[0].path);
			}
		});
		window.addEventListener('keydown', (e) => this.onKeyDown(e), true);
		for (const ev of ['keydown', 'keyup', 'pointerdown', 'pointermove']) window.addEventListener(ev, (e) => { altHeld = !!e.altKey; }, true);
		window.addEventListener('blur', () => { altHeld = false; });
		// Fase normal (bolha): os menus usam @mousedown.stop para não fecharem ao clicar dentro deles
		window.addEventListener('mousedown', () => { this.mirrorMenuOpen = false; this.addModifierOpen = false; this.ctxMenu = null; });
		window.addEventListener('blur', () => { this.ctxMenu = null; });
		// Captura: clicar fora de um card de modificador tira o foco dele (Ctrl+C volta a copiar keyframes)
		window.addEventListener('mousedown', (e) => {
			if (!(e.target.closest && e.target.closest('.modifier-card'))) this.focusedMod = null;
		}, true);
		window.addEventListener('mousedown', (e) => {
			if (this.openMenu && !e.target.closest('.menubar')) this.openMenu = null;
		});
	},
	methods: {
		// Nome curto para listas; o completo continua no campo Nome e nas dicas
		animLabel(anim) {
			const name = String((anim && anim.name) || '');
			return name.startsWith(this.animationPrefix) ? name.slice(this.animationPrefix.length) : name;
		},
		...toolMethods,
		...modelingMethods,
		// ---------------- Atalhos ----------------
		combo(id) {
			return formatCombo(this.keybinds[id]);
		},
		onKeyDown(e) {
			if (this.capturingAction) { this.captureKey(e); return; }
			if (this.ctxMenu) { this.ctxMenuKey(e); return; }
			if (this.breakdown) { this.breakdownKey(e); return; }
			if (this.transition && (e.key === 'Escape' || e.key === ' ')) { e.preventDefault(); this.stopTransition(); return; }
			if (this.paletteOpen && e.key === 'Escape') { this.paletteOpen = false; return; }
			// Durante o G: X/Y/Z restringem o eixo, Enter confirma, Esc cancela
			if (this.grabbing) {
				const k = e.key.toLowerCase();
				e.preventDefault();
				e.stopPropagation();
				if (k === 'x' || k === 'y' || k === 'z') viewport.setGrabAxis(k.toUpperCase(), e.shiftKey);
				else if (/^[0-9.,-]$/.test(e.key) || k === 'backspace') viewport.typeGrab(e.key);
				else if (k === 'enter' || k === ' ') viewport.endGrab(false);
				else if (k === 'escape') viewport.endGrab(true);
				return;
			}
			const tag = e.target.tagName;
			// Sliders, caixas e listas (sem texto para copiar) deixam passar Ctrl+C/Ctrl+V/Ctrl+Z etc.
			const noText = (tag === 'INPUT' && /^(range|checkbox|radio|button)$/.test(e.target.type)) || tag === 'SELECT';
			if ((tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') && !(noText && (e.ctrlKey || e.metaKey))) return;
			const combo = eventToCombo(e);
			if (!combo) return;
			if (this.closePrompt) {
				if (combo === 'Escape') this.answerUnsaved('cancel');
				return;
			}
			if (this.settingsOpen || this.aboutOpen) {
				if (combo === 'Escape') { this.settingsOpen = false; this.aboutOpen = false; }
				return;
			}
			if (this.toolDialog || this.validatorOpen || this.retarget || this.paletteOpen || this.newAnimDialog) {
				if (combo === 'Escape') { this.newAnimDialog = null; this.toolDialog = null; this.validatorOpen = false; this.retarget = null; this.paletteOpen = false; }
				return;
			}
			// No modo Modelar os atalhos dele vêm antes; fora dele, não valem
			let action = (this.modeling && ACTIONS.find(a => a.mode === 'model' && this.keybinds[a.id] === combo)) || ACTIONS.find(a => a.mode !== 'model' && this.keybinds[a.id] === combo);
			if (!action && combo === 'Ctrl+Shift+Z') action = { id: 'redo' };
			// Alt+1…9: conjuntos de seleção (quando a tecla não tem outra ação)
			if (!action && /^Alt\+[1-9]$/.test(combo) && this.project) { e.preventDefault(); this.selectSetIndex(Number(combo.slice(4)) - 1); return; }
			if (!action) return;
			e.preventDefault();
			e.stopPropagation();
			this.runAction(action.id);
		},
		runAction(id) {
			this.openMenu = null;
			const def = ACTIONS.find(a => a.id === id);
			if (def) { undoHint = def.label; setTimeout(() => { if (undoHint === def.label) undoHint = null; }, 0); }
			if (this.modeling && this.modelAction(id, def)) return;
			if (def && def.mode === 'model') { this.flash('Este comando é do modo Modelar (' + this.combo('toggle_modeling') + ').', 'info'); return; }
			const handlers = {
				toggle_modeling: () => this.setModeling(!this.modeling),
				new_tab: () => this.newTab(),
				open_model: () => this.openDialog(),
				open_player: () => this.openPlayer(false),
				open_player_model: () => this.openPlayer(true),
				save: () => this.saveProject('save'),
				save_as: () => this.saveProject('save_as'),
				export_bbmodel: () => this.saveProject('export_bbmodel'),
				export_bedrock_model: () => this.exportBedrockModel(),
				export_bedrock_animations: () => this.exportBedrockAnimations(),
				close_tab: () => this.closeTab(this.activeTab),
				settings: () => { this.settingsOpen = true; },
				undo: () => this.undo(),
				redo: () => this.redo(),
				deselect: () => { this.selectedKeyframes = []; this.select(null); },
				tool_move: () => { this.setTool('translate'); this.space = 'local'; },
				tool_rotate: () => { this.setTool('rotate'); this.space = 'local'; },
				tool_scale: () => this.setTool('scale'), // a escala é sempre nos eixos do próprio bone
				tool_move_global: () => { this.setTool('translate'); this.space = 'world'; },
				tool_rotate_global: () => { this.setTool('rotate'); this.space = 'world'; },
				flip_x: () => this.flipKeyframes('x'),
				flip_y: () => this.flipKeyframes('y'),
				flip_z: () => this.flipKeyframes('z'),
				grab: () => this.startGrab(),
				toggle_space: () => { this.space = this.space === 'local' ? 'world' : 'local'; },
				toggle_mirror: () => { this.autoMirror = !this.autoMirror; this.flash(this.autoMirror ? 'Espelhamento automático ligado.' : 'Espelhamento automático desligado.', 'info'); },
				toggle_onion: () => this.toggleOnion(),
				mirror_selected: () => this.mirrorSelected(),
				mirror_offset: () => this.mirrorReplace('all'),
				mirror_after: () => this.mirrorReplace('after'),
				mirror_before: () => this.mirrorReplace('before'),
				mirror_ik_target: () => this.mirrorSelectedIKTarget(false),
				mirror_ik_target_all: () => this.mirrorSelectedIKTarget(true),
				select_parent: () => this.selectParent(null),
				add_keyframe: () => this.addKeyframes([this.toolChannel]),
				add_keyframe_column: () => this.addKeyframeColumn(),
				select_keyframe_column: () => this.selectKeyframeColumn(),
				delete_keyframes: () => this.deleteKeyframes(),
				play: () => this.togglePlay(),
				prev_frame: () => this.stepFrame(-1),
				next_frame: () => this.stepFrame(1),
				timeline_show_all: () => this.timelineShowAll(),
				timeline_hide_all: () => this.timelineHideAll(),
				timeline_modifiers: () => this.setTimelineFilter(this.timelineFilter ? '' : 'mods'),
				timeline_only_selected: () => { this.timelineLimit = this.timelineLimit === -1 ? 0 : -1; },
				frame_model: () => viewport.frameModel(),
				expand_groups: () => this.setGroupsOpen(true),
				collapse_groups: () => this.setGroupsOpen(false),
				show_groups: () => this.setGroupsVisible(true),
				hide_groups: () => this.setGroupsVisible(false),
				hide_selected: () => this.hideSelected(false),
				hide_unselected: () => this.hideSelected(true),
				show_all: () => this.showAllNodes(),
				toggle_grid: () => this.toggleGrid(),
				toggle_ground: () => { this.showGround = !this.showGround; },
				toggle_hitboxes: () => { this.showHitboxes = !this.showHitboxes; },
				toggle_controls: () => { this.showControls = !this.showControls; },
				fullscreen: () => bridge.window('fullscreen'),
				devtools: () => bridge.window('devtools'),
				quit: () => bridge.window('close'),
				about: () => { this.aboutOpen = true; },
				new_animation: () => this.project && this.askNewAnimation(),
				select_all: () => this.selectAllKeyframes(),
				invert_selection: () => this.invertKeyframeSelection(),
				copy: () => { if (this.focusedMod && this.modifiers.some(m => m.uuid === this.focusedMod)) this.copyModifier(this.modifiers.find(m => m.uuid === this.focusedMod)); else this.copyKeyframes(false); },
				cut: () => this.copyKeyframes(true),
				paste: () => { if (this.clipboardKind === 'modifier') this.pasteModifier(); else this.pasteKeyframes(); },
				duplicate: () => {
					if (this.selectedKeyframes.length) { if (this.copyKeyframes(false)) this.pasteKeyframes(); }
					else this.duplicateAnimation();
				},
				duplicate_animation: () => this.duplicateAnimation(),
				duplicate_animation_mirror: () => this.duplicateAnimation(true),
				copy_world_pose: () => this.copyWorldPose(),
				paste_world_pose: () => this.pasteWorldPose(false),
				paste_world_pose_range: () => this.pasteWorldPose(true),
				delete_keyframes_alt: () => this.deleteKeyframes(),
				cycle_interpolation: () => this.cycleInterpolation(),
				reset_keyframes: () => this.resetKeyframes(),
				reset_rotation: () => this.resetChannel('rotation'),
				reset_position: () => this.resetChannel('position'),
				reset_scale: () => this.resetChannel('scale'),
				toggle_rotation_mode: () => { this.rotationMode = this.rotationMode === 'euler' ? 'quaternion' : 'euler'; },
				bake_rotations: () => this.bakeRotations(),
				bake_modifiers: () => this.bakeModifiers(null),
				add_ik: () => this.addModifier('ik'),
				prev_keyframe: () => this.jumpKeyframe(-1),
				next_keyframe: () => this.jumpKeyframe(1),
				goto_start: () => this.seek(0),
				goto_end: () => this.seek(this.animation ? this.animation.length : 0),
				frame_selected: () => viewport.frameObjects(this.selection),
				center_selected: () => viewport.centerObjects(this.selection),
				view_front: () => viewport.setView('front'),
				view_back: () => viewport.setView('back'),
				view_right: () => viewport.setView('right'),
				view_left: () => viewport.setView('left'),
				view_top: () => viewport.setView('top'),
				view_bottom: () => viewport.setView('bottom'),
				command_palette: () => this.openPalette(),
				reverse_keys: () => this.reverseKeys(),
				toggle_pin: () => this.togglePinSelected(),
				add_layer: () => this.createAdditiveLayer(),
				flatten_layer: () => this.flattenLayer(),
				preview_transition: () => this.askTransition(),
				show_history: () => { this.historyOpen = !this.historyOpen; },
				add_selection_set: () => this.project && this.addSelectionSet(),
				import_from_model: () => this.importFromModel(),
				export_video: () => this.project && this.askExportVideo(),
				export_controller: () => this.askController(),
				validate: () => this.runValidator(),
				breakdown: () => this.startBreakdown(),
				toggle_graph: () => { this.timelineView = this.timelineView === 'graph' ? 'dope' : 'graph'; this.saveSettings(); },
				add_marker: () => this.addMarker(),
				prev_marker: () => this.jumpMarker(-1),
				next_marker: () => this.jumpMarker(1),
				set_preview_range: () => this.animation && this.previewFromSelection(),
				clear_preview_range: () => this.clearPreviewRange(),
				close_loop: () => this.closeLoop(),
				toggle_loop_ends: () => this.setLoopEnds(!this.loopEnds),
				phase_shift: () => this.askPhaseShift(),
				anim_speed: () => this.askSpeed(),
				clean_channels: () => this.cleanChannels(),
				decimate: () => this.askDecimate(),
				smooth_keys: () => this.askSmooth(),
				set_bezier: () => this.setInterpolationAll('bezier'),
				generate_cycle: () => this.askGenerateCycle(),
				save_to_library: () => this.saveAnimationToLibrary(),
				open_anim_library: () => { this.propsTab = 'anims'; },
				update_style_skill: () => this.updateStyleSkill(),
				pick_style_folder: () => this.pickStyleFolder(),
				save_pose: () => this.project && this.savePose(this.poseScope),
				toggle_ortho: () => this.toggleOrtho(),
				toggle_motion_path: () => this.toggleMotionPath(),
				toggle_limit_fans: () => { this.showLimitFans = !this.showLimitFans; this.flash(this.showLimitFans ? 'Limites de rotação visíveis (bone selecionado).' : 'Limites de rotação escondidos.', 'info'); },
				load_reference: () => this.loadReference(),
			};
			if (handlers[id]) handlers[id]();
		},
		captureKey(e) {
			e.preventDefault();
			e.stopPropagation();
			const combo = eventToCombo(e);
			if (!combo) return;
			if (combo === 'Escape') { this.capturingAction = null; return; }
			this.$set(this.keybinds, this.capturingAction, combo);
			saveKeybinds(this.keybinds);
			this.capturingAction = null;
		},
		clearKeybind(id) {
			this.$set(this.keybinds, id, '');
			saveKeybinds(this.keybinds);
		},
		resetKeybind(id) {
			this.$set(this.keybinds, id, ACTIONS.find(a => a.id === id).default);
			saveKeybinds(this.keybinds);
		},
		resetAllKeybinds() {
			this.keybinds = defaultKeybinds();
			saveKeybinds(this.keybinds);
		},
		// Divisórias entre painéis: arrastar muda o tamanho (salvo nas configurações)
		startPanelResize(which, e) {
			if (e.button !== 0) return;
			e.preventDefault();
			const start = { x: e.clientX, y: e.clientY, size: this.panelSizes[which] };
			const limits = { left: [160, 600], right: [200, 700], timeline: [90, window.innerHeight - 200], textures: [60, window.innerHeight - 260] };
			document.body.classList.add(which === 'timeline' || which === 'textures' ? 'resizing-h' : 'resizing-v');
			const move = (ev) => {
				let d;
				if (which === 'left') d = ev.clientX - start.x;
				else if (which === 'right') d = start.x - ev.clientX;
				else d = start.y - ev.clientY;
				const [min, max] = limits[which];
				this.panelSizes = Object.assign({}, this.panelSizes, { [which]: Math.round(Math.max(min, Math.min(max, start.size + d))) });
			};
			const up = () => {
				window.removeEventListener('mousemove', move);
				window.removeEventListener('mouseup', up);
				document.body.classList.remove('resizing-h', 'resizing-v');
				this.saveSettings();
			};
			window.addEventListener('mousemove', move);
			window.addEventListener('mouseup', up);
		},
		resetPanelSize(which) {
			const defaults = { left: 260, right: 270, timeline: 260, textures: 220 };
			this.panelSizes = Object.assign({}, this.panelSizes, { [which]: defaults[which] });
			this.saveSettings();
		},
		saveSettings() {
			try {
				localStorage.setItem(SETTINGS_KEY, JSON.stringify({
					rotationSnap: this.rotationSnap, positionSnap: this.positionSnap,
					space: this.space, openLastOnStart: this.openLastOnStart, autoMirror: this.autoMirror, mirrorAuto: this.mirrorAuto, loopEnds: this.loopEnds, mirrorPhaseMode: this.mirrorPhaseMode, mirrorPhaseCustom: this.mirrorPhaseCustom, defaultInterpolation: this.defaultInterpolation, confirmUnsaved: this.confirmUnsaved, autosaveMinutes: this.autosaveMinutes, rotationMode: this.rotationMode, showHitboxes: this.showHitboxes, showControls: this.showControls, showLimitFans: this.showLimitFans, showGround: this.showGround, timelineLimit: this.timelineLimit, styleFolder: this.styleFolder, styleAutoUpdate: this.styleAutoUpdate, propsTab: this.propsTab, ctxLast: this.ctxLast, bakeTolerance: this.bakeTolerance, modelSnap: this.modelSnap, modelKeep: this.modelKeep,
					panelSizes: this.panelSizes, paletteRecent: this.paletteRecent, timelineView: this.timelineView,
				}));
			} catch (e) { /* ignora */ }
		},

		// ---------------- Recentes ----------------
		async loadRecent() {
			this.recentFiles = await bridge.recentList();
		},
		openRecent(entry) {
			bridge.openRecent(entry.path);
		},
		async removeRecent(entry) {
			this.recentFiles = await bridge.recentRemove(entry.path);
		},
		relativeDate(time) {
			const day = 24 * 3600 * 1000;
			const startOfToday = new Date().setHours(0, 0, 0, 0);
			if (time >= startOfToday) return 'Hoje';
			if (time >= startOfToday - day) return 'Ontem';
			const days = Math.floor((startOfToday - time) / day) + 1;
			if (days < 7) return 'Esta semana';
			if (days < 31) return Math.floor(days / 7) === 1 ? '1 semana atrás' : Math.floor(days / 7) + ' semanas atrás';
			return new Date(time).toLocaleDateString('pt-BR');
		},
		folderOf(path) {
			const parts = path.split(/[\\/]/);
			return parts.slice(Math.max(0, parts.length - 3), -1).join('\\');
		},
		toggleMenu(name) {
			this.openMenu = this.openMenu === name ? null : name;
		},
		hoverMenu(name) {
			if (this.openMenu) this.openMenu = name;
		},
		flash(message) {
			this.notice = message;
			this.noticeId = (this.noticeId || 0) + 1;
			clearTimeout(this.noticeTimer);
			// mensagens longas ficam um pouco mais
			this.noticeTimer = setTimeout(() => { this.notice = null; }, Math.min(6000, 2000 + String(message || '').length * 25));
		},

		// ---------------- Abas ----------------
		saveTabState() {
			const tab = this.tabs[this.activeTab];
			if (!tab) return;
			tab.project = this.project;
			tab.name = this.project ? this.project.name : 'Nova Aba';
			tab.state = {
				selected: this.selected,
				selection: this.selection,
				selectedKeyframes: this.selectedKeyframes,
				activeAnimation: this.activeAnimation,
				time: this.time,
				timelineBones: this.timelineBones,
				undo: undoStack,
				redo: redoStack,
				undoLabels,
				redoLabels,
				parentGroupOf,
				camera: this.project ? viewport.getCameraState() : null,
			};
		},
		async restoreTabState() {
			const tab = this.tabs[this.activeTab];
			const s = tab.state || {};
			this.playing = false;
			prepared = null;
			this.project = tab.project;
			this.selected = s.selected || null;
			this.selection = s.selection || (this.selected ? [this.selected] : []);
			this.selectedKeyframes = s.selectedKeyframes || [];
			this.activeAnimation = s.activeAnimation ?? -1;
			this.time = s.time || 0;
			this.timelineBones = s.timelineBones || [];
			undoStack = s.undo || [];
			redoStack = s.redo || [];
			undoLabels = s.undoLabels || undoStack.map(() => ({ label: 'Edição', time: 0 }));
			redoLabels = s.redoLabels || redoStack.map(() => ({ label: 'Edição', time: 0 }));
			parentGroupOf = s.parentGroupOf || new Map();
			this.updateUndoState();
			if (this.project) {
				await viewport.loadProject(this.project, { frame: !s.camera });
				viewport.setCameraState(s.camera);
			} else {
				viewport.clear();
			}
			this.refreshPose();
			viewport.select(this.selection);
			this.attachGizmo();
			document.title = this.project ? `${this.project.name} — AnimatorBench` : 'AnimatorBench';
		},
		// ---------------- Atualização ao vivo (npm start) ----------------
		devReloadCss() {
			for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
				const url = new URL(link.href);
				url.searchParams.set('v', Date.now());
				link.href = url.href;
			}
		},
		// relaunch: o main.js/preload.js mudou; guarda a sessão num arquivo e o app reinicia inteiro
		async devReload(relaunch) {
			let session = null;
			try {
				this.saveTabState();
				const tabs = this.tabs.filter(t => t.project && (t.project.path || t.project.builtin)).map(t => ({ path: t.project.path, builtin: t.project.builtin, ids: outlinerIds(t.project),
					state: JSON.stringify({ animations: t.project.animations, active: t.state.activeAnimation, bones: t.state.timelineBones || [], hitboxes: t.project.hitboxes || {}, controls: t.project.controls || {}, modelData: modelData(t.project) }) }));
				const ids = this.project ? outlinerIds(this.project) : [];
				session = JSON.stringify({ tabs, active: this.activeTab, time: this.time,
					selection: this.selection.map(id => ids.indexOf(id)).filter(i => i >= 0) });
				if (!relaunch) sessionStorage.setItem('animatorbench.devSession', session);
			} catch (e) { console.error(e); }
			if (relaunch && bridge.devRelaunch) {
				// a recuperação não deve oferecer o que a sessão já restaura
				clearInterval(this.recoveryTimer);
				if (bridge.recoveryClear) await bridge.recoveryClear().catch(() => {});
				try { await bridge.devRelaunch(session); } catch (e) { bridge.window('reload'); }
				return;
			}
			bridge.window('reload');
		},
		async devRestore() {
			let raw = sessionStorage.getItem('animatorbench.devSession');
			if (raw) sessionStorage.removeItem('animatorbench.devSession');
			else if (bridge.devSessionTake) raw = await bridge.devSessionTake().catch(() => null);
			if (!raw || !bridge.devRead) return false;
			try {
				const session = JSON.parse(raw);
				for (const t of session.tabs) {
					const file = t.path ? await bridge.devRead(t.path) : playerFile();
					if (!file) continue;
					await this.openFile(file);
					if (!this.project || this.project.path !== t.path) continue;
					// Modelos sem uuid no arquivo (.geo.json) ganham ids novos a cada abertura: troca pela
					// mesma posição na hierarquia
					const now = outlinerIds(this.project);
					let state = t.state;
					if (!JSON.parse(state).modelData) (t.ids || []).forEach((old, i) => { if (now[i] && old !== now[i]) state = state.split(old).join(now[i]); });
					this.restore(state);
				}
				if (!this.tabs.length || !this.project) return false;
				const active = Math.min(session.active, this.tabs.length - 1);
				if (active !== this.activeTab) await this.switchTab(active);
				this.seek(session.time || 0);
				const nowIds = outlinerIds(this.project);
				const sel = (session.selection || []).map(i => nowIds[i]).filter(id => id && viewport.objectsByUuid.has(id));
				if (sel.length) this.select(sel[0]);
				this.flash('Atualizado com as mudanças do código (abas e animações mantidas).', 'info');
				return true;
			} catch (e) { console.error(e); return false; }
		},
		async switchTab(index) {
			await this.whenSaved();
			if (index === this.activeTab || this.loading) return;
			this.saveTabState();
			this.activeTab = index;
			await this.restoreTabState();
		},
		async newTab() {
			await this.whenSaved();
			this.saveTabState();
			this.tabs.push(newTab());
			this.activeTab = this.tabs.length - 1;
			await this.restoreTabState();
		},
		async closeTab(index) {
			await this.whenSaved();
			// Alterações não salvas: pergunta antes (salvar e fechar / fechar sem salvar / cancelar)
			if (this.confirmUnsaved && this.isDirty(this.tabProject(index))) {
				const choice = await this.askUnsaved('Fechar aba', [this.tabProject(index).name], 'Salvar e fechar');
				if (choice === 'cancel') return;
				if (choice === 'save' && !(await this.saveTab(index))) return;
				index = Math.min(index, this.tabs.length - 1);
			}
			if (this.tabs.length === 1) {
				this.tabs.splice(0, 1, newTab());
				this.activeTab = 0;
				await this.restoreTabState();
				return;
			}
			if (index !== this.activeTab) {
				this.tabs.splice(index, 1);
				if (index < this.activeTab) this.activeTab--;
				return;
			}
			this.tabs.splice(index, 1);
			this.activeTab = Math.min(index, this.tabs.length - 1);
			await this.restoreTabState();
		},

		// ---------------- Alterações não salvas / salvamento automático ----------------
		tabProject(index) {
			return index === this.activeTab ? this.project : this.tabs[index] && this.tabs[index].project;
		},
		markSaved(project) {
			if (project) savedContent.set(project, projectContent(project));
		},
		// Só projetos que dá para salvar (abertos de .bbmodel/.abmodel/.geo.json) contam
		isDirty(project) {
			return !!(project && project.source && savedContent.has(project) && savedContent.get(project) !== projectContent(project));
		},
		dirtyTabs() {
			return this.tabs.map((t, i) => i).filter(i => this.isDirty(this.tabProject(i)));
		},
		// Janela de confirmação; resolve com 'save' | 'discard' | 'cancel'
		askUnsaved(title, names, saveLabel) {
			const discardLabel = /fechar/i.test(saveLabel) ? 'Fechar sem salvar' : 'Sair sem salvar';
			return new Promise(resolve => { this.closePrompt = { title, names, saveLabel, discardLabel, resolve }; });
		},
		answerUnsaved(choice) {
			const p = this.closePrompt;
			this.closePrompt = null;
			if (p) p.resolve(choice);
		},
		async saveTab(index) {
			if (index !== this.activeTab) await this.switchTab(index);
			return !!(await this.saveProject('save'));
		},
		// Fechar a janela (X, Alt+F4, Sair): pergunta se alguma aba tem alterações não salvas
		async requestQuit() {
			if (this.closePrompt) return;
			await this.whenSaved();
			const dirty = this.confirmUnsaved ? this.dirtyTabs() : [];
			if (dirty.length) {
				const choice = await this.askUnsaved('Sair do AnimatorBench', dirty.map(i => this.tabProject(i).name), dirty.length > 1 ? 'Salvar tudo e sair' : 'Salvar e sair');
				if (choice === 'cancel') return;
				if (choice === 'save') {
					for (const i of dirty) if (!(await this.saveTab(i))) return;
				}
			}
			// Saída normal: a recuperação não é necessária
			clearInterval(this.recoveryTimer);
			if (bridge.recoveryClear) await bridge.recoveryClear();
			bridge.window('force-close');
		},
		setupAutosave() {
			clearInterval(this.autosaveTimer);
			const min = Number(this.autosaveMinutes) || 0;
			if (min > 0) this.autosaveTimer = setInterval(() => this.autosave(), min * 60000);
		},
		// Salva a aba aberta no próprio arquivo, sem perguntar. Projetos que ainda não foram salvos aqui
		// (abertos de .bbmodel/.geo.json) não são gravados: o aviso pede um "Salvar" uma vez.
		async autosave() {
			const p = this.project;
			if (!p || this.saving || !this.isDirty(p) || this.loading || this.closePrompt) return;
			// Não interrompe uma reprodução nem um arraste: tenta de novo em 15 s
			if (this.playing || this.mouseHeld || (viewport && viewport.grabbing)) { setTimeout(() => this.autosave(), 15000); return; }
			// Um .bbmodel só é gravado sozinho depois do primeiro Ctrl+S nele, e enquanto couber tudo no formato
			if (!/\.abmodel$/i.test(p.path || '') && !(p.savedDirect === p.path && this.savesDirect())) {
				if (!p.autosaveWarned) { p.autosaveWarned = true; this.flash('Salvamento automático: salve este projeto uma vez (' + this.combo('save') + ') para ele ser salvo sozinho.', 'info'); }
				return;
			}
			await this.saveProject('autosave');
		},

		// ---------------- Arquivos ----------------
		findNode(uuid) {
			if (!this.project || !uuid) return null;
			const find = (nodes) => {
				for (const n of nodes) {
					if (n.uuid === uuid) return n;
					if (n.kind === 'group') { const r = find(n.children); if (r) return r; }
				}
				return null;
			};
			return find(this.project.outliner);
		},
		openDialog() {
			bridge.openModelDialog();
		},
		// opts.replace: recarrega na aba atual (arquivo alterado no disco)
		// Modelo do player que vem com o app, sempre numa aba própria. modeling: já abre no modo Modelar
		async openPlayer(modeling) {
			if (this.loading) return;
			await this.setModeling(false);
			await this.openFile(playerFile());
			if (this.project && this.project.builtin === 'player' && modeling) await this.setModeling(true);
		},
		async openFile(file, opts = {}) {
			await this.whenSaved();
			// Se o arquivo já está aberto em outra aba, apenas troca para ela
			const existing = opts.replace || !file.path ? -1 : this.tabs.findIndex((t, i) => (i === this.activeTab ? this.project : t.project)?.path === file.path);
			if (existing >= 0) { await this.switchTab(existing); return; }
			this.loading = true;
			this.error = null;
			try {
				const project = await loadModelFile(file, bridge);
				if (file.builtin) project.builtin = file.builtin;
				// .animation.json do Bedrock: entra no projeto aberto
				if (project.kind === 'bedrock_animations') { this.importBedrockAnimations(project); return; }
				this.saveTabState();
				if (this.project && !opts.replace) {
					this.tabs.push(newTab());
					this.activeTab = this.tabs.length - 1;
				}
				const groups = new Map();
				const walk = (nodes, parent) => nodes.forEach(n => {
					if (parent) groups.set(n.uuid, parent);
					if (n.kind === 'group') walk(n.children, n.uuid);
				});
				walk(project.outliner, null);
				// Modificadores por animação. Arquivos antigos (modificadores do projeto inteiro): cada
				// animação recebe uma cópia, para continuar igual; depois cada uma edita os seus.
				project.hitboxes = project.hitboxes || {};
				project.controls = project.controls || {};
				const legacy = Array.isArray(project.modifiers) ? project.modifiers : [];
				for (const anim of project.animations) if (!Array.isArray(anim.modifiers)) anim.modifiers = JSON.parse(JSON.stringify(legacy));
				// Física antiga (bone inicial + pontas escolhidas): vira cadeia a partir do inicial, com o
				// tamanho até a ponta mais funda
				for (const anim of project.animations) for (const m of anim.modifiers) {
					if ((m.type !== 'physics' && m.type !== 'rigidbody') || (m.chainLength !== undefined && m.chainLength !== null)) continue;
					let depth = 1;
					for (const end of [m.bone, ...(m.ends || [])]) {
						let d = 1;
						for (let id = end; id && id !== m.chainRoot; id = groups.get(id)) d++;
						depth = Math.max(depth, d);
					}
					m.bone = m.chainRoot;
					m.chainLength = depth;
					delete m.ends;
				}
				// IK antigo com limites próprios: cada bone com limite ganha um Limit Rotation (antes do IK)
				const nodeNames = new Map();
				const walkNames = (nodes) => nodes.forEach(n => { nodeNames.set(n.uuid, n.name); if (n.kind === 'group') walkNames(n.children); });
				walkNames(project.outliner);
				for (const anim of project.animations) {
					for (const m of anim.modifiers.slice()) {
						if (m.type !== 'ik' || !m.limits) continue;
						for (const [bone, lim] of Object.entries(m.limits)) {
							if (!lim || !['x', 'y', 'z'].some(a => lim[a] && lim[a].on)) continue;
							if (anim.modifiers.some(x => x.type === 'limitrot' && x.bone === bone)) continue;
							const lr = createLimitRotation(bone, 'Limit Rot ' + (nodeNames.get(bone) || 'bone'));
							for (const a of ['x', 'y', 'z']) {
								const l = lim[a];
								if (!l || !l.on) continue;
								const A = a.toUpperCase();
								lr['use' + A] = true; lr['min' + A] = Number(l.min) || 0; lr['max' + A] = Number(l.max) || 0;
							}
							anim.modifiers.splice(anim.modifiers.indexOf(m), 0, lr);
						}
						delete m.limits;
					}
				}
				project.modifiers = project.animations.length ? project.animations[0].modifiers : [];
				const tab = this.tabs[this.activeTab];
				tab.project = project;
				tab.name = project.name;
				tab.state = { parentGroupOf: groups, activeAnimation: project.animations.length ? 0 : -1 };
				await this.restoreTabState();
				this.timelineBones = this.animatedBones();
				this.linkPackFiles(project);
				this.markSaved(project);
			} catch (err) {
				console.error(err);
				this.error = err.message || String(err);
			} finally {
				this.loading = false;
			}
		},
		boneOf(uuid) {
			if (uuid && this.modifiers.some(m => m.target === uuid || m.poleTarget === uuid)) return uuid; // alvo / pole IK
			const node = this.findNode(uuid);
			if (!node) return null;
			return node.kind === 'group' ? node.uuid : parentGroupOf.get(node.uuid) || null;
		},
		select(uuid) {
			this.selected = uuid;
			this.selection = uuid ? [uuid] : [];
			viewport.select(this.selection);
		},
		// Ctrl + clique: adiciona/remove da seleção
		toggleSelect(uuid) {
			if (!uuid) return;
			if (this.selection.includes(uuid)) {
				this.selection = this.selection.filter(id => id !== uuid);
				if (this.selected === uuid) this.selected = this.selection[this.selection.length - 1] || null;
			} else {
				this.selection = [...this.selection, uuid];
				this.selected = uuid;
			}
			viewport.select(this.selection);
		},
		selectNode(uuid, event) {
			if (this.modeling && event && event.shiftKey) { this.modelSelectRange(uuid); return; }
			if (event && (event.ctrlKey || event.metaKey)) this.toggleSelect(uuid);
			else if (event && event.shiftKey) this.shiftSelect(uuid);
			else this.select(uuid);
		},
		// Shift + clique: seleciona o elemento; clicar de novo no mesmo lugar (dentro do bone já
		// selecionado) sobe um nível na hierarquia: pé -> perna -> cintura -> raiz.
		shiftSelect(uuid) {
			if (!uuid) return;
			const current = this.selectedBone;
			if (current && this.isInside(uuid, current)) this.selectParent();
			else this.select(this.boneOf(uuid) || uuid);
		},
		// uuid é o próprio bone ou está dentro dele?
		isInside(uuid, boneUuid) {
			for (let id = uuid; id; id = parentGroupOf.get(id)) if (id === boneUuid) return true;
			return false;
		},
		// No viewport, clicar num cubo seleciona o bone dele (como no modo Animate do Blockbench)
		// ---------------- Menu do botão direito (estilo Blender) ----------------
		// Clique direito num bone não selecionado seleciona ele antes; no vazio, mantém a seleção
		openViewportMenu(e) {
			if (!this.project) return;
			const hit = viewport.pick(e.clientX, e.clientY);
			const target = hit ? ((!this.modeling && this.boneOf(hit)) || hit) : null;
			if (target && !this.selection.includes(target)) this.select(target);
			viewport.lastPointer = [e.clientX, e.clientY];
			this.openContextMenu(e, 'viewport');
		},
		openOutlinerMenu(uuid, e) {
			if (!this.selection.includes(uuid)) this.select(uuid);
			this.openContextMenu(e, 'viewport');
		},
		openTimelineMenu(e) {
			if (!this.project) return;
			this.openContextMenu(e, 'timeline');
		},
		contextItems(kind) {
			const A = (id, label, enabled = true) => ({ id, label: label || (ACTIONS.find(a => a.id === id) || {}).label || id, kbd: this.combo(id), enabled, run: () => this.runAction(id) });
			const F = (id, label, run, enabled = true, kbd = '') => ({ id, label, run, enabled, kbd });
			const sep = { separator: true };
			if (this.modeling) return this.modelContextItems(A, sep);
			const bone = this.selectedBone && !this.selectedLocator ? this.selectedBone : null;
			const keys = this.selectedKeyframes.length > 0;
			const anim = !!this.animation;
			const interp = { id: 'interp', label: 'Interpolação', enabled: keys, children: [
				F('interp_linear', 'Linear', () => this.setInterpolationAll('linear')),
				F('interp_catmullrom', 'Suave (catmull-rom)', () => this.setInterpolationAll('catmullrom')),
				F('interp_bezier', 'Bézier', () => this.setInterpolationAll('bezier')),
				F('interp_step', 'Degrau', () => this.setInterpolationAll('step')),
			] };
			const keyItems = [
				A('copy', 'Copiar keyframes', keys), A('cut', 'Recortar keyframes', keys),
				A('paste', this.clipboardKind === 'modifier' ? 'Colar modificador' : 'Colar keyframes', this.hasClipboard),
				A('duplicate', 'Duplicar keyframes', keys), A('delete_keyframes', 'Excluir keyframes', keys),
				interp,
				A('reset_keyframes', 'Resetar keyframes (0, 0, 0)', keys || !!bone),
			];
			if (kind === 'timeline') {
				return { key: 'timeline', title: keys ? this.selectedKeyframes.length + ' keyframe(s)' : 'Timeline', items: [
					A('add_keyframe', null, !!bone), A('add_keyframe_column', 'Adicionar coluna de keyframes'), A('select_keyframe_column', 'Selecionar coluna de keyframes', anim), sep,
					...keyItems, sep,
					A('flip_x', 'Virar X', keys), A('flip_y', 'Virar Y', keys), A('flip_z', 'Virar Z', keys), A('mirror_selected', 'Espelhar para o outro lado', keys), sep,
					{ id: 'curves', label: 'Curvas', children: [A('clean_channels', 'Limpar canais', anim), A('decimate', 'Decimar…', anim), A('smooth_keys', 'Suavizar…', this.selectedKeyframes.length > 2), A('close_loop', 'Fechar loop', anim), A('toggle_loop_ends', (this.loopEnds ? '✓ ' : '') + 'Manter início e fim iguais'), A('phase_shift', 'Deslocar fase…', anim)] },
					A('add_marker', 'Adicionar marcador', anim), A('set_preview_range', 'Intervalo de preview', anim), A('reverse_keys', 'Inverter trecho', this.selectedKeyframes.length > 1), sep,
					A('select_all', 'Selecionar todos', anim), A('invert_selection', 'Inverter seleção', anim), sep,
					A('timeline_show_all', 'Mostrar todos os bones com keyframes'), A('timeline_hide_all', 'Esconder todos os bones'),
					{ id: 'tl_limit', label: 'Elementos na timeline', children: [
						F('tl_all', (this.timelineLimit === 0 ? '✓ ' : '') + 'Todos', () => this.setTimelineLimit(0)),
						F('tl_sel', (this.timelineLimit === -1 ? '✓ ' : '') + 'Só o selecionado', () => this.setTimelineLimit(-1), true, this.combo('timeline_only_selected')),
						...this.timelineLimitOptions.map(n => F('tl_' + n, (this.timelineLimit === n ? '✓ ' : '') + 'Até ' + n, () => this.setTimelineLimit(n))),
						F('tl_custom', 'Outro número…', () => this.setTimelineLimit('custom'))] },
					{ id: 'tl_filter', label: 'Filtrar keyframes', children: [
						F('tlf_all', (!this.timelineFilter ? '✓ ' : '') + 'Todos os keyframes', () => this.setTimelineFilter('')),
						F('tlf_mods', (this.timelineFilter === 'mods' ? '✓ ' : '') + 'Só modificadores', () => this.setTimelineFilter('mods'), true, this.combo('timeline_modifiers')),
						...this.timelineFilterOptions.map(o => F('tlf_' + o.id, (this.timelineFilter === o.id ? '✓ ' : '') + o.label + ' (' + o.n + ')', () => this.setTimelineFilter(o.id)))] },
				] };
			}
			if (!bone) {
				return { key: this.selectedLocator ? 'locator' : 'empty', title: this.selectedLocator ? 'Alvo / pole' : 'Viewport', items: [
					...(this.selectedLocator ? [A('add_keyframe', 'Adicionar keyframe'), A('grab', 'Mover com o mouse'), sep] : []),
					A('frame_model'), A('frame_selected', null, this.selection.length > 0), A('center_selected'), A('show_all', 'Mostrar tudo que está escondido'), sep,
					{ id: 'views', label: 'Vista', children: [...['view_front', 'view_back', 'view_right', 'view_left', 'view_top', 'view_bottom'].map(v => A(v)), A('toggle_ortho', this.ortho ? 'Perspectiva' : 'Ortográfica')] }, sep,
					...(this.selectionSets.length ? [{ id: 'sets', label: 'Conjuntos de seleção', children: this.selectionSets.map((s, i) => F('set_' + s.id, s.name, () => this.selectSet(s, false), true, i < 9 ? 'Alt+' + (i + 1) : '')) }, sep] : []),
					A('paste', this.clipboardKind === 'modifier' ? 'Colar modificador' : 'Colar keyframes', this.hasClipboard),
					A('paste_world_pose', 'Colar pose absoluta', this.hasWorldPose), sep,
					A('toggle_grid', 'Grade'), A('toggle_ground', this.showGround ? 'Esconder chão' : 'Mostrar chão'), A('toggle_hitboxes', this.showHitboxes ? 'Esconder hitboxes' : 'Mostrar hitboxes'), A('toggle_controls', this.showControls ? 'Esconder controles' : 'Mostrar controles'),
					A('toggle_onion', this.onionEnabled ? 'Desligar onion skin' : 'Ligar onion skin'),
				] };
			}
			const modMenu = (g) => ({ id: 'add_' + g.key, label: g.addLabel || g.title, children: g.menu.flatMap(cat => cat.items.map(it => F('mod_' + it.type, it.label, () => this.addModifier(it.type)))) });
			const hasCtl = !!this.controlOf(bone);
			const n = this.selectedBones.length;
			return { key: 'bone', title: n > 1 ? n + ' bones' : (this.boneNames[bone] || 'Bone'), items: [
				A('add_keyframe', 'Adicionar keyframe'), A('breakdown', 'Intermediária (breakdowner)', anim),
				{ id: 'reset', label: 'Zerar', children: [A('reset_rotation', 'Rotação'), A('reset_position', 'Posição'), A('reset_scale', 'Escala')] }, sep,
				A('grab', 'Mover com o mouse'), A('select_parent', 'Selecionar bone pai'), sep,
				A('copy_world_pose', 'Copiar pose absoluta'), A('paste_world_pose', 'Colar pose absoluta', this.hasWorldPose),
				A('copy', 'Copiar keyframes', keys), A('paste', this.clipboardKind === 'modifier' ? 'Colar modificador nos bones' : 'Colar keyframes', this.hasClipboard), sep,
				A('mirror_selected', keys ? 'Espelhar keyframes selecionados' : 'Espelhar keyframes deste tempo', anim),
				{ id: 'mirror_replace', label: 'Substituir o outro lado', children: [A('mirror_offset', 'Animação inteira', anim), A('mirror_after', 'Daqui para frente', anim), A('mirror_before', 'Daqui para trás', anim)] }, interp, sep,
				{ id: 'poses', label: 'Poses', children: [F('pose_save', 'Salvar pose…', () => this.savePose(this.poseScope)), ...this.shownPoses.slice(0, 12).map(p => F('pose_' + p.id, 'Aplicar: ' + p.name, () => this.applyPose(p, false)))] },
				A('add_selection_set', 'Criar conjunto de seleção'), A('toggle_motion_path', this.showMotionPath ? 'Esconder caminho de movimento' : 'Caminho de movimento'), sep,
				...this.modGroups.map(modMenu),
				hasCtl ? F('ctl_remove', 'Remover controle', () => { this.selectedBones.forEach(b => this.controlOf(b) && this.removeControl(b)); }) : F('ctl_add', 'Adicionar controle', () => this.addControl(this.selectedBones.filter(b => !this.controlOf(b)))), sep,
				{ id: 'visibility', label: 'Visibilidade', children: [A('hide_selected', 'Esconder'), A('hide_unselected', 'Esconder os outros'), A('show_all', 'Mostrar tudo')] }, sep,
				A('frame_selected'), A('center_selected'),
			] };
		},
		setInterpolationAll(mode) {
			const list = this.selectedKeyframeObjects;
			if (!list.length) return;
			this.pushUndo();
			for (const { kf } of list) kf.interpolation = mode;
			this.refreshPose();
		},
		// Abre o menu com o último item usado debaixo do cursor (como no Blender)
		openContextMenu(e, kind) {
			this.openMenu = null;
			const menu = this.contextItems(kind);
			const last = this.ctxLast[menu.key];
			const first = menu.items.find(i => !i.separator && i.enabled !== false);
			const active = menu.items.some(i => i.id === last && i.enabled !== false) ? last : (first && first.id);
			this.ctxMenu = { kind: menu.key, subActive: null, title: menu.title, items: menu.items, x: e.clientX, y: e.clientY, left: e.clientX, top: e.clientY, ready: false, active, sub: null };
			this.$nextTick(() => {
				const el = this.$refs.ctxMenu;
				if (!el || !this.ctxMenu) return;
				const row = el.querySelector('[data-id="' + active + '"]');
				const w = el.offsetWidth, h = el.offsetHeight;
				// O item lembrado fica sob o cursor (centro vertical, um pouco à direita da borda)
				let top = e.clientY - (row ? row.offsetTop + row.offsetHeight / 2 : 14);
				let left = e.clientX - (row ? 40 : 10);
				top = Math.max(4, Math.min(window.innerHeight - h - 4, top));
				left = Math.max(4, Math.min(window.innerWidth - w - 4, left));
				Object.assign(this.ctxMenu, { top, left, ready: true });
			});
		},
		runContextItem(item, parent) {
			if (!item || item.separator || item.enabled === false) return;
			if (item.children) { this.ctxMenu.sub = item.id; return; }
			const kind = this.ctxMenu.kind;
			this.ctxLast = Object.assign({}, this.ctxLast, { [kind]: (parent || item).id });
			this.saveSettings();
			this.ctxMenu = null;
			item.run();
		},
		ctxHover(item) {
			if (!this.ctxMenu || item.separator) return;
			this.ctxMenu.active = item.id;
			this.ctxMenu.sub = item.children && item.enabled !== false ? item.id : null;
		},
		// Teclado no menu: setas andam, Enter/espaço executa, → abre submenu, ←/Esc fecha
		ctxMenuKey(e) {
			const m = this.ctxMenu;
			e.preventDefault(); e.stopPropagation();
			const inSub = m.sub && m.subActive;
			const parent = m.sub ? m.items.find(i => i.id === m.sub) : null;
			const list = (inSub ? parent.children : m.items).filter(i => !i.separator && i.enabled !== false);
			const cur = inSub ? m.subActive : m.active;
			const idx = list.findIndex(i => i.id === cur);
			const set = (id) => { if (inSub) m.subActive = id; else { m.active = id; m.sub = null; } };
			if (e.key === 'Escape') { if (inSub) { m.subActive = null; } else this.ctxMenu = null; }
			else if (e.key === 'ArrowDown') set(list[(idx + 1) % list.length].id);
			else if (e.key === 'ArrowUp') set(list[(idx - 1 + list.length) % list.length].id);
			else if (e.key === 'ArrowLeft') { m.subActive = null; if (!inSub) m.sub = null; }
			else if (e.key === 'ArrowRight' && !inSub) {
				const it = m.items.find(i => i.id === m.active);
				if (it && it.children) { m.sub = it.id; m.subActive = (it.children.find(c => c.enabled !== false) || {}).id; }
			} else if (e.key === 'Enter' || e.key === ' ') {
				if (inSub) this.runContextItem(parent.children.find(c => c.id === m.subActive), parent);
				else {
					const it = m.items.find(i => i.id === m.active);
					if (it && it.children) { m.sub = it.id; m.subActive = (it.children.find(c => c.enabled !== false) || {}).id; }
					else this.runContextItem(it);
				}
			}
		},
		selectFromViewport(uuid, mods = {}) {
			if (this.modeling) { this.modelPick(uuid, mods); return; }
			const target = uuid ? (this.boneOf(uuid) || uuid) : null;
			if (mods.ctrl) { this.toggleSelect(target); return; }
			if (mods.shift) { this.shiftSelect(uuid); return; }
			this.select(target);
		},
		// Sobe um nível na hierarquia a partir do bone selecionado
		selectParent() {
			const current = this.selectedBone;
			if (!current) return;
			const parent = parentGroupOf.get(current);
			if (parent) this.select(parent);
			else this.flash('Este bone já é a raiz.');
		},
		startGrab() {
			if (!this.selectedBone || this.grabbing) return;
			if (viewport.startGrab(this.selectedBone)) { this.grabbing = true; viewport.reportGrab(); }
		},
		grabLabel() {
			const g = this.grabInfo;
			if (!g) return '';
			const off = g.offset.map(v => (Math.round(v * 100) / 100));
			const lock = !g.axis ? 'livre (vista)' : (g.plane ? 'plano ' + ['X', 'Y', 'Z'].filter(n => n !== g.axis).join('') + ' (sem ' + g.axis + ')' : 'eixo ' + g.axis) + ' · ' + (g.space === 'local' ? 'local' : 'global');
			return 'Mover: ' + lock + (g.typed ? ' · valor: ' + g.typed : '') + ' · Δ ' + off.join(', ');
		},
		onGrabEnd(cancel) {
			this.grabbing = false;
			if (cancel) {
				this.undo();
				redoStack.pop();
				redoLabels.pop();
				this.updateUndoState();
			}
		},
		setVisible(node, visible) {
			node.visible = visible;
			viewport.setNodeVisible(node.uuid, visible);
		},
		toggleVisibility(node) {
			if (this.modeling) { this.modelToggleVisible(node); return; }
			this.setVisible(node, !node.visible);
			if (!node.visible) return;
			// Mostrar um grupo com tudo dentro escondido, ou dentro de um pai escondido (ex.: depois de
			// "esconder todos"): sem isto ele continuaria invisível
			const inner = this.groupNodes(node.children || []);
			if (inner.length && inner.every(g => !g.visible)) inner.forEach(g => this.setVisible(g, true));
			for (let id = parentGroupOf.get(node.uuid); id; id = parentGroupOf.get(id)) {
				const parent = this.findNode(id);
				if (parent && !parent.visible) this.setVisible(parent, true);
			}
		},
		// Todos os grupos da hierarquia (ou de um trecho dela), do pai para os filhos
		groupNodes(nodes = this.project ? this.project.outliner : []) {
			return nodes.flatMap(n => n.kind === 'group' ? [n, ...this.groupNodes(n.children)] : []);
		},
		setGroupsOpen(open) {
			this.groupNodes().forEach(g => this.$set(g, 'open', open));
		},
		// Só os grupos: cubos escondidos um a um continuam como estavam
		setGroupsVisible(visible) {
			this.groupNodes().forEach(g => this.setVisible(g, visible));
		},
		// Muda vários de uma vez: [[node, visível]]. No modo Modelar vai para o arquivo (e entra no desfazer)
		applyVisibility(changes, label) {
			changes = changes.filter(([n, visible]) => n.visible !== visible);
			if (!changes.length) return;
			if (this.modeling) this.modelSetVisible(changes.map(([n, visible]) => [n.uuid, visible]), label);
			else changes.forEach(([n, visible]) => this.setVisible(n, visible));
		},
		// H: esconde os selecionados. Shift+H (others): esconde o resto; os parentes continuam ligados, senão
		// a seleção sumiria com eles, mas os cubos e os outros bones deles somem
		hideSelected(others) {
			const ids = new Set(this.selection.filter(id => this.findNode(id)));
			if (!ids.size) { this.flash('Selecione o(s) bone(s) ' + (others ? 'que devem continuar visíveis.' : 'para esconder.'), 'info'); return; }
			if (!others) { this.applyVisibility([...ids].map(id => [this.findNode(id), false]), 'Esconder selecionados'); return; }
			const changes = [];
			const holds = (n) => ids.has(n.uuid) || (n.children || []).some(holds);
			const walk = (nodes) => nodes.forEach(n => {
				const keep = holds(n);
				changes.push([n, keep]);
				if (keep && !ids.has(n.uuid)) walk(n.children);
			});
			walk(this.project.outliner);
			this.applyVisibility(changes, 'Esconder não selecionados');
		},
		// Alt+H: tudo visível, inclusive os cubos que o Shift+H escondeu nos parentes
		showAllNodes() {
			if (!this.project) return;
			const all = (nodes) => nodes.flatMap(n => [n, ...all(n.children || [])]);
			this.applyVisibility(all(this.project.outliner).map(n => [n, true]), 'Mostrar tudo');
		},
		toggleGrid() {
			this.showGrid = !this.showGrid;
			viewport.setGridVisible(this.showGrid);
		},
		frame() {
			viewport.frameModel();
		},
		setTool(tool) {
			this.tool = tool;
			viewport.setTransformMode(tool);
		},

		// ---------------- Animação ----------------
		animatedBones() {
			if (!this.animation) return [];
			const animated = new Set(this.animation.animators.filter(a => a.keyframes.length).map(a => a.target));
			return [...this.boneList.map(b => b.uuid).filter(id => animated.has(id)), ...this.modifiers.map(m => m.uuid).filter(id => animated.has(id))];
		},
		selectAnimation(index) {
			this.playing = false;
			this.activeAnimation = index;
			this.selectedKeyframes = [];
			this.time = 0;
			this.timelineBones = this.animatedBones();
			if (this.timelineLimit) for (const bone of this.selectedBones) this.ensureTimelineBone(bone); // o filtro segue a seleção
			this.refreshPose();
		},
		// Modificadores IK (e Falso Parente) que uma animação nova herda: os da animação selecionada (de onde você veio; sem
		// nenhuma selecionada, a última da lista). Excluir o IK nela faz as próximas virem sem ele.
		// withMotion: a animação nova já vem com movimento nos membros (pronta, biblioteca, importada);
		// o IK vem desligado para não travar os membros no alvo parado.
		inheritedIK(withMotion) {
			if (!this.project) return [];
			const from = this.animation || this.project.animations[this.project.animations.length - 1];
			const list = ((from && from.modifiers) || []).filter(m => m.type === 'ik' || m.type === 'fakeparent');
			return list.map(m => {
				const copy = JSON.parse(JSON.stringify(m));
				delete copy.endBaked; // os keyframes cozinhados não vêm junto
				// Movimento pronto, feito sem o IK: ao religar, a rotação da mão/pé é convertida para não saltar
				if (withMotion) { if (endIsFree(copy)) copy.endBaked = true; copy.enabled = false; }
				return copy;
			});
		},
		// opts (janela Nova animação): { name, length, loop, modifiers }. Sem opts (keyframe sem animação),
		// herda o IK da animação anterior.
		createAnimation(withUndo = true, opts = null) {
			if (withUndo) this.pushUndo('Nova animação');
			const modifiers = opts ? opts.modifiers : this.inheritedIK(false);
			const names = new Set(this.project.animations.map(a => a.name));
			const base = 'animation.' + (this.project.name || 'model').toLowerCase().replace(/[^a-z0-9_]+/g, '_') + '.new';
			let name = base;
			for (let i = 2; names.has(name); i++) name = base + i;
			if (opts && opts.name && !names.has(opts.name)) name = opts.name;
			this.project.animations.push({ uuid: uuid(), name, loop: (opts && opts.loop) || 'loop', length: (opts && opts.length > 0) ? opts.length : 1, snapping: 24, animators: [], modifiers });
			this.selectAnimation(this.project.animations.length - 1);
			if (modifiers.length && withUndo) this.flash('"' + name + '" criada com ' + modifiers.length + ' modificador(es) da animação anterior.', 'info');
		},
		// Cópia completa da animação ativa (keyframes, modificadores, marcadores…), logo abaixo dela
		// ---------- Skill de estilo ----------
		async pickStyleFolder() {
			if (!bridge.pickFolder) { this.flash('Reinicie o AnimatorBench para usar a pasta de referência.'); return; }
			const dir = await bridge.pickFolder('Pasta com as suas animações de referência');
			if (!dir) return;
			this.styleFolder = dir;
			await this.updateStyleSkill();
		},
		// Lê todos os .abmodel/.bbmodel da pasta, mede o estilo das animações e grava o SKILL.md
		async updateStyleSkill(silent) {
			if (!this.styleFolder) { if (!silent) this.pickStyleFolder(); return; }
			if (this.styleBusy) { this.styleAgain = true; return; }
			this.styleBusy = true;
			try {
				const list = await bridge.styleListFiles(this.styleFolder);
				const old = await bridge.styleSkillInfo();
				const { md, animations, files } = await styleInBackground([list, this.styleFolder, old && old.content]);
				if (!animations) {
					if (!silent) this.flash('Nenhuma animação encontrada em ' + this.styleFolder + ' (procuro .abmodel e .bbmodel, também nas subpastas).');
					return;
				}
				const file = await bridge.styleWriteSkill(md);
				this.styleInfo = { path: file, mtime: Date.now(), animations, files };
				if (!silent) this.flash('Skill de estilo atualizada: ' + animations + ' animação(ões) de ' + this.styleInfo.files + ' arquivo(s). O Claude passa a usar ' + file + '.', 'info');
			} catch (err) {
				console.error(err);
				if (!silent) this.flash('Não foi possível atualizar a skill: ' + (err.message || err));
			} finally {
				this.styleBusy = false;
				if (this.styleAgain) { this.styleAgain = false; this.updateStyleSkill(true); }
			}
		},
		// Salvou um arquivo dentro da pasta de referência: atualiza a skill em segundo plano
		styleAfterSave(filePath) {
			if (!this.styleFolder || !this.styleAutoUpdate || !filePath) return;
			const norm = (p) => String(p).replace(/[\\/]+/g, '/').toLowerCase().replace(/\/$/, '');
			if (!norm(filePath).startsWith(norm(this.styleFolder) + '/')) return;
			clearTimeout(this.styleTimer);
			this.styleTimer = setTimeout(() => this.updateStyleSkill(true), 800);
		},
		openStyleSkill() {
			if (bridge.styleOpenSkill) bridge.styleOpenSkill().then(ok => { if (!ok) this.flash('A skill ainda não foi gerada.'); });
		},
		// ---------- Atualização automática ----------
		async loadUpdateInfo() {
			if (!bridge.updateInfo) return;
			if (bridge.updateHealthy) bridge.updateHealthy();
			this.updateInfo = await bridge.updateInfo();
			if (bridge.on) bridge.on('update:status', (info) => this.onUpdateStatus(info));
		},
		onUpdateStatus(info) {
			const before = this.updateInfo;
			this.updateInfo = info;
			const sha = info.staged ? info.staged.sha : (info.available || {}).sha;
			if (info.status === 'ready' && info.staged && !(before && before.status === 'ready' && before.staged && before.staged.sha === info.staged.sha))
				this.flash('Atualização baixada' + (info.staged.message ? ' ("' + info.staged.message + '")' : '') + '. Ela é aplicada quando você fechar o AnimatorBench.', 'info');
			if (info.status === 'needs-installer' && !(before && before.status === 'needs-installer')) this.flash(info.error);
			void sha;
		},
		async checkUpdateNow() {
			if (!bridge.updateCheck) return;
			this.updateInfo = { ...(this.updateInfo || {}), status: 'checking' };
			const info = await bridge.updateCheck();
			this.onUpdateStatus(info);
			if (info.status === 'up-to-date') this.flash('O AnimatorBench está atualizado.', 'info');
			else if (info.status === 'error') this.flash('Não foi possível verificar: ' + info.error);
			else if (info.status === 'dev') this.flash(info.message || 'Atualização automática só no executável.', 'info');
		},
		async setAutoUpdate(on) {
			if (bridge.updateSetEnabled) this.updateInfo = await bridge.updateSetEnabled(on);
		},
		updateStatusText(u) {
			if (!u) return '';
			const map = { idle: 'aguardando', checking: 'verificando…', downloading: 'baixando a versão nova…', 'up-to-date': 'atualizado', ready: 'versão nova baixada: aplicada ao fechar', error: 'erro: ' + (u.error || ''), 'needs-installer': u.error || 'precisa de instalador novo', skipped: u.error || '', dev: 'modo desenvolvimento (npm start): sem atualização automática' };
			return map[u.status] || u.status;
		},
		async loadStyleInfo() {
			if (!bridge.styleSkillInfo) return;
			const info = await bridge.styleSkillInfo();
			if (info && info.mtime) this.styleInfo = { path: info.path, mtime: info.mtime, animations: ((info.content || '').match(/\*\*(\d+) animações\*\*/) || [])[1], files: null };
		},
		// mirrored: a cópia troca esquerda e direita (keyframes, modificadores e alvos)
		duplicateAnimation(mirrored = false) {
			if (!this.project || !this.animation) { this.flash('Selecione uma animação para duplicar.'); return; }
			this.pushUndo(mirrored ? 'Duplicar animação espelhada' : 'Duplicar animação');
			this.skipMirror();
			const src = this.animation;
			const copy = JSON.parse(JSON.stringify(src));
			copy.uuid = uuid();
			for (const a of copy.animators || []) for (const k of a.keyframes || []) k.uuid = uuid();
			for (const m of copy.markers || []) if (m.id) m.id = uuid();
			const names = new Set(this.project.animations.map(a => a.name));
			const alone = mirrored ? this.mirrorAnimation(copy) : [];
			let base = src.name.replace(mirrored ? /_mirror\d*$/ : /_copy\d*$/, '') + (mirrored ? '_mirror' : '_copy');
			// move_left espelhada é move_right, se o nome estiver livre
			const cut = src.name.lastIndexOf('.') + 1, last = src.name.slice(cut);
			if (mirrored && (last.match(/left|right/gi) || []).length === 1) {
				const other = src.name.slice(0, cut) + this.mirrorName(last);
				if (!names.has(other)) base = other;
			}
			let name = base;
			for (let i = 2; names.has(name); i++) name = base + i;
			copy.name = name;
			const at = this.project.animations.indexOf(src) + 1;
			this.project.animations.splice(at, 0, copy);
			this.selectAnimation(at);
			this.flash('"' + src.name + '" duplicada' + (mirrored ? ' e espelhada' : '') + ' como "' + name + '".' +
				(alone.length ? ' Sem par do outro lado, espelhados neles mesmos: ' + alone.slice(0, 4).join(', ') + (alone.length > 4 ? ' e mais ' + (alone.length - 4) : '') + '.' : ''), 'info');
		},
		// Espelha a animação inteira (anim é alterada): o que era de um lado passa para o outro e os bones do
		// centro viram no próprio lugar. Devolve os nomes left/right que não têm par no modelo.
		mirrorAnimation(anim) {
			const bones = this.boneList.filter(b => !b.locator).map(b => b.uuid), alone = new Set();
			const pairs = new Map();
			for (const id of bones) { const other = this.mirrorBoneOf(id); if (other && this.mirrorBoneOf(other) === id) pairs.set(id, other); }
			const swap = (id) => pairs.get(id) || id;
			const neg = (o, keys) => { for (const k of keys) if (o[k] !== undefined) o[k] = negateValue(o[k]); };
			const flipDir = (v) => ({ left: 'right', right: 'left' })[v] || v;
			const flipText = (v) => (v && this.mirrorName(v)) || v;
			// Modificadores: o da esquerda vai para o bone da direita. Se lá já existe um do mesmo tipo, os dois
			// trocam de identidade (o alvo do pé direito continua sendo o do pé direito)
			const mods = anim.modifiers || [], ids = new Map(), was = JSON.parse(JSON.stringify(mods));
			const nth = (m) => was.filter(x => x.type === m.type && x.bone === m.bone).findIndex(x => x.uuid === m.uuid);
			mods.forEach((m, i) => {
				const src = was[i], other = pairs.has(src.bone) ? was.filter(x => x.type === src.type && x.bone === pairs.get(src.bone))[nth(src)] : null;
				m.bone = swap(src.bone);
				if (m.chainRoot) m.chainRoot = swap(m.chainRoot);
				if (m.parent) m.parent = swap(m.parent);
				for (const [id, label] of [['uuid', 'name'], ['target', 'targetName'], ['poleTarget', 'poleName']]) {
					if (!src[id]) continue;
					const both = other && other[id];
					if (both) { ids.set(src[id], other[id]); m[id] = other[id]; }
					m[label] = both ? other[label] : flipText(src[label]);
				}
				for (const k of ['targetPosition', 'polePosition']) if (m[k]) m[k] = [negateValue(m[k][0]), m[k][1], m[k][2]];
				if (m.type === 'ik') { neg(m, ['poleAngle', 'offsetX']); m.pole = flipDir(m.pole); }
				if (m.type === 'lookat') { neg(m, ['angle']); m.axis = flipDir(m.axis); }
				if (m.type === 'noise') neg(m, ['ampY', 'ampZ']);
				if (m.frames) m.frames = Object.fromEntries(Object.entries(m.frames).map(([id, [x, y, z, w]]) => [swap(id), [x, -y, -z, w]]));
				if (m.type === 'limitrot') for (const a of ['Y', 'Z']) { const lo = m['min' + a]; m['min' + a] = negateValue(m['max' + a]); m['max' + a] = negateValue(lo); }
			});
			const typeOf = new Map(was.map(m => [m.uuid, m.type]));
			const NEG_PARAMS = { ik: ['poleAngle', 'offsetX'], lookat: ['angle'], noise: ['ampY', 'ampZ'], limitrot: ['minY', 'maxY', 'minZ', 'maxZ'] };
			for (const a of anim.animators || []) {
				const type = typeOf.get(a.target);
				if (!type && !pairs.has(a.target) && bones.includes(a.target) && a.keyframes.length && this.mirrorName(this.boneNames[a.target])) alone.add(this.boneNames[a.target]);
				for (const k of a.keyframes || []) {
					let axes = k.channel === 'rotation' || k.channel === 'adjust' ? [1, 2] : k.channel === 'position' ? [0] : [];
					if (type) {
						const param = k.channel.replace(/^param:/, '');
						axes = (NEG_PARAMS[type] || []).includes(param) ? [0, 1, 2] : [];
						if (type === 'limitrot' && axes.length) k.channel = 'param:' + (param.startsWith('min') ? 'max' : 'min') + param.slice(3);
					}
					for (const i of axes) {
						for (const p of k.dataPoints || []) neg(p, ['xyz'[i]]);
						if (k.bezier) for (const h of ['lv', 'rv']) if (k.bezier[h] && k.bezier[h][i] !== undefined) k.bezier[h][i] = negateValue(k.bezier[h][i]);
					}
				}
				a.target = ids.get(a.target) || swap(a.target);
				if (a.name !== undefined && this.boneNames[a.target]) a.name = this.boneNames[a.target];
			}
			return [...alone];
		},
		deleteAnimation() {
			if (!this.animation) return;
			this.pushUndo();
			this.project.animations.splice(this.activeAnimation, 1);
			this.selectAnimation(Math.min(this.activeAnimation, this.project.animations.length - 1));
		},
		// Mostra só o que tem keyframes nesta animação (bones e modificadores com parâmetros animados)
		timelineShowAll() {
			this.timelineLimit = 0;
			this.setTimelineFilter('');
			this.timelineBones = this.animatedBones();
			this.hiddenModRows = [];
		},
		// Quais keyframes a timeline mostra: '' = todos, 'mods' = os de modificadores, ou um canal só
		setTimelineFilter(value) {
			this.timelineFilter = value || '';
			this.filterHidden = [];
		},
		// Quantos elementos a timeline mostra: 0 = todos, -1 = só o selecionado, N = até N, 'custom' = pergunta
		setTimelineLimit(value) {
			if (value !== 'custom') { this.timelineLimit = Math.round(Number(value)) || 0; return; }
			this.openToolDialog({
				title: 'Elementos na timeline',
				text: 'Quantos elementos aparecem ao mesmo tempo. Ficam os últimos que você selecionou.',
				fields: [{ key: 'n', label: 'Máximo de elementos', type: 'number', value: this.timelineLimit > 0 ? this.timelineLimit : 4, step: 1, min: 1, max: 200 }],
				ok: 'Aplicar',
				run: (v) => { this.timelineLimit = Math.max(1, Math.min(200, Math.round(Number(v.n)) || 1)); },
			});
		},
		timelineHideAll() {
			if (this.timelineFilter) { this.filterHidden = [...this.filterHidden, ...this.timelineRows.map(r => r.target)]; return; }
			this.timelineBones = [];
		},
		hideTimelineBone(id) {
			if (this.timelineFilter) { this.filterHidden = [...this.filterHidden, id]; return; } // só nesta busca: a timeline normal não muda
			if (this.modifiers.some(m => m.uuid === id) && !this.hiddenModRows.includes(id)) this.hiddenModRows = [...this.hiddenModRows, id];
			this.timelineBones = this.timelineBones.filter(b => b !== id);
			if (this.selectedBone === id) this.select(null);
		},
		ensureTimelineBone(id) {
			if (!this.timelineBones.includes(id)) {
				const order = [...this.boneList.map(b => b.uuid), ...this.modifiers.map(m => m.uuid)];
				const pos = (x) => { const i = order.indexOf(x); return i < 0 ? 1e9 : i; };
				this.timelineBones = [...this.timelineBones, id].sort((a, b) => pos(a) - pos(b));
			}
		},
		// Recalcula a animação preparada e aplica a pose do tempo atual
		// Liga project.modifiers (lido pelo viewport e pelos modificadores) à lista da animação ativa.
		// Ao trocar de animação: recria alvos/poles, tira a seleção de um alvo que não existe mais.
		bindModifiers() {
			if (!this.project || !viewport) return;
			const anim = this.animation;
			if (anim && !Array.isArray(anim.modifiers)) this.$set(anim, 'modifiers', []);
			const list = anim ? anim.modifiers : [];
			if (this.project.modifiers === list) return;
			this.project.modifiers = list;
			viewport.physicsFrozen = null;
			viewport.physicsSuspended = null;
			viewport.syncLocators();
			if (this.selection.some(id => !viewport.objectsByUuid.has(id))) {
				const keep = this.selection.filter(id => viewport.objectsByUuid.has(id));
				this.selection = keep;
				this.selected = keep.includes(this.selected) ? this.selected : keep[keep.length - 1] || null;
				viewport.select(this.selection);
			}
			this.attachGizmo();
		},
		// Copia um modificador (com as configurações e os parâmetros fixos) para outras animações.
		// A cópia mantém o mesmo id: se a animação já tem esse modificador, ele é atualizado.
		// Os keyframes (alvo do IK, parâmetros animados) não vão: cada animação anima os seus.
		copyModifierTo(mod, which) {
			if (!this.project || which === '' || which === null || which === undefined) return;
			const indices = which === 'all'
				? this.project.animations.map((a, i) => i).filter(i => i !== this.activeAnimation)
				: [Number(which)].filter(i => i >= 0 && i < this.project.animations.length && i !== this.activeAnimation);
			if (!indices.length) return;
			this.pushUndo();
			let added = 0, updated = 0;
			const skipped = [];
			for (const i of indices) {
				const anim = this.project.animations[i];
				let list = (anim.modifiers || []).slice();
				const copy = JSON.parse(JSON.stringify(mod));
				delete copy.endBaked;
				const same = list.findIndex(m => m.uuid === mod.uuid);
				if (same >= 0) { list[same] = copy; updated++; }
				else if (list.some(m => m.type === mod.type && m.bone === mod.bone)) { skipped.push(anim.name); continue; }
				else { list.push(copy); added++; }
				this.$set(anim, 'modifiers', list);
			}
			const parts = [];
			if (added) parts.push('copiado para ' + added + ' animação(ões)');
			if (updated) parts.push('atualizado em ' + updated);
			if (skipped.length) parts.push('ignorado em ' + skipped.join(', ') + ' (já tem um ' + this.modifierTypes[mod.type].short + ' neste bone)');
			this.flash(mod.name + ': ' + (parts.join('; ') || 'nada a copiar') + '.' + (added + updated && (mod.type === 'ik' || mod.type === 'lookat') ? ' O alvo começa na posição de repouso: anime-o em cada animação.' : ''), 'info');
		},
		// ---------------- Copiar / colar modificador em outro bone ----------------
		// Copia as configurações (valores fixos dos parâmetros). Colar cria o mesmo modificador em cada
		// bone selecionado; se o bone já tem um do mesmo tipo, as configurações dele são substituídas.
		// Keyframes (alvo, parâmetros animados) não vão junto.
		copyModifier(mod) {
			if (!mod) return;
			const data = JSON.parse(JSON.stringify(mod));
			delete data.endBaked;
			// IK: tamanho da cadeia (quantos parentes acima do bone final) para refazer no outro bone
			if (mod.type === 'ik' && !mod.virtualKnee) data.chainDepth = Math.max(1, this.ancestorsOf(mod.bone).findIndex(a => a.uuid === mod.chainRoot) + 1);
			modifierClipboard = data;
			this.clipboardKind = 'modifier';
			this.hasClipboard = true;
			this.flash(mod.name + ' copiado: selecione outro(s) bone(s) e cole com ' + this.combo('paste') + '.', 'info');
		},
		pasteModifier() {
			const src = modifierClipboard;
			if (!src || !this.project) return;
			const bones = this.selectedBones.filter(b => this.boneOf(b) === b && !this.modifiers.some(m => m.target === b || m.poleTarget === b));
			if (!bones.length) { this.flash('Selecione o(s) bone(s) que vão receber o modificador.'); return; }
			this.pushUndo();
			// Campos que dependem do bone (refeitos para cada um); o resto são configurações
			const OWN = ['uuid', 'type', 'name', 'bone', 'chainRoot', 'target', 'targetName', 'targetPosition', 'poleTarget', 'poleName', 'polePosition', 'chainDepth', 'ends'];
			const settings = {};
			for (const k in src) if (!OWN.includes(k)) settings[k] = JSON.parse(JSON.stringify(src[k]));
			const short = this.modifierTypes[src.type].short;
			let added = 0, updated = 0;
			let list = this.modifiers.slice();
			const poles = [];
			for (const b of bones) {
				let mod = list.find(m => m.type === src.type && m.bone === b);
				let virtual = mod ? !!mod.virtualKnee : false;
				if (mod && src.type === 'fakeparent' && src.parent && !canFakeParent(viewport, b, src.parent, true)) continue;
				if (mod) { updated++; }
				else {
					const name = (src.type === 'limitrot' ? 'Limit Rot ' : src.type === 'lookat' ? 'Look At ' : short + ' ') + this.boneNames[b];
					if (src.type === 'ik') {
						const ancestors = this.ancestorsOf(b);
						virtual = !!src.virtualKnee || !ancestors.length;
						this.setModifiers(list);
						mod = this.createIKFor(b, virtual);
						list = this.modifiers.slice();
						if (!virtual) mod.chainRoot = ancestors[Math.min(src.chainDepth || 1, ancestors.length) - 1].uuid;
					} else if (src.type === 'lookat') {
						mod = createLookAt(b, name);
						mod.targetName = 'olhar ' + this.boneNames[b];
						const obj = viewport.objectsByUuid.get(b);
						viewport.modelRoot.updateMatrixWorld(true);
						const p = viewport.modelRoot.worldToLocal(obj.getWorldPosition(obj.position.clone()));
						const v = (LOOK_AXES[settings.axis] || LOOK_AXES.front).v;
						mod.targetPosition = [round(p.x + v[0] * 16), round(p.y + v[1] * 16), round(p.z + v[2] * 16)];
						list.push(mod);
					} else if (src.type === 'limitrot') { mod = createLimitRotation(b, name); list.push(mod); }
					else if (src.type === 'physics') { mod = createPhysics(b, b, 'Física ' + this.boneNames[b]); list.push(mod); }
					else if (src.type === 'rigidbody') { mod = createRigidBody(b, b, 'Corpo rígido ' + this.boneNames[b]); list.push(mod); }
					else if (src.type === 'fakeparent') {
						if (!canFakeParent(viewport, b, src.parent, true)) continue;
						mod = createFakeParent(b, src.parent, 'Falso Parente ' + this.boneNames[b]); list.push(mod);
					}
					else if (src.type === 'noise') { mod = createNoise(b, 'Ruído ' + this.boneNames[b]); list.push(mod); }
					else continue;
					added++;
				}
				Object.assign(mod, JSON.parse(JSON.stringify(settings)));
				if (src.type === 'ik') { mod.virtualKnee = virtual; mod.freeEndRotation = !!src.freeEndRotation; }
				if (src.type === 'ik' && src.poleTarget && !mod.poleTarget) poles.push(mod);
			}
			this.setModifiers(list);
			for (const mod of poles) this.addPole(mod, false);
			viewport.syncLocators();
			this.refreshPose();
			const parts = [];
			if (added) parts.push('colado em ' + added + ' bone(s)');
			if (updated) parts.push('configurações substituídas em ' + updated + ' (já tinham ' + short + ')');
			this.flash(short + ': ' + parts.join('; ') + '.' + (src.type === 'ik' || src.type === 'lookat' ? ' O alvo começa no repouso do novo bone.' : ''), 'info');
		},
		// ---------------- Controles (formas dos bones, como no Blender) ----------------
		syncControls() {
			if (viewport && viewport.updateControls) viewport.updateControls(this.project && this.project.controls, this.selection, this.showControls && !this.modeling);
		},
		controlOf(bone) {
			return (this.project && bone && this.project.controls && this.project.controls[bone]) || null;
		},
		defaultControlFor(bone) {
			const obj = viewport && viewport.objectsByUuid.get(bone);
			const hb = obj && this.project ? boneHitbox(this.project, obj) : null;
			return defaultControl(this.boneNames[bone], hb && !hb.auto.empty ? hb.auto.radius : 4);
		},
		// Espelho do controle para o bone do outro lado: X do deslocamento e giros Y/Z invertidos,
		// cor azul ↔ vermelha (se for a cor padrão de um lado)
		mirrorControl(c, otherBone) {
			const m = JSON.parse(JSON.stringify(c));
			m.offset = [-(Number(c.offset[0]) || 0), c.offset[1], c.offset[2]];
			m.rotation = [c.rotation[0], -(Number(c.rotation[1]) || 0), -(Number(c.rotation[2]) || 0)];
			if (c.color === '#3c8cff' || c.color === '#ff4d4d') m.color = sideColor(this.boneNames[otherBone]);
			return m;
		},
		setControls(map) {
			this.$set(this.project, 'controls', map);
			this.syncControls();
		},
		// Cria o controle nos bones selecionados (e nos espelhados, com o espelhamento ligado)
		addControl(bones) {
			if (!this.project) return;
			bones = (bones || this.selectedBones).filter(b => this.boneOf(b) === b);
			if (!bones.length) { this.flash('Selecione o(s) bone(s) que vão ganhar um controle.'); return; }
			this.pushUndo();
			const all = Object.assign({}, this.project.controls || {});
			for (const b of bones) {
				if (!all[b]) all[b] = this.defaultControlFor(b);
				const other = this.autoMirror && this.mirrorBoneOf(b);
				if (other && !all[other]) all[other] = this.mirrorControl(all[b], other);
			}
			this.setControls(all);
			if (!this.showControls) this.showControls = true;
		},
		// Um controle (círculo do tamanho do bone) para cada bone que ainda não tem
		addControlsAll() {
			if (!this.project) return;
			const bones = this.boneList.map(b => b.uuid).filter(b => !this.controlOf(b));
			if (!bones.length) { this.flash('Todos os bones já têm controle.', 'info'); return; }
			this.pushUndo();
			const all = Object.assign({}, this.project.controls || {});
			for (const b of bones) all[b] = this.defaultControlFor(b);
			this.setControls(all);
			if (!this.showControls) this.showControls = true;
			this.flash(bones.length + ' controle(s) criado(s). Selecione um bone para trocar a forma, o tamanho e a cor.', 'info');
		},
		removeControl(bone) {
			if (!this.controlOf(bone)) return;
			this.pushUndo();
			const all = Object.assign({}, this.project.controls);
			delete all[bone];
			const other = this.autoMirror && this.mirrorBoneOf(bone);
			if (other) delete all[other];
			this.setControls(all);
		},
		// Muda um campo do controle do bone selecionado (e dos outros selecionados que têm controle;
		// com o espelhamento ligado, também do bone do outro lado). axis: índice para offset/rotation/scale.
		setControl(key, value, axis) {
			const bone = this.selectedBone;
			if (!this.controlOf(bone)) return;
			this.pushUndo();
			const all = JSON.parse(JSON.stringify(this.project.controls));
			const targets = this.selectedBones.filter(b => all[b]);
			if (!targets.includes(bone)) targets.push(bone);
			const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
			for (const b of targets) {
				const c = all[b];
				if (axis !== undefined) {
					const arr = (c[key] || (key === 'scale' ? [1, 1, 1] : [0, 0, 0])).slice();
					arr[axis] = key === 'scale' ? Math.max(0.05, num(value, 1)) : num(value, 0);
					c[key] = arr;
				} else if (key === 'size') c.size = Math.max(0.1, Math.min(256, num(value, c.size)));
				else c[key] = value;
				const other = this.autoMirror && this.mirrorBoneOf(b);
				if (other && !targets.includes(other)) all[other] = this.mirrorControl(c, other);
			}
			this.setControls(all);
		},
		// Ajusta o tamanho ao bone (raio dos cubos dele)
		fitControl() {
			const bone = this.selectedBone;
			if (!this.controlOf(bone)) return;
			this.setControl('size', this.defaultControlFor(bone).size);
		},
		// ---------------- Hitboxes (colisão do corpo rígido) ----------------
		syncHitboxes() {
			if (viewport && viewport.updateHitboxes) viewport.updateHitboxes(this.showHitboxes && !this.modeling, this.selectedBone);
		},
		hitboxOf(bone) {
			void this.poseTick;
			const obj = viewport && bone && viewport.objectsByUuid.get(bone);
			if (!obj || !this.project) return null;
			const hb = boneHitbox(this.project, obj);
			return { enabled: hb.enabled, radius: round(hb.radius), length: round(hb.length), axis: hb.axis, offset: hb.offset.map(v => round(Number(v) || 0)), custom: hb.custom, empty: hb.auto.empty };
		},
		// Muda um campo da hitbox (com o espelhamento ligado, também no bone do outro lado: X do deslocamento invertido)
		setHitbox(bone, key, value) {
			if (!this.project || !bone) return;
			this.pushUndo();
			const all = JSON.parse(JSON.stringify(this.project.hitboxes || {}));
			const apply = (id, v) => {
				const cur = Object.assign({}, all[id]);
				if (key === 'enabled') cur.enabled = !!v;
				else if (key === 'axis') cur.axis = v;
				else if (key === 'offset') cur.offset = v.map(n => Math.max(-64, Math.min(64, Number(n) || 0)));
				else cur[key] = Math.max(0.1, Math.min(128, Number(v) || 0));
				all[id] = cur;
			};
			apply(bone, value);
			const other = this.autoMirror && this.mirrorBoneOf(bone);
			if (other) apply(other, key === 'offset' ? [-value[0], value[1], value[2]] : value);
			this.project.hitboxes = all;
			this.refreshPose();
			this.syncHitboxes();
		},
		setHitboxOffset(bone, axis, value) {
			const hb = this.hitboxOf(bone);
			if (!hb) return;
			const off = hb.offset.slice();
			off['xyz'.indexOf(axis)] = Number(value) || 0;
			this.setHitbox(bone, 'offset', off);
		},
		resetHitbox(bone) {
			if (!this.project || !bone) return;
			this.pushUndo();
			const all = JSON.parse(JSON.stringify(this.project.hitboxes || {}));
			delete all[bone];
			const other = this.autoMirror && this.mirrorBoneOf(bone);
			if (other) delete all[other];
			this.project.hitboxes = all;
			this.refreshPose();
			this.syncHitboxes();
		},
		// Troca a lista de modificadores da animação ativa (cria a animação se não houver)
		setModifiers(list) {
			this.ensureAnimation();
			this.$set(this.animation, 'modifiers', list);
			this.project.modifiers = list;
		},
		refreshPose() {
			this.syncLoop();
			this.syncMirror();
			this.bindModifiers();
			prepared = this.animation ? prepareAnimation(this.animation, this.project.invertAnimationAxes) : null;
			if (prepared) prepared.rotationMode = this.rotationMode;
			const layers = this.playingLayers();
			if (prepared && layers.length) prepared.layers = layers.map(a => {
				const p = prepareAnimation(a, this.project.invertAnimationAxes);
				p.rotationMode = 'euler';
				return { prepared: p, length: a.length || 0, loop: a.loop };
			});
			this.molangWarning = prepared ? prepared.molangCount : 0;
			if (this.modeling) prepared = null; // modelo em repouso: nada de animação nem física
			else this.updatePhysics();
			if (viewport) applyAnimation(prepared, this.time, viewport);
			this.poseTick++;
			if (this.showHitboxes) this.syncHitboxes();
			this.syncControls();
			this.updateOnion();
			if (this.showMotionPath && !viewport.physicsFrozen) this.updateMotionPath();
		},
		// Recalcula a simulação de física (todos os quadros), mas só das físicas afetadas pela mudança.
		// Cada física tem a própria chave: os parâmetros dela, os keyframes dos bones da cadeia e dos
		// parentes, os modificadores que mexem nesses bones (e os keyframes dos alvos/parâmetros deles) e a
		// chave das físicas de parentes. Mudar o Limit Rotation da cabeça não refaz a física da cauda.
		// Corpo rígido colide com o modelo todo: continua dependendo de tudo.
		// Sem parâmetros: a animação aberta. O bake em segundo plano passa a animação dele e o próprio store.
		updatePhysics(anim = this.animation, modifiers = this.modifiers) {
			if (!viewport) return;
			// Arrastando um gizmo: a física fica congelada e só é recalculada ao soltar
			if (viewport.physicsFrozen) return;
			const mods = modifiers.filter(m => SIM_TYPES.has(m.type) && m.enabled);
			if (!mods.length || !anim) { viewport.physicsCache = null; this.physicsStore = null; return; }
			if (!this.physicsStore || this.physicsStore.project !== this.project) this.physicsStore = { project: this.project, results: new Map() };
			const store = this.physicsStore.results;
			const layers = this.playingLayers().map(a => [a.uuid, a.length, a.loop, a.animators]);
			const common = [this.project.modelRev || 0, anim.uuid, anim.length, anim.snapping, anim.loop, this.rotationMode, !!this.project.invertAnimationAxes, layers];
			let globalKey = null;
			const fullKey = () => globalKey || (globalKey = JSON.stringify([common, anim.animators, modifiers, this.project.hitboxes || {}]));
			const affected = new Map(modifiers.map(m => { let list = []; try { list = affectedBones(viewport, m); } catch (e) { list = []; } return [m, new Set(list)]; }));
			const keyOf = new Map();
			const fps = anim.snapping || 24;
			const opts = { length: anim.length || 1, fps, loop: anim.loop === 'loop' };
			const cache = new Map(); // cada física vê as anteriores já simuladas (do pai para os filhos)
			viewport.physicsCache = cache;
			const poseAt = (t) => applyAnimation(prepared, t, viewport);
			let simulated = 0;
			for (const mod of evaluationOrder(viewport, mods)) {
				let key;
				if (mod.type === 'rigidbody') key = fullKey() + '|' + JSON.stringify(mod);
				else {
					// Bones que mudam a entrada desta física: a cadeia e todos os parentes
					const watched = new Set();
					for (const id of affected.get(mod) || []) {
						for (const b of inputBones(viewport, id)) watched.add(b);
					}
					const deps = modifiers.filter(m => m !== mod && [...(affected.get(m) || [])].some(id => watched.has(id)));
					const targets = new Set([...watched, mod.uuid]);
					for (const d of deps) for (const id of [d.uuid, d.target, d.poleTarget]) if (id) targets.add(id);
					const animators = anim.animators.filter(x => targets.has(x.target));
					key = JSON.stringify([common, mod, deps, animators, deps.filter(d => keyOf.has(d)).map(d => keyOf.get(d))]);
				}
				keyOf.set(mod, key);
				const old = store.get(mod.uuid);
				let result;
				if (old && old.key === key) result = old.result;
				else {
					result = mod.type === 'rigidbody' ? simulateRigidBody(viewport, mod, poseAt, opts) : simulatePhysics(viewport, mod, poseAt, opts);
					store.set(mod.uuid, { key, result });
					simulated++;
				}
				if (result) cache.set(mod.uuid, result);
			}
			for (const id of [...store.keys()]) if (!mods.some(m => m.uuid === id)) store.delete(id);
			this.physicsSimulated = simulated; // (diagnóstico) quantas foram refeitas nesta atualização
		},
		// Editar um bone de uma cadeia com física mexe na pose BASE (o "offset 0" da simulação):
		// a física da cadeia fica pausada durante a edição e volta, recalculada, ao soltar.
		suspendPhysicsFor(bones, gizmo) {
			if (!viewport || !prepared) return false;
			// Gizmo: só pausa se a física estiver em "girar edita a pose base"; senão o giro vira Ajuste
			const ids = this.modifiers.filter(m => SIM_TYPES.has(m.type) && m.enabled && (!gizmo || m.gizmoBase) && this.physicsChainIds(m).some(id => bones.includes(id))).map(m => m.uuid);
			if (!ids.length) return false;
			viewport.physicsSuspended = new Set(ids);
			applyAnimation(prepared, this.time, viewport);
			return true;
		},
		resumePhysics() {
			if (!viewport || (!viewport.physicsSuspended && !viewport.physicsFrozen)) return;
			viewport.physicsSuspended = null;
			viewport.physicsFrozen = null;
			this.refreshPose();
		},
		// Congela os modificadores pesados (física) durante um arraste: guarda o desvio atual de cada
		// bone da simulação; enquanto arrasta, nada é resimulado nem o onion skin é refeito.
		freezeModifiers() {
			if (!viewport || !prepared || viewport.physicsFrozen) return;
			if (!this.modifiers.some(m => SIM_TYPES.has(m.type) && m.enabled)) return;
			viewport.physicsCapture = new Map();
			applyAnimation(prepared, this.time, viewport);
			viewport.physicsFrozen = viewport.physicsCapture;
			viewport.physicsCapture = null;
		},
		// Bones da física (do inicial até todas as pontas, sem repetir)
		physicsChainIds(mod) {
			if (mod.chainLength !== undefined && mod.chainLength !== null) {
				const max = Math.max(0, Math.round(Number(mod.chainLength) || 0));
				const bones = this.boneList.filter(b => !b.locator);
				const out = [];
				const visit = (id, depth) => {
					out.push(id);
					if (max && depth >= max) return;
					for (const b of bones) if (parentGroupOf.get(b.uuid) === id) visit(b.uuid, depth + 1);
				};
				if (mod.chainRoot || mod.bone) visit(mod.chainRoot || mod.bone, 1);
				return out;
			}
			const list = [];
			for (const end of this.physicsEndIds(mod)) {
				const path = [];
				for (let id = end; id; id = parentGroupOf.get(id)) { path.unshift(id); if (id === mod.chainRoot) break; }
				if (path[0] !== mod.chainRoot) continue;
				for (const id of path) if (!list.includes(id)) list.push(id);
			}
			return list;
		},
		physicsEndIds(mod) {
			return [mod.bone, ...(mod.ends || [])].filter((v, i, a) => v && a.indexOf(v) === i);
		},
		isAncestor(a, b) { // a é parente (direto ou não) de b
			for (let id = parentGroupOf.get(b); id; id = parentGroupOf.get(id)) if (id === a) return true;
			return false;
		},
		// Tamanho da cadeia (o gêmeo espelhado acompanha)
		setChainLength(mod, value) {
			const n = Math.max(0, Math.round(Number(value) || 0));
			this.pushUndo();
			mod.chainLength = n;
			const twin = this.physicsTwin(mod);
			if (twin) twin.chainLength = n;
			this.refreshPose();
		},
		physicsTwin(mod) {
			const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
			return (other && this.modifiers.find(m => m !== mod && m.type === mod.type && m.bone === other)) || null;
		},
		// Ajuste ao vivo (sliders): o passo de desfazer é criado ao começar a arrastar
		setModifierLive(mod, key, value) {
			this.writeParam(mod, key, Number(value));
			const other = SIM_TYPES.has(mod.type) && this.autoMirror && this.mirrorBoneOf(mod.bone);
			const twin = other && this.modifiers.find(m => m.type === mod.type && m.bone === other);
			if (twin) this.writeParam(twin, key, Number(value));
			this.refreshPose();
		},
		// ---------------- Parâmetros animáveis dos modificadores ----------------
		chClass(ch) {
			return channelClass(ch);
		},
		paramKeys(mod, key) {
			const a = this.animation && this.animation.animators.find(x => x.target === mod.uuid);
			return a ? a.keyframes.filter(k => k.channel === 'param:' + key) : [];
		},
		// Valor no tempo atual (curva de keyframes, ou o valor fixo)
		paramValue(mod, key) {
			void this.poseTick; void this.time;
			const draft = this.paramDrafts[mod.uuid + ':' + key];
			if (draft !== undefined) return draft;
			const keys = this.paramKeys(mod, key);
			if (!keys.length) return Number(mod[key]) || 0;
			const list = keys.map(k => ({ time: k.time, interpolation: k.interpolation, arrive: [Number(k.dataPoints[0].x)], leave: [Number(k.dataPoints[k.dataPoints.length - 1].x)] })).sort((a, b) => a.time - b.time);
			const v = sampleChannel(list, this.time);
			return v && Number.isFinite(v[0]) ? v[0] : Number(mod[key]) || 0;
		},
		// 'none' (sem animação), 'animated' (tem keyframes) ou 'key' (keyframe no tempo atual)
		paramKeyState(mod, key) {
			const keys = this.paramKeys(mod, key);
			if (!keys.length) return 'none';
			const t = this.snapTime(this.time);
			return keys.some(k => Math.abs(k.time - t) < 1e-4) ? 'key' : 'animated';
		},
		// Grava o valor: se o parâmetro é animado, num keyframe no tempo atual; senão, o valor fixo
		// Sliders dos modificadores: enquanto arrasta, só o número mostrado muda (sem recalcular a pose
		// nem a física, que pode demorar); ao soltar, o valor é aplicado de uma vez
		draftParam(mod, key, value) {
			const id = mod.uuid + ':' + key, v = Number(value);
			this.$delete(this.paramDrafts, id);
			// De volta ao valor de antes (o 'change' não dispara ao soltar): sem rascunho
			if (Math.abs(this.paramValue(mod, key) - v) > 1e-9) this.$set(this.paramDrafts, id, v);
		},
		clearDraft(mod, key) {
			this.$delete(this.paramDrafts, mod.uuid + ':' + key);
		},
		draftOr(mod, key) {
			const d = this.paramDrafts[mod.uuid + ':' + key];
			return d !== undefined ? d : mod[key];
		},
		commitDraft(mod, key, value) {
			this.clearDraft(mod, key);
			if (key === 'poleAngle') this.setPoleAngleLive(mod, value);
			else this.setModifierLive(mod, key, value);
		},
		writeParam(mod, key, value) {
			if (this.paramKeys(mod, key).length) {
				const kf = this.setKeyframe(mod.uuid, 'param:' + key, this.snapTime(this.time), [value, 0, 0]);
				this.selectedKeyframes = [kf.uuid];
			} else mod[key] = value;
		},
		// Losango ao lado do parâmetro: insere keyframe no tempo atual, ou remove o que já existe ali
		toggleParamKey(mod, key, noUndo) {
			if (!this.project) return;
			this.hiddenModRows = this.hiddenModRows.filter(id => id !== mod.uuid);
			this.filterHidden = this.filterHidden.filter(id => id !== mod.uuid);
			if (this.boneNames[mod.bone] !== undefined) this.ensureTimelineBone(mod.bone);
			this.playing = false;
			if (!noUndo) this.pushUndo();
			this.ensureAnimation();
			const t = this.snapTime(this.time);
			const value = this.paramValue(mod, key);
			const animator = this.getAnimator(mod.uuid, true);
			const existing = animator.keyframes.find(k => k.channel === 'param:' + key && Math.abs(k.time - t) < 1e-4);
			if (existing) {
				animator.keyframes = animator.keyframes.filter(k => k !== existing);
				// Sem keyframes: o parâmetro volta a ser fixo, com o valor de agora
				if (!animator.keyframes.some(k => k.channel === 'param:' + key)) mod[key] = round(value);
				this.selectedKeyframes = this.selectedKeyframes.filter(id => id !== existing.uuid);
				this.flash('Keyframe de ' + (CHANNEL_LABELS['param:' + key] || key) + ' removido.', 'info');
			} else {
				const kf = this.setKeyframe(mod.uuid, 'param:' + key, t, [value, 0, 0]);
				this.selectedKeyframes = [kf.uuid];
				this.flash('Keyframe de ' + (CHANNEL_LABELS['param:' + key] || key) + ' em ' + t.toFixed(2) + 's. Mude o tempo e o valor para animar (o slider grava no keyframe do tempo atual).', 'info');
			}
			this.refreshPose();
		},
		toggleOnion() {
			if (!this.project) return;
			if (!this.onionEnabled) {
				// Começa alguns quadros antes do ponteiro
				const fps = (this.animation && this.animation.snapping) || 24;
				this.onionTime = this.snapTime(Math.max(0, this.time - 4 / fps));
				if (Math.abs(this.onionTime - this.time) < 1e-4 && this.animation) this.onionTime = this.snapTime(Math.min(this.animation.length || 1, this.time + 4 / fps));
			}
			this.onionEnabled = !this.onionEnabled;
		},
		setOnionTime(t) {
			this.onionTime = this.snapTime(Math.max(0, t));
		},
		// Onion skin: contorno dos bones selecionados (e filhos) no tempo do ponteiro branco
		updateOnion() {
			if (!viewport) return;
			if (viewport.physicsFrozen) return; // refeito ao soltar o gizmo
			const bones = this.selectedBones;
			if (!this.onionEnabled || !this.project || !prepared || !bones.length) { viewport.clearOnion(); return; }
			applyAnimation(prepared, this.onionTime, viewport);
			viewport.modelRoot.updateMatrixWorld(true);
			const entries = [];
			const seen = new Set();
			for (const bone of bones) {
				const obj = viewport.objectsByUuid.get(bone);
				if (!obj) continue;
				obj.traverse((child) => {
					if (!child.isMesh || !child.userData.selectable || seen.has(child)) return;
					seen.add(child);
					entries.push({ geometry: child.geometry, matrix: child.matrixWorld.clone() });
				});
			}
			applyAnimation(prepared, this.time, viewport);
			viewport.setOnion(entries);
		},
		togglePlay() {
			if (!this.animation) return;
			if (!this.playing && this.animation.length && this.time >= this.animation.length && this.animation.loop !== 'loop') {
				this.time = 0;
			}
			this.playing = !this.playing;
			if (!this.playing) this.seek(this.time);
		},
		// Marcador laranja da timeline
		onLengthDragStart() {
			if (this.animation) this.pushUndo();
		},
		// Nova duração, nunca antes do último keyframe (nada fica fora do intervalo)
		setAnimationLength(t) {
			if (!this.animation) return;
			const fps = this.animation.snapping || 24, L = this.animation.length, near = (a, b) => Math.abs(a - b) < 2e-3;
			// Início e fim iguais: o keyframe do fim acompanha a duração, então não a segura
			const tied = this.loopEnds && loopBase && this.animation.loop === 'loop';
			let last = 0;
			for (const a of this.animation.animators) for (const kf of a.keyframes) {
				const pair = tied && near(kf.time, L) && a.keyframes.some(k => k.channel === kf.channel && near(k.time, 0));
				last = Math.max(last, pair ? 0 : tied ? kf.time + 1 / fps : kf.time);
			}
			const min = Math.max(last, 1 / fps);
			const v = Math.max(min, this.snapTime(Math.max(0, Number(t) || 0)));
			this.animation.length = round(v);
			this.syncLoop();
			if (this.time > this.animation.length) this.seek(this.animation.length);
		},
		// Virar (espelhar) keyframes no eixo: posição inverte o próprio eixo; rotação/ajuste invertem os
		// outros dois (espelho no plano perpendicular ao eixo); escala não muda. Sem keyframes
		// selecionados: os keyframes dos bones selecionados no tempo atual.
		flipKeyframes(axis) {
			if (!this.animation) return;
			const i = 'xyz'.indexOf(axis);
			if (i < 0) return;
			let list = this.selectedKeyframeObjects;
			if (!list.length) {
				const bones = new Set(this.selectedBones);
				const t = this.snapTime(this.time);
				list = this.allKeyframes().filter(e => bones.has(e.animator.target) && Math.abs(e.kf.time - t) < 1e-4);
			}
			list = list.filter(e => ['position', 'rotation', 'adjust'].includes(e.kf.channel));
			if (!list.length) { this.flash('Selecione keyframes de rotação ou posição (ou um bone com keyframe no tempo atual) para virar.'); return; }
			this.pushUndo();
			for (const { kf } of list) {
				const flipAxes = kf.channel === 'position' ? [i] : [0, 1, 2].filter(k => k !== i);
				for (const dp of kf.dataPoints) for (const k of flipAxes) { const key = 'xyz'[k]; dp[key] = negateValue(dp[key]); }
			}
			this.flash(list.length + ' keyframe(s) virado(s) em ' + axis.toUpperCase() + '.', 'info');
			this.refreshPose();
		},
		stop() {
			this.playing = false;
			this.time = 0;
			if (viewport) applyAnimation(prepared, 0, viewport);
		},
		tick(delta) {
			if (this.transition) { this.tickTransition(delta); return; }
			if (!this.playing || !this.animation) return;
			const range = this.animation.previewRange;
			if (range && range.end > range.start) {
				// Intervalo de preview: toca só o trecho, em loop
				let t = this.time + delta * this.speed;
				if (t > range.end || t < range.start - 1e-4) t = range.start + Math.max(0, t - range.end) % (range.end - range.start);
				this.time = t;
			} else {
				const result = advanceTime(this.animation, this.time, delta * this.speed);
				this.time = result.time;
				if (result.stopped) this.playing = false;
			}
			applyAnimation(prepared, this.time, viewport);
		},
		// O ponteiro da timeline sempre anda no snap (fps) da animação
		// free: sem snapping de fps (Ctrl ao arrastar o ponteiro)
		seek(time, free) {
			this.playing = false;
			this.time = free === true ? Math.max(0, time) : this.snapTime(time);
			applyAnimation(prepared, this.time, viewport);
			this.poseTick++;
		},
		// ---------------- Espelhamento left/right ----------------
		// Nome do bone do outro lado: prefixo ou sufixo left/right (mantém maiúsculas)
		mirrorName(name) {
			const swap = (w) => {
				const to = /^left$/i.test(w) ? 'right' : 'left';
				if (w === w.toUpperCase()) return to.toUpperCase();
				if (w[0] === w[0].toUpperCase()) return to[0].toUpperCase() + to.slice(1);
				return to;
			};
			if (/^(left|right)/i.test(name)) return name.replace(/^(left|right)/i, swap);
			if (/(left|right)$/i.test(name)) return name.replace(/(left|right)$/i, swap);
			if (/(left|right)/i.test(name)) return name.replace(/(left|right)/i, swap);
			// Sufixo/prefixo de uma letra (comum no Minecraft): backLegL, leg.L, leg_r, L_arm, LArm
			const flip = (c) => ({ L: 'R', R: 'L', l: 'r', r: 'l' })[c];
			let m = name.match(/^(.*[a-z0-9])([LR])$/) || name.match(/^(.*[._\- ])([LRlr])$/);
			if (m) return m[1] + flip(m[2]);
			m = name.match(/^([LR])([A-Z].*)$/) || name.match(/^([LRlr])([._\- ].*)$/);
			if (m) return flip(m[1]) + m[2];
			return null;
		},
		mirrorBoneOf(boneUuid) {
			const name = this.boneNames[boneUuid];
			const other = name && this.mirrorName(name);
			if (!other) return null;
			const found = this.boneList.find(b => b.name === other);
			return found && found.uuid !== boneUuid ? found.uuid : null;
		},
		// Alvo/pole de IK (ou ponto do Look At) do outro lado: o mesmo papel no modificador do mesmo tipo
		// cujo bone é o par left/right. { mod, other, otherMod, kind } ou null.
		mirrorHelperOf(id) {
			const mod = this.modifiers.find(m => (m.type === 'ik' || m.type === 'lookat') && (m.target === id || m.poleTarget === id));
			if (!mod) return null;
			const kind = mod.target === id ? 'target' : 'pole';
			const otherBone = this.mirrorBoneOf(mod.bone);
			const otherMod = otherBone && this.modifiers.find(m => m !== mod && m.type === mod.type && m.bone === otherBone);
			const other = otherMod && (kind === 'target' ? otherMod.target : otherMod.poleTarget);
			return { mod, kind, otherBone, otherMod: otherMod || null, other: other || null };
		},
		// Par do outro lado: bone pelo nome (left/right) ou alvo/pole do IK do bone par
		mirrorPartner(id) {
			const bone = this.mirrorBoneOf(id);
			if (bone) return bone;
			const h = this.mirrorHelperOf(id);
			return h ? h.other : null;
		},
		// Valores espelhados de src para dst. Alvo/pole: a posição final (repouso + keyframe, no espaço
		// do modelo) é espelhada no plano YZ e convertida para o repouso do outro lado, então funciona
		// mesmo se os repousos dos dois lados não forem simétricos.
		mirrorValuesFor(src, dst, channel, v) {
			const h = channel === 'position' && this.mirrorHelperOf(src);
			if (!h || !h.otherMod || h.other !== dst) return this.mirrorValues(channel, v);
			const restOf = (mod, kind) => (kind === 'target' ? mod.targetPosition : mod.polePosition) || [0, 0, 0];
			const inv = this.project && this.project.invertAnimationAxes ? -1 : 1;
			const a = restOf(h.mod, h.kind), b = restOf(h.otherMod, h.kind);
			const P = [a[0] + inv * v[0], a[1] + v[1], a[2] + v[2]];
			return [inv * (-P[0] - b[0]), P[1] - b[1], P[2] - b[2]].map(round);
		},
		// Espelha o alvo/pole do IK para o do bone do outro lado, sem defasagem.
		mirrorIKTarget(mod, kind = 'target', allKeys = false) {
			const id = kind === 'pole' ? mod.poleTarget : mod.target;
			const h = id && this.mirrorHelperOf(id);
			if (!h) return;
			if (!h.otherBone) { this.flash('O bone ' + (this.boneNames[mod.bone] || '') + ' não tem par left/right pelo nome.'); return; }
			if (!h.otherMod) { this.flash('Crie o ' + ((MODIFIER_TYPES[mod.type] || {}).short || 'IK') + ' em ' + this.boneNames[h.otherBone] + ' primeiro.'); return; }
			if (!h.other) { this.flash('O ' + ((MODIFIER_TYPES[mod.type] || {}).short || 'IK') + ' de ' + this.boneNames[h.otherBone] + ' não tem pole animável.'); return; }
			// Do tempo atual até o fim (allKeys: desde o início). Os keyframes de posição do alvo nesse trecho
			// vão espelhados para o outro lado, cujos keyframes do trecho são substituídos (os de antes ficam).
			this.playing = false;
			this.pushUndo('Espelhar alvo de ' + (this.boneNames[mod.bone] || ''));
			this.skipMirror();
			this.ensureAnimation();
			const from = allKeys ? 0 : this.snapTime(this.time);
			if (!allKeys) this.time = from;
			const eps = 1e-4;
			const animator = this.getAnimator(id, false);
			const src = (animator ? animator.keyframes.filter(k => k.channel === 'position' && k.time >= from - eps) : []).slice().sort((p, q) => p.time - q.time);
			const items = src.map(k => { const dp = k.dataPoints[0] || {}; return { time: k.time, interpolation: k.interpolation, v: [dp.x, dp.y, dp.z].map(Number) }; }).filter(it => it.v.every(Number.isFinite));
			// Começo do trecho sem keyframe: usa a posição atual do alvo ali (o espelho começa exatamente nesse ponto)
			if (!items.some(it => Math.abs(it.time - from) < eps)) {
				const track = prepared && prepared.tracks.find(t => t.target === id);
				const cur = (track && track.channels.position && sampleChannel(track.channels.position, from)) || [0, 0, 0];
				items.unshift({ time: from, interpolation: (src[0] && src[0].interpolation) || 'linear', v: cur.map(Number) });
			}
			const dst = this.getAnimator(h.other, true);
			dst.keyframes = dst.keyframes.filter(k => k.channel !== 'position' || k.time < from - eps);
			const created = items.map(it => {
				const m = this.mirrorValuesFor(id, h.other, 'position', it.v);
				const kf = { uuid: uuid(), channel: 'position', time: round(it.time), interpolation: it.interpolation, dataPoints: [{ x: m[0], y: m[1], z: m[2] }] };
				dst.keyframes.push(kf);
				return kf;
			});
			this.ensureTimelineBone(h.other);
			this.selectedKeyframes = created.map(k => k.uuid);
			this.refreshPose();
			this.flash(created.length + ' keyframe(s) do alvo espelhados para ' + this.boneNames[h.otherBone] + (allKeys ? ' (animação inteira).' : ' a partir de ' + this.formatTime(from) + '.'), 'info');
		},
		// Ação: alvo/pole selecionado no viewport (ou o IK do bone selecionado)
		mirrorSelectedIKTarget(allKeys) {
			const sel = this.selection.find(id => this.mirrorHelperOf(id));
			if (sel) { const h = this.mirrorHelperOf(sel); this.mirrorIKTarget(h.mod, h.kind, allKeys); return; }
			const mod = this.modifiers.find(m => (m.type === 'ik' || m.type === 'lookat') && this.selectedBones.includes(m.bone));
			if (mod) { this.mirrorIKTarget(mod, 'target', allKeys); return; }
			this.flash('Selecione o alvo do IK (losango amarelo) ou o bone com IK.');
		},
		// Espelha no plano YZ: posição X invertida; rotação em Y e Z invertida
		mirrorValues(channel, v) {
			if (channel === 'rotation' || channel === 'adjust') return [v[0], -v[1], -v[2]];
			if (channel === 'position') return [-v[0], v[1], v[2]];
			return v.slice();
		},
		// edits: [{ bone, kf }] editados nesta operação. Os bones do outro lado recebem a cópia espelhada,
		// exceto quando também foram editados diretamente.
		applyMirror(edits) {
			if (!this.autoMirror || !this.animation || mirrorBase) return []; // mirrorBase: syncMirror troca o outro lado inteiro
			const edited = new Set(edits.map(e => e.bone));
			const created = [];
			for (const { bone, kf } of edits) {
				const other = this.mirrorPartner(bone);
				if (!other || edited.has(other)) continue;
				const dp = kf.dataPoints[0] || {};
				let values = [dp.x, dp.y, dp.z].map(Number);
				if (values.some(v => !Number.isFinite(v))) {
					// Molang: só espelha se o outro lado também tem Molang ali (o ajuste entra somado ao dele)
					const animator = this.getAnimator(other), at = this.mirrorTime(kf.time);
					const pair = animator && animator.keyframes.find(k => k.channel === kf.channel && Math.abs(k.time - at) < 1e-4);
					if (!pair || !['x', 'y', 'z'].some(a => isMolangText((pair.dataPoints[0] || {})[a]))) continue;
					values = [dp.x, dp.y, dp.z].map(v => (isMolangText(v) ? evalMolang(v, this.molangCtx(kf.time)) : Number(v)));
				}
				const m = this.setKeyframe(other, kf.channel, this.mirrorTime(kf.time), this.mirrorValuesFor(bone, other, kf.channel, values));
				m.interpolation = kf.interpolation;
				created.push(m);
			}
			// Defasagem num loop: o começo e o fim do outro lado ficam com o valor da curva de origem no
			// ponto correspondente, para o ciclo continuar emendado
			const phase = this.mirrorPhase();
			const L = this.animation.length || 0;
			if (phase && L > 0 && this.animation.loop === 'loop' && created.length) {
				const fresh = prepareAnimation(this.animation, this.project.invertAnimationAxes);
				const done = new Set();
				for (const { bone, kf } of edits) {
					const other = this.mirrorPartner(bone);
					const key = bone + kf.channel;
					if (!other || edited.has(other) || done.has(key)) continue;
					done.add(key);
					const track = fresh.tracks.find(t => t.target === bone);
					const src = ((-phase * L) % L + L) % L;
					const v = track && track.channels[kf.channel] && sampleChannel(track.channels[kf.channel], src);
					if (!v || v.some(x => !Number.isFinite(x))) continue;
					const mv = this.mirrorValuesFor(bone, other, kf.channel, v).map(round);
					this.setKeyframe(other, kf.channel, 0, mv);
					this.setKeyframe(other, kf.channel, round(L), mv);
				}
			}
			return created;
		},
		// Tempo do keyframe espelhado: deslocado pela defasagem e com volta ao início
		// Menus flutuantes: posição fixa a partir do botão (os painéis cortam o que passa da borda)
		toggleModMenu(e, group) {
			if (this.addModifierOpen === group) { this.addModifierOpen = false; return; }
			const r = e.currentTarget.getBoundingClientRect();
			const below = window.innerHeight - r.bottom;
			this.modMenuStyle = Object.assign({ right: Math.max(4, window.innerWidth - r.right) + 'px', minWidth: r.width + 'px' },
				below > 200 ? { top: (r.bottom + 2) + 'px' } : { bottom: (window.innerHeight - r.top + 2) + 'px' });
			this.addModifierOpen = group;
		},
		groupMods(grp) {
			return this.selectedModifiers.filter(m => grp.types.includes(m.type));
		},
		toggleModCollapse(mod) {
			this.$set(this.collapsedMods, mod.uuid, !this.collapsedMods[mod.uuid]);
		},
		toggleMirrorMenu(e) {
			if (this.mirrorMenuOpen) { this.mirrorMenuOpen = false; return; }
			const r = e.currentTarget.parentElement.getBoundingClientRect();
			this.mirrorPopStyle = { left: Math.max(4, Math.min(r.left, window.innerWidth - 340)) + 'px', top: (r.bottom + 6) + 'px' };
			this.mirrorMenuOpen = true;
		},
		// ---------------- Várias animações ao mesmo tempo ----------------
		// Outras animações marcadas para tocar junto com a ativa (fora do bake/exportação)
		playingLayers() {
			if (!this.project || this.layersOff) return [];
			// Camada de ajuste: a base toca por baixo, sempre
			const base = this.additiveBase ? [this.additiveBase] : [];
			if (!this.layerAnims.length) return base;
			return [...base, ...this.layerAnims.map(id => this.project.animations.find(a => a.uuid === id)).filter(a => a && a !== this.animation && !base.includes(a))];
		},
		isLayerPlaying(anim) {
			return this.layerAnims.includes(anim.uuid);
		},
		toggleLayer(anim) {
			if (anim === this.animation) { this.togglePlay(); return; }
			const on = !this.layerAnims.includes(anim.uuid);
			this.layerAnims = on ? [...this.layerAnims, anim.uuid] : this.layerAnims.filter(id => id !== anim.uuid);
			this.refreshPose();
			if (on) {
				if (!this.playing && this.animation) this.togglePlay();
				this.flash(anim.name + ' tocando junto com ' + (this.animation ? this.animation.name : 'a animação ativa') + ' (os valores se somam). Só a animação ativa é editada e exportada.', 'info');
			}
		},
		mirrorTime(t) {
			const phase = this.mirrorPhase();
			const L = this.animation ? this.animation.length || 0 : 0;
			if (!phase || L <= 0) return t;
			let x = (t + phase * L) % L;
			if (x < 0) x += L;
			if (Math.abs(x - L) < 1e-4) x = 0;
			return this.snapTime(x);
		},
		mirrorPhase() {
			if (this.mirrorPhaseMode === 'half') return 0.5;
			if (this.mirrorPhaseMode === 'custom') return ((Number(this.mirrorPhaseCustom) || 0) / 100 % 1 + 1) % 1;
			return 0;
		},
		// Copia os keyframes selecionados, espelhados, para o bone do outro lado (com a defasagem do menu), sem
		// depender do Espelhar animando. Os outros keyframes de lá ficam; com os dois lados selecionados, eles trocam.
		// Sem keyframes selecionados: os dos bones selecionados no tempo atual
		mirrorSelected() {
			if (!this.animation) { this.flash('Selecione uma animação.'); return; }
			let list = this.selectedKeyframeObjects;
			if (!list.length) {
				const ids = new Set([...this.selectedBones, ...this.selection]), t = this.snapTime(this.time);
				list = this.allKeyframes().filter(e => ids.has(e.animator.target) && Math.abs(e.kf.time - t) < 1e-4);
			}
			list = list.filter(e => MIRROR_CHANNELS.includes(e.kf.channel));
			if (!list.length) { this.flash('Selecione keyframes na timeline (ou um bone com keyframe no tempo atual) para espelhar.'); return; }
			const phase = this.mirrorPhase(), made = [], alone = new Set();
			let molang = 0;
			for (const { kf, animator } of list) {
				const src = animator.target, other = this.mirrorPartner(src);
				if (!other) { alone.add(this.boneNames[src]); continue; }
				if (phase && kf.dataPoints.some(p => [p.x, p.y, p.z].some(isMolangText))) { molang++; continue; }
				const k = JSON.parse(JSON.stringify(kf));
				k.uuid = uuid();
				k.time = round(this.mirrorTime(kf.time));
				k.dataPoints = k.dataPoints.map(p => { const [x, y, z] = this.mirrorPoint(src, other, k.channel, [p.x, p.y, p.z]); return { ...p, x, y, z }; });
				if (k.bezier) { k.bezier.lv = this.mirrorValues(k.channel, k.bezier.lv); k.bezier.rv = this.mirrorValues(k.channel, k.bezier.rv); }
				// O início e o fim de um loop caem no mesmo tempo com defasagem: fica um
				if (!made.some(m => m.other === other && m.k.channel === k.channel && Math.abs(m.k.time - k.time) < 1e-4)) made.push({ other, k });
			}
			const names = [...alone], left = (names.length ? ' Sem par left/right: ' + names.slice(0, 4).join(', ') + (names.length > 4 ? ' e mais ' + (names.length - 4) : '') + '.' : '') +
				(molang ? ' ' + molang + ' com Molang ficaram de fora: não dá para atrasar uma expressão (use Defasagem Off).' : '');
			if (!made.length) { this.flash('Nada para espelhar.' + left); return; }
			this.playing = false;
			this.pushUndo('Espelhar ' + made.length + ' keyframe(s)');
			this.skipMirror();
			for (const { other, k } of made) {
				const dst = this.getAnimator(other, true);
				// Canal vazio: repouso no início, para a pose não valer antes do primeiro keyframe
				if (k.time > 1e-4 && !dst.keyframes.some(x => x.channel === k.channel) && !made.some(m => m.other === other && m.k.channel === k.channel && m.k.time < 1e-4)) {
					const v = k.channel === 'scale' ? 1 : 0;
					dst.keyframes.push({ uuid: uuid(), channel: k.channel, time: 0, interpolation: k.interpolation === 'bezier' ? 'linear' : k.interpolation, dataPoints: [{ x: v, y: v, z: v }] });
				}
				dst.keyframes = dst.keyframes.filter(x => x.channel !== k.channel || Math.abs(x.time - k.time) > 1e-4).concat(k);
				this.ensureTimelineBone(other);
			}
			this.selectedKeyframes = made.map(m => m.k.uuid);
			this.refreshPose();
			this.flash(made.length + ' keyframe(s) espelhado(s) para o outro lado' + (phase ? ', com defasagem de ' + Math.round(phase * 360) + '°' : '') + '.' + left, 'info');
		},
		// Substitui os keyframes do outro lado pelo espelho dos bones selecionados, com a defasagem do menu.
		// range: 'all' (animação inteira), 'after' (do ponteiro até o fim) ou 'before' (do início até o ponteiro).
		// O que fica fora do trecho não é tocado; no ponteiro entra um keyframe com o valor do espelho ali.
		mirrorReplace(range = 'all') {
			const anim = this.animation, eps = 1e-4;
			if (!anim) { this.flash('Selecione uma animação.'); return; }
			const L = anim.length || 0;
			if (L <= 0) { this.flash('A animação precisa ter duração.'); return; }
			const helpers = this.selection.filter(id => this.mirrorHelperOf(id)); // alvo/pole de IK
			let sel = [...new Set([...this.selectedBones, ...helpers])];
			if (!sel.length) sel = [...new Set(this.selectedKeyframeObjects.map(e => e.animator.target))];
			const sources = sel.filter(b => { const o = this.mirrorPartner(b); return o && !sel.includes(o); });
			if (!sources.length) {
				this.flash(sel.some(b => this.mirrorPartner(b)) ? 'Selecione só um dos lados (o que já está animado).' : 'Selecione um bone com par left/right (ex.: leg_left).');
				return;
			}
			const from = Math.min(this.snapTime(this.time), L), off = this.mirrorOffset(L);
			if ((range === 'after' && from < eps) || (range === 'before' && from > L - eps)) range = 'all';
			const { plans, animated, skipped } = this.mirrorPlans(sources, range, from);
			const molang = skipped ? ' ' + skipped + ' canal(is) com Molang ficaram de fora: não dá para atrasar uma expressão (use Defasagem Off).' : '';
			if (!plans.length) { this.flash(animated && skipped ? 'Nada foi trocado.' + molang : 'Os bones selecionados não têm keyframes para espelhar.'); return; }
			this.playing = false;
			this.pushUndo('Substituir outro lado' + ({ after: ' (daqui para frente)', before: ' (daqui para trás)' }[range] || ''));
			this.skipMirror();
			for (const p of plans) {
				const dst = this.getAnimator(p.other, true);
				dst.keyframes = dst.keyframes.filter(k => k.channel !== p.channel).concat(p.kept, p.keys);
				this.ensureTimelineBone(p.other);
			}
			this.selectedKeyframes = plans.flatMap(p => p.keys.map(k => k.uuid));
			if (range !== 'all') this.time = from;
			this.refreshPose();
			// Trecho parcial num loop: avisa se o outro lado deixou de emendar
			const open = range !== 'all' && anim.loop === 'loop' && plans.some(p => {
				const track = prepared && prepared.tracks.find(t => t.target === p.other), ch = track && track.channels[p.channel];
				const a = ch && sampleChannel(ch, 0), b = ch && sampleChannel(ch, L);
				return a && a.some((v, i) => Math.abs(v - b[i]) > 0.01);
			});
			const where = range === 'after' ? ' de ' + this.formatTime(from) + ' até o fim' : range === 'before' ? ' do início até ' + this.formatTime(from) : ' na animação inteira';
			this.flash('Outro lado substituído' + where + ': ' + this.selectedKeyframes.length + ' keyframe(s)' + (off ? ', defasagem de ' + this.formatTime(off) : '') + '.' + (open ? ' O começo e o fim do outro lado ficaram diferentes: o loop não emenda.' : '') + molang, 'info');
		},
		// Defasagem do menu em segundos, em quadros inteiros
		mirrorOffset(L) {
			const fps = this.animation.snapping || 24;
			return Math.round(this.mirrorPhase() * L * fps) / fps % L;
		},
		// Keyframes que o outro lado de cada bone vai ter, por canal: keys (espelho, no trecho) e kept (os de fora).
		// old0: keyframes do outro lado antes da edição (espelhamento automático); sem ele, os atuais
		mirrorPlans(sources, range, from, old0 = null) {
			const anim = this.animation, eps = 1e-4, L = anim.length || 0, fps = anim.snapping || 24, off = this.mirrorOffset(L);
			const wrap = (t) => { const x = ((t + off) % L + L) % L; return Math.abs(x - L) < eps ? 0 : x; };
			const at = (kf, time) => { const c = JSON.parse(JSON.stringify(kf)); c.time = time; return c; };
			const outside = (t) => range === 'after' ? t < from - eps : range === 'before' ? t > from + eps : false;
			const isText = (kf) => kf.dataPoints.some(p => isMolangText(p.x) || isMolangText(p.y) || isMolangText(p.z));
			const plans = [];
			let animated = false, skipped = 0;
			for (const src of sources) {
				const other = this.mirrorPartner(src);
				const srcKeys = mirrorKeys(this.getAnimator(src, false)), dstKeys = old0 || mirrorKeys(this.getAnimator(other, false));
				if (!srcKeys.length && !old0) continue;
				animated = true;
				for (const channel of MIRROR_CHANNELS) {
					const own = (list) => list.filter(k => k.channel === channel && k.dataPoints.length).sort((p, q) => p.time - q.time);
					const kfs = own(srcKeys), old = own(dstKeys);
					if (!kfs.length && !old.length) continue;
					// Molang depende do tempo da animação: não dá para atrasar a expressão
					if (off > 0 && kfs.some(isText)) { skipped++; continue; }
					const rest = channel === 'scale' ? [1, 1, 1] : [0, 0, 0];
					const curve = (list, t) => curveKeyframe(anim, list, channel, t, rest);
					let keys = [], edge = null;
					if (!off) keys = kfs.map(k => at(k, k.time));
					else if (kfs.length) {
						const start = kfs.some(k => k.time < eps);
						for (const k of kfs) {
							if (k.time > L + eps || (start && k.time > L - eps)) continue; // o fim do ciclo é o mesmo que o início
							keys.push(at(k, wrap(k.time)));
						}
						// Pontas do ciclo: valor da curva original no ponto que caiu no início/fim
						const seam = curve(kfs, L - off);
						if (!keys.some(k => k.time < eps)) keys.push(at(seam, 0));
						keys.push(at(seam, L));
					}
					keys = keys.filter(k => !outside(k.time));
					if (range !== 'all' && !keys.some(k => Math.abs(k.time - from) < eps)) keys.push(edge = at(curve(kfs, ((from - off) % L + L) % L), from));
					for (const k of keys) {
						k.uuid = uuid();
						k.time = round(k.time);
						k.dataPoints = k.dataPoints.map(p => { const [x, y, z] = this.mirrorPoint(src, other, channel, [p.x, p.y, p.z]); return { ...p, x, y, z }; });
						if (k.bezier) { k.bezier.lv = this.mirrorValues(channel, k.bezier.lv); k.bezier.rv = this.mirrorValues(channel, k.bezier.rv); }
					}
					const kept = old.filter(k => outside(k.time));
					// Sem keyframe do lado que fica: prende a ponta, senão o valor do ponteiro valeria ali também
					if (range !== 'all' && !kept.length) { const end = range === 'after' ? 0 : L; const k = at(curve(old, end), end); k.uuid = uuid(); kept.push(k); }
					// Automático: a cada edição o ponteiro deixaria um keyframe; só fica o que muda a curva
					if (old0 && edge) {
						const samples = (list) => {
							const ch = list.length ? prepareAnimation({ ...anim, animators: [{ target: '', keyframes: list }] }).tracks[0].channels[channel] : null;
							return Array.from({ length: Math.round(L * fps) + 1 }, (_, f) => (ch ? sampleChannel(ch, f / fps) : rest));
						};
						const without = keys.filter(k => k !== edge), a = samples([...kept, ...keys]), b = samples([...kept, ...without]);
						if (a.every((v, f) => v.every((x, n) => Math.abs(x - b[f][n]) < 0.01))) keys = without;
					}
					plans.push({ other, channel, keys, kept });
				}
			}
			return { plans, animated, skipped };
		},
		// Checkboxes do menu: a cada edição de um lado, o outro é trocado pelo espelho (todo, ou dali em diante)
		setMirrorAuto(mode, on) {
			this.mirrorAuto = on ? mode : 'off';
			if (on) this.autoMirror = true;
		},
		// Começo de uma edição (pushUndo): guarda os keyframes para saber depois o que mudou
		markMirror() {
			mirrorBase = null;
			if (!this.autoMirror || this.mirrorAuto === 'off' || this.modeling || (this.animation && !(this.animation.length > 0))) return;
			const keys = new Map();
			if (this.animation) for (const a of this.animation.animators) { const list = mirrorKeys(a); if (list.length) keys.set(a.target, JSON.parse(JSON.stringify(list))); }
			mirrorBase = { anim: this.animation ? this.animation.uuid : null, keys, seen: new Map(), out: new Map() };
		},
		// Operações que já cuidam dos dois lados, ou que não são edição de keyframes (bake)
		skipMirror(bake) { mirrorBase = null; if (bake) loopBase = null; },
		// ---------------- Loop com início e fim iguais ----------------
		markLoop() {
			loopBase = null;
			if (!this.loopEnds || this.modeling) return;
			const chans = new Map(), anim = this.animation;
			for (const a of anim ? anim.animators : []) for (const k of a.keyframes) {
				if (!k.dataPoints || !k.dataPoints.length || !LOOP_CHANNEL.test(k.channel)) continue;
				const id = a.target + '|' + k.channel;
				if (!chans.has(id)) chans.set(id, { was: [] });
				chans.get(id).was.push(JSON.parse(JSON.stringify(k)));
			}
			for (const st of chans.values()) st.sig = mirrorSig(st.was);
			loopBase = { anim: anim ? anim.uuid : null, length: anim ? anim.length : 0, chans };
		},
		// Chamado a cada mudança da pose: em cada canal editado, o keyframe do início e o do fim ficam iguais (vale o
		// que foi mexido). Se um deles sai do lugar, entra outro ali; excluir um exclui o par. all: todos os canais.
		// Devolve quantos canais mudaram
		syncLoop(all = false) {
			const base = loopBase, anim = this.animation;
			if (!base || !anim || base.anim !== anim.uuid || !this.loopEnds || anim.loop !== 'loop' || !(anim.length > 0)) return 0;
			const L = anim.length, near = (a, b) => Math.abs(a - b) < 2e-3, copy = (v) => JSON.parse(JSON.stringify(v));
			const body = (k) => JSON.stringify([k.interpolation, k.dataPoints, k.bezier || null]);
			let count = 0;
			for (const animator of anim.animators) {
				if (mirrorBase && mirrorBase.out.has(animator.target)) continue; // é o espelho do outro lado, que já emenda
				const groups = new Map();
				for (const k of animator.keyframes) if (k.dataPoints && k.dataPoints.length && LOOP_CHANNEL.test(k.channel)) { if (!groups.has(k.channel)) groups.set(k.channel, []); groups.get(k.channel).push(k); }
				for (const [channel, found] of groups) {
					const id = animator.target + '|' + channel;
					let st = base.chans.get(id);
					if (!st) base.chans.set(id, st = { was: [], sig: '' });
					if (st.length === undefined) st.length = base.length;
					const sig = mirrorSig(found);
					if (!all && sig === st.sig && near(L, st.length)) continue;
					// Recomeça sem o keyframe criado no passo anterior do arraste
					let list = found.filter(k => k.uuid !== st.made);
					const at = (l, t) => l.find(k => near(k.time, t)), alive = (k) => k && list.some(x => x.uuid === k.uuid);
					const a0 = at(st.was, 0), z0 = at(st.was, base.length);
					// A duração mudou: o keyframe do fim acompanha
					if (!near(L, st.length) && a0 && z0 && !at(list, L)) { const k = list.find(x => x.uuid === z0.uuid && near(x.time, st.length)); if (k) k.time = L; }
					let a = at(list, 0), z = at(list, L);
					const add = (src, time) => { const k = { ...copy(src), uuid: (st.made = st.made || uuid()), time }; list.push(k); return k; };
					if (!a && !z) {
						const kfs = list.filter(k => k.time < L).sort((p, q) => p.time - q.time), deleted = (a0 && !alive(a0)) || (z0 && !alive(z0));
						if (kfs.length && !deleted) {
							// Valor no meio do caminho entre o último e o primeiro, dando a volta no loop
							const p = kfs[kfs.length - 1], q = kfs[0], f = (L - p.time) / (L - p.time + q.time), k = copy(q);
							const u = p.dataPoints[p.dataPoints.length - 1], w = q.dataPoints[0];
							const v = ['x', 'y', 'z'].map(c => { const m = Number(u[c]), n = Number(w[c]); return Number.isFinite(m) && Number.isFinite(n) ? round(m + (n - m) * f) : w[c]; });
							k.dataPoints = [{ x: v[0], y: v[1], z: v[2] }];
							if (k.interpolation === 'bezier') { k.interpolation = 'linear'; delete k.bezier; }
							a = { ...k, uuid: uuid(), time: 0 };
							list.push(a);
							z = add(a, L);
						}
					} else if (!a || !z) {
						const lost = a ? z0 : a0, left = a || z;
						if (lost && !alive(lost) && !all) list = list.filter(k => k !== left || !st.was.some(x => x.uuid === k.uuid)); // excluiu um: vai o par
						else if (a) z = add(a, L); else a = add(z, 0);
					} else if (body(a) !== body(z)) {
						const out = st.out || {}, moved = (k, old, last) => (last ? body(k) !== last : !old || body(k) !== body(old));
						const ca = moved(a, a0, out.a), cz = moved(z, z0, out.z);
						st.dir = ca ? 'a' : cz ? 'z' : st.dir || 'a';
						const [from, to] = st.dir === 'a' ? [a, z] : [z, a];
						to.interpolation = from.interpolation;
						to.dataPoints = copy(from.dataPoints);
						if (from.bezier) to.bezier = copy(from.bezier); else delete to.bezier;
					}
					if (a && z) st.out = { a: body(a), z: body(z) };
					st.length = L;
					st.sig = mirrorSig(list);
					if (st.sig === sig) continue;
					count++;
					const kept = new Set(list), had = new Set(found);
					animator.keyframes = animator.keyframes.filter(k => !had.has(k) || kept.has(k)).concat(list.filter(k => !had.has(k)));
				}
			}
			return count;
		},
		// Liga ou desliga. Ao ligar numa animação em loop, os canais dela já ficam fechados
		setLoopEnds(on) {
			this.loopEnds = !!on;
			if (!on) { loopBase = null; this.flash('Início e fim do loop independentes.', 'info'); return; }
			const anim = this.animation;
			if (!anim || anim.loop !== 'loop' || this.modeling) { this.flash('Nas animações em loop, o primeiro e o último keyframe vão andar juntos.', 'info'); return; }
			this.pushUndo('Início e fim do loop iguais');
			const n = this.syncLoop(true);
			this.refreshPose();
			if (!n) this.dropEmptyUndo();
			this.flash('Início e fim do loop iguais: mexer em um muda o outro.' + (n ? ' ' + n + ' canal(is) foram fechados (Ctrl+Z desfaz).' : ''), 'info');
		},
		// Chamado a cada mudança da pose. Parte sempre de como o outro lado era no começo da edição: arrastar não acumula keyframes
		syncMirror() {
			const base = mirrorBase, anim = this.animation;
			if (!base || !anim || base.anim !== anim.uuid || !(anim.length > 0) || !this.autoMirror) return;
			const now = new Map(anim.animators.map(a => [a.target, mirrorKeys(a)]));
			const was = (id) => base.keys.get(id) || [], cur = (id) => now.get(id) || [];
			const edited = (id) => mirrorSig(cur(id)) !== (base.out.has(id) ? base.out.get(id) : mirrorSig(was(id)));
			for (const src of new Set([...now.keys(), ...base.keys.keys()])) {
				if (base.out.has(src)) continue; // já é o lado que recebe
				const sig = mirrorSig(cur(src));
				if (sig === (base.seen.has(src) ? base.seen.get(src) : mirrorSig(was(src)))) continue;
				const other = this.mirrorPartner(src);
				if (!other || edited(other)) continue; // sem par, ou os dois lados foram editados
				base.seen.set(src, sig);
				const old = was(other), dst = this.getAnimator(other, true);
				const rest = dst.keyframes.filter(k => !MIRROR_CHANNELS.includes(k.channel));
				let made = JSON.parse(JSON.stringify(old));
				const a = new Set(was(src).map(mirrorKeySig)), b = new Set(cur(src).map(mirrorKeySig));
				const changed = [...was(src).filter(k => !b.has(mirrorKeySig(k))), ...cur(src).filter(k => !a.has(mirrorKeySig(k)))];
				if (changed.length) {
					const { range, from } = this.mirrorSpan(changed, cur(src));
					const { plans, skipped } = this.mirrorPlans([src], range, from, old);
					for (const p of plans) made = made.filter(k => k.channel !== p.channel).concat(JSON.parse(JSON.stringify(p.kept)), p.keys);
					if (skipped && !base.warned) { base.warned = true; this.flash('Canal com Molang não foi espelhado: não dá para atrasar uma expressão (use Defasagem Off).'); }
				}
				// Mesmo keyframe, mesmo uuid: a timeline não recria tudo a cada passo do arraste
				const ids = new Map([...old, ...mirrorKeys(dst)].map(k => [k.channel + Math.round(k.time * 1e4), k.uuid]));
				for (const k of made) { const at = k.channel + Math.round(k.time * 1e4); k.uuid = ids.get(at) || k.uuid; ids.delete(at); }
				dst.keyframes = rest.concat(made);
				base.out.set(other, mirrorSig(made));
				if (made.length) this.ensureTimelineBone(other);
			}
		},
		// Trecho trocado: do ponteiro até o fim (ou o início). Se a edição foi num keyframe fora dele, o trecho
		// cresce até o keyframe vizinho, para ela também passar para o outro lado
		mirrorSpan(changed, keys) {
			const L = this.animation.length, eps = 1e-4, off = this.mirrorOffset(L), after = this.mirrorAuto === 'after';
			const wrap = (t) => { const x = off ? ((t + off) % L + L) % L : Math.min(t, L); return off && Math.abs(x - L) < eps ? 0 : x; };
			let from = Math.min(this.snapTime(this.time), L);
			if (this.mirrorAuto === 'all') return { range: 'all', from };
			for (const k of changed) {
				const t = wrap(k.time), times = keys.filter(x => x.channel === k.channel).map(x => wrap(x.time));
				if (after ? t > from + eps : t < from - eps) continue;
				if (Math.abs(t - from) < eps && times.some(x => Math.abs(x - t) < eps)) continue;
				from = after ? Math.max(0, ...times.filter(x => x < t - eps)) : Math.min(L, ...times.filter(x => x > t + eps));
			}
			return { range: (after ? from < eps : from > L - eps) ? 'all' : this.mirrorAuto, from };
		},
		// Ponto espelhado que aceita Molang: a expressão entra com o sinal trocado (e o repouso do alvo de IK somado)
		mirrorPoint(src, dst, channel, v) {
			if (!v.some(isMolangText)) return this.mirrorValuesFor(src, dst, channel, v.map(Number)).map(round);
			const base = this.mirrorValuesFor(src, dst, channel, [0, 0, 0]);
			const nums = this.mirrorValuesFor(src, dst, channel, v.map(x => (isMolangText(x) ? 0 : Number(x))));
			const one = this.mirrorValuesFor(src, dst, channel, [1, 1, 1]);
			return v.map((x, i) => {
				if (!isMolangText(x)) return round(nums[i]);
				const text = one[i] < base[i] ? negateValue(x) : x;
				return Math.abs(base[i]) > 1e-6 ? round(base[i]) + ' + ' + text : text;
			});
		},
		stepFrame(direction) {
			const fps = (this.animation && this.animation.snapping) || 24;
			this.seek(this.snapTime(this.time) + direction / fps);
		},
		snapTime(time) {
			const fps = (this.animation && this.animation.snapping) || 24;
			return Math.max(0, Math.round(time * fps) / fps);
		},
		formatTime(t) {
			return (Math.round(t * 100) / 100).toFixed(2) + 's';
		},
		frameLabel(t) {
			const fps = (this.animation && this.animation.snapping) || 24;
			return Math.round(t * fps);
		},

		// ---------------- Keyframes ----------------
		getAnimator(boneUuid, create) {
			let animator = this.animation.animators.find(a => a.target === boneUuid);
			if (!animator && create) {
				const mod = this.modifiers.find(m => m.uuid === boneUuid);
				animator = { target: boneUuid, name: mod ? mod.name : this.boneNames[boneUuid], keyframes: [] };
				this.animation.animators.push(animator);
			}
			return animator;
		},
		// Contexto para avaliar Molang num tempo da animação ativa
		molangCtx(time) {
			return { time, length: this.animation ? this.animation.length : 0, fps: this.animation ? this.animation.snapping : 24 };
		},
		// Eixo em Molang: a expressão fica e a diferença entra somada (número + molang). replace: apaga a expressão
		setKeyframe(boneUuid, channel, time, values, replace) {
			const animator = this.getAnimator(boneUuid, true);
			// Primeiro keyframe do canal depois do início: cria também um no quadro 0 com a pose de repouso
			if (time > 1e-4 && !animator.keyframes.some(k => k.channel === channel)) {
				let rest = channel === 'scale' ? 1 : 0;
				if (channel.startsWith('param:')) { const mod = this.modifiers.find(m => m.uuid === boneUuid); rest = mod ? Number(mod[channel.slice(6)]) || 0 : 0; }
				animator.keyframes.push({ uuid: uuid(), channel, time: 0, interpolation: this.defaultInterpolation, dataPoints: [{ x: rest, y: channel.startsWith('param:') ? 0 : rest, z: channel.startsWith('param:') ? 0 : rest }] });
			}
			let kf = animator.keyframes.find(k => k.channel === channel && Math.abs(k.time - time) < 1e-4);
			const point = { x: round(values[0]), y: round(values[1]), z: round(values[2]) };
			if (kf) {
				kf.dataPoints = [replace ? point : pointWithValues(kf.dataPoints[0], values, this.molangCtx(kf.time))];
			} else {
				// Interpolação: a do keyframe anterior do mesmo canal; sem anterior, a padrão (linear)
				let prev = null;
				for (const k of animator.keyframes) if (k.channel === channel && k.time < time - 1e-4 && (!prev || k.time > prev.time)) prev = k;
				if (prev) this.syncPosRotKeys(animator, channel, prev, time);
				kf = { uuid: uuid(), channel, time, interpolation: (prev && prev.interpolation) || this.defaultInterpolation, dataPoints: [point] };
				animator.keyframes.push(kf);
			}
			if (time > this.animation.length) this.animation.length = round(time);
			this.ensureTimelineBone(boneUuid);
			return kf;
		},
		// Posição ↔ rotação: ao criar um keyframe de posição depois de um de rotação (ou vice-versa),
		// o outro canal ganha um keyframe no tempo do último keyframe dele, com o valor que a curva já tinha ali,
		// para os dois ficarem alinhados sem mudar o movimento até esse ponto.
		syncPosRotKeys(animator, channel, prev, time) {
			const other = channel === 'position' ? 'rotation' : channel === 'rotation' ? 'position' : null;
			if (!other) return;
			// Só o último keyframe do outro canal antes do novo
			let last = null;
			for (const k of animator.keyframes) if (k.channel === other && k.time > prev.time + 1e-4 && k.time < time - 1e-4 && (last === null || k.time > last)) last = k.time;
			if (last === null) return;
			const times = [last];
			const track = prepareAnimation({ animators: [{ target: animator.target, keyframes: animator.keyframes }], loop: this.animation.loop, length: this.animation.length, snapping: this.animation.snapping }).tracks[0];
			for (const t of [...new Set(times)].sort((a, b) => a - b)) {
				if (animator.keyframes.some(k => k.channel === channel && Math.abs(k.time - t) < 1e-4)) continue;
				const v = sampleChannel(track.channels[channel], t) || [0, 0, 0];
				animator.keyframes.push({ uuid: uuid(), channel, time: t, interpolation: prev.interpolation || this.defaultInterpolation, dataPoints: [{ x: round(v[0]), y: round(v[1]), z: round(v[2]) }] });
			}
		},
		// Valores de keyframe correspondentes à pose atual do bone
		// ref: valores de rotação de referência. Entre as representações Euler equivalentes da pose,
		// usa a mais próxima de ref (por padrão, a curva atual da animação), evitando saltos de 180°/360°.
		// Camada de ajuste: o gizmo grava só a diferença em relação à base que toca por baixo
		// baked: modificadores que estão sendo cozinhados (o efeito do Falso Parente deles entra no valor)
		poseValues(obj, channel, ref, baked) {
			const base = this.additiveBase && this.additiveBaseValue(obj.userData.uuid, channel);
			if (!base) return this.poseValuesRaw(obj, channel, ref, baked);
			if (channel === 'rotation') {
				const r = ref || this.curveRotation(obj.userData.uuid) || [0, 0, 0];
				const total = this.poseValuesRaw(obj, channel, r.map((v, i) => v + base[i]), baked);
				return total.map((v, i) => v - base[i]);
			}
			const total = this.poseValuesRaw(obj, channel, ref, baked);
			return channel === 'scale' ? total.map((v, i) => base[i] ? v / base[i] : v) : total.map((v, i) => v - base[i]);
		},
		poseValuesRaw(obj, channel, ref, baked) {
			const inv = this.project.invertAnimationAxes ? -1 : 1;
			const own = withoutFakeParent(obj, baked);
			if (channel === 'rotation') {
				const base = obj.userData.baseRotation;
				return quatToRotation(own.quaternion, base, inv, ref || this.curveRotation(obj.userData.uuid) || [0, 0, 0]);
			}
			if (channel === 'position') {
				const base = obj.userData.basePosition;
				return [inv * (own.position.x - base.x), own.position.y - base.y, own.position.z - base.z];
			}
			const base = obj.userData.baseScale;
			return [obj.scale.x / base.x, obj.scale.y / base.y, obj.scale.z / base.z];
		},
		// Valores Euler da curva de rotação do bone no tempo atual (interpolação componente a componente)
		curveRotation(boneUuid) {
			const track = prepared && prepared.tracks.find(t => t.target === boneUuid);
			return track ? sampleChannel(track.channels.rotation, this.time) : null;
		},
		// ---------------- Pose absoluta (copiar / colar no mundo) ----------------
		// Copia a posição e a rotação dos bones selecionados no espaço do modelo, como aparecem agora
		// (keyframes + modificadores). Colar grava keyframes de posição e rotação para cada bone ficar
		// exatamente ali, mesmo que o parente tenha se mexido (ex.: pé plantado com o corpo andando).
		copyWorldPose() {
			if (!this.project || !viewport) return;
			const bones = this.selectedBones.filter(id => viewport.objectsByUuid.get(id));
			if (!bones.length) { this.flash('Selecione o(s) bone(s) para copiar a pose absoluta.'); return; }
			// Prioridade: o tempo do keyframe selecionado (o mais cedo, se houver vários); sem seleção, o ponteiro
			const selTimes = this.selectedKeyframeObjects.map(({ kf }) => kf.time);
			const keepTime = this.time;
			if (selTimes.length) { this.playing = false; this.time = Math.min(...selTimes); }
			const copiedAt = this.time;
			this.refreshPose();
			viewport.modelRoot.updateMatrixWorld(true);
			const inv = viewport.modelRoot.matrixWorld.clone().invert();
			worldPoseClipboard = bones.map(id => ({ id, matrix: inv.clone().multiply(viewport.objectsByUuid.get(id).matrixWorld) }));
			this.hasWorldPose = true;
			if (this.time !== keepTime) { this.time = keepTime; this.refreshPose(); }
			this.flash('Pose absoluta copiada (' + bones.map(id => this.boneNames[id]).join(', ') + ' em ' + this.formatTime(copiedAt) + (selTimes.length ? ', tempo do keyframe selecionado' : '') + '). Leve o ponteiro até onde colar e use ' + this.combo('paste_world_pose') + '.', 'info');
		},
		pasteWorldPose(range) {
			if (!this.project || !viewport || !worldPoseClipboard.length) { this.flash('Copie antes uma pose absoluta (' + this.combo('copy_world_pose') + ').'); return; }
			let entries = worldPoseClipboard.filter(e => viewport.objectsByUuid.get(e.id));
			// Um bone copiado e outro bone selecionado: cola nele
			const sel = this.selectedBones.filter(id => viewport.objectsByUuid.get(id));
			if (entries.length === 1 && sel.length === 1 && sel[0] !== entries[0].id) entries = [{ id: sel[0], matrix: entries[0].matrix }];
			if (!entries.length) return;
			// Colar é sempre no ponteiro (Ctrl+Alt+V: todos os quadros entre os keyframes selecionados)
			let times = [this.snapTime(this.time)];
			if (range) {
				const kt = this.selectedKeyframeObjects.map(({ kf }) => kf.time);
				if (kt.length < 2) { this.flash('Selecione keyframes em tempos diferentes para colar em todos os quadros entre eles.'); return; }
				const fps = (this.animation && this.animation.snapping) || 24;
				const a = Math.min(...kt), b = Math.max(...kt);
				times = [];
				for (let f = Math.round(a * fps); f <= Math.round(b * fps) + 1e-6; f++) times.push(round(f / fps));
			}
			this.pushUndo();
			this.ensureAnimation();
			this.playing = false;
			// Parentes primeiro: o filho é calculado com o parente já no lugar
			entries.sort((x, y) => this.ancestorsOf(x.id).length - this.ancestorsOf(y.id).length);
			const desired = new THREE.Matrix4(), local = new THREE.Matrix4();
			const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
			let worst = 0;
			const keep = this.time;
			for (const t of times) {
				this.time = t;
				for (const e of entries) {
					const obj = viewport.objectsByUuid.get(e.id);
					let keys = null;
					// Ajuste iterativo: modificadores (IK, física, limites) também mexem no bone; a diferença
					// entre o que ficou e o que se quer é somada aos keyframes até fechar
					for (let iter = 0; iter < 4; iter++) {
						this.refreshPose();
						viewport.modelRoot.updateMatrixWorld(true);
						desired.multiplyMatrices(viewport.modelRoot.matrixWorld, e.matrix);
						local.copy(obj.parent.matrixWorld).invert().multiply(desired);
						local.decompose(p, q, s);
						const curPos = this.poseValues(obj, 'position');
						const curRot = this.poseValues(obj, 'rotation', keys ? keys[1] : null);
						const savedP = obj.position.clone(), savedQ = obj.quaternion.clone();
						obj.position.copy(p); obj.quaternion.copy(q);
						const wantPos = this.poseValues(obj, 'position');
						const wantRot = this.poseValues(obj, 'rotation', curRot);
						obj.position.copy(savedP); obj.quaternion.copy(savedQ);
						const err = Math.max(...wantPos.map((v, i) => Math.abs(v - curPos[i])), ...wantRot.map((v, i) => Math.abs(v - curRot[i]) / 10));
						if (keys && err < 1e-3) break;
						if (!keys) keys = [curPos, curRot];
						keys = [keys[0].map((v, i) => v + wantPos[i] - curPos[i]), keys[1].map((v, i) => v + wantRot[i] - curRot[i])];
						this.setKeyframe(e.id, 'position', t, keys[0]);
						this.setKeyframe(e.id, 'rotation', t, keys[1]);
					}
					// Erro final (no mundo)
					this.refreshPose();
					viewport.modelRoot.updateMatrixWorld(true);
					desired.multiplyMatrices(viewport.modelRoot.matrixWorld, e.matrix);
					desired.decompose(p, q, s);
					worst = Math.max(worst, obj.getWorldPosition(new THREE.Vector3()).distanceTo(p));
				}
			}
			this.time = keep;
			entries.forEach(e => this.ensureTimelineBone(e.id));
			this.refreshPose();
			const names = entries.map(e => this.boneNames[e.id]).join(', ');
			this.flash('Pose absoluta colada em ' + names + (times.length > 1 ? ' (' + times.length + ' quadros)' : '') + (worst > 0.05 ? '. Atenção: um modificador impede o encaixe exato (diferença de ' + worst.toFixed(2) + ' px).' : '.'), worst > 0.05 ? undefined : 'info');
		},
		ensureAnimation() {
			if (this.animation) return;
			this.createAnimation(false);
			if (mirrorBase && this.animation) mirrorBase.anim = this.animation.uuid;
			if (loopBase && this.animation) Object.assign(loopBase, { anim: this.animation.uuid, length: this.animation.length });
		},
		// Coluna de keyframes no tempo atual em todos os bones visíveis da timeline: grava os canais que
		// cada um já mostra (bone ainda sem keyframes: posição, rotação e escala)
		addKeyframeColumn() {
			if (!this.project) return;
			const rows = this.timelineRows;
			if (this.timelineFilter && !rows.length) { this.flash(this.timelineEmptyText); return; }
			if (!rows.length) { this.addKeyframes(['position', 'rotation', 'scale']); return; }
			const plan = rows.map(r => ({ bone: r.target, channels: r.channels.length ? r.channels : ['position', 'rotation', 'scale'] }));
			this.addKeyframes(null, plan);
			this.flash('Coluna de keyframes em ' + plan.length + (this.timelineFilter ? ' linha(s)' : ' bone(s)') + ' da timeline.', 'info');
		},
		addKeyframes(channels, plan) {
			if (!this.project) return;
			if (plan) channels = null;
			const bones = plan ? plan.map(p => p.bone) : this.selectedBones;
			if (!bones.length) { this.flash('Selecione um bone para adicionar keyframes.'); return; }
			this.playing = false;
			this.pushUndo();
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			// Lê a pose só dos keyframes, sem os modificadores: senão o resultado do IK/Look At/física
			// seria gravado no keyframe e aplicado de novo por cima (rotação indesejada no bone com IK)
			const afterPose = viewport.afterPose;
			viewport.afterPose = null;
			try { applyAnimation(prepared, this.time, viewport); } finally { viewport.afterPose = afterPose; }
			const edits = [], paramKeys = [];
			for (const bone of bones) {
				const obj = viewport.objectsByUuid.get(bone);
				// Coluna com o filtro de modificadores ligado: keyframe no valor atual de cada parâmetro mostrado
				const mod = !obj && plan && this.timelineFilter && this.modifiers.find(m => m.uuid === bone);
				if (mod) for (const ch of plan.find(p => p.bone === bone).channels) paramKeys.push(this.setKeyframe(bone, ch, this.time, [this.paramValue(mod, ch.slice(6)), 0, 0]).uuid);
				if (!obj) continue;
				const chs = plan ? plan.find(p => p.bone === bone).channels : channels;
				for (const ch of chs) {
					// Ajuste: mantém o valor atual da curva de ajuste
					const v = ch === 'adjust' ? ((viewport.adjustValues && viewport.adjustValues.get(bone)) || [0, 0, 0]).map(round) : this.poseValues(obj, ch);
					edits.push({ bone, kf: this.setKeyframe(bone, ch, this.time, v) });
				}
			}
			this.applyMirror(edits);
			this.selectedKeyframes = [...edits.map(e => e.kf.uuid), ...paramKeys];
			if (viewport.physicsSuspended) viewport.physicsSuspended = null;
			this.refreshPose();
		},
		allKeyframes() {
			const list = [];
			if (this.animation) for (const animator of this.animation.animators) for (const kf of animator.keyframes) list.push({ kf, animator });
			return list;
		},
		// Keyframes das linhas visíveis na timeline (bones mostrados e linhas de modificadores), como o Shift+Q.
		// Os métodos de seleção (Ctrl+A, Ctrl+I, Shift+A, caixa) só agem sobre eles.
		visibleKeyframes() {
			const list = [];
			for (const row of this.timelineRows) {
				if (!row.animator) continue;
				const chs = new Set(row.channels);
				for (const kf of row.animator.keyframes) if (chs.has(kf.channel)) list.push({ kf, animator: row.animator });
			}
			return list;
		},
		selectAllKeyframes() {
			this.selectedKeyframes = this.visibleKeyframes().map(e => e.kf.uuid);
		},
		invertKeyframeSelection() {
			const set = new Set(this.selectedKeyframes);
			this.selectedKeyframes = this.visibleKeyframes().map(e => e.kf.uuid).filter(id => !set.has(id));
		},
		// Copia os keyframes selecionados (tempos relativos ao primeiro)
		copyKeyframes(cut) {
			const list = this.selectedKeyframeObjects;
			if (!list.length) { this.flash('Nenhum keyframe selecionado.'); return false; }
			const start = Math.min(...list.map(e => e.kf.time));
			keyframeClipboard = list.map(({ kf, animator }) => {
				const e = {
					target: animator.target, channel: kf.channel, offset: kf.time - start,
					interpolation: kf.interpolation, dataPoints: JSON.parse(JSON.stringify(kf.dataPoints)),
				};
				// Parâmetro de modificador: guarda o tipo e o bone, para colar em outro modificador igual
				const mod = kf.channel.startsWith('param:') && this.modifiers.find(m => m.uuid === animator.target);
				if (mod) Object.assign(e, { modType: mod.type, modBone: mod.bone });
				return e;
			});
			this.hasClipboard = true;
			this.clipboardKind = 'keyframes';
			if (cut) this.deleteKeyframes();
			else this.flash(list.length + ' keyframe(s) copiado(s).', 'info');
			return true;
		},
		// Cola no tempo atual. Keyframes de um único bone vão para o bone selecionado.
		pasteKeyframes() {
			if (!keyframeClipboard || !keyframeClipboard.length || !this.project) return;
			this.playing = false;
			this.pushUndo();
			this.ensureAnimation();
			// Bone de origem de cada keyframe (o do modificador, para parâmetros)
			const sources = new Set(keyframeClipboard.map(e => e.modType ? e.modBone : e.target));
			const retarget = sources.size === 1 && this.selectedBones.length === 1 ? this.selectedBones[0] : null;
			const focused = this.focusedMod && this.modifiers.find(m => m.uuid === this.focusedMod);
			const base = this.snapTime(this.time);
			const pasted = [];
			let skipped = 0;
			// Modificador que recebe um keyframe de parâmetro: o card focado (se do mesmo tipo), senão o do
			// mesmo tipo no bone selecionado, senão o próprio modificador de origem, senão o do mesmo tipo
			// no mesmo bone (ex.: colando em outra animação)
			const modFor = (e) => {
				const key = e.channel.slice(6);
				const fits = (m) => m && m.type === e.modType && (ANIMATABLE_PARAMS[m.type] || []).includes(key);
				if (fits(focused)) return focused;
				const bone = retarget || e.modBone;
				return this.modifiers.find(m => fits(m) && m.bone === bone && (retarget ? true : m.uuid === e.target))
					|| this.modifiers.find(m => fits(m) && m.bone === bone) || null;
			};
			for (const e of keyframeClipboard) {
				let target = retarget || e.target;
				if (e.modType) {
					const mod = modFor(e);
					if (!mod) { skipped++; continue; }
					target = mod.uuid;
					this.hiddenModRows = this.hiddenModRows.filter(id => id !== mod.uuid);
					if (this.boneNames[mod.bone] !== undefined) this.ensureTimelineBone(mod.bone);
				} else if (!this.boneNames[target]) continue;
				const time = this.snapTime(base + e.offset);
				const animator = this.getAnimator(target, true);
				animator.keyframes = animator.keyframes.filter(k => !(k.channel === e.channel && Math.abs(k.time - time) < 1e-4));
				const kf = { uuid: uuid(), channel: e.channel, time, interpolation: e.interpolation, dataPoints: JSON.parse(JSON.stringify(e.dataPoints)) };
				animator.keyframes.push(kf);
				if (time > this.animation.length) this.animation.length = round(time);
				if (!e.modType) this.ensureTimelineBone(target);
				pasted.push(kf.uuid);
			}
			this.selectedKeyframes = pasted;
			if (skipped) this.flash(skipped + ' keyframe(s) de parâmetro não colado(s): nenhum modificador ' + [...new Set(keyframeClipboard.filter(e => e.modType).map(e => (MODIFIER_TYPES[e.modType] || {}).short || e.modType))].join('/') + ' no bone de destino. Selecione um bone com esse modificador (ou clique no card dele) e cole de novo.');
			else if (pasted.length) this.flash(pasted.length + ' keyframe(s) colado(s) em ' + base.toFixed(2) + 's.', 'info');
			this.refreshPose();
		},
		cycleInterpolation() {
			const list = this.selectedKeyframeObjects;
			if (!list.length) return;
			const order = ['linear', 'catmullrom', 'bezier', 'step'];
			const next = order[(order.indexOf(list[0].kf.interpolation) + 1) % order.length];
			this.pushUndo();
			for (const { kf } of list) kf.interpolation = next;
			this.flash('Interpolação: ' + ({ linear: 'linear', catmullrom: 'suave (catmull-rom)', step: 'degrau' })[next], 'info');
			this.refreshPose();
		},
		// Alt+R / Alt+G / Alt+S: keyframe de repouso no tempo atual para os bones selecionados
		// Resetar: keyframes selecionados voltam ao repouso (rotação/posição/ajuste 0, 0, 0; escala 1;
		// parâmetro de modificador = valor fixo dele). Sem keyframes selecionados: grava rotação e posição
		// 0, 0, 0 e escala 1 nos bones selecionados, no tempo atual.
		resetKeyframes() {
			if (!this.project) return;
			const selected = this.selectedKeyframeObjects;
			if (!selected.length) {
				const bones = this.selectedBones;
				if (!bones.length) { this.flash('Selecione keyframes ou um bone para resetar.'); return; }
				this.playing = false;
				this.pushUndo();
				this.ensureAnimation();
				this.time = this.snapTime(this.time);
				const edits = [];
				for (const bone of bones) for (const ch of ['rotation', 'position', 'scale']) edits.push({ bone, kf: this.setKeyframe(bone, ch, this.time, ch === 'scale' ? [1, 1, 1] : [0, 0, 0], true) });
				this.applyMirror(edits);
				this.selectedKeyframes = edits.map(e => e.kf.uuid);
				this.refreshPose();
				this.flash('Pose resetada (0, 0, 0) em ' + bones.length + ' bone(s) no tempo atual.', 'info');
				return;
			}
			this.playing = false;
			this.pushUndo();
			for (const { kf, animator } of selected) {
				let v = kf.channel === 'scale' ? 1 : 0;
				if (kf.channel.startsWith('param:')) { const mod = this.modifiers.find(m => m.uuid === animator.target); v = mod ? Number(mod[kf.channel.slice(6)]) || 0 : 0; }
				kf.dataPoints = [{ x: v, y: kf.channel.startsWith('param:') ? 0 : v, z: kf.channel.startsWith('param:') ? 0 : v }];
			}
			this.applyMirror(selected.map(({ kf, animator }) => ({ bone: animator.target, kf })));
			this.refreshPose();
			this.flash(selected.length + ' keyframe(s) resetado(s) para 0, 0, 0.', 'info');
		},
		resetChannel(channel) {
			const bones = this.selectedBones;
			if (!bones.length) return;
			this.playing = false;
			this.pushUndo();
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			const rest = channel === 'scale' ? [1, 1, 1] : [0, 0, 0];
			const edits = bones.map(bone => ({ bone, kf: this.setKeyframe(bone, channel, this.time, rest, true) }));
			this.applyMirror(edits);
			this.selectedKeyframes = edits.map(e => e.kf.uuid);
			this.refreshPose();
		},
		// Setas ↑/↓: pula para o próximo/anterior keyframe (dos bones selecionados, ou de todos)
		jumpKeyframe(direction) {
			if (!this.animation) return;
			const bones = new Set(this.selectedBones);
			const times = this.allKeyframes().filter(e => !bones.size || bones.has(e.animator.target)).map(e => e.kf.time);
			const now = this.snapTime(this.time);
			const candidates = direction > 0 ? times.filter(t => t > now + 1e-4) : times.filter(t => t < now - 1e-4);
			if (!candidates.length) return;
			this.seek(direction > 0 ? Math.min(...candidates) : Math.max(...candidates));
		},
		// Converte rotações para Euler compatível: onde a interpolação Euler (usada pelo Blockbench e
		// pelo Minecraft) se afasta do caminho quaternion, insere keyframes intermediários com os valores
		// do caminho quaternion. Assim o arquivo reproduz igual em qualquer programa.
		bakeRotations() {
			if (!this.animation) return;
			const inv = this.project.invertAnimationAxes ? -1 : 1;
			const fps = this.animation.snapping || 24;
			const tolerance = 1; // graus
			const onlySelected = this.selectedKeyframes.length > 1 ? new Set(this.selectedKeyframes) : null;
			this.pushUndo();
			this.skipMirror(true);
			let inserted = 0;
			for (const animator of this.animation.animators) {
				const obj = viewport.objectsByUuid.get(animator.target);
				if (!obj) continue;
				const base = obj.userData.baseRotation;
				const keys = animator.keyframes.filter(k => k.channel === 'rotation').sort((a, b) => a.time - b.time);
				const numeric = (kf) => {
					const dp = kf.dataPoints[0];
					const v = dp ? [dp.x, dp.y, dp.z].map(Number) : null;
					return v && v.every(Number.isFinite) ? v : null;
				};
				const subdivide = (t0, v0, t1, v1, interpolation, depth) => {
					const f0 = Math.round(t0 * fps), f1 = Math.round(t1 * fps);
					if (f1 - f0 < 2 || depth > 12) return;
					if (eulerSlerpError(v0, v1, base, inv) <= tolerance) return;
					const fm = Math.round((f0 + f1) / 2), tm = fm / fps;
					const vm = slerpRotationValues(v0, v1, base, inv, (tm - t0) / (t1 - t0)).map(round);
					animator.keyframes.push({ uuid: uuid(), channel: 'rotation', time: round(tm), interpolation, dataPoints: [{ x: vm[0], y: vm[1], z: vm[2] }] });
					inserted++;
					subdivide(t0, v0, tm, vm, interpolation, depth + 1);
					subdivide(tm, vm, t1, v1, interpolation, depth + 1);
				};
				for (let i = 0; i < keys.length - 1; i++) {
					const a = keys[i], b = keys[i + 1];
					if (a.interpolation !== 'linear' || b.interpolation === 'catmullrom') continue;
					if (onlySelected && !(onlySelected.has(a.uuid) && onlySelected.has(b.uuid))) continue;
					const va = numeric(a), vb = numeric(b);
					if (va && vb) subdivide(a.time, va, b.time, vb, a.interpolation, 0);
				}
			}
			this.refreshPose();
			this.flash(inserted ? inserted + ' keyframe(s) de rotação inseridos: a animação fica igual no Blockbench e no Minecraft.' : 'As rotações já são compatíveis (nenhum keyframe necessário).', 'info');
		},
		// ---------------- Modificadores ----------------
		// Parentes do bone (do pai até a raiz), para escolher até onde o IK age
		ancestorsOf(boneUuid) {
			const list = [];
			for (let id = parentGroupOf.get(boneUuid); id; id = parentGroupOf.get(id)) list.push({ uuid: id, name: this.boneNames[id] });
			return list;
		},
		chainLabel(mod) {
			const names = [];
			for (let id = mod.bone; id; id = parentGroupOf.get(id)) {
				names.unshift(this.boneNames[id]);
				if (id === mod.chainRoot) break;
			}
			return names.join(' → ');
		},
		addModifier(type) {
			this.addModifierOpen = false;
			if (type === 'physics') { this.addPhysics(); return; }
			if (type === 'rigidbody') { this.addPhysics('rigidbody'); return; }
			if (type === 'lookat') { this.addLookAt(); return; }
			if (type === 'limitrot') { this.addLimitRotation(); return; }
			if (type === 'noise') { this.addNoise(); return; }
			if (type === 'fakeparent') { this.addFakeParent(); return; }
			if (type !== 'ik') return;
			const bone = this.selectedBone;
			if (!bone || this.boneOf(bone) !== bone || this.selectedLocator) { this.flash('Selecione o bone final da cadeia (ex.: o pé).'); return; }

			this.pushUndo();
			const created = [this.createIKFor(bone)];
			// Espelhamento: cria também o IK do bone do outro lado
			const other = this.autoMirror && this.mirrorBoneOf(bone);
			if (other && !this.modifiers.some(m => m.type === 'ik' && m.bone === other)) {
				const mod = this.createIKFor(other);
				const mirroredRoot = this.mirrorBoneOf(created[0].chainRoot);
				if (mirroredRoot && this.ancestorsOf(other).some(a => a.uuid === mirroredRoot)) mod.chainRoot = mirroredRoot;
				else if (this.ancestorsOf(other).some(a => a.uuid === created[0].chainRoot)) mod.chainRoot = created[0].chainRoot;
				mod.pole = created[0].pole;
				created.push(mod);
			}
			viewport.syncLocators();
			this.refreshPose();
			this.select(created[0].target);
			this.setTool('translate');
			this.flash(created[0].virtualKnee ? 'IK com coxa virtual (membro de 1 bone): uma coxa invisível foi criada acima do bone, que vira a canela. Mova o alvo amarelo: o joelho (pivô do bone) dobra na direção do pole.' : 'IK criado: mova o alvo amarelo (V ou G). Os keyframes de posição do alvo animam a cadeia.');
		},
		// Física: seleção de 2 bones (Ctrl+clique) = início e fim da cadeia; 1 bone = fim (o início
		// começa no parente e pode ser trocado no painel)
		// Física / corpo rígido: começa sempre no bone selecionado e desce pelos filhos (Cadeia: N níveis,
		// 0 = todos, como o "Chain Length" do Blender). Com 2 bones (Ctrl+clique), o de cima é o início
		// e a cadeia vai até o de baixo.
		addPhysics(kind = 'physics') {
			const rigid = kind === 'rigidbody';
			const bones = this.selectedBones.filter(b => this.boneOf(b) === b && !this.modifiers.some(m => m.target === b || m.poleTarget === b));
			if (!bones.length) { this.flash(rigid ? 'Selecione o bone que vira corpo rígido (a cadeia começa nele e desce pelos filhos).' : 'Selecione o primeiro bone da cadeia (ex.: o início da cauda); ela desce pelos filhos dele.'); return; }
			let start = bones[0], length = rigid ? 1 : 0;
			if (bones.length >= 2) {
				const [a, b] = bones;
				const depthA = this.ancestorsOf(b).findIndex(x => x.uuid === a), depthB = this.ancestorsOf(a).findIndex(x => x.uuid === b);
				if (depthA >= 0) { start = a; length = depthA + 2; }
				else if (depthB >= 0) { start = b; length = depthB + 2; }
				else { this.flash('Os dois bones precisam estar na mesma cadeia (um dentro do outro).'); return; }
			}
			this.pushUndo();
			const make = (s) => {
				const mod = rigid ? createRigidBody(s, s, 'Corpo rígido ' + this.boneNames[s]) : createPhysics(s, s, 'Física ' + this.boneNames[s]);
				mod.chainLength = length;
				this.setModifiers([...this.modifiers, mod]);
				return mod;
			};
			const mod = make(start);
			const other = this.autoMirror && this.mirrorBoneOf(start);
			if (other && !this.modifiers.some(m => m.type === kind && m.bone === other)) make(other);
			this.select(start);
			this.refreshPose();
			if (rigid) this.flash('Corpo rígido em ' + this.physicsChainIds(mod).map(id => this.boneNames[id]).join(' → ') + '. Dê play: ele cai e colide com o chão e com as hitboxes do modelo (ajuste o tamanho delas no painel Hitbox do bone; Visualizar → Mostrar hitboxes). "Solto" faz o conjunto inteiro cair.', 'info');
			else this.flash('Física criada em ' + this.physicsChainIds(mod).map(id => this.boneNames[id]).join(' → ') + '. Anime o corpo e dê play: ajuste rigidez, gravidade e amortecimento, depois cozinhe (bake).');
		},
		// Look At: o bone selecionado passa a olhar para um ponto (esfera azul) criado à frente dele
		addLookAt() {
			const bone = this.selectedBone;
			if (!bone || this.boneOf(bone) !== bone || this.selectedLocator) { this.flash('Selecione o bone que vai olhar (ex.: a cabeça).'); return; }
			this.pushUndo();
			const mod = createLookAt(bone, 'Look At ' + this.boneNames[bone]);
			mod.targetName = 'olhar ' + this.boneNames[bone];
			// Ponto 16 px à frente do bone, na direção do eixo do olhar (pose atual)
			const obj = viewport.objectsByUuid.get(bone);
			viewport.modelRoot.updateMatrixWorld(true);
			const p = viewport.modelRoot.worldToLocal(obj.getWorldPosition(obj.position.clone()));
			const v = LOOK_AXES[mod.axis].v;
			mod.targetPosition = [round(p.x + v[0] * 16), round(p.y + v[1] * 16), round(p.z + v[2] * 16)];
			this.setModifiers([...this.modifiers, mod]);
			viewport.syncLocators();
			this.refreshPose();
			this.select(mod.target);
			this.setTool('translate');
			this.flash('Look At criado: mova a esfera azul (V ou G); os keyframes de posição dela animam o olhar. No painel: eixo que aponta, ângulo e influência.');
		},
		// Limit Rotation no bone selecionado (e no espelhado, com o espelhamento ligado)
		addNoise() {
			const bone = this.selectedBone;
			if (!bone || this.boneOf(bone) !== bone || this.selectedLocator) { this.flash('Selecione o bone que vai ganhar o movimento procedural.'); return; }
			this.pushUndo('Adicionar Ruído / Onda');
			const mod = createNoise(bone, 'Ruído ' + this.boneNames[bone]);
			// Cauda/antena/cabelo: já desce pelos filhos
			if (/tail|cauda|rabo|antenn|hair|cabelo|ear|orelha/i.test(this.boneNames[bone])) { mod.chain = 4; mod.ampY = 12; }
			else if (/body|torso|chest|corpo/i.test(this.boneNames[bone])) { mod.ampY = 0; mod.ampX = 2; mod.frequency = 0.5; }
			this.setModifiers([...this.modifiers, mod]);
			this.refreshPose();
			this.flash('Ruído / Onda criado: ajuste amplitude (graus por eixo), frequência e cadeia. Com "Fechar loop", o movimento repete perfeito na duração da animação.', 'info');
		},
		// Falso Parente: 1 bone = escolhe o parente no painel; vários (Ctrl+clique) = o último clicado é o parente
		addFakeParent() {
			const bones = this.selectedBones.filter(b => this.boneOf(b) === b && !this.modifiers.some(m => m.target === b || m.poleTarget === b));
			if (!bones.length) { this.flash('Selecione o bone que vai acompanhar outro (ex.: a perna).'); return; }
			const parent = bones.length > 1 && bones.includes(this.selectedBone) ? this.selectedBone : null;
			const has = (b) => this.modifiers.some(m => m.type === 'fakeparent' && m.bone === b);
			const wanted = bones.filter(b => b !== parent);
			const free = wanted.filter(b => !has(b));
			if (!free.length) { this.select(wanted[0]); this.flash('Este bone já tem um Falso Parente: troque o parente no painel.'); return; }
			const children = free.filter(b => !parent || canFakeParent(viewport, b, parent, true));
			if (!children.length) { this.flash(this.boneNames[parent] + ' não pode ser o falso parente: ' + this.boneNames[free[0]] + ' já acompanha esse bone, ou é acompanhado por ele.'); return; }
			this.pushUndo('Adicionar Falso Parente');
			const names = [];
			const add = (b, p) => { names.push(this.boneNames[b]); this.setModifiers([...this.modifiers, createFakeParent(b, p, 'Falso Parente ' + this.boneNames[b])]); };
			for (const b of children) {
				if (!has(b)) add(b, parent);
				const other = this.autoMirror && this.mirrorBoneOf(b);
				if (!other || has(other) || other === parent) continue;
				const p = parent && (this.mirrorBoneOf(parent) || parent);
				if (!p || canFakeParent(viewport, other, p, true)) add(other, p);
			}
			this.select(children[0]);
			this.refreshPose();
			this.flash(parent ? names.join(', ') + (names.length > 1 ? ' agora acompanham ' : ' agora acompanha ') + this.boneNames[parent] + '.' : 'Falso Parente criado: escolha no painel o bone que ' + this.boneNames[children[0]] + ' vai acompanhar.', 'info');
		},
		fakeTwin(mod) {
			const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
			return (other && this.modifiers.find(m => m.type === 'fakeparent' && m.bone === other)) || null;
		},
		fakeParentOptions(mod) {
			return this.boneList.filter(b => !b.locator && (b.uuid === mod.parent || canFakeParent(viewport, mod.bone, b.uuid, true)));
		},
		setFakeParent(mod, id) {
			this.pushUndo('Trocar falso parente');
			mod.parent = id || null;
			const twin = this.fakeTwin(mod);
			const p = id && (this.mirrorBoneOf(id) || id);
			if (twin && (!p || canFakeParent(viewport, twin.bone, p, true))) twin.parent = p || null;
			this.refreshPose();
		},
		setFakeFollow(mod, key, on) {
			this.pushUndo();
			this.$set(mod, key, !!on);
			const twin = this.fakeTwin(mod);
			if (twin) this.$set(twin, key, !!on);
			this.refreshPose();
		},
		addLimitRotation() {
			const bone = this.selectedBone;
			if (!bone || this.boneOf(bone) !== bone || this.selectedLocator) { this.flash('Selecione o bone que terá a rotação limitada.'); return; }
			this.pushUndo();
			const make = (b) => createLimitRotation(b, 'Limit Rot ' + this.boneNames[b]);
			const list = [make(bone)];
			const other = this.autoMirror && this.mirrorBoneOf(bone);
			if (other && !this.modifiers.some(m => m.type === 'limitrot' && m.bone === other)) list.push(make(other));
			this.setModifiers([...this.modifiers, ...list]);
			this.refreshPose();
			this.flash('Limit Rotation criado: marque os eixos X/Y/Z e defina mín./máx. (graus em relação ao repouso, como nos keyframes).', 'info');
		},
		// Liga/desliga um eixo. Ao ligar, o intervalo começa do repouso até o ângulo atual (nada pula).
		setLimitAxis(mod, axis, on) {
			this.pushUndo();
			const apply = (m, flip) => {
				m['use' + axis] = !!on;
				if (on) {
					const a = Number(this.limitAngle(m, axis)) || 0;
					m['min' + axis] = Math.min(0, a);
					m['max' + axis] = Math.max(0, a);
				}
			};
			apply(mod);
			const twin = this.limitTwin(mod);
			if (twin) apply(twin);
			this.refreshPose();
		},
		// Muda mín./máx. (com espelhamento: no outro lado X é igual, Y e Z invertidos)
		setLimitValue(mod, key, value) {
			const v = Math.max(-360, Math.min(360, Number(value) || 0));
			this.setModifierField(mod, key, v);
			const twin = this.limitTwin(mod);
			if (!twin) return;
			const axis = key.slice(-1);
			const other = (key.startsWith('min') ? 'max' : 'min') + axis;
			const tv = axis === 'X' ? v : -v;
			const tk = axis === 'X' ? key : other;
			if ((ANIMATABLE_PARAMS.limitrot || []).includes(tk) && this.paramKeys(twin, tk).length) this.writeParam(twin, tk, tv);
			else twin[tk] = tv;
			this.refreshPose();
		},
		limitTwin(mod) {
			const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
			return other ? this.modifiers.find(m => m !== mod && m.type === 'limitrot' && m.bone === other) || null : null;
		},
		// Ângulo que o Limit Rotation compara: local (o que os keyframes pedem) ou global (rotação do bone
		// no modelo em relação ao repouso, já com os parentes girados)
		limitAngle(mod, axis) {
			if (this.paramValue(mod, 'globalSpace') < 0.5) return this.rawAngle(mod.bone, axis);
			void this.poseTick;
			const obj = viewport && viewport.objectsByUuid.get(mod.bone);
			if (!obj) return 0;
			const v = globalAngles(viewport, obj);
			return Math.round(v['xyz'.indexOf(String(axis).toLowerCase())] * 10) / 10;
		},
		// Ângulo do bone antes do Limit Rotation (o que os keyframes pedem), para guiar os limites
		rawAngle(bone, axis) {
			void this.poseTick;
			const track = prepared && prepared.tracks.find(t => t.target === bone);
			const v = track && track.channels.rotation ? sampleChannel(track.channels.rotation, this.time) : null;
			return v ? Math.round(v['xyz'.indexOf(String(axis).toLowerCase())] * 10) / 10 : 0;
		},
		// Leva o ponto do olhar para a frente do bone (na direção do eixo), no tempo atual
		lookAtTargetAhead(mod) {
			this.pushUndo();
			const enabled = mod.enabled;
			mod.enabled = false;
			applyAnimation(prepared, this.time, viewport);
			const obj = viewport.objectsByUuid.get(mod.bone);
			viewport.modelRoot.updateMatrixWorld(true);
			const p = viewport.modelRoot.worldToLocal(obj.getWorldPosition(obj.position.clone()));
			const v = (LOOK_AXES[mod.axis] || LOOK_AXES.front).v;
			const locator = viewport.objectsByUuid.get(mod.target);
			locator.position.set(p.x + v[0] * 16, p.y + v[1] * 16, p.z + v[2] * 16);
			mod.enabled = enabled;
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			const kf = this.setKeyframe(mod.target, 'position', this.time, this.poseValues(locator, 'position'));
			this.selectedKeyframes = [kf.uuid];
			this.refreshPose();
		},
		// Membro de 1 bone (modelo simples, como os do Minecraft): sem bones filhos e sem uma cadeia
		// própria acima (o parente é o corpo, com vários membros) → IK com joelho virtual
		isSimpleLimb(bone) {
			const kids = (id) => this.boneList.filter(b => parentGroupOf.get(b.uuid) === id).length;
			if (kids(bone) > 0) return false;
			const parent = parentGroupOf.get(bone);
			return !parent || kids(parent) >= 2;
		},
		createIKFor(bone, virtual) {
			const ancestors = this.ancestorsOf(bone);
			const obj = viewport.objectsByUuid.get(bone);
			if (virtual === undefined) virtual = !ancestors.length || this.isSimpleLimb(bone);
			viewport.modelRoot.updateMatrixWorld(true);
			// Joelho virtual: o alvo começa na ponta do membro (o pé); senão, no pivô do bone final
			const world = virtual ? obj.localToWorld(limbTip(obj).clone()) : obj.getWorldPosition(obj.position.clone());
			const pos = viewport.modelRoot.worldToLocal(world);
			const mod = createIK(bone, virtual ? bone : ancestors[Math.min(1, ancestors.length - 1)].uuid, 'IK ' + this.boneNames[bone]);
			mod.virtualKnee = !!virtual;
			mod.targetName = 'alvo ' + this.boneNames[bone];
			mod.targetPosition = [round(pos.x), round(pos.y), round(pos.z)];
			this.setModifiers([...this.modifiers, mod]);
			return mod;
		},
		boneObj(id) {
			return (viewport && id && viewport.objectsByUuid.get(id)) || null;
		},
		virtualThighLength(obj, mod) {
			return obj ? virtualThighLength(obj, mod) : 0;
		},
		// Offset do IK (px, espaço do bone final): ponto do bone que vai até o alvo. Espelha no IK do outro lado (X invertido).
		setIKOffset(mod, axis, value, live) {
			if (!live) this.pushUndo();
			const v = round(Number(value) || 0);
			const key = 'offset' + 'XYZ'[axis];
			this.writeParam(mod, key, v);
			const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
			const twin = other && this.modifiers.find(m => m.type === 'ik' && m.bone === other);
			if (twin) this.writeParam(twin, key, axis === 0 ? -v : v);
			this.refreshPose();
		},
		setIKOffsetVec(mod, vec) {
			this.pushUndo();
			vec.forEach((v, i) => this.setIKOffset(mod, i, v, true));
		},
		// Offset na ponta do bone (o lado dos cubos oposto ao pivô): a ponta é que vai até o alvo
		ikOffsetToTip(mod) {
			const end = viewport.objectsByUuid.get(mod.bone);
			if (!end) return;
			const tip = mod.virtualKnee ? [0, 0, 0] : limbTip(end).toArray();
			this.setIKOffsetVec(mod, tip);
		},
		ikOffsetKeyState(mod) {
			const states = ['offsetX', 'offsetY', 'offsetZ'].map(k => this.paramKeyState(mod, k));
			return states.includes('key') ? 'key' : states.includes('animated') ? 'animated' : states[0];
		},
		toggleIKOffsetKey(mod) {
			this.pushUndo();
			const on = this.ikOffsetKeyState(mod) === 'key';
			for (const k of ['offsetX', 'offsetY', 'offsetZ']) {
				const has = this.paramKeyState(mod, k) === 'key';
				if (has === on) this.toggleParamKey(mod, k, true);
			}
		},
		setVirtualKnee(mod, on) {
			const ancestors = this.ancestorsOf(mod.bone);
			if (!on && !ancestors.length) { this.flash('Sem parentes, este IK precisa do joelho virtual.'); return; }
			this.pushUndo();
			mod.virtualKnee = !!on;
			mod.chainRoot = on ? mod.bone : ancestors[Math.min(1, ancestors.length - 1)].uuid;
			if (viewport.kneePoints) viewport.kneePoints.delete(mod.uuid);
			this.refreshPose();
		},
		setModifierField(mod, key, value) {
			this.pushUndo();
			if (key === 'enabled' && value && !mod.enabled && mod.endBaked) { this.skipMirror(true); this.releaseEndRotation(mod); }
			// Parâmetro animado: o valor vai para o keyframe do tempo atual
			if ((ANIMATABLE_PARAMS[mod.type] || []).includes(key) && this.paramKeys(mod, key).length) {
				if (key === 'poleAngle') this.setPoleAngleLive(mod, value);
				else this.setModifierLive(mod, key, value);
				return;
			}
			mod[key] = value;
			if (key === 'poleAngle') this.mirrorPoleAngle(mod);
			if (key === 'enabled' || key === 'targetName') {
				viewport.syncLocators();
				if (key === 'enabled' && !value && this.selection.some(id => id === mod.target || id === mod.poleTarget)) this.select(mod.bone);
			}
			this.refreshPose();
		},
		setFreeEnd(mod, on) {
			this.playing = false;
			this.pushUndo('Rotação do bone final');
			this.skipMirror(true);
			const end = viewport.objectsByUuid.get(mod.bone);
			const world = () => { this.refreshPose(); viewport.modelRoot.updateMatrixWorld(true); return end.getWorldQuaternion(new THREE.Quaternion()); };
			const before = end && world();
			this.$set(mod, 'freeEndRotation', on);
			this.$delete(mod, 'endBaked');
			if (on && !mod.enabled) this.$set(mod, 'endBaked', true); // desligado: os keyframes são convertidos ao ligar
			if (!end) return;
			const after = world();
			if (!mod.enabled || !this.animation || before.angleTo(after) < 1e-3) return;
			// A pose do tempo atual fica igual: o giro que os pais têm agora passa, fixo, para todos os keyframes do bone
			const inv = this.project.invertAnimationAxes ? -1 : 1, base = end.userData.baseRotation;
			const quat = (v) => rotationToQuat(v, base, inv, new THREE.Quaternion());
			const animator = this.animation.animators.find(a => a.target === mod.bone);
			const keys = animator ? animator.keyframes.filter(k => k.channel === 'rotation').sort((a, b) => a.time - b.time) : [];
			if (keys.some(k => k.dataPoints.some(p => ['x', 'y', 'z'].some(c => isMolangText(p[c]))))) {
				this.flash('A rotação de ' + this.boneNames[mod.bone] + ' tem Molang e não foi ajustada: confira a pose dela.');
				return;
			}
			const now = quat(this.curveRotationAt(mod.bone, this.time) || [0, 0, 0]);
			const fix = now.clone().multiply(after.invert()).multiply(before).multiply(now.clone().invert());
			let ref = [0, 0, 0];
			const moved = (v) => (ref = quatToRotation(fix.clone().multiply(quat(v)), base, inv, ref).map(round));
			if (!keys.length) this.setKeyframe(mod.bone, 'rotation', 0, moved([0, 0, 0]));
			for (const k of keys) k.dataPoints = k.dataPoints.map(p => { const [x, y, z] = moved([Number(p.x) || 0, Number(p.y) || 0, Number(p.z) || 0]); return { ...p, x, y, z }; });
			this.refreshPose();
		},
		// Reescreve os keyframes de rotação do bone final (feitos sem o IK, com o giro dos pais) para a base do IK
		// com a rotação solta: a mão fica virada para o mesmo lado. Chamar com o modificador ainda desligado
		releaseEndRotation(mod, times) {
			this.$delete(mod, 'endBaked');
			const end = viewport.objectsByUuid.get(mod.bone);
			if (!end || !this.animation || !endIsFree(mod)) return;
			const own = this.animation.animators.find(a => a.target === mod.bone);
			times = [...new Set([...(times || []), ...(own ? own.keyframes.filter(k => k.channel === 'rotation').map(k => k.time) : [])])].sort((a, b) => a - b);
			const inv = this.project.invertAnimationAxes ? -1 : 1, list = [];
			const p = prepareAnimation(this.animation, this.project.invertAnimationAxes);
			p.rotationMode = this.rotationMode;
			let changed = false;
			for (const t of times) {
				applyAnimation(p, t, viewport);
				viewport.modelRoot.updateMatrixWorld(true);
				const local = ikEndBase(viewport, mod, end).invert().multiply(end.getWorldQuaternion(new THREE.Quaternion()));
				if (local.angleTo(end.quaternion) > 1e-3) changed = true;
				const track = p.tracks.find(x => x.target === mod.bone);
				const ref = list.length ? list[list.length - 1][1] : (track && sampleChannel(track.channels.rotation, t)) || [0, 0, 0];
				list.push([t, quatToRotation(local, end.userData.baseRotation, inv, ref).map(round)]);
			}
			if (changed) for (const [t, v] of list) this.setKeyframe(mod.bone, 'rotation', t, v);
		},
		// Bones da cadeia (da raiz para o final, sem o bone final)
		chainBones(mod) {
			const list = [];
			for (let id = parentGroupOf.get(mod.bone); id; id = parentGroupOf.get(id)) {
				list.unshift({ uuid: id, name: this.boneNames[id] });
				if (id === mod.chainRoot) break;
			}
			return list;
		},
		// Cria um Limit Rotation em cada bone da cadeia do IK que ainda não tem (o IK passa a respeitá-los)
		addChainLimits(mod) {
			const bones = this.ikLimitBones(mod).filter(b => !this.modifiers.some(x => x.type === 'limitrot' && x.bone === b));
			if (!bones.length) { this.flash('Todos os bones da cadeia já têm Limit Rotation (veja nos bones da cadeia).'); return; }
			this.pushUndo();
			const list = [];
			for (const b of bones) {
				list.push(createLimitRotation(b, 'Limit Rot ' + this.boneNames[b]));
				const other = this.autoMirror && this.mirrorBoneOf(b);
				if (other && other !== b && !this.modifiers.some(x => x.type === 'limitrot' && x.bone === other) && !list.some(x => x.bone === other)) list.push(createLimitRotation(other, 'Limit Rot ' + this.boneNames[other]));
			}
			// Antes do IK na lista: o IK já recebe os bones dentro dos limites
			const i = this.modifiers.indexOf(mod);
			const next = this.modifiers.slice();
			next.splice(Math.max(0, i), 0, ...list);
			this.setModifiers(next);
			this.refreshPose();
			this.flash('Limit Rotation criado em ' + bones.map(b => this.boneNames[b]).join(', ') + '. Selecione cada bone para marcar os eixos e os limites; o IK respeita esses limites.', 'info');
		},
		// Limit Rotation que valem para a cadeia deste IK
		// Bones do IK que podem ter Limit Rotation: os da cadeia (com joelho virtual, o próprio bone)
		ikLimitBones(mod) {
			return mod.virtualKnee ? [mod.bone] : this.chainBones(mod).map(b => b.uuid);
		},
		chainLimitList(mod) {
			const bones = new Set([...this.ikLimitBones(mod), mod.bone]);
			return this.modifiers.filter(x => x.type === 'limitrot' && bones.has(x.bone));
		},
		// Ângulo do pole ao vivo (slider); o passo de desfazer é criado ao começar a arrastar
		setPoleAngleLive(mod, value) {
			const v = Math.max(-180, Math.min(180, Number(value) || 0));
			if (this.paramKeys(mod, 'poleAngle').length) {
				this.writeParam(mod, 'poleAngle', v);
				const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
				const twin = other && this.modifiers.find(m => m.type === 'ik' && m.bone === other);
				if (twin) this.writeParam(twin, 'poleAngle', -v);
				this.refreshPose();
				return;
			}
			mod.poleAngle = v;
			this.mirrorPoleAngle(mod);
			this.refreshPose();
		},
		// O IK espelhado (outro lado) recebe o ângulo invertido
		mirrorPoleAngle(mod) {
			const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
			const twin = other && this.modifiers.find(m => m.type === 'ik' && m.bone === other);
			if (twin) twin.poleAngle = -mod.poleAngle;
		},
		// Pole animável: fica na frente da articulação do meio, na direção de dobra atual
		addPole(mod, withUndo = true) {
			if (mod.poleTarget) return;
			if (withUndo) this.pushUndo();
			applyAnimation(prepared, this.time, viewport);
			const end = viewport.objectsByUuid.get(mod.bone);
			// Coxa virtual: o joelho é o pivô do próprio bone
			const mid = mod.virtualKnee ? end : end.parent && end.parent.userData.uuid ? end.parent : end;
			viewport.modelRoot.updateMatrixWorld(true);
			const midPos = viewport.modelRoot.worldToLocal(mid.getWorldPosition(mid.position.clone()));
			const endPos = viewport.modelRoot.worldToLocal(end.getWorldPosition(end.position.clone()));
			const dir = POLE_DIRECTIONS[mod.pole] && POLE_DIRECTIONS[mod.pole].v ? POLE_DIRECTIONS[mod.pole].v : [0, 0, -1];
			const dist = mod.virtualKnee ? Math.max(6, limbTip(end).length() * 1.5) : Math.max(4, midPos.distanceTo(endPos) * 1.5);
			mod.poleTarget = uuid();
			mod.poleName = 'pole ' + this.boneNames[mod.bone];
			mod.polePosition = [0, 1, 2].map(i => round(midPos.getComponent(i) + dir[i] * dist));
			// Espelhamento: o IK do outro lado ganha o pole espelhado
			const other = this.autoMirror && this.mirrorBoneOf(mod.bone);
			const twin = other && this.modifiers.find(m => m.type === 'ik' && m.bone === other && !m.poleTarget);
			if (twin) {
				twin.poleTarget = uuid();
				twin.poleName = 'pole ' + this.boneNames[twin.bone];
				const otherEnd = viewport.objectsByUuid.get(twin.bone);
				const otherMid = twin.virtualKnee ? otherEnd : otherEnd.parent && otherEnd.parent.userData.uuid ? otherEnd.parent : otherEnd;
				const p = viewport.modelRoot.worldToLocal(otherMid.getWorldPosition(otherMid.position.clone()));
				twin.polePosition = [round(p.x + dir[0] * -dist), round(p.y + dir[1] * dist), round(p.z + dir[2] * dist)];
				if (dir[0] === 0) twin.polePosition[0] = round(p.x);
			}
			viewport.syncLocators();
			this.refreshPose();
			this.select(mod.poleTarget);
			this.setTool('translate');
		},
		removePole(mod) {
			if (!mod.poleTarget) return;
			this.pushUndo();
			const id = mod.poleTarget;
			for (const anim of this.project.animations) anim.animators = anim.animators.filter(a => a.target !== id);
			this.timelineBones = this.timelineBones.filter(t => t !== id);
			if (this.selection.includes(id)) this.select(mod.bone);
			mod.poleTarget = null;
			mod.poleName = '';
			viewport.syncLocators();
			this.refreshPose();
		},
		removeModifier(mod) {
			this.pushUndo();
			this.setModifiers(this.modifiers.filter(m => m !== mod));
			// Remove as animações do alvo IK (só desta animação: o modificador é dela)
			const helpers = [mod.target, mod.poleTarget, mod.uuid].filter(Boolean);
			if (this.animation) this.animation.animators = this.animation.animators.filter(a => !helpers.includes(a.target));
			this.timelineBones = this.timelineBones.filter(id => !helpers.includes(id));
			if (this.selection.some(id => helpers.includes(id))) this.select(mod.bone);
			viewport.syncLocators();
			this.refreshPose();
		},
		// Leva o alvo até onde o bone final está agora (sem o IK), no tempo atual
		snapTargetToBone(mod) {
			this.pushUndo();
			const enabled = mod.enabled;
			mod.enabled = false;
			applyAnimation(prepared, this.time, viewport);
			const end = viewport.objectsByUuid.get(mod.bone);
			const locator = viewport.objectsByUuid.get(mod.target);
			viewport.modelRoot.updateMatrixWorld(true);
			const p = viewport.modelRoot.worldToLocal(end.localToWorld(ikEffectorLocal(viewport, mod, end)));
			locator.position.copy(p);
			mod.enabled = enabled;
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			const kf = this.setKeyframe(mod.target, 'position', this.time, this.poseValues(locator, 'position'));
			this.selectedKeyframes = [kf.uuid];
			this.refreshPose();
		},
		// Bake: grava em keyframes de rotação a pose produzida pelos modificadores em cada quadro
		// (o Blockbench e o Minecraft não têm modificadores) e desativa os modificadores cozinhados.
		bakeModifiers(only) {
			if (!this.project) return;
			const mods = (only ? [only] : this.modifiers).filter(m => m.enabled);
			if (!mods.length) { this.flash('Nenhum modificador ativo para cozinhar.'); return; }
			if (!this.animation) { this.flash('Selecione uma animação para cozinhar.'); return; }
			this.playing = false;
			this.pushUndo();
			this.skipMirror(true);
			this.layersOff = true;
			this.refreshPose();
			let result;
			try { result = this.bakeCurrentAnimation(mods); } finally { this.layersOff = false; }
			const { written, bones } = result;
			for (const m of mods) { if (endIsFree(m)) this.$set(m, 'endBaked', true); m.enabled = false; }
			viewport.syncLocators();
			// Alvo/pole selecionado sumiu com o modificador desligado: seleciona o bone
			if (this.selection.some(id => { const o = viewport.objectsByUuid.get(id); return !o || o.visible === false; })) this.select(mods[0].bone);
			this.selectedKeyframes = [];
			this.refreshPose();
			this.flash(written + ' keyframes gravados em ' + bones.length + ' bone(s). ' + (mods.length > 1 ? 'Os modificadores foram desativados' : 'O modificador foi desativado') + ' (reative para continuar editando).');
		},
		// Grava na animação atual, em keyframes de rotação, a pose produzida pelos modificadores
		bakeCurrentAnimation(mods) {
			const job = this.sampleBake(this.animation, mods, this.modifiers);
			const fitted = job.groups.map(g => fitRotationCurves(g.tracks, job.tolerance, g.opts));
			const written = this.writeBake(this.animation, job, fitted, (id) => this.getAnimator(id, true));
			job.groups.forEach(g => g.tracks.forEach(t => this.ensureTimelineBone(t.bone)));
			return { written, bones: job.bones };
		},
		// 1ª parte: o que os modificadores produzem em cada quadro (usa o viewport e `prepared`, que têm de ser
		// os desta animação). O resultado é só dados: serve para o worker
		sampleBake(anim, mods, modifiers) {
			const fps = anim.snapping || 24;
			const frames = Math.max(1, Math.round((anim.length || 0) * fps));
			const inv = this.project.invertAnimationAxes ? -1 : 1;
			// Também os bones com Ajuste: dos modificadores cozinhados e os que nenhum outro modificador ativo cobre
			const others = modifiers.filter(m => m.enabled && !mods.includes(m));
			const withAdjust = anim.animators.filter(a => a.keyframes.some(k => k.channel === 'adjust')).map(a => a.target)
				.filter(b => viewport.objectsByUuid.has(b) && !others.some(m => adjustableBones(viewport, m).includes(b)));
			const bones = [...new Set([...mods.flatMap(m => affectedBones(viewport, m)), ...withAdjust])];
			const samples = new Map(bones.map(b => [b, []]));
			// Falso Parente: o bone também anda (posição ajustada junto com a rotação, nos mesmos tempos) e, sem
			// "Seguir rotação", os keyframes de rotação dele ficam como estão
			const fakes = mods.filter(m => m.type === 'fakeparent' && m.parent);
			const moved = new Map(fakes.filter(m => m.followPosition !== false && !mods.some(o => (o.type === 'ik' && o.virtualKnee && o.bone === m.bone) || (o.type === 'rigidbody' && o.free && o.chainRoot === m.bone))).map(m => [m.bone, []]));
			const keepRotation = new Set(bones.filter(b => !withAdjust.includes(b) && mods.filter(m => affectedBones(viewport, m).includes(b)).every(m => m.type === 'fakeparent' && (!m.parent || m.followRotation === false))));
			// 2 amostras por quadro: keyframes só nos quadros; as do meio conferem a curva entre eles
			const SUB = 2;
			for (let f = 0; f <= frames * SUB; f++) {
				const t = f / (fps * SUB);
				applyAnimation(prepared, t, viewport);
				for (const bone of bones) {
					const obj = viewport.objectsByUuid.get(bone);
					const list = samples.get(bone);
					const prev = list.length ? list[list.length - 1].v : this.curveRotationAt(bone, t);
					list.push({ t, key: f % SUB === 0, v: quatToRotation(withoutFakeParent(obj, mods).quaternion, obj.userData.baseRotation, inv, prev || [0, 0, 0]) });
					if (moved.has(bone)) moved.get(bone).push({ t, key: f % SUB === 0, v: this.poseValuesRaw(obj, 'position', null, mods) });
				}
			}
			// O modificador não mudou nada nesta animação (limite nunca alcançado, influência 0…): os keyframes
			// do bone ficam como foram feitos, com a interpolação e o Molang deles
			const curveAt = (bone, channel, t) => {
				const track = prepared && prepared.tracks.find(x => x.target === bone), keys = track && track.channels[channel];
				return (keys && keys.length && sampleChannel(keys, t)) || [0, 0, 0];
			};
			const q = new THREE.Quaternion(), r = new THREE.Quaternion(), sameAngle = Math.min(0.05, (this.bakeTolerance || 0.5) * 0.1) * Math.PI / 180;
			for (const bone of bones) {
				const base = viewport.objectsByUuid.get(bone).userData.baseRotation;
				if (!withAdjust.includes(bone) && !keepRotation.has(bone) && samples.get(bone).every(p => rotationToQuat(p.v, base, inv, q).angleTo(rotationToQuat(curveAt(bone, 'rotation', p.t), base, inv, r)) <= sameAngle)) keepRotation.add(bone);
			}
			const samePosition = (bone, points) => points.every(p => curveAt(bone, 'position', p.t).every((v, c) => Math.abs(v - p.v[c]) < 0.01));
			for (const [bone, points] of moved) if (samePosition(bone, points)) moved.delete(bone);
			// Grupos com os mesmos tempos de keyframe: os bones de um modificador (a cadeia do IK, da física…),
			// juntando modificadores que dividem bones. Bones de grupos diferentes continuam independentes.
			const groupOf = new Map(bones.map(b => [b, b]));
			const find = (b) => { while (groupOf.get(b) !== b) b = groupOf.get(b); return b; };
			// Só modificadores de cadeia definem grupos (IK, física, corpo rígido, ruído); constraints de um bone só
			// (Limit Rotation, Look At) não separam o bone da cadeia dele
			const chainMods = mods.filter(m => m.type === 'ik' || m.type === 'noise' || SIM_TYPES.has(m.type));
			const owners = new Map(bones.map(b => [b, chainMods.filter(m => affectedBones(viewport, m).includes(b)).length]));
			for (const m of chainMods) {
				// bones de mais de um modificador (ex.: a cintura com IK nas duas pernas) ficam no próprio grupo,
				// para não amarrar os tempos da perna esquerda aos da direita
				const list = affectedBones(viewport, m).filter(b => groupOf.has(b) && owners.get(b) === 1);
				for (const b of list.slice(1)) groupOf.set(find(b), find(list[0]));
			}
			const groups = new Map();
			for (const b of bones) { const r = find(b); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(b); }
			const jobGroups = [], still = [], movedBones = [];
			// Física pura: segue o balanço. Com IK, corpo rígido (batidas) ou limites no meio há cantos de verdade
			const springy = (bone) => { const own = mods.filter(m => m.type !== 'fakeparent' && affectedBones(viewport, m).includes(bone)); return own.length > 0 && own.every(m => m.type === 'physics'); };
			const synced = this.sampleSyncedIK(anim, mods, modifiers, new Set(bones), keepRotation);
			if (synced) {
				jobGroups.push({ tracks: synced.tracks, opts: { loop: anim.loop === 'loop', sync: synced.sync } });
				for (const [r, group] of [...groups]) { const rest = group.filter(b => !synced.done.has(b)); if (rest.length) groups.set(r, rest); else groups.delete(r); }
			}
			for (const group of groups.values()) {
				const opts = { loop: anim.loop === 'loop', springy: group.every(springy) };
				const tracks = group.filter(b => !keepRotation.has(b)).map(bone => ({ bone, channel: 'rotation', points: samples.get(bone), base: plainEuler(viewport.objectsByUuid.get(bone).userData.baseRotation), inv }));
				for (const bone of group) {
					const points = moved.get(bone);
					if (!points) continue;
					const flat = points.every(p => p.v.every((v, c) => Math.abs(v - points[0].v[c]) < 0.01));
					if (!flat) { tracks.push({ bone, channel: 'position', points, position: true }); continue; }
					// Parado: um keyframe, ou nenhum se está no repouso
					still.push({ bone, v: points[0].v.map(round) });
				}
				if (!tracks.length) continue;
				jobGroups.push({ tracks, opts });
			}
			// Corpo rígido solto e IK com coxa virtual: o bone também anda (keyframes de posição, um por
			// quadro, sem os redundantes)
			const movers = [...mods.filter(m => m.type === 'rigidbody' && m.free).map(m => m.chainRoot), ...mods.filter(m => m.type === 'ik' && m.virtualKnee).map(m => m.bone)];
			for (const boneId of new Set(movers)) {
				const mod = { chainRoot: boneId };
				const obj = viewport.objectsByUuid.get(mod.chainRoot);
				if (!obj) continue;
				const list = [];
				for (let f = 0; f <= frames; f++) {
					applyAnimation(prepared, f / fps, viewport);
					list.push({ t: f / fps, v: this.poseValuesRaw(obj, 'position', null, mods).map(round) });
				}
				if (samePosition(boneId, list)) continue;
				const keep = list.filter((p, i) => {
					if (i === 0 || i === list.length - 1) return true;
					const a = list[i - 1], b = list[i + 1];
					return p.v.some((v, k) => Math.abs(v - (a.v[k] + b.v[k]) / 2) > 0.02);
				});
				movedBones.push({ bone: boneId, keys: keep });
			}
			return { bones, tolerance: this.bakeTolerance || 0.5, groups: jobGroups, still, moved: movedBones };
		},
		// Cadeias de IK e os parentes que as carregam (ver fitSyncedCurves). Os parentes sem modificador não são
		// regravados: a cadeia ganha keyframes nos tempos dos deles e é conferida contra o movimento que eles
		// fazem de verdade. null: nenhum IK desta animação pode ser feito assim
		sampleSyncedIK(anim, mods, modifiers, baked, keepRotation) {
			const active = modifiers.filter(m => m.enabled);
			const pathOf = (id) => { const list = []; for (let o = viewport.objectsByUuid.get(id); o && o !== viewport.modelRoot; o = o.parent) list.unshift(o); return list; };
			// Falso Parente e joelho virtual também movem o bone: esses continuam no ajuste comum
			const shifted = new Set(active.filter(m => m.type === 'fakeparent' || (m.type === 'ik' && m.virtualKnee) || (m.type === 'rigidbody' && m.free)).map(m => m.type === 'rigidbody' ? m.chainRoot : m.bone));
			const iks = mods.filter(m => m.type === 'ik' && !m.virtualKnee && viewport.objectsByUuid.has(m.bone) && affectedBones(viewport, m).length && pathOf(m.bone).every(o => !shifted.has(o.userData.uuid)));
			if (!iks.length || !prepared) return null;
			const objs = [...new Set(iks.flatMap(m => pathOf(m.bone)))]; // cada caminho desce do modelo: parentes antes dos filhos
			const index = new Map(objs.map((o, i) => [o, i]));
			const chain = new Set(iks.flatMap(m => affectedBones(viewport, m)));
			const inv = this.project.invertAnimationAxes ? -1 : 1;
			const tracks = [], own = new Set();
			const nodes = objs.map(o => {
				const id = o.userData.uuid, node = { parent: index.has(o.parent) ? index.get(o.parent) : -1, pos: [], quat: [], scale: [], rot: -1, loc: -1 };
				if (!id) return node;
				node.base = o.userData.basePosition.toArray();
				const base = plainEuler(o.userData.baseRotation);
				const source = prepared.tracks.find(t => t.target === id);
				if (baked.has(id) && !keepRotation.has(id)) { node.rot = tracks.length; tracks.push({ bone: id, channel: 'rotation', points: [], base, inv, driver: !chain.has(id) }); }
				for (const channel of ['rotation', 'position']) {
					const keys = source && source.channels[channel];
					if (!keys || keys.length < 2 || (channel === 'rotation' && node.rot >= 0)) continue;
					for (const k of keys) own.add(round(k.time));
				}
				return node;
			});
			if (!tracks.length) return null;
			// Pontos conferidos: cada articulação, a ponta que persegue o alvo e dois pontos ao lado dela (o giro do pé)
			const checks = objs.map((o, i) => ({ node: i, p: [0, 0, 0] })).filter((c, i) => nodes[i].parent >= 0);
			for (const m of iks) {
				const end = viewport.objectsByUuid.get(m.bone), e = ikEffectorLocal(viewport, m, end);
				for (const [x, z] of [[0, 0], [4, 0], [0, 4]]) checks.push({ node: index.get(end), p: [e.x + x, e.y, e.z + z] });
			}
			// Comprimento da menor cadeia (repouso)
			const size = Math.min(...iks.map(m => { const list = pathOf(m.bone), i = list.findIndex(o => o.userData.uuid === m.chainRoot); return list.slice(i + 1).reduce((s, o) => s + o.userData.basePosition.length(), 0); }));
			const fps = anim.snapping || 24, frames = Math.max(1, Math.round((anim.length || 0) * fps)), last = frames / fps;
			const times = new Map();
			for (let f = 0; f <= frames * 2; f++) times.set(round(f / fps / 2), { t: f / fps / 2, key: f % 2 === 0 });
			for (const t of own) if (t >= 0 && t <= last) times.set(t, { t, key: true, fixed: true });
			for (const at of [...times.values()].sort((x, y) => x.t - y.t)) {
				applyAnimation(prepared, at.t, viewport);
				objs.forEach((o, i) => { nodes[i].pos.push(o.position.toArray()); nodes[i].quat.push([o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w]); nodes[i].scale.push(o.scale.toArray()); });
				for (const tr of tracks) {
					const prev = tr.points.length ? tr.points[tr.points.length - 1].v : this.curveRotationAt(tr.bone, at.t);
					tr.points.push({ ...at, v: quatToRotation(viewport.objectsByUuid.get(tr.bone).quaternion, tr.base, inv, prev || [0, 0, 0]) });
				}
			}
			for (const nd of nodes) for (const k of ['pos', 'quat', 'scale']) if (nd[k].every(v => v.every((x, c) => x === nd[k][0][c]))) nd[k].length = 1;
			const done = new Set(tracks.map(tr => tr.bone));
			return { tracks, sync: { nodes, checks, size }, done };
		},
		// 2ª parte: troca os keyframes dos bones cozinhados pelos ajustados. Devolve quantos foram gravados
		writeBake(anim, job, fitted, animatorOf) {
			let written = 0;
			const put = (bone, channel, drop, keys) => {
				const animator = animatorOf(bone);
				animator.keyframes = [...animator.keyframes.filter(k => !drop.includes(k.channel)), ...keys.map(p => ({ uuid: uuid(), channel, time: round(p.t), interpolation: p.interpolation || 'linear',
					dataPoints: [{ x: round(p.v[0]), y: round(p.v[1]), z: round(p.v[2]) }] }))];
				written += keys.length;
			};
			for (const { bone, v } of job.still) put(bone, 'position', ['position'], v.some(x => Math.abs(x) >= 0.01) ? [{ t: 0, v }] : []);
			job.groups.forEach((g, i) => g.tracks.forEach(({ bone, channel }, k) =>
				put(bone, channel, channel === 'rotation' ? ['rotation', 'adjust'] : [channel], fitted[i][k]))); // o Ajuste já está na rotação cozinhada
			for (const { bone, keys } of job.moved) put(bone, 'position', ['position'], keys);
			return written;
		},
		// Cópia do que vai para o arquivo, tirada na hora do comando: o que for editado enquanto o salvamento
		// roda em segundo plano fica para o próximo
		frozenProject() {
			const p = this.project, copy = (v) => JSON.parse(JSON.stringify(v));
			return { ...p, animations: copy(p.animations), hitboxes: copy(p.hitboxes || {}), controls: copy(p.controls || {}),
				selectionSets: copy(p.selectionSets || []), poses: copy(p.poses || []), pinnedBones: copy(p.pinnedBones || []) };
		},
		// Põe outra animação no viewport, roda fn e devolve tudo como estava, sem mexer no projeto aberto
		withAnimation(anim, fn) {
			const project = this.project, modifiers = anim.modifiers || [];
			const keep = { modifiers: project.modifiers, prepared, store: this.physicsStore, cache: viewport.physicsCache, frozen: viewport.physicsFrozen, suspended: viewport.physicsSuspended };
			project.modifiers = modifiers;
			viewport.physicsFrozen = null;
			viewport.physicsSuspended = null;
			this.physicsStore = null;
			this.layersOff = true;
			viewport.modeling = false; // salvar no modo Modelar também precisa da pose animada
			try {
				viewport.syncLocators();
				prepared = prepareAnimation(anim, project.invertAnimationAxes);
				prepared.rotationMode = this.rotationMode;
				this.updatePhysics(anim, modifiers);
				return fn(modifiers);
			} finally {
				this.layersOff = false;
				project.modifiers = keep.modifiers;
				prepared = keep.prepared;
				this.physicsStore = keep.store;
				viewport.physicsCache = keep.cache;
				viewport.physicsFrozen = keep.frozen;
				viewport.physicsSuspended = keep.suspended;
				viewport.modeling = this.modeling;
				viewport.syncLocators();
				applyAnimation(prepared, this.time, viewport);
				this.attachGizmo();
			}
		},
		// Animações com TODOS os modificadores ativos cozinhados, sem alterar o projeto aberto. Só a amostragem
		// usa a interface, uma animação por vez e nunca no meio de um arraste; o ajuste das curvas (a parte
		// pesada) roda em workers. Animação que não mudou desde o último salvamento reaproveita o resultado.
		async bakedAnimationsForExport(frozen = this.frozenProject()) {
			const project = this.project;
			if (!bakeStore.has(project)) bakeStore.set(project, new Map());
			const store = bakeStore.get(project);
			const hidden = () => [...viewport.objectsByUuid].filter(([, o]) => !o.visible).map(([id]) => id);
			let baked = 0;
			const list = [];
			for (const anim of frozen.animations) {
				const mods = (anim.modifiers || []).filter(m => m.enabled);
				if (!mods.length && !anim.animators.some(x => x.keyframes.some(k => k.channel === 'adjust'))) { list.push(anim); continue; }
				const key = JSON.stringify([frozen.modelRev || 0, anim, frozen.hitboxes, this.rotationMode, this.bakeTolerance, !!project.invertAnimationAxes, mods.some(m => m.type === 'rigidbody') && hidden()]);
				const old = store.get(anim.uuid);
				if (old && old.key === key) { list.push(old.result); continue; }
				// Deixa a interface respirar e espera terminar um arraste
				await breathe();
				while (viewport.grabbing || this.mouseHeld) await new Promise(done => setTimeout(done, 60));
				const job = this.withAnimation(anim, (modifiers) => this.sampleBake(anim, mods, modifiers));
				const result = Promise.all(job.groups.map(g => fitInBackground(g.tracks, job.tolerance, g.opts))).then((fitted) => {
					const animation = { ...anim, animators: anim.animators.map(x => ({ ...x })) };
					const written = this.writeBake(animation, job, fitted, (id) => {
						let animator = animation.animators.find(x => x.target === id);
						if (!animator) animation.animators.push(animator = { target: id, name: this.boneNames[id], keyframes: [] });
						return animator;
					});
					return { animation, written };
				});
				result.catch(() => store.delete(anim.uuid)); // erro: tenta de novo no próximo
				store.set(anim.uuid, { key, result });
				list.push(result);
			}
			for (const id of [...store.keys()]) if (!frozen.animations.some(x => x.uuid === id)) store.delete(id);
			const animations = (await Promise.all(list)).map(x => {
				if (!x.animation) return x;
				baked += x.written;
				return x.animation;
			});
			return { animations, baked };
		},
		// Trocar ou abrir abas troca o modelo do viewport: espera o salvamento que ainda precisa dele
		async whenSaved() {
			while (this.saving) await this.saving.catch(() => {});
		},
		// Um salvamento por vez, na ordem em que foram pedidos
		exclusiveSave(run) {
			const job = this.saving = (this.saving || Promise.resolve()).catch(() => {}).then(run);
			const clear = () => { if (this.saving === job) this.saving = null; };
			job.then(clear, clear);
			return job;
		},
		// ---------------- Arquivos do resource pack ligados ao projeto ----------------
		// Ao abrir: caminhos completos, e o que já está igual nos arquivos
		linkPackFiles(project) {
			const dir = project.path ? dirOf(project.path) : null, anims = new Map();
			for (const a of project.animations) {
				const saved = a.saved !== false;
				delete a.saved;
				a.path = resolvePath(dir, a.path) || undefined;
				if (a.path && saved) anims.set(a.uuid, { sig: packSig(a), name: a.name, path: a.path });
				if (!a.path) delete a.path;
			}
			if (/\.json$/i.test(project.path || '') && project.bedrockGeometry) { project.geoPath = project.legacyGeometry ? null : project.path; project.geoSaved = true; }
			else {
				const known = geoPaths()[project.path];
				if (!project.geoPath && known) { project.geoPath = known.path; project.geoSaved = known.saved; }
				project.geoPath = resolvePath(dir, project.geoPath);
			}
			packStore.set(project, { geoRev: project.geoSaved === false ? null : project.modelRev || 0, anims });
		},
		packOf(project) {
			if (!packStore.has(project)) packStore.set(project, { geoRev: null, anims: new Map() });
			return packStore.get(project);
		},
		packCurrent(project, a) {
			const e = this.packOf(project).anims.get(a.uuid);
			return !!e && samePath(e.path, a.path) && e.sig === packSig(a);
		},
		// Animação nova: vai para o arquivo das outras, quando todas usam o mesmo
		adoptPackPath(project) {
			const files = project.animations.filter(a => a.path).map(a => a.path);
			if (!files.length || files.some(f => !samePath(f, files[0]))) return;
			for (const a of project.animations) if (!a.path) a.path = files[0];
		},
		// Grava o que mudou nos .animation.json e no .geo.json que já têm pasta. Devolve { done, problems }
		async writePackFiles(project, frozen, baked) {
			const done = [], problems = [];
			if (!isBedrockFormat(project)) return { done, problems };
			const pack = this.packOf(project);
			const attempt = async (file, merge) => {
				try {
					const found = await bridge.readPackFile(file);
					if (!found.folder) { problems.push(fileName(file) + ' (a pasta não existe)'); return false; }
					const content = merge(found.content);
					if (content !== null) { await bridge.saveFile(file, content); done.push(fileName(file)); }
					return true;
				} catch (err) { console.error(err); problems.push(fileName(file) + ' (' + (err.message || err) + ')'); return false; }
			};
			const files = new Map();
			for (const a of frozen.animations) {
				if (!a.path || this.packCurrent(project, a)) continue;
				if (hasBlockbenchIK(project, a)) { problems.push(a.name + ' (usa o IK do Blockbench: salve por ele)'); continue; }
				const k = a.path.toLowerCase();
				if (!files.has(k)) files.set(k, []);
				files.get(k).push(a);
			}
			for (const list of files.values()) {
				const file = list[0].path, uuids = new Set(list.map(a => a.uuid));
				const copies = JSON.parse(JSON.stringify(baked.filter(a => uuids.has(a.uuid))));
				bakeBezierForBedrock(copies);
				const items = copies.map(anim => { const e = pack.anims.get(anim.uuid); return { anim, oldName: e && samePath(e.path, file) ? e.name : null }; });
				const names = new Set(frozen.animations.filter(a => samePath(a.path, file)).map(a => a.name));
				if (await attempt(file, text => mergeAnimations(text, frozen, items, names))) for (const a of list) pack.anims.set(a.uuid, { sig: packSig(a), name: a.name, path: a.path });
			}
			const rev = frozen.modelRev || 0;
			if (project.geoPath && pack.geoRev !== rev && await attempt(project.geoPath, text => mergeGeometry(text, frozen.source))) pack.geoRev = rev;
			return { done, problems };
		},
		// Caminhos e "já está no arquivo" de cada animação, como vão no projeto gravado em target
		packFields(project, frozen, animations, target) {
			const dir = dirOf(target), orig = new Map((project.source.animations || []).map(a => [a.uuid, a.path]));
			const v5 = parseInt(project.source.meta && project.source.meta.format_version) >= 5;
			const live = new Map(frozen.animations.map(a => [a.uuid, { path: a.path, saved: this.packCurrent(project, a) }]));
			for (const a of new Set([...frozen.animations, ...animations])) {
				const l = live.get(a.uuid), was = orig.get(a.uuid);
				if (!l || !l.path) continue;
				a.path = was && samePath(resolvePath(dir, was), l.path) ? was : v5 || /\.abmodel$/i.test(target) ? relativePath(dir, l.path) : l.path;
				a.saved = l.saved;
			}
			frozen.geoSaved = this.packOf(project).geoRev === (frozen.modelRev || 0);
			frozen.geoPath = project.geoPath ? relativePath(dir, project.geoPath) : null;
		},
		rememberGeoPath(project) {
			if (!project.geoPath || !/\.bbmodel$/i.test(project.path || '')) return;
			const all = geoPaths();
			delete all[project.path];
			all[project.path] = { path: project.geoPath, saved: this.packOf(project).geoRev === (project.modelRev || 0) };
			for (const k of Object.keys(all).slice(0, -200)) delete all[k];
			localStorage.setItem(GEO_KEY, JSON.stringify(all));
		},
		packNote({ done, problems }) {
			return (done.length ? ' Atualizado(s) também: ' + done.join(', ') + '.' : '') + (problems.length ? ' Não gravado(s): ' + problems.slice(0, 3).join('; ') + (problems.length > 3 ? '…' : '') + '.' : '');
		},
		// Exporta o modelo e passa a atualizar esse .geo.json no Ctrl+S
		async exportBedrockModel() {
			const project = this.project;
			if (!project || !isBedrockFormat(project)) { this.flash('Só modelos no formato Bedrock viram .geo.json.'); return; }
			const base = (project.path || project.name).replace(/(\.geo)?\.(abmodel|bbmodel|json)$/i, '');
			const target = await bridge.saveDialog(project.geoPath || base + '.geo.json', 'geometry');
			if (!target) return;
			await this.exclusiveSave(async () => { try {
				const rev = project.modelRev || 0, found = await bridge.readPackFile(target);
				const content = mergeGeometry(found.content, project.source);
				if (content !== null) await bridge.saveFile(target, content);
				project.geoPath = resolvePath(null, target);
				this.packOf(project).geoRev = rev;
				this.rememberGeoPath(project);
				const lost = unsupportedElements(project.source);
				this.flash('Modelo exportado em ' + fileName(target) + '. O Ctrl+S passa a atualizar este arquivo.' + (lost ? ' ' + lost + ' elemento(s) que o Bedrock não tem (ex.: mesh) ficaram de fora.' : ''), 'info');
			} catch (err) {
				console.error(err);
				this.flash('Erro ao exportar: ' + (err.message || err));
			} });
		},
		// Projeto aberto de um .geo.json: o que só cabe num .abmodel
		onlyOutsidePack() {
			const p = this.project, out = this.onlyInAbmodel();
			if (!p.geoPath) out.push('geometria no formato antigo');
			if (p.animations.some(a => !a.path)) out.push('animações sem arquivo .animation.json');
			if (p.animations.some(a => a.animators.some(x => x.keyframes.some(k => k.interpolation === 'bezier')))) out.push('curvas Bézier');
			if (unsupportedElements(p.source)) out.push('meshes');
			return out;
		},
		async writePackOnly(project) {
			try {
				const frozen = this.frozenProject();
				const { animations } = await this.bakedAnimationsForExport(frozen);
				const result = await this.writePackFiles(project, frozen, animations);
				if (!result.problems.length) savedContent.set(project, projectContent(frozen));
				this.flash(result.done.length || result.problems.length ? (result.done.length ? 'Salvo em ' + result.done.join(', ') + '.' : '') + this.packNote({ done: [], problems: result.problems }) : 'Salvo: nada mudou nos arquivos.', 'info');
				return !result.problems.length;
			} catch (err) {
				console.error(err);
				this.flash('Erro ao salvar: ' + (err.message || err));
				return false;
			}
		},
		// O que o projeto tem e o .bbmodel não guarda
		onlyInAbmodel() {
			const p = this.project, out = [], some = (o) => Object.keys(o || {}).length > 0;
			if (p.animations.some(a => (a.modifiers || []).length || a.animators.some(x => x.keyframes.some(k => k.channel === 'adjust')))) out.push('modificadores');
			if (p.animations.some(a => a.additiveOf)) out.push('camadas de ajuste');
			if (p.animations.some(a => (a.markers || []).length)) out.push('marcadores');
			if (some(p.controls)) out.push('controles');
			if (some(p.hitboxes)) out.push('hitboxes alteradas');
			if (some(p.poses)) out.push('poses');
			if (some(p.selectionSets)) out.push('conjuntos de seleção');
			return out;
		},
		savesDirect() {
			return /\.bbmodel$/i.test(this.project.path || '') && !this.onlyInAbmodel().length;
		},
		async saveProject(mode) {
			if (!this.project) return false;
			if (!this.project.source) { if (mode === 'autosave') return false; this.flash('Salvar funciona para projetos abertos de .bbmodel ou .abmodel (modelos Java .json ainda não).'); return false; }
			this.playing = false;
			const current = this.project.path || '';
			const base = current ? current.replace(/(\.geo)?\.(abmodel|bbmodel|json)$/i, '') : this.project.name;
			let target = null;
			if (mode !== 'autosave') this.adoptPackPath(this.project);
			// Aberto de um .geo.json: grava nele e nos .animation.json, se couber tudo
			const geo = mode === 'save' && this.project.bedrockGeometry && /\.json$/i.test(current);
			if (geo && !this.onlyOutsidePack().length) return this.exclusiveSave(() => this.writePackOnly(this.project));
			// Salvar (Ctrl+S) grava no próprio arquivo. Um .bbmodel com modificadores (ou outra coisa que só o
			// .abmodel guarda) não é sobrescrito: o Ctrl+S pede onde criar o .abmodel (ao lado, mesmo nome) e o
			// projeto passa a ser ele. Salvar como grava .abmodel; outra cópia .bbmodel, por "Exportar .bbmodel".
			if ((mode === 'save' || mode === 'autosave') && (/\.abmodel$/i.test(current) || this.savesDirect())) target = current;
			else if (mode === 'autosave') return false;
			else if (mode === 'export_bbmodel') target = await bridge.saveDialog(base + '.bbmodel', 'bbmodel');
			else {
				if (geo) this.flash('Os arquivos do Bedrock não guardam: ' + this.onlyOutsidePack().join(', ') + '. Salve como .abmodel para não perder.', 'info');
				else if (mode === 'save' && /\.bbmodel$/i.test(current)) this.flash('O .bbmodel não guarda: ' + this.onlyInAbmodel().join(', ') + '. Salve como .abmodel para não perder (ou use Exportar .bbmodel).', 'info');
				target = await bridge.saveDialog(base + '.abmodel', 'abmodel');
			}
			if (target && (mode === 'save_as' || target !== current) && mode !== 'export_bbmodel' && !/\.abmodel$/i.test(target)) target = target.replace(/(\.(bbmodel|json))?$/i, '') + '.abmodel';
			if (!target) return false;
			const kind = /\.bbmodel$/i.test(target) ? 'bbmodel' : 'abmodel';
			return this.exclusiveSave(() => this.writeProject(mode, target, kind));
		},
		async writeProject(mode, target, kind) {
			const project = this.project;
			if (!project) return false;
			const slow = mode === 'autosave' ? 0 : setTimeout(() => this.flash('Salvando…', 'info'), 250);
			try {
				const frozen = this.frozenProject();
				const { animations, baked } = await this.bakedAnimationsForExport(frozen);
				// Ctrl+S também atualiza os arquivos do resource pack (o automático e o Salvar como, não)
				const pack = mode === 'save' ? await this.writePackFiles(project, frozen, animations) : { done: [], problems: [] };
				const sent = projectContent(frozen);
				const out = animations.map(a => ({ ...a }));
				this.packFields(project, frozen, out, target);
				const content = serializeProject(frozen, out, kind);
				const saved = await bridge.saveFile(target, content);
				// Exportar .bbmodel não troca o arquivo do projeto; salvar/salvar como sim
				if (mode !== 'export_bbmodel') {
					// No mesmo .bbmodel, o nome do modelo (que pode ser outro que o do arquivo) fica como está
					if (kind === 'bbmodel') this.project.savedDirect = saved.path;
					else this.project.name = saved.name.replace(/\.(abmodel|bbmodel)$/i, '');
					this.project.path = saved.path;
					const tab = this.tabs[this.activeTab];
					if (tab) tab.name = this.project.name;
					savedContent.set(project, sent);
					this.rememberGeoPath(project);
				}
				clearTimeout(slow);
				if (mode !== 'autosave') this.styleAfterSave(saved.path);
				if (mode === 'autosave') {
					const d = new Date();
					this.lastAutosave = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
					return true;
				}
				const allMods = frozen.animations.flatMap(a => a.modifiers || []);
				const enabled = allMods.filter(m => m.enabled).length;
				if (kind === 'abmodel') this.flash('Projeto salvo em ' + saved.name + ' (com ' + allMods.length + ' modificador(es) editáveis, nas animações).' + this.packNote(pack), 'info');
				else this.flash('Salvo em ' + saved.name + (enabled ? ': ' + enabled + ' modificador(es) cozinhados (' + baked + ' keyframes). Os modificadores não ficam no .bbmodel; para continuar editando, salve também como .abmodel.' : '.') + this.packNote(pack), 'info');
				return true;
			} catch (err) {
				clearTimeout(slow);
				console.error(err);
				this.flash((mode === 'autosave' ? 'Erro no salvamento automático: ' : 'Erro ao salvar: ') + (err.message || err));
				return false;
			}
		},
		// Importa um .animation.json do Bedrock no projeto aberto. Animações com o mesmo nome são
		// substituídas (Ctrl+Z desfaz). Os bones são ligados pelo nome.
		importBedrockAnimations(file) {
			if (!this.project) { this.error = 'Abra primeiro o modelo (.geo.json, .bbmodel ou .abmodel) e depois as animações.'; return; }
			const { animations, missingBones } = parseBedrockAnimations(file.json, this.project);
			const withBones = animations.filter(a => a.animators.length);
			if (!withBones.length) {
				this.flash(animations.length ? 'Nenhuma animação de ' + file.name + ' usa bones deste modelo.' : file.name + ' não tem animações.');
				return;
			}
			this.playing = false;
			this.pushUndo();
			let replaced = 0;
			for (const anim of withBones) {
				const i = this.project.animations.findIndex(a => a.name === anim.name);
				if (file.path) anim.path = resolvePath(null, file.path) || undefined;
				anim.modifiers = i >= 0 ? (this.project.animations[i].modifiers || []) : this.inheritedIK(true);
				if (i >= 0) { this.project.animations.splice(i, 1, anim); replaced++; } else this.project.animations.push(anim);
			}
			this.selectAnimation(this.project.animations.findIndex(a => a.name === withBones[0].name));
			this.flash(withBones.length + ' animação(ões) importada(s) de ' + file.name + (replaced ? ' (' + replaced + ' substituída(s))' : '') +
				(missingBones.length ? '. Bones que não existem no modelo foram ignorados: ' + missingBones.slice(0, 5).join(', ') + (missingBones.length > 5 ? '…' : '') : '') + '.', 'info');
		},
		// Exporta todas as animações (com os modificadores cozinhados) para um .animation.json do Bedrock
		async exportBedrockAnimations() {
			if (!this.project || !this.project.animations.length) { this.flash('Não há animações para exportar.'); return; }
			this.playing = false;
			const current = this.project.path || '';
			const base = current ? current.replace(/(\.geo)?\.(abmodel|bbmodel|json)$/i, '') : this.project.name;
			const target = await bridge.saveDialog(base + '.animation.json', 'animation');
			if (!target) return;
			await this.exclusiveSave(async () => { try {
				const exported = await this.bakedAnimationsForExport();
				const animations = JSON.parse(JSON.stringify(exported.animations)), baked = exported.baked; // cópia: o Bézier vira linear só no arquivo
				const bez = bakeBezierForBedrock(animations);
				const { content, warnings } = toBedrockAnimationFile(this.project, animations);
				if (bez) warnings.push(bez + ' trecho(s) Bézier convertidos em keyframes lineares (o Bedrock não tem Bézier).');
				const saved = await bridge.saveFile(target, content);
				// As que não tinham arquivo passam a ser atualizadas neste pelo Ctrl+S
				const file = resolvePath(null, saved.path), pack = this.packOf(this.project);
				for (const a of this.project.animations) {
					if (!a.path) a.path = file;
					if (samePath(a.path, file)) pack.anims.set(a.uuid, { sig: packSig(a), name: a.name, path: file });
				}
				this.flash(animations.length + ' animação(ões) exportada(s) em ' + saved.name + (baked ? ' (' + baked + ' keyframes cozinhados dos modificadores)' : '') + '.' + (warnings.length ? ' ' + warnings.join(' ') : ''), 'info');
			} catch (err) {
				console.error(err);
				this.flash('Erro ao exportar: ' + (err.message || err));
			} });
		},
		// .png arrastado: vira a textura do modelo (a que está faltando, ou a primeira)
		async applyDroppedTexture(file) {
			if (!this.project) { this.error = 'Abra um modelo antes de arrastar a textura.'; return; }
			const img = await bridge.readDroppedImage(file);
			await this.whenSaved();
			if (!img || !this.project) return;
			const tex = this.project.textures.find(t => t.missing) || this.project.textures[0];
			if (!tex) { this.flash('Este modelo não usa texturas.'); return; }
			tex.dataUrl = img.dataUrl;
			tex.name = img.name;
			tex.missing = false;
			this.project.warnings = this.project.warnings.filter(w => !/^Textura não encontrada/.test(w));
			const camera = viewport.getCameraState ? viewport.getCameraState() : null;
			await viewport.loadProject(this.project, { frame: false });
			if (camera) viewport.setCameraState(camera);
			this.refreshPose();
			viewport.select(this.selection);
			this.attachGizmo();
			this.flash('Textura ' + img.name + ' aplicada. Ela vai junto ao salvar .bbmodel/.abmodel.', 'info');
		},
		curveRotationAt(boneUuid, time) {
			const track = prepared && prepared.tracks.find(t => t.target === boneUuid);
			return track ? sampleChannel(track.channels.rotation, time) : null;
		},
		selectKeyframeColumn() {
			if (!this.animation) return;
			const t = this.snapTime(this.time);
			const ids = [];
			for (const { kf } of this.visibleKeyframes()) if (Math.abs(kf.time - t) < 1e-4) ids.push(kf.uuid);
			this.selectedKeyframes = ids;
			if (!ids.length) this.flash('Nenhum keyframe neste tempo nos elementos visíveis da timeline.');
		},
		onGizmoStart() {
			this.playing = false;
			this.pushUndo((viewport.gizmo.mode === 'translate' ? 'Mover ' : viewport.gizmo.mode === 'scale' ? 'Redimensionar ' : 'Girar ') + (this.boneNames[this.selectedBone] || 'objeto'));
			this.freezeModifiers();
			// Guarda a pose inicial de todos os bones selecionados (para aplicar o mesmo ajuste neles)
			this.lastGizmoRotation = null;
			this.lastGizmoAdjust = null;
			// Keyframes selecionados (com valores de início) para a edição somada em vários tempos
			this.gizmoKeyframes = this.selectedKeyframeObjects.map(({ kf, animator }) => {
				const dp = kf.dataPoints[0] || {};
				return { kf, bone: animator.target, values: [dp.x, dp.y, dp.z] };
			}).filter(e => e.values.every(v => isMolangText(v) || Number.isFinite(Number(v))));
			this.multiNotified = false;
			this.gizmoStartValues = new Map(this.selectedBones.map(bone => {
				const obj = viewport.objectsByUuid.get(bone);
				return [bone, { rotation: this.poseValues(obj, 'rotation'), position: this.poseValues(obj, 'position'), scale: this.poseValues(obj, 'scale'), local: obj.position.clone() }];
			}));
			// Bones finais de IK: guardam a posição de início deles e do alvo (mover o bone = mover o alvo)
			viewport.modelRoot.updateMatrixWorld(true);
			this.gizmoIK = new Map();
			for (const bone of this.selectedBones) {
				const mod = this.ikModOfEnd(bone);
				const tgt = mod && viewport.objectsByUuid.get(mod.target);
				if (!tgt) continue;
				this.gizmoIK.set(bone, { mod, target: tgt.getWorldPosition(new THREE.Vector3()) });
			}
			this.captureCarry();
		},
		// Alt + mover/girar um pai: alvo e pole dos IK/Look At dos bones filhos acompanham.
		// Guarda a posição de início dos alvos e a matriz (só keyframes, sem modificadores) dos bones movidos.
		captureCarry() {
			this.gizmoCarry = null;
			const sel = this.selectedBones.map(b => viewport.objectsByUuid.get(b)).filter(Boolean);
			if (!sel.length) return;
			const items = new Map(), ends = new Map();
			for (const mod of this.modifiers) {
				if ((mod.type !== 'ik' && mod.type !== 'lookat') || mod.enabled === false) continue;
				const end = viewport.objectsByUuid.get(mod.bone);
				if (!end) continue;
				let owner = null;
				for (let p = end.parent; p && !owner; p = p.parent) if (sel.includes(p)) owner = p.userData.uuid;
				if (!owner) { const above = inputBones(viewport, mod.bone); const s = sel.find(o => o !== end && above.has(o.userData.uuid)); if (s) owner = s.userData.uuid; } // falso parente
				if (!owner) continue;
				// Mão/pé solto do giro dos pais: com Alt ele vai junto, então ganha keyframe de rotação
				if (endIsFree(mod) && !sel.includes(end)) ends.set(mod.bone, { owner, mod, world: end.getWorldQuaternion(new THREE.Quaternion()), value: (this.curveRotationAt(mod.bone, this.time) || [0, 0, 0]).slice(), written: false });
				for (const id of [mod.target, mod.poleTarget]) {
					const loc = id && viewport.objectsByUuid.get(id);
					if (loc && !items.has(id)) items.set(id, { owner, world: loc.getWorldPosition(new THREE.Vector3()) });
				}
			}
			if (!items.size) return;
			const owners = new Set([...items.values()].map(i => i.owner));
			this.gizmoCarry = { items, ends, owners, start: this.rawBoneMatrices(owners) };
			if (prepared) applyAnimation(prepared, this.time, viewport);
		},
		// Matriz no mundo dos bones só com os keyframes (o IK não entra: é ele que vai seguir o alvo)
		rawBoneMatrices(uuids) {
			if (this.animation) {
				const p = prepareAnimation(this.animation, this.project.invertAnimationAxes);
				p.rotationMode = this.rotationMode;
				const afterPose = viewport.afterPose;
				viewport.afterPose = null;
				try { applyAnimation(p, this.time, viewport); } finally { viewport.afterPose = afterPose; }
			}
			viewport.modelRoot.updateMatrixWorld(true);
			return new Map([...uuids].map(b => [b, viewport.objectsByUuid.get(b).matrixWorld.clone()]));
		},
		// Grava a posição dos alvos/poles levados junto (Alt) no tempo atual
		carryLocators(edits) {
			const c = this.gizmoCarry;
			const now = this.rawBoneMatrices(c.owners);
			for (const [id, item] of c.items) {
				const loc = viewport.objectsByUuid.get(id);
				if (!loc) continue;
				const m = now.get(item.owner).clone().multiply(c.start.get(item.owner).clone().invert());
				loc.parent.updateWorldMatrix(true, false);
				loc.position.copy(loc.parent.worldToLocal(item.world.clone().applyMatrix4(m)));
				edits.push({ bone: id, kf: this.setKeyframe(id, 'position', this.time, this.poseValues(loc, 'position').map(round)) });
			}
			const inv = this.project.invertAnimationAxes ? -1 : 1, rot = (m) => { const q = new THREE.Quaternion(); m.decompose(new THREE.Vector3(), q, new THREE.Vector3()); return q; };
			for (const [bone, e] of c.ends) {
				const turn = rot(now.get(e.owner)).multiply(rot(c.start.get(e.owner)).invert());
				if (!e.written && turn.angleTo(new THREE.Quaternion()) < 1e-3) continue; // só andou: a rotação não muda
				const influence = Math.max(0, Math.min(1, paramAt(viewport, e.mod, 'influence', this.time, 1)));
				turn.copy(new THREE.Quaternion().slerp(turn, influence)); // o resto já vem dos pais
				const base = viewport.objectsByUuid.get(bone).userData.baseRotation;
				const local = rotationToQuat(e.value, base, inv, new THREE.Quaternion()).multiply(e.world.clone().invert()).multiply(turn).multiply(e.world);
				e.last = quatToRotation(local, base, inv, e.last || e.value).map(round);
				e.written = true;
				edits.push({ bone, kf: this.setKeyframe(bone, 'rotation', this.time, e.last) });
			}
		},
		// Modificador ativo que sobrescreve a rotação deste bone (física, cadeia do IK): o giro vira Ajuste
		adjustOwner(bone) {
			if (!viewport) return null;
			return this.modifiers.find(m => m.enabled && !(SIM_TYPES.has(m.type) && m.gizmoBase) && adjustableBones(viewport, m).includes(bone)) || null;
		},
		// Giro de um bone controlado por modificador: grava a diferença entre o resultado do
		// modificador e a rotação do gizmo no canal Ajuste (aplicado por cima, sem saltos)
		writeAdjust(obj, boneUuid) {
			const pre = obj.userData.preAdjust;
			if (!pre) return false;
			const inv = this.project.invertAnimationAxes ? -1 : 1;
			const dq = pre.clone().invert().multiply(obj.quaternion);
			const ref = this.lastGizmoAdjust || (viewport.adjustValues && viewport.adjustValues.get(boneUuid)) || [0, 0, 0];
			const values = quatToRotation(dq, ZERO_EULER, inv, ref).map(round);
			this.lastGizmoAdjust = values;
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			const edits = [{ bone: boneUuid, kf: this.setKeyframe(boneUuid, 'adjust', this.time, values) }];
			this.applyMirror(edits);
			this.selectedKeyframes = edits.map(e => e.kf.uuid);
			this.ensureTimelineBone(boneUuid);
			if (!this.adjustNotified) {
				this.adjustNotified = true;
				this.flash('Bone controlado por modificador: o giro vai para o canal Ajuste (por cima do resultado). Na física, para mudar a pose base que a simulação segue, marque "Girar edita a pose base" no modificador.', 'info');
			}
			this.refreshPose();
			return true;
		},
		// Modificador IK ativo cujo bone final é este
		ikModOfEnd(bone) {
			return this.modifiers.find(m => m.type === 'ik' && m.enabled !== false && m.bone === bone && m.target) || null;
		},
		// Bone final do IK movido: em vez de gravar posição no bone, move o alvo (esfera) junto
		moveIKTarget(obj, info) {
			const start = this.gizmoStartValues.get(obj.userData.uuid);
			const parent = obj.parent;
			parent.updateWorldMatrix(true, false);
			// O gizmo calcula a posição local no espaço do pai ATUAL: desfaz isso para ter o deslocamento no mundo
			const delta = parent.localToWorld(obj.position.clone()).sub(parent.localToWorld(start.local.clone()));
			const tgt = viewport.objectsByUuid.get(info.mod.target);
			tgt.parent.updateWorldMatrix(true, false);
			tgt.position.copy(tgt.parent.worldToLocal(info.target.clone().add(delta)));
			const values = this.poseValues(tgt, 'position');
			const edits = [{ bone: info.mod.target, kf: this.setKeyframe(info.mod.target, 'position', this.time, values) }];
			this.applyMirror(edits);
			this.selectedKeyframes = edits.map(e => e.kf.uuid);
			this.refreshPose();
		},
		// Bone final do IK girado: o IK muda o pai (e a dobra segue o giro do pé), então o valor local
		// ingênuo erra a rotação. Corrige o keyframe até a rotação no mundo bater com a do gizmo.
		fitIKEndRotation(obj, boneUuid, values, edits) {
			const inv = this.project.invertAnimationAxes ? -1 : 1;
			const base = obj.userData.baseRotation;
			const W = obj.getWorldQuaternion(new THREE.Quaternion());
			const kf = edits[0].kf;
			const time = this.time;
			const original = kf.dataPoints[0]; // com o Molang, se tiver
			// Rotação do bone no mundo depois do IK, para um valor de keyframe (só pose, sem refazer a física)
			const evalWorld = (vals) => {
				kf.dataPoints = [{ x: vals[0], y: vals[1], z: vals[2] }];
				const p = prepareAnimation(this.animation, this.project.invertAnimationAxes);
				p.rotationMode = this.rotationMode;
				applyAnimation(p, time, viewport);
				return viewport.objectsByUuid.get(boneUuid).getWorldQuaternion(new THREE.Quaternion());
			};
			// log/exp de rotações (vetor eixo·ângulo no mundo)
			const qlog = (q) => { if (q.w < 0) q = new THREE.Quaternion(-q.x, -q.y, -q.z, -q.w); const sn = Math.hypot(q.x, q.y, q.z); if (sn < 1e-9) return [0, 0, 0]; const ang = 2 * Math.atan2(sn, q.w); return [q.x / sn * ang, q.y / sn * ang, q.z / sn * ang]; };
			const qexp = (v) => { const ang = Math.hypot(v[0], v[1], v[2]); return ang < 1e-12 ? new THREE.Quaternion() : new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(v[0] / ang, v[1] / ang, v[2] / ang), ang); };
			const err = (A) => qlog(W.clone().multiply(A.clone().invert()));
			// Gira o bone δ no mundo, mantendo o pai como está: L' = L·A⁻¹·exp(δ)·A
			const turned = (vals, A, d) => {
				const L = rotationToQuat(vals, base, inv, new THREE.Quaternion());
				L.multiply(A.clone().invert()).multiply(qexp(d)).multiply(A).normalize();
				return quatToRotation(L, base, inv, vals).map(round);
			};
			const solve3 = (J, e) => {
				const m = new THREE.Matrix3().set(J[0][0], J[0][1], J[0][2], J[1][0], J[1][1], J[1][2], J[2][0], J[2][1], J[2][2]);
				if (Math.abs(m.determinant()) < 1e-6) return e.slice();
				const r = new THREE.Vector3(...e).applyMatrix3(m.invert());
				return [r.x, r.y, r.z];
			};
			let A = evalWorld(values);
			let e = err(A);
			let best = { n: Math.hypot(...e), values: values.slice() };
			if (best.n > 1e-4) {
				// Jacobiano: quanto a rotação final muda quando o bone gira um pouco em cada eixo do mundo
				// (a dobra do IK acompanha o giro do bone final, então o efeito pode ser maior que 1)
				const h = 0.02;
				const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
				for (let c = 0; c < 3; c++) {
					const d = [0, 0, 0]; d[c] = h;
					const Ac = evalWorld(turned(values, A, d));
					const g = qlog(Ac.clone().multiply(A.clone().invert()));
					for (let r = 0; r < 3; r++) J[r][c] = g[r] / h;
				}
				for (let it = 0; it < 8 && best.n > 1e-4; it++) {
					const d = solve3(J, e);
					let step = 1, tried = 0, next, An, en;
					do {
						next = turned(values, A, d.map(v => v * step));
						An = evalWorld(next);
						en = err(An);
						step *= 0.5;
					} while (Math.hypot(...en) > best.n && ++tried < 5);
					if (Math.hypot(...en) >= best.n) break;
					// Atualização de Broyden do Jacobiano com o passo real
					const dd = d.map(v => v * step * 2), dg = qlog(An.clone().multiply(A.clone().invert()));
					const Jd = J.map(row => row[0] * dd[0] + row[1] * dd[1] + row[2] * dd[2]);
					const nn = dd[0] * dd[0] + dd[1] * dd[1] + dd[2] * dd[2];
					if (nn > 1e-12) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) J[r][c] += (dg[r] - Jd[r]) * dd[c] / nn;
					values = next; A = An; e = en;
					best = { n: Math.hypot(...e), values: values.slice() };
				}
			}
			kf.dataPoints = [pointWithValues(original, best.values, this.molangCtx(kf.time))];
			this.applyMirror(edits);
			this.refreshPose();
			return best.values;
		},
		// Converte a transformação atual do bone em valores de keyframe no tempo atual
		onGizmoChange(obj, mode) {
			if (mode === 'scale') { this.onGizmoScale(obj); return; }
			const boneUuid = obj.userData.uuid;
			const channel = mode === 'rotate' ? 'rotation' : 'position';
			// O snap já foi aplicado ao arraste no viewport (ângulo / deslocamento no eixo do gizmo).
			// Rotação: cada passo do arraste continua o anterior (sem saltos na representação Euler).
			if (channel === 'rotation' && this.adjustOwner(boneUuid) && !(viewport.physicsSuspended && viewport.physicsSuspended.size) && this.writeAdjust(obj, boneUuid)) return;
			const ikInfo = this.gizmoIK && this.gizmoIK.get(boneUuid);
			if (ikInfo && channel === 'position' && this.selectedBones.length === 1) {
				this.ensureAnimation();
				this.time = this.snapTime(this.time);
				this.moveIKTarget(obj, ikInfo);
				return;
			}
			const startRot = this.gizmoStartValues && this.gizmoStartValues.get(boneUuid);
			const ref = channel === 'rotation' ? (this.lastGizmoRotation || (startRot && startRot.rotation)) : null;
			const values = this.poseValues(obj, channel, ref);
			if (channel === 'rotation') this.lastGizmoRotation = values;
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			// Vários keyframes selecionados (em tempos diferentes): o giro/movimento é SOMADO a cada um
			const multi = (this.gizmoKeyframes || []).filter(e => e.kf.channel === channel);
			const startOwn = this.gizmoStartValues && this.gizmoStartValues.get(boneUuid);
			if (startOwn && new Set(multi.map(e => Math.round(e.kf.time * 1000))).size > 1) {
				const delta = values.map((v, i) => v - startOwn[channel][i]);
				for (const e of multi) e.kf.dataPoints = [{ x: addToValue(e.values[0], delta[0]), y: addToValue(e.values[1], delta[1]), z: addToValue(e.values[2], delta[2]) }];
				if (!this.multiNotified) {
					this.multiNotified = true;
					this.flash('Somando ' + (channel === 'rotation' ? 'a rotação' : 'o movimento') + ' em ' + multi.length + ' keyframes selecionados.', 'info');
				}
				this.refreshPose();
				return;
			}
			const edits = [{ bone: boneUuid, kf: this.setKeyframe(boneUuid, channel, this.time, values) }];
			// Os outros bones selecionados recebem o mesmo deslocamento
			const starts = this.gizmoStartValues;
			const primaryStart = starts && starts.get(boneUuid);
			if (primaryStart) {
				const delta = values.map((v, i) => v - primaryStart[channel][i]);
				for (const [bone, start] of starts) {
					if (bone === boneUuid) continue;
					edits.push({ bone, kf: this.setKeyframe(bone, channel, this.time, start[channel].map((v, i) => v + delta[i])) });
				}
			}
			if (ikInfo && channel === 'rotation' && edits.length === 1) {
				this.lastGizmoRotation = this.fitIKEndRotation(obj, boneUuid, values, edits);
				this.selectedKeyframes = edits.map(e => e.kf.uuid);
				return;
			}
			if (altHeld && this.gizmoCarry) this.carryLocators(edits);
			this.applyMirror(edits);
			this.selectedKeyframes = edits.map(e => e.kf.uuid);
			this.refreshPose();
		},
		// Redimensionar: obj.scale traz o fator do arraste (ver setupGizmo). Cada bone selecionado é
		// multiplicado pelo mesmo fator, mantendo as proporções; quem está em 0 cresce a partir do 0.
		onGizmoScale(obj) {
			if (this.selectedLocator) {
				this.refreshPose();
				if (!this.multiNotified) { this.multiNotified = true; this.flash('Alvos e poles não têm escala. Selecione um bone.'); }
				return;
			}
			const factor = [obj.scale.x, obj.scale.y, obj.scale.z];
			const scaled = (start) => start.map((v, i) => Math.round(Math.max(0, Math.abs(v) < 1e-4 ? factor[i] - 1 : v * Math.max(0, factor[i])) * 100) / 100);
			this.ensureAnimation();
			this.time = this.snapTime(this.time);
			// Vários keyframes de escala selecionados, em tempos diferentes: o fator vale para todos
			const multi = (this.gizmoKeyframes || []).filter(e => e.kf.channel === 'scale');
			if (new Set(multi.map(e => Math.round(e.kf.time * 1000))).size > 1) {
				for (const e of multi) {
					const ctx = this.molangCtx(e.kf.time), [x, y, z] = e.values;
					e.kf.dataPoints = [pointWithValues({ x, y, z }, scaled(e.values.map(v => (isMolangText(v) ? evalMolang(v, ctx) : Number(v)))), ctx)];
				}
				if (!this.multiNotified) { this.multiNotified = true; this.flash('Redimensionando ' + multi.length + ' keyframes selecionados.', 'info'); }
				this.refreshPose();
				return;
			}
			const edits = [...this.gizmoStartValues].map(([bone, start]) => ({ bone, kf: this.setKeyframe(bone, 'scale', this.time, scaled(start.scale)) }));
			if (altHeld && this.gizmoCarry && [...this.gizmoStartValues.values()].every(s => s.scale.every(v => v > 1e-4))) this.carryLocators(edits);
			this.applyMirror(edits);
			this.selectedKeyframes = edits.map(e => e.kf.uuid);
			this.refreshPose();
		},
		selectKeyframe(kfUuid, additive) {
			if (!kfUuid) { this.selectedKeyframes = []; return; }
			if (additive) {
				this.selectedKeyframes = this.selectedKeyframes.includes(kfUuid)
					? this.selectedKeyframes.filter(id => id !== kfUuid)
					: [...this.selectedKeyframes, kfUuid];
			} else {
				this.selectedKeyframes = [kfUuid];
			}
		},
		selectBone(boneUuid, event) {
			const mod = this.modifiers.find(m => m.uuid === boneUuid);
			if (mod) { this.select(mod.bone); return; }
			this.selectNode(boneUuid, event);
		},
		// Caixa de seleção da timeline (Ctrl/Shift soma à seleção existente)
		boxSelectKeyframes(ids, additive) {
			if (!this.boxBase) this.boxBase = additive ? this.selectedKeyframes.slice() : [];
			const set = new Set(this.boxBase);
			const visible = new Set(this.visibleKeyframes().map(e => e.kf.uuid));
			ids.forEach(id => { if (visible.has(id)) set.add(id); });
			this.selectedKeyframes = [...set];
		},
		onKeyframeDragStart() {
			this.pushUndo('Mover ' + this.selectedKeyframes.length + ' keyframe(s)');
			this.freezeModifiers();
			dragStartTimes = new Map(this.selectedKeyframeObjects.map(({ kf }) => [kf, kf.time]));
		},
		onKeyframeDrag(dt, anchor) {
			if (!dragStartTimes) return;
			let minStart = Infinity;
			for (const t of dragStartTimes.values()) minStart = Math.min(minStart, t);
			const delta = Math.max(dt, -minStart);
			for (const [kf, start] of dragStartTimes) kf.time = round(this.snapTime(start + delta));
			const end = Math.max(...[...dragStartTimes.keys()].map(k => k.time));
			if (end > this.animation.length) this.animation.length = round(end);
			if (anchor) this.time = anchor.time;
			this.refreshPose();
		},
		// Ctrl + arrastar: estica/encolhe no tempo os keyframes selecionados. O ponto fixo é o keyframe
		// selecionado mais distante do que está sendo arrastado (ou o cursor, se todos estão no mesmo tempo).
		onKeyframeScale(dt, anchor) {
			if (!dragStartTimes || !anchor || !dragStartTimes.has(anchor)) return;
			const a0 = dragStartTimes.get(anchor);
			let pivot = a0;
			for (const t of dragStartTimes.values()) if (Math.abs(t - a0) > Math.abs(pivot - a0)) pivot = t;
			if (Math.abs(pivot - a0) < 1e-6) pivot = this.time;
			if (Math.abs(pivot - a0) < 1e-6) return;
			const factor = Math.max(0.05, (a0 + dt - pivot) / (a0 - pivot));
			for (const [kf, start] of dragStartTimes) kf.time = round(this.snapTime(Math.max(0, pivot + (start - pivot) * factor)));
			const end = Math.max(...[...dragStartTimes.keys()].map(k => k.time));
			if (end > this.animation.length) this.animation.length = round(end);
			this.time = anchor.time;
			if (!this.scaleNotified) { this.scaleNotified = true; this.flash('Esticando/encolhendo os keyframes selecionados (ponto fixo: o keyframe mais distante).', 'info'); }
			this.refreshPose();
		},
		onKeyframeDragEnd() {
			// Remove duplicatas (mesmo canal e tempo): o keyframe arrastado prevalece
			if (dragStartTimes) {
				for (const animator of this.animation.animators) {
					if (mirrorBase && mirrorBase.out.has(animator.target)) continue; // refeito pelo espelho, em refreshPose
					const moved = animator.keyframes.filter(k => dragStartTimes.has(k));
					animator.keyframes = animator.keyframes.filter(k => dragStartTimes.has(k) ||
						!moved.some(m => m.channel === k.channel && Math.abs(m.time - k.time) < 1e-4));
					// Encolher pode juntar dois keyframes movidos no mesmo tempo: fica um só
					const seen = new Set();
					animator.keyframes = animator.keyframes.filter(k => {
						const key = k.channel + '@' + Math.round(k.time * 10000);
						if (seen.has(key)) return false;
						seen.add(key);
						return true;
					});
				}
			}
			this.scaleNotified = false;
			dragStartTimes = null;
			if (viewport) viewport.physicsFrozen = null; // recalcula a física uma vez, ao soltar
			this.refreshPose();
		},
		deleteKeyframes() {
			const list = this.selectedKeyframeObjects;
			if (!list.length) return;
			this.pushUndo();
			const deleted = new Set(list.map(({ animator }) => animator.target));
			for (const { kf, animator } of list) {
				animator.keyframes.splice(animator.keyframes.indexOf(kf), 1);
				// Remove também o keyframe espelhado (mesmo canal e tempo) do bone do outro lado
				const other = this.autoMirror && !mirrorBase && this.mirrorBoneOf(animator.target);
				if (other && !deleted.has(other)) {
					const oa = this.getAnimator(other, false);
					const i = oa ? oa.keyframes.findIndex(k => k.channel === kf.channel && Math.abs(k.time - kf.time) < 1e-4) : -1;
					if (i >= 0) oa.keyframes.splice(i, 1);
				}
			}
			this.selectedKeyframes = [];
			this.refreshPose();
		},
		editKeyframeValue(axis, value) {
			const info = this.keyframeInfo;
			if (!info) return;
			this.pushUndo();
			const num = Number(value);
			const v = value.trim() !== '' && Number.isFinite(num) ? num : value;
			info.kf.dataPoints = info.kf.dataPoints.map(dp => Object.assign({}, dp, { [axis]: v }));
			this.applyMirror([{ bone: info.animator.target, kf: info.kf }]);
			this.refreshPose();
		},
		editKeyframeTime(value) {
			const info = this.keyframeInfo;
			const t = Number(value);
			if (!info || !Number.isFinite(t)) return;
			this.pushUndo();
			const snapped = this.snapTime(t);
			if (info.animator.keyframes.some(k => k !== info.kf && k.channel === info.kf.channel && Math.abs(k.time - snapped) < 1e-4)) {
				this.flash('Já existe um keyframe desse canal neste tempo.');
				return;
			}
			info.kf.time = snapped;
			if (snapped > this.animation.length) this.animation.length = round(snapped);
			this.time = snapped;
			this.refreshPose();
		},
		// Dropdown da barra da timeline: com keyframes selecionados muda a interpolação deles; sem
		// seleção, escolhe a interpolação dos keyframes novos
		setInterpolation(value) {
			if (this.selectedKeyframeObjects.length) { this.editKeyframeInterpolation(value); return; }
			this.defaultInterpolation = value;
			this.flash('Keyframes novos: interpolação ' + ({ linear: 'linear', catmullrom: 'suave (catmull-rom)', step: 'degrau', bezier: 'Bézier' })[value], 'info');
		},
		editKeyframeInterpolation(value) {
			const list = this.selectedKeyframeObjects;
			if (!list.length) return;
			this.pushUndo();
			for (const { kf } of list) kf.interpolation = value;
			this.refreshPose();
		},
		editAnimation(field, value) {
			if (!this.animation) return;
			this.pushUndo();
			if (field === 'length' || field === 'snapping') {
				const n = Number(value);
				if (!Number.isFinite(n) || n < 0) return;
				this.animation[field] = field === 'snapping' ? Math.max(1, Math.round(n)) : n;
			} else {
				this.animation[field] = value;
			}
			this.refreshPose();
		},
		// Eixos que a ferramenta Molang pode preencher (parâmetro de modificador: só o valor)
		molangAxesFor(list) {
			return list.length && list.every(({ kf }) => kf.channel.startsWith('param:')) ? ['x'] : ['x', 'y', 'z'];
		},
		molangErrorOf(text) {
			if (!isMolangText(text)) return '';
			const c = compileMolang(text);
			return c.error ? 'Erro: ' + c.error : '';
		},
		molangTitle(value) {
			if (!isMolangText(value)) return '';
			const c = compileMolang(value);
			if (c.error) return 'Molang com erro: ' + c.error;
			void this.poseTick;
			return 'Molang = ' + round(evalMolang(value, this.molangCtx(this.time))) + ' agora (' + this.time.toFixed(2) + 's)';
		},
		// Escreve a expressão no eixo de todos os keyframes selecionados
		applyMolang(axis) {
			const list = this.selectedKeyframeObjects;
			const text = (this.molangExpr || '').trim();
			if (!list.length || !text || this.molangErrorOf(text)) return;
			this.pushUndo();
			const num = Number(text);
			const value = Number.isFinite(num) ? num : text;
			for (const { kf } of list) kf.dataPoints = kf.dataPoints.map(dp => Object.assign({}, dp, { [axis]: value }));
			this.refreshPose();
			this.flash('Molang aplicado em ' + axis.toUpperCase() + ' de ' + list.length + ' keyframe(s). O valor é recalculado a cada quadro.', 'info');
		},
		dataPointValue(axis) {
			const dp = this.keyframeInfo && this.keyframeInfo.kf.dataPoints[0];
			return dp ? dp[axis] : '';
		},

		// ---------------- Desfazer / refazer ----------------
		snapshot() {
			return JSON.stringify({ animations: this.project.animations, active: this.activeAnimation, bones: this.timelineBones, hitboxes: this.project.hitboxes || {}, controls: this.project.controls || {}, model: this.project.modelRev || 0 });
		},
		// Remove o último passo de desfazer se nada mudou (ex.: clique no gizmo sem arrastar)
		dropEmptyUndo() {
			if (undoStack.length && undoStack[undoStack.length - 1] === this.snapshot()) {
				undoStack.pop();
				undoLabels.pop();
				this.updateUndoState();
			}
		},
		pushUndo(label) {
			if (!this.project) return;
			undoStack.push(this.snapshot());
			undoLabels.push({ label: label || undoHint || this.guessUndoLabel(), time: Date.now() });
			if (undoStack.length > 100) { undoStack.shift(); undoLabels.shift(); }
			redoStack = [];
			redoLabels = [];
			this.updateUndoState();
			this.markMirror();
			this.markLoop();
		},
		restore(state) {
			mirrorBase = loopBase = null;
			const data = JSON.parse(state);
			this.project.animations = data.animations;
			// Modelo: por revisão no histórico; inteiro na recuperação e na recarga ao vivo
			const model = data.modelData ? [{ ...this.project.source, ...data.modelData }] : data.model !== undefined && data.model !== (this.project.modelRev || 0) ? [null, data.model] : null;
			this.activeAnimation = Math.min(data.active, data.animations.length - 1);
			this.timelineBones = data.bones || [];
			if (data.hitboxes) this.project.hitboxes = data.hitboxes;
			if (data.controls) this.project.controls = data.controls;
			this.syncHitboxes();
			this.syncControls();
			if (model) this.setModelSource(...model);
			// Objetos novos: bindModifiers (em refreshPose) recria alvos/poles da animação ativa
			const valid = new Set();
			if (this.animation) for (const a of this.animation.animators) for (const k of a.keyframes) valid.add(k.uuid);
			this.selectedKeyframes = this.selectedKeyframes.filter(id => valid.has(id));
			this.refreshPose();
		},
		undo() {
			if (!this.project || !undoStack.length) return;
			redoStack.push(this.snapshot());
			redoLabels.push(undoLabels.pop() || { label: 'Edição', time: Date.now() });
			this.restore(undoStack.pop());
			this.updateUndoState();
		},
		redo() {
			if (!this.project || !redoStack.length) return;
			undoStack.push(this.snapshot());
			undoLabels.push(redoLabels.pop() || { label: 'Edição', time: Date.now() });
			this.restore(redoStack.pop());
			this.updateUndoState();
		},
		updateUndoState() {
			this.canUndo = undoStack.length > 0;
			this.canRedo = redoStack.length > 0;
			this.historyTick++;
		},
		// Nome do passo quando a ação não deu um: o que está sendo editado
		guessUndoLabel() {
			if (this.grabbing) return 'Mover (G) ' + (this.boneNames[this.selectedBone] || '');
			if (this.focusedMod) { const m = this.modifiers.find(x => x.uuid === this.focusedMod); if (m) return 'Editar ' + (MODIFIER_TYPES[m.type] ? MODIFIER_TYPES[m.type].short || m.type : m.type) + ' (' + (this.boneNames[m.bone] || '') + ')'; }
			if (this.selectedKeyframes.length) return 'Editar ' + this.selectedKeyframes.length + ' keyframe(s)';
			if (this.selectedBone) return 'Editar ' + (this.boneNames[this.selectedBone] || '');
			return 'Edição';		},

		// ---------------- Arrastar e soltar ----------------
		onDragOver(e) {
			e.preventDefault();
			this.dragging = true;
		},
		onDragLeave(e) {
			if (e.target === e.currentTarget) this.dragging = false;
		},
		onDrop(e) {
			e.preventDefault();
			this.dragging = false;
			const file = e.dataTransfer.files[0];
			if (!file) return;
			if (/\.png$/i.test(file.name)) { this.applyDroppedTexture(file); return; }
			if (!/\.(abmodel|bbmodel|json)$/i.test(file.name)) {
				this.error = 'Formato não suportado. Arraste um .abmodel, .bbmodel, .geo.json, .animation.json, modelo Java (.json) ou uma textura .png.';
				return;
			}
			bridge.openDroppedFile(file);
		},
		vecLabel(v) {
			return v.map(n => Math.round(n * 1000) / 1000).join(', ');
		},
	},
});
