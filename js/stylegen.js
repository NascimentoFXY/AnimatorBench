// Skill de estilo: analisa as animações de uma pasta de referência (os .abmodel/.bbmodel do usuário) e
// gera um SKILL.md com o "jeito de animar" dele, em números (duração, amplitude de cada parte do corpo,
// atraso entre as partes, espaçamento e interpolação dos keyframes, modificadores) e com amostras de
// keyframes. O Claude lê esse arquivo (~/.claude/skills/animatorbench-style/SKILL.md) para animar igual.
import { loadModelFile } from './formats.js';

export const SKILL_NAME = 'animatorbench-style';
const NOTES_START = '<!-- notas-do-usuario:inicio -->';
const NOTES_END = '<!-- notas-do-usuario:fim -->';

// ---------- Partes do corpo (pelo nome do bone) ----------
const PARTS = [
	['tail', 'cauda', /tail|cauda|rabo/i],
	['wing', 'asa', /wing|asa/i],
	['jaw', 'mandíbula', /jaw|mouth|boca|mandib/i],
	['ear', 'orelha', /(^|[^a-z])ear|orelha/i],
	['head', 'cabeça', /head|cabeca|cabeça|skull/i],
	['neck', 'pescoço', /neck|pescoc/i],
	['leg', 'perna', /leg|thigh|knee|shin|calf|foot|feet|toe|perna|coxa|joelho|canela|(^|[^a-z])pe($|[^a-z])|pé/i],
	['arm', 'braço', /arm|hand|elbow|shoulder|wrist|claw|braco|braço|mao|mão|ombro|cotovelo|pulso/i],
	['body', 'corpo', /body|torso|chest|waist|hip|pelvis|spine|belly|corpo|tronco|peito|cintura|quadril/i],
	['root', 'raiz', /^(root|main|all|base|bone|group|raiz)$/i],
];
const sideOf = (n) => /(^|[^a-z])(l|left|esq)([^a-z]|$)|left|esquerd|(^|[a-z0-9])L$|_l$|\.l$/i.test(n) ? 'E'
	: /(^|[^a-z])(r|right|dir)([^a-z]|$)|right|direit|(^|[a-z0-9])R$|_r$|\.r$/i.test(n) ? 'D' : '';
const frontOf = (n) => /front|fore|frente|dianteir/i.test(n) ? ' dianteira' : /back|hind|rear|tras|traseir/i.test(n) ? ' traseira' : '';

function boneTable(project) {
	const bones = new Map();
	const walk = (nodes, parent, depth) => {
		for (const n of nodes || []) {
			if (n.kind !== 'group') continue;
			bones.set(n.uuid, { uuid: n.uuid, name: n.name, parent, depth });
			walk(n.children, n.uuid, depth + 1);
		}
	};
	walk(project.outliner, null, 0);
	for (const b of bones.values()) {
		const part = PARTS.find(p => p[2].test(b.name));
		b.part = part ? part[0] : 'other';
		b.partLabel = part ? part[1] : 'outro';
		b.side = sideOf(b.name);
		// segmento na cadeia: quantos ancestrais são da mesma parte e do mesmo lado (0 = o de cima)
		let seg = 0;
		for (let p = bones.get(b.parent); p; p = bones.get(p.parent)) {
			const pp = PARTS.find(x => x[2].test(p.name));
			if (pp && pp[0] === b.part && sideOf(p.name) === b.side) seg++;
		}
		b.seg = seg;
		b.role = b.part === 'other' ? 'outro' : b.partLabel + (b.part === 'leg' ? frontOf(b.name) : '') + (b.side ? ' ' + b.side : '') + (seg ? ' ' + (seg + 1) + 'º seg.' : '');
		b.roleKey = b.part === 'other' ? null : b.part + (b.part === 'leg' ? frontOf(b.name) : '') + '|' + b.side + '|' + seg;
	}
	return bones;
}

// ---------- Tipo da animação (pelo nome) ----------
const KINDS = [
	['walk', 'Caminhada', /walk|andar|caminh|anda/i],
	['run', 'Corrida', /run|corr|sprint|dash/i],
	['idle', 'Parado / respiração', /idle|parad|respir|breath|stand/i],
	['attack', 'Ataque', /attack|ataque|golpe|slash|cut|bite|mord|punch|soco|hit_|swing|strike|stab|knife|cleaver|smash/i],
	['jump', 'Pulo', /jump|pulo|pular|leap/i],
	['hurt', 'Dano', /hurt|dano|damage|ferid/i],
	['death', 'Morte', /death|die|morte|morr/i],
	['fly', 'Voo', /fly|voo|voar|flap/i],
	['look', 'Olhar', /look|olhar/i],
	['sit', 'Sentar / deitar', /sit|sent|sleep|dorm|lay|deit/i],
	['spawn', 'Surgir / especial', /spawn|summon|surg|roar|rugid|special|especial|emote|taunt/i],
];
const kindOf = (name) => { const k = KINDS.find(x => x[2].test(name)); return k ? { id: k[0], label: k[1] } : { id: 'other', label: 'Outras' }; };

// ---------- Amostragem (catmull-rom / linear / degrau, como o Blockbench) ----------
const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null; };
function channelKeys(keyframes, channel, invert) {
	const keys = [];
	for (const k of keyframes) {
		if (k.channel !== channel) continue;
		const d = (k.dataPoints && k.dataPoints[0]) || {};
		let v = [num(d.x), num(d.y), num(d.z)];
		if (v.some(x => x === null)) continue; // Molang: fora da análise
		if (invert && channel === 'rotation') v = [-v[0], -v[1], v[2]];
		if (invert && channel === 'position') v = [-v[0], v[1], v[2]];
		keys.push({ t: Number(k.time) || 0, v, interp: k.interpolation || 'linear' });
	}
	return keys.sort((a, b) => a.t - b.t);
}
function sampleKeys(keys, t) {
	if (!keys.length) return null;
	if (t <= keys[0].t) return keys[0].v;
	const last = keys[keys.length - 1];
	if (t >= last.t) return last.v;
	let i = 0;
	while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
	const a = keys[i], b = keys[i + 1];
	if (a.interp === 'step') return a.v;
	const u = (t - a.t) / Math.max(1e-9, b.t - a.t);
	if (a.interp === 'catmullrom' || b.interp === 'catmullrom') {
		const p0 = (keys[i - 1] || a).v, p3 = (keys[i + 2] || b).v;
		const u2 = u * u, u3 = u2 * u;
		return [0, 1, 2].map(c => 0.5 * ((2 * a.v[c]) + (-p0[c] + b.v[c]) * u + (2 * p0[c] - 5 * a.v[c] + 4 * b.v[c] - p3[c]) * u2 + (-p0[c] + 3 * a.v[c] - 3 * b.v[c] + p3[c]) * u3));
	}
	return [0, 1, 2].map(c => a.v[c] + (b.v[c] - a.v[c]) * u);
}

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const median = (list) => { if (!list.length) return 0; const s = list.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (x) => Math.round(x * 100) + '%';
const AX = ['X', 'Y', 'Z'];

// Análise de um canal amostrado: faixa, amplitude e, em loops, a frequência e o pico (fase) de cada eixo
function analyzeChannel(keys, length, loop, unitMin) {
	const N = Math.max(8, Math.round(length * 48));
	const samples = [];
	for (let i = 0; i <= N; i++) samples.push(sampleKeys(keys, length * i / N));
	const axes = [0, 1, 2].map(c => {
		const vals = samples.map(s => s[c]);
		const min = Math.min(...vals), max = Math.max(...vals);
		const amp = max - min;
		const ax = { min, max, amp, mean: vals.reduce((s, v) => s + v, 0) / vals.length };
		if (loop && amp >= unitMin) {
			// harmônicas 1..3 no período da animação: quantas vezes oscila por ciclo e onde fica o pico
			let best = null;
			for (let h = 1; h <= 3; h++) {
				let a = 0, b = 0;
				for (let i = 0; i < N; i++) { const ang = 2 * Math.PI * h * i / N; a += (vals[i] - ax.mean) * Math.cos(ang); b += (vals[i] - ax.mean) * Math.sin(ang); }
				const mag = Math.hypot(a, b);
				if (!best || mag > best.mag * 1.15) best = { h, mag, phase: ((Math.atan2(b, a) / (2 * Math.PI)) + 1) % 1 };
			}
			ax.freq = best.h;
			ax.peak = (best.phase / best.h) % 1; // fração do ciclo do 1º pico
		}
		return ax;
	});
	return axes;
}

// Pausas: keyframes seguidos com o mesmo valor (o movimento para)
function holdsOf(keys) {
	let n = 0;
	for (let i = 1; i < keys.length; i++) if (keys[i].v.every((v, c) => Math.abs(v - keys[i - 1].v[c]) < 0.05)) n++;
	return n;
}

const MOD_LABEL = { ik: 'IK', physics: 'Física', rigidbody: 'Corpo rígido', lookat: 'Look At', limitrot: 'Limit Rotation', noise: 'Ruído', fakeparent: 'Falso Parente' };
function modSummary(mod, bones) {
	const name = (id) => (bones.get(id) || {}).name || '?';
	const skip = /uuid|^target|^pole(?!Angle)|^bone$|name$|^id$|^enabled$|^type$|^keys$|^params$/i;
	const fields = [];
	for (const [k, v] of Object.entries(mod)) {
		if (skip.test(k) || v === null || v === undefined) continue;
		if (typeof v === 'number') fields.push(k + '=' + r2(v));
		else if (typeof v === 'boolean') { if (v) fields.push(k); }
		else if (typeof v === 'string' && v.length < 24) fields.push(k + '=' + v);
	}
	return (MOD_LABEL[mod.type] || mod.type) + ' em ' + name(mod.bone) + (mod.type === 'fakeparent' && mod.parent ? ' seguindo ' + name(mod.parent) : '') + (mod.enabled === false ? ' (desligado)' : '') + (fields.length ? ': ' + fields.join(', ') : '');
}

// ---------- Uma animação ----------
function analyzeAnimation(project, anim, bones, file) {
	const length = Number(anim.length) || 0;
	const fps = Number(anim.snapping) || 24;
	const loop = anim.loop === 'loop';
	const invert = !!project.invertAnimationAxes;
	// alvos e poles de IK / pontos do Look At: animados como "bones" de posição
	const helpers = new Map();
	for (const m of anim.modifiers || []) {
		const b = (bones.get(m.bone) || {}).name || '?';
		if (m.target) helpers.set(m.target, { name: (m.type === 'lookat' ? 'ponto do olhar de ' : 'alvo do IK de ') + b, role: 'helper' });
		if (m.poleTarget) helpers.set(m.poleTarget, { name: 'pole do IK de ' + b, role: 'helper' });
	}
	const tracks = [];
	let keyCount = 0;
	const interp = {};
	const allTimes = new Set();
	for (const a of anim.animators || []) {
		const bone = bones.get(a.target) || helpers.get(a.target);
		if (!bone || !(a.keyframes || []).length) continue;
		for (const ch of ['rotation', 'position', 'scale']) {
			const keys = channelKeys(a.keyframes, ch, invert);
			if (!keys.length) continue;
			keyCount += keys.length;
			for (const k of keys) { interp[k.interp] = (interp[k.interp] || 0) + 1; allTimes.add(Math.round(k.t * fps)); }
			const axes = analyzeChannel(keys, Math.max(length, keys[keys.length - 1].t, 0.05), loop && length > 0, ch === 'rotation' ? 2 : 0.3);
			const gaps = [];
			for (let i = 1; i < keys.length; i++) gaps.push((keys[i].t - keys[i - 1].t) * fps);
			tracks.push({ bone, channel: ch, keys, axes, gaps, holds: holdsOf(keys) });
		}
	}
	if (!keyCount) return null;
	// Referência de fase: o 1º segmento da perna esquerda (ou o bone que mais gira)
	const rotTracks = tracks.filter(t => t.channel === 'rotation' && t.bone.role !== 'helper');
	const mainAxis = (t) => t.axes.reduce((best, a, i) => a.amp > t.axes[best].amp ? i : best, 0);
	let ref = rotTracks.find(t => t.bone.part === 'leg' && t.bone.side === 'E' && t.bone.seg === 0 && !frontOf(t.bone.name))
		|| rotTracks.slice().sort((a, b) => b.axes[mainAxis(b)].amp - a.axes[mainAxis(a)].amp)[0];
	const refPeak = ref && ref.axes[mainAxis(ref)].peak;
	for (const t of tracks) {
		const m = mainAxis(t);
		t.main = m;
		const a = t.axes[m];
		t.lag = (refPeak !== undefined && a.peak !== undefined) ? ((a.peak - refPeak + 1) % 1) : undefined;
	}
	return {
		file, project: project.name, name: anim.name, kind: kindOf(anim.name), length, fps, loop: anim.loop || 'once',
		keyCount, interp, tracks, ref: ref ? ref.bone.name : null, columns: allTimes.size,
		mods: (anim.modifiers || []).map(m => ({ type: m.type, text: modSummary(m, bones), enabled: m.enabled !== false })),
		bonesAnimated: new Set(tracks.map(t => t.bone.name)).size,
	};
}

// ---------- Pasta inteira ----------
// files: [{ path, name, mtime, project }] (project = loadModelFile). Repetidas (a mesma animação salva no
// .abmodel e exportada em .bbmodel, já cozinhada, ou em cópias do arquivo) contam uma vez, pelo nome:
// fica a do .abmodel (keyframes como o usuário fez, com os modificadores), depois a mais nova.
export function analyzeFolder(files) {
	const byKey = new Map();
	const fileList = [];
	for (const f of files) {
		const p = f.project;
		if (!p || !Array.isArray(p.animations) || !p.outliner) continue;
		const bones = boneTable(p);
		let used = 0;
		for (const anim of p.animations) {
			const res = analyzeAnimation(p, anim, bones, f);
			if (!res) continue;
			used++;
			const key = String(anim.name).toLowerCase();
			const prev = byKey.get(key);
			const score = (x) => (/\.abmodel$/i.test(x.file.name) ? 1e15 : 0) + (x.file.mtime || 0);
			if (!prev || score(res) > score(prev)) byKey.set(key, res);
		}
		fileList.push({ path: f.path, name: f.name, animations: used });
	}
	return { animations: [...byKey.values()], files: fileList };
}

// Dos arquivos da pasta (nome, caminho, data e conteúdo) ao texto da skill
export async function buildStyleSkill(list, folder, oldContent) {
	const files = [];
	for (const f of list) {
		try {
			const project = await loadModelFile({ name: f.name, path: f.path, content: f.content }, null);
			if (project && project.animations) files.push({ ...f, content: null, project });
		} catch (e) { /* arquivo inválido: ignora */ }
	}
	const result = analyzeFolder(files);
	return { md: result.animations.length ? buildSkillMarkdown(result, folder, oldContent) : '', animations: result.animations.length, files: result.files.filter(f => f.animations).length };
}

// ---------- Markdown ----------
const fmtInterp = (interp) => { const tot = Object.values(interp).reduce((s, v) => s + v, 0) || 1; return Object.entries(interp).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + pct(v / tot)).join(', '); };
const fmtPeak = (x) => x === undefined ? '—' : Math.round(x * 100) + '%';
const unit = (ch) => ch === 'rotation' ? '°' : ch === 'position' ? ' px' : '';
const CH = { rotation: 'rotação', position: 'posição', scale: 'escala' };

function kindSection(kindLabel, list) {
	const L = [];
	L.push('### ' + kindLabel + ' (' + list.length + ' animaç' + (list.length > 1 ? 'ões' : 'ão') + ')');
	L.push('');
	L.push('- Animações: ' + list.map(a => '`' + a.name + '` (' + a.project + ', ' + r2(a.length) + ' s, ' + a.loop + ')').join('; '));
	L.push('- Duração típica: **' + r2(median(list.map(a => a.length))) + ' s**; loop: ' + [...new Set(list.map(a => a.loop))].join(' / ') + '; fps: ' + [...new Set(list.map(a => a.fps))].join(' / '));
	const kps = list.map(a => a.keyCount / Math.max(0.1, a.length) / Math.max(1, a.tracks.length));
	const gaps = list.flatMap(a => a.tracks.flatMap(t => t.gaps));
	L.push('- Keyframes: ~' + r1(median(kps)) + ' por segundo em cada canal animado; espaço típico entre keyframes de **' + r1(median(gaps)) + ' quadros** (mín. ' + r1(Math.min(...gaps.length ? gaps : [0])) + '); interpolação: ' + fmtInterp(list.reduce((acc, a) => { for (const [k, v] of Object.entries(a.interp)) acc[k] = (acc[k] || 0) + v; return acc; }, {})));
	const holds = list.reduce((s, a) => s + a.tracks.reduce((x, t) => x + t.holds, 0), 0);
	if (holds) L.push('- Pausas (dois keyframes seguidos com o mesmo valor): ' + holds + ' no total — o movimento segura em poses.');
	const mods = list.flatMap(a => a.mods.filter(m => m.enabled));
	if (mods.length) {
		const count = {};
		for (const m of mods) count[MOD_LABEL[m.type] || m.type] = (count[MOD_LABEL[m.type] || m.type] || 0) + 1;
		L.push('- Modificadores usados: ' + Object.entries(count).map(([k, v]) => k + ' ×' + v).join(', '));
	}
	// Por parte do corpo: amplitude no eixo principal, frequência por ciclo, pico em relação à referência
	const rows = new Map();
	for (const a of list) for (const t of a.tracks) {
		if (t.bone.role === 'helper' || !t.bone.roleKey) continue;
		const ax = t.axes[t.main];
		if (ax.amp < (t.channel === 'rotation' ? 1 : 0.2)) continue;
		const k = t.bone.role + '|' + t.channel;
		if (!rows.has(k)) rows.set(k, { role: t.bone.role, ch: t.channel, axis: {}, amp: [], mean: [], freq: [], lag: [], names: new Set() });
		const r = rows.get(k);
		r.axis[AX[t.main]] = (r.axis[AX[t.main]] || 0) + 1;
		r.amp.push(ax.amp); r.mean.push(ax.mean); r.names.add(t.bone.name);
		if (ax.freq) r.freq.push(ax.freq);
		if (t.lag !== undefined) r.lag.push(t.lag);
	}
	if (rows.size) {
		L.push('');
		L.push('| Parte do corpo | Canal | Eixo principal | Amplitude típica | Centro | Vezes por ciclo | Pico (% do ciclo, após a referência) | Bones |');
		L.push('|---|---|---|---|---|---|---|---|');
		const sorted = [...rows.values()].sort((a, b) => a.role.localeCompare(b.role) || a.ch.localeCompare(b.ch));
		for (const r of sorted) {
			const axis = Object.entries(r.axis).sort((a, b) => b[1] - a[1])[0][0];
			L.push('| ' + r.role + ' | ' + CH[r.ch] + ' | ' + axis + ' | ' + r1(median(r.amp)) + unit(r.ch) + ' | ' + r1(median(r.mean)) + unit(r.ch) + ' | ' + (r.freq.length ? median(r.freq) : '—') + ' | ' + (r.lag.length ? fmtPeak(median(r.lag)) : '—') + ' | ' + [...r.names].slice(0, 4).join(', ') + ' |');
		}
		const refs = [...new Set(list.map(a => a.ref).filter(Boolean))];
		if (refs.length) L.push('', 'Referência da fase: ' + refs.join(', ') + ' (pico = 0%). Ex.: 50% = meio ciclo depois (lado oposto); 10% = um pouco atrás (atraso, overlap).');
	}
	L.push('');
	return L.join('\n');
}

function animDetail(a) {
	const L = [];
	L.push('#### `' + a.name + '` — ' + a.project + ' (' + a.file.name + ')');
	L.push('');
	L.push(r2(a.length) + ' s · ' + a.loop + ' · ' + a.fps + ' fps · ' + a.keyCount + ' keyframes em ' + a.bonesAnimated + ' bones/alvos · ' + a.columns + ' tempos distintos · interpolação: ' + fmtInterp(a.interp));
	if (a.mods.length) { L.push(''); for (const m of a.mods) L.push('- ' + m.text); }
	L.push('');
	L.push('| Bone | Parte | Canal | Keys | Faixa X | Faixa Y | Faixa Z | Principal | Pico |');
	L.push('|---|---|---|---|---|---|---|---|---|');
	for (const t of a.tracks) {
		const f = (ax) => ax.amp < 0.05 ? r1(ax.mean) : r1(ax.min) + '..' + r1(ax.max);
		L.push('| ' + t.bone.name + ' | ' + (t.bone.role || '') + ' | ' + CH[t.channel] + ' | ' + t.keys.length + ' | ' + t.axes.map(f).join(' | ') + ' | ' + AX[t.main] + ' ' + r1(t.axes[t.main].amp) + unit(t.channel) + ' | ' + fmtPeak(t.lag) + ' |');
	}
	L.push('');
	return L.join('\n');
}

// Keyframes de verdade da animação mais completa de cada tipo (para copiar o ritmo)
function keyframeSample(a, maxLines = 60) {
	const L = ['#### Keyframes de `' + a.name + '` (' + a.project + ')', '', '```'];
	let n = 0;
	for (const t of a.tracks) {
		if (n >= maxLines) { L.push('… (mais no arquivo ' + a.file.name + ')'); break; }
		const ks = t.keys.map(k => r2(k.t) + ':[' + k.v.map(r1).join(',') + ']' + (k.interp === 'catmullrom' ? '' : k.interp === 'step' ? 's' : 'l')).join(' ');
		L.push(t.bone.name + ' ' + t.channel + ' ' + ks);
		n++;
	}
	L.push('```', '(tempo:[x,y,z]; sem sufixo = catmullrom, l = linear, s = degrau)', '');
	return L.join('\n');
}

export function buildSkillMarkdown(result, folder, oldMarkdown) {
	const anims = result.animations;
	const now = new Date();
	const date = now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
	let notes = '';
	if (oldMarkdown) {
		const i = oldMarkdown.indexOf(NOTES_START), j = oldMarkdown.indexOf(NOTES_END);
		if (i >= 0 && j > i) notes = oldMarkdown.slice(i + NOTES_START.length, j).trim();
	}
	const kinds = new Map();
	for (const a of anims) { if (!kinds.has(a.kind.id)) kinds.set(a.kind.id, { label: a.kind.label, list: [] }); kinds.get(a.kind.id).list.push(a); }
	const order = [...KINDS.map(k => k[0]), 'other'];
	const kindList = [...kinds.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
	const allGaps = anims.flatMap(a => a.tracks.flatMap(t => t.gaps));
	const allInterp = anims.reduce((acc, a) => { for (const [k, v] of Object.entries(a.interp)) acc[k] = (acc[k] || 0) + v; return acc; }, {});
	const modCount = {};
	for (const a of anims) for (const m of a.mods) if (m.enabled) modCount[MOD_LABEL[m.type] || m.type] = (modCount[MOD_LABEL[m.type] || m.type] || 0) + 1;

	const L = [];
	L.push('---');
	L.push('name: ' + SKILL_NAME);
	L.push('description: Estilo de animação do usuário (AnimatorBench / Blockbench / Minecraft Bedrock), medido nas animações da pasta de referência dele. Use SEMPRE que for criar, editar, gerar, revisar ou opinar sobre animações (walk, run, idle, ataque, pulo, morte...) de modelos .abmodel/.bbmodel/.geo.json, para animar no mesmo estilo (duração, amplitude de cada parte, atraso entre partes, espaçamento e interpolação dos keyframes, modificadores).');
	L.push('---');
	L.push('');
	L.push('# Estilo de animação do usuário');
	L.push('');
	L.push('Gerado pelo AnimatorBench em ' + date + ' a partir de **' + anims.length + ' animações** de ' + result.files.filter(f => f.animations).length + ' arquivo(s) da pasta `' + folder + '`. O botão **Atualizar skill** do AnimatorBench reescreve este arquivo; só a seção *Notas do usuário* é preservada.');
	L.push('');
	L.push('## Como usar');
	L.push('');
	L.push('1. Ache abaixo o tipo de animação pedido (ou o mais parecido) e siga os números dele: duração, eixo e amplitude de cada parte do corpo, quantas vezes cada parte oscila por ciclo, o pico de cada parte em relação à referência (atraso/overlap), o espaçamento entre keyframes e a interpolação.');
	L.push('2. Em modelos com outros nomes de bones, case pela **parte do corpo** (perna/braço/cabeça/cauda… lado E/D, segmento 1º/2º da cadeia), não pelo nome.');
	L.push('3. Para o detalhe, abra a animação de referência no arquivo listado: são JSON; no .abmodel as animações (com os modificadores) ficam em `animatorbench.animations[]` (`animators[].keyframes[]` com `channel`, `time`, `interpolation`, `dataPoints[0].{x,y,z}`), no .bbmodel em `animations[]`.');
	L.push('4. Convenções: rotação em graus, eixos como no viewport do Blockbench 5+ (arquivos antigos já foram convertidos aqui); posição em px (1/16 de bloco); tempo em segundos. "Amplitude" = máximo − mínimo; "Centro" = valor médio.');
	L.push('5. Prefira os modificadores que o usuário usa (ex.: IK nas pernas com o alvo animado, em vez de girar coxa e canela à mão) quando o pedido for para o AnimatorBench. Bones movidos por IK/física quase não têm keyframes: o movimento deles está nas linhas "alvo do IK de …" (posição do pé) e nos parâmetros do modificador.');
	L.push('6. Siga as *Notas do usuário* acima de tudo: são correções escritas por ele.');
	L.push('7. Animações de nome genérico (`new`, `new2`…) ficam em *Outras*; peça ao usuário o tipo se precisar.');
	L.push('');
	L.push('## Notas do usuário');
	L.push('');
	L.push(NOTES_START);
	L.push(notes || '(Escreva aqui preferências e correções — "a cabeça nunca gira mais que 15°", "ataques sempre com antecipação"… — elas ficam ao atualizar a skill.)');
	L.push(NOTES_END);
	L.push('');
	L.push('## Resumo geral');
	L.push('');
	L.push('- Tipos: ' + kindList.map(([, k]) => k.label + ' ×' + k.list.length).join(', '));
	L.push('- Duração mediana: ' + r2(median(anims.map(a => a.length))) + ' s; fps: ' + [...new Set(anims.map(a => a.fps))].join(' / ') + '; loop em ' + anims.filter(a => a.loop === 'loop').length + ' de ' + anims.length);
	L.push('- Espaço típico entre keyframes: ' + r1(median(allGaps)) + ' quadros; interpolação: ' + fmtInterp(allInterp));
	if (Object.keys(modCount).length) L.push('- Modificadores: ' + Object.entries(modCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ×' + v).join(', '));
	L.push('');
	L.push('## Por tipo de animação');
	L.push('');
	for (const [, k] of kindList) L.push(kindSection(k.label, k.list));
	L.push('## Amostras de keyframes');
	L.push('');
	L.push('A animação com mais keyframes de cada tipo, para copiar o ritmo e os valores.');
	L.push('');
	for (const [, k] of kindList) {
		const best = k.list.slice().sort((a, b) => b.keyCount - a.keyCount)[0];
		L.push(keyframeSample(best));
	}
	L.push('## Todas as animações');
	L.push('');
	for (const [, k] of kindList) for (const a of k.list) L.push(animDetail(a));
	L.push('## Arquivos de referência');
	L.push('');
	for (const f of result.files) L.push('- `' + f.path + '` — ' + (f.animations ? f.animations + ' animação(ões)' : 'sem animações'));
	L.push('');
	return L.join('\n');
}
