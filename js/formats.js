// Parsers de formatos de modelo -> representação interna do AnimatorBench
//
// Estrutura interna (Project):
// {
//   name, format: 'bbmodel' | 'java_block', modelFormat, path,
//   offset: [x,y,z]            // deslocamento da cena (modelos Java não são centralizados)
//   textures: [{ uuid, name, dataUrl, uvWidth, uvHeight, missing }],
//   outliner: [Node],          // árvore (grupos/bones e elementos)
//   animations: [Animation],
//   warnings: [string]
// }
// Node: { kind: 'group', uuid, name, origin, rotation, visible, children: [Node] }
//     | { kind: 'cube', uuid, name, from, to, origin, rotation, inflate, visible, faces: { north: { uv, texture, rotation } ... } }
//     | { kind: 'mesh', uuid, name, origin, rotation, visible, vertices: { key: [x,y,z] }, faces: { key: { vertices, uv, texture } } }

import { parseJsonLoose, isBedrockGeometry, isBedrockAnimationFile, listGeometries, geometryToBBModel, parseBedrockAnimations, effectsToBBAnimator } from './bedrock.js';

export const FACE_NAMES = ['north', 'south', 'east', 'west', 'up', 'down'];

let uuidCounter = 0;
export function uuid() {
	if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
	return 'ab-' + (++uuidCounter);
}

const vec3 = (v, fallback = [0, 0, 0]) => (Array.isArray(v) ? [0, 1, 2].map(i => Number(v[i]) || 0) : fallback.slice());

export async function loadModelFile(file, bridge) {
	const ext = file.name.split('.').pop().toLowerCase();
	let json;
	try {
		json = parseJsonLoose(file.content);
	} catch (err) {
		throw new Error('O arquivo não é um JSON válido: ' + err.message);
	}
	if (ext === 'abmodel' || ext === 'bbmodel' || (json.meta && json.meta.format_version)) {
		const project = parseBBModel(json, file);
		if (json.animatorbench) applyAnimatorBenchData(project, json.animatorbench);
		return project;
	}
	if (isBedrockGeometry(json)) return parseBedrockGeometry(json, file, bridge);
	// Animações do Bedrock: são importadas no projeto aberto
	if (isBedrockAnimationFile(json)) return { kind: 'bedrock_animations', json, name: file.name, path: file.path };
	return parseJavaBlock(json, file, bridge);
}

// ======================================================================
// Bedrock (.geo.json): procura a textura e as animações no resource pack
// (pela definição da entidade em entity/), igual o jogo faria
// ======================================================================

async function parseBedrockGeometry(json, file, bridge) {
	const geos = listGeometries(json);
	if (!geos.length) throw new Error('O arquivo não tem nenhuma geometria.');
	const geo = geos[0];
	const warnings = [];
	if (geos.length > 1) warnings.push(`O arquivo tem ${geos.length} geometrias; aberta a primeira (${geo.identifier}).`);
	// Definição da entidade (entity/*.json) que usa esta geometria: diz a textura e as animações
	let rpRoot = null;
	let textureRefs = [];
	let animationNames = new Set();
	if (bridge && bridge.bedrockEntities) {
		const found = await bridge.bedrockEntities(file.path, geo.identifier);
		rpRoot = found && found.rpRoot;
		for (const ent of (found && found.entities) || []) {
			let d;
			try { d = parseJsonLoose(ent.content); } catch (e) { continue; }
			const desc = (d['minecraft:client_entity'] || d['minecraft:attachable'] || {}).description || {};
			const geoKey = Object.entries(desc.geometry || {}).find(([, v]) => v === geo.identifier);
			if (!geoKey) continue;
			const tex = desc.textures || {};
			const ordered = [tex[geoKey[0]], tex.default, ...Object.values(tex)].filter(v => typeof v === 'string');
			textureRefs.push(...ordered);
			for (const v of Object.values(desc.animations || {})) if (typeof v === 'string' && v.startsWith('animation.')) animationNames.add(v);
		}
	}
	const texture = bridge && bridge.bedrockTexture ? await bridge.bedrockTexture(file.path, rpRoot, [...new Set(textureRefs)], geo.identifier) : null;
	if (!texture) warnings.push('Textura não encontrada. Arraste um .png para a janela para aplicá-la ao modelo.');
	const name = file.name.replace(/(\.geo)?\.json$/i, '');
	const { bb, warnings: geoWarnings } = geometryToBBModel(geo, name, texture);
	const project = parseBBModel(bb, { name: file.name, path: file.path });
	project.name = name;
	project.bedrockGeometry = true;
	project.legacyGeometry = !Array.isArray(json['minecraft:geometry']);
	project.warnings.push(...warnings, ...geoWarnings);
	// Animações da entidade, dos arquivos em animations/ do resource pack
	if (animationNames.size && bridge && bridge.bedrockAnimations) {
		const files = await bridge.bedrockAnimations(rpRoot, [...animationNames]);
		const missing = new Set();
		for (const f of files || []) {
			let aj;
			try { aj = parseJsonLoose(f.content); } catch (e) { continue; }
			const { animations, missingBones } = parseBedrockAnimations(aj, project, animationNames);
			missingBones.forEach(b => missing.add(b));
			for (const anim of animations) anim.path = f.path; // o Ctrl+S grava de volta no arquivo de origem
			for (const anim of animations) if (!project.animations.some(a => a.name === anim.name)) project.animations.push(anim);
		}
		if (missing.size) project.warnings.push(`Bones das animações que não existem na geometria (ignorados): ${[...missing].slice(0, 6).join(', ')}${missing.size > 6 ? '…' : ''}.`);
	}
	return project;
}

// ======================================================================
// .bbmodel (formato de projeto do Blockbench)
// ======================================================================

// Hierarquia (bones e elementos) do JSON do Blockbench -> nós internos. Também usada a cada edição do modelo
export function parseOutliner(json, project) {
	const textureIndex = (ref) => {
		if (ref === null || ref === undefined || ref === false) return null;
		if (typeof ref === 'number') return ref >= 0 && ref < project.textures.length ? ref : null;
		const idx = project.textures.findIndex(t => t.uuid === ref);
		return idx >= 0 ? idx : null;
	};

	// Elementos
	const elements = new Map();
	let unsupported = 0;
	for (const el of json.elements || []) {
		const type = el.type || 'cube';
		const base = {
			uuid: el.uuid || (Object.isFrozen(el) ? uuid() : (el.uuid = uuid())), // sem id no arquivo: passa a ter
			name: el.name || type,
			origin: vec3(el.origin),
			rotation: vec3(el.rotation),
			visible: el.visibility !== false,
		};
		if (type === 'cube') {
			const faces = {};
			for (const dir of FACE_NAMES) {
				const f = el.faces && el.faces[dir];
				if (!f || f.enabled === false || f.texture === null) continue; // null = face vazia no Blockbench
				faces[dir] = {
					uv: Array.isArray(f.uv) ? f.uv.map(Number) : [0, 0, 0, 0],
					texture: textureIndex(f.texture),
					rotation: Number(f.rotation) || 0,
				};
			}
			elements.set(base.uuid, Object.assign(base, {
				kind: 'cube',
				from: vec3(el.from),
				to: vec3(el.to),
				inflate: Number(el.inflate) || 0,
				faces,
			}));
		} else if (type === 'mesh') {
			const faces = {};
			for (const key in el.faces || {}) {
				const f = el.faces[key];
				faces[key] = { vertices: f.vertices || [], uv: f.uv || {}, texture: textureIndex(f.texture) };
			}
			elements.set(base.uuid, Object.assign(base, { kind: 'mesh', vertices: el.vertices || {}, faces }));
		} else {
			// Localizadores e outros: não são desenhados, mas aparecem na hierarquia do modo Modelar e ficam no arquivo
			elements.set(base.uuid, Object.assign(base, { kind: 'point', type, origin: vec3(el.position || el.origin || el.from) }));
			if (type !== 'locator' && type !== 'null_object') unsupported++;
		}
	}
	// Outliner
	const used = new Set();
	const groupsByUuid = new Map((json.groups || []).map(g => [g.uuid, g]));
	const parseOutlinerNode = (entry) => {
		if (typeof entry === 'string') {
			const el = elements.get(entry);
			if (el) used.add(entry);
			return el || null;
		}
		if (!entry || typeof entry !== 'object') return null;
		// Formatos novos guardam os dados do grupo em json.groups e apenas a hierarquia no outliner
		const data = Object.assign({}, groupsByUuid.get(entry.uuid) || {}, entry);
		return {
			kind: 'group',
			uuid: data.uuid || (Object.isFrozen(entry) ? uuid() : (entry.uuid = uuid())),
			name: data.name || 'group',
			origin: vec3(data.origin),
			rotation: vec3(data.rotation),
			visible: data.visibility !== false,
			children: (data.children || []).map(parseOutlinerNode).filter(Boolean),
		};
	};
	const outliner = (json.outliner || []).map(parseOutlinerNode).filter(Boolean);
	for (const [id, el] of elements) {
		if (!used.has(id)) outliner.push(el);
	}
	return { outliner, unsupported };
}

function parseBBModel(json, file) {
	const meta = json.meta || {};
	const resolution = json.resolution || { width: 16, height: 16 };
	const project = {
		name: json.name || file.name.replace(/\.(bbmodel|abmodel)$/i, ''),
		// JSON original (congelado, sem reatividade): ao salvar, só as animações são trocadas,
		// então geometria, texturas e campos do Blockbench que o AnimatorBench não usa são preservados
		source: null,
		format: 'bbmodel',
		modelFormat: meta.model_format || 'free',
		formatVersion: meta.format_version || '?',
		path: file.path,
		offset: [0, 0, 0],
		textures: [],
		outliner: [],
		animations: [],
		warnings: [],
	};
	if (project.modelFormat === 'java_block') project.offset = [-8, 0, -8];
	// Convenção dos eixos dos keyframes: o Blockbench 5.0+ guarda os valores como aparecem no viewport
	// (em todos os formatos, inclusive Bedrock). Arquivos anteriores ao 5.0 guardam rotação X/Y e
	// posição X invertidas (a convenção do .animation.json do Bedrock).
	const majorVersion = parseInt(String(project.formatVersion).split('.')[0], 10) || 0;
	project.invertAnimationAxes = majorVersion < 5;

	// Texturas
	(json.textures || []).forEach((tex, i) => {
		project.textures.push({
			uuid: tex.uuid || uuid(),
			name: tex.name || ('texture_' + i),
			dataUrl: tex.source && tex.source.startsWith('data:') ? tex.source : null,
			uvWidth: tex.uv_width || resolution.width || 16,
			uvHeight: tex.uv_height || resolution.height || 16,
			missing: !(tex.source && tex.source.startsWith('data:')),
			// Textura animada (quadros empilhados na vertical), mesma velocidade do Blockbench
			fps: project.modelFormat === 'java_block' ? 1000 / Math.max(16.66, 50 * (tex.frame_time || 1)) : Math.max(1, tex.fps || 7),
			frameOrderType: tex.frame_order_type || 'loop',
			renderSides: tex.render_sides || 'auto',
			frameOrder: tex.frame_order || '',
		});
	});
	const { outliner, unsupported } = parseOutliner(json, project);
	project.outliner = outliner;
	if (unsupported) project.warnings.push(`${unsupported} elemento(s) de tipo não suportado foram ignorados (ex.: locators, texto).`);
	project.modelRev = 0; // muda a cada edição do modelo (modo Modelar)

	// Animações
	for (const anim of json.animations || []) {
		const animators = [];
		for (const key in anim.animators || {}) {
			const a = anim.animators[key];
			if (a.type && a.type !== 'bone') continue;
			animators.push({
				target: key,
				name: a.name,
				keyframes: (a.keyframes || [])
					.filter(kf => ['rotation', 'position', 'scale'].includes(kf.channel))
					.map(kf => ({
						uuid: kf.uuid || uuid(),
						channel: kf.channel,
						time: Number(kf.time) || 0,
						interpolation: kf.interpolation || 'linear',
						dataPoints: (kf.data_points || []).map(dp => ({ x: dp.x, y: dp.y, z: dp.z })),
						...(kf.interpolation === 'bezier' && kf.bezier_left_time ? { bezier: {
							lt: kf.bezier_left_time.map(Number), lv: (kf.bezier_left_value || [0, 0, 0]).map(Number),
							rt: (kf.bezier_right_time || [0.1, 0.1, 0.1]).map(Number), rv: (kf.bezier_right_value || [0, 0, 0]).map(Number),
						} } : {}),
					})),
			});
		}
		project.animations.push({
			uuid: anim.uuid || uuid(),
			name: anim.name || 'animation',
			loop: anim.loop || 'once',
			length: Number(anim.length) || 0,
			snapping: anim.snapping || 24,
			animators,
			...(anim.path ? { path: anim.path, saved: anim.saved !== false } : {}), // .animation.json de onde veio
		});
	}
	project.source = deepFreeze(json);
	return project;
}

// ======================================================================
// Salvar: .bbmodel (Blockbench) e .abmodel (AnimatorBench)
// ======================================================================
// O .abmodel é um .bbmodel válido (animações já cozinhadas, abre no Blockbench se renomeado)
// com um bloco extra "animatorbench": modificadores, alvos/poles e as animações SEM bake.

export const ABMODEL_VERSION = 2;

function deepFreeze(o) {
	if (o && typeof o === 'object' && !Object.isFrozen(o)) {
		Object.freeze(o);
		for (const k of Object.keys(o)) deepFreeze(o[k]);
	}
	return o;
}

const clone = (o) => JSON.parse(JSON.stringify(o));

function applyAnimatorBenchData(project, data) {
	if (!data || typeof data !== 'object') return;
	if (Array.isArray(data.animations)) {
		// Projetos de antes do salvamento no .animation.json: o caminho está só na parte do Blockbench
		const files = new Map(project.animations.map(a => [a.uuid, a.path]));
		project.animations = clone(data.animations);
		for (const a of project.animations) if (!a.path && files.get(a.uuid)) { a.path = files.get(a.uuid); a.saved = false; }
	}
	if (typeof data.geoPath === 'string') { project.geoPath = data.geoPath; project.geoSaved = data.geoSaved !== false; }
	// Versão 1: modificadores do projeto inteiro (o app copia para cada animação ao abrir).
	// Versão 2: cada animação traz os seus (animations[i].modifiers).
	if (Array.isArray(data.modifiers)) project.modifiers = clone(data.modifiers);
	if (data.hitboxes && typeof data.hitboxes === 'object') project.hitboxes = clone(data.hitboxes);
	if (data.controls && typeof data.controls === 'object') project.controls = clone(data.controls);
	if (Array.isArray(data.selectionSets)) project.selectionSets = clone(data.selectionSets);
	if (Array.isArray(data.poses)) project.poses = clone(data.poses);
	if (Array.isArray(data.pinnedBones)) project.pinnedBones = clone(data.pinnedBones);
	project.savedAsAbmodel = true;
}

// Ids de todos os grupos (bones) do projeto
function groupIds(project) {
	const ids = new Set();
	const walk = (nodes) => nodes.forEach(n => { if (n.kind === 'group') { ids.add(n.uuid); walk(n.children); } });
	walk(project.outliner);
	return ids;
}

// Animações internas -> formato de animação do .bbmodel, aproveitando os campos do original
function toBBAnimations(project, animations) {
	const bones = groupIds(project);
	const originals = new Map(((project.source && project.source.animations) || []).map(a => [a.uuid, a]));
	return animations.map(anim => {
		const orig = originals.get(anim.uuid) || {};
		const animators = {};
		// Animadores que o AnimatorBench não edita (efeitos, etc.) continuam como estavam
		for (const [key, a] of Object.entries(orig.animators || {})) if (a.type && a.type !== 'bone') {
			animators[key] = clone(a);
			// Velocidade mudada depois de abrir: os efeitos do arquivo original acompanham
			if (anim.timeScale) for (const k of animators[key].keyframes || []) k.time = Math.round((Number(k.time) || 0) / anim.timeScale * 10000) / 10000;
		}
		for (const a of anim.animators) {
			// Canal Ajuste é só do AnimatorBench (já entra cozinhado na rotação)
			const kfs = a.keyframes.filter(k => k.channel !== 'adjust');
			if (!bones.has(a.target) || !kfs.length) continue; // alvos/poles de IK não existem no Blockbench
			const origA = (orig.animators && orig.animators[a.target]) || {};
			const origKf = new Map((origA.keyframes || []).map(k => [k.uuid, k]));
			animators[a.target] = Object.assign(clone(origA), {
				name: a.name || origA.name || '',
				type: 'bone',
				keyframes: kfs.slice().sort((x, y) => x.time - y.time).map(kf => {
					const ok = origKf.get(kf.uuid) || {};
					return Object.assign(clone(ok), {
						channel: kf.channel,
						data_points: kf.dataPoints.map(dp => ({ x: dp.x, y: dp.y, z: dp.z })),
						uuid: kf.uuid,
						time: kf.time,
						color: ok.color ?? -1,
						interpolation: kf.interpolation || 'linear',
						...(kf.interpolation === 'bezier' && kf.bezier ? {
							bezier_linked: true, bezier_left_time: kf.bezier.lt, bezier_left_value: kf.bezier.lv,
							bezier_right_time: kf.bezier.rt, bezier_right_value: kf.bezier.rv,
						} : {}),
					});
				}),
			});
		}
		// O resto do arquivo original continua: bones sem keyframes (rotação global, etc.) e animadores de bones
		// que não estão no modelo. Keyframes de parâmetro (param:) são sobra de versões antigas
		for (const [key, a] of Object.entries(orig.animators || {})) {
			if (animators[key] || (a.type && a.type !== 'bone')) continue;
			const kept = bones.has(key) ? [] : clone(a.keyframes || []).filter(k => !/^(param:|adjust$)/.test(k.channel));
			if (!bones.has(key) && !kept.length && (a.keyframes || []).length) continue;
			if (anim.timeScale) for (const k of kept) k.time = Math.round((Number(k.time) || 0) / anim.timeScale * 10000) / 10000;
			animators[key] = Object.assign(clone(a), a.keyframes || kept.length ? { keyframes: kept } : {});
		}
		// Efeitos de uma animação importada do Bedrock (sons, partículas, timeline)
		if (anim.bedrock && anim.bedrock.effects && !Object.values(animators).some(a => a.type === 'effect')) {
			const fx = effectsToBBAnimator(anim.bedrock.effects);
			if (fx) animators.effects = fx;
		}
		const b = anim.bedrock || {};
		const fromBedrock = {};
		if (b.override_previous_animation !== undefined) fromBedrock.override = !!b.override_previous_animation;
		for (const k of ['anim_time_update', 'blend_weight', 'start_delay', 'loop_delay']) if (b[k] !== undefined) fromBedrock[k] = String(b[k]);
		return Object.assign({
			override: false, anim_time_update: '', blend_weight: '', start_delay: '', loop_delay: '',
		}, fromBedrock, clone(Object.fromEntries(Object.entries(orig).filter(([k]) => k !== 'animators'))), {
			uuid: anim.uuid,
			name: anim.name,
			loop: anim.loop,
			length: anim.length,
			snapping: anim.snapping,
			animators,
		}, anim.path ? { path: anim.path, saved: anim.saved !== false } : {});
	});
}

// bakedAnimations: animações com os modificadores já cozinhados (o que o Blockbench vê)
export function serializeProject(project, bakedAnimations, kind) {
	if (!project.source) throw new Error('Só é possível salvar projetos abertos de um .bbmodel ou .abmodel.');
	const out = clone(project.source);
	delete out.animatorbench;
	out.name = project.name;
	out.animations = toBBAnimations(project, bakedAnimations);
	// Textura aplicada no AnimatorBench (ex.: .png arrastado num .geo.json)
	(out.textures || []).forEach((t, i) => {
		const tex = project.textures[i];
		if (tex && tex.dataUrl && t.source !== tex.dataUrl) { t.source = tex.dataUrl; t.name = tex.name || t.name; }
	});
	if (kind === 'abmodel') {
		out.animatorbench = {
			version: ABMODEL_VERSION,
			animations: clone(project.animations).map(a => { delete a.timeScale; return a; }), // (timeScale já entrou nos efeitos) cada uma com os seus modificadores (versão 2)
			hitboxes: clone(project.hitboxes || {}), // tamanhos de hitbox alterados (o resto é automático)
			controls: clone(project.controls || {}), // controles (formas) dos bones
			selectionSets: clone(project.selectionSets || []), // conjuntos de seleção
			poses: clone(project.poses || []), // biblioteca de poses do projeto
			pinnedBones: clone(project.pinnedBones || []), // bones fixos no topo da timeline
			...(project.geoPath ? { geoPath: project.geoPath, geoSaved: project.geoSaved !== false } : {}), // .geo.json do modelo
		};
	}
	return JSON.stringify(out, null, '\t');
}

// ======================================================================
// Java Block / Item model (.json)
// ======================================================================

async function parseJavaBlock(json, file, bridge) {
	const project = {
		name: file.name.replace(/\.json$/i, ''),
		format: 'java_block',
		modelFormat: 'java_block',
		formatVersion: '-',
		path: file.path,
		offset: [-8, 0, -8],
		textures: [],
		outliner: [],
		animations: [],
		warnings: [],
	};

	// Resolve a cadeia de "parent" (elementos e texturas são herdados)
	let textureVars = Object.assign({}, json.textures || {});
	let elements = json.elements;
	let parentRef = json.parent;
	let currentPath = file.path;
	let depth = 0;
	while (parentRef && depth < 16) {
		depth++;
		const ref = parentRef.replace(/^minecraft:/, '');
		if (ref === 'builtin/generated' || ref === 'item/generated' || ref === 'builtin/entity') {
			if (!elements) project.warnings.push(`Parent "${parentRef}" é gerado pelo jogo e não contém elementos.`);
			break;
		}
		const parent = bridge ? await bridge.resolveParent(currentPath, parentRef) : null;
		if (!parent) {
			if (!elements) project.warnings.push(`Parent "${parentRef}" não foi encontrado; abra o modelo dentro de um resource pack (assets/<ns>/models/...).`);
			break;
		}
		let parentJson;
		try { parentJson = JSON.parse(parent.content); } catch (e) { break; }
		textureVars = Object.assign({}, parentJson.textures || {}, textureVars);
		if (!elements && parentJson.elements) elements = parentJson.elements;
		parentRef = parentJson.parent;
		currentPath = parent.path;
	}

	// Resolve variáveis de textura (#all -> block/stone)
	const resolveVar = (value, guard = 0) => {
		if (typeof value !== 'string') return null;
		if (value.startsWith('#')) {
			const next = textureVars[value.slice(1)];
			return guard < 16 && next !== undefined ? resolveVar(next, guard + 1) : null;
		}
		return value;
	};
	const texturePaths = [];
	const textureIndexByPath = new Map();
	const textureForFace = (ref) => {
		const resolved = resolveVar(ref);
		if (!resolved) return null;
		if (!textureIndexByPath.has(resolved)) {
			textureIndexByPath.set(resolved, texturePaths.length);
			texturePaths.push(resolved);
		}
		return textureIndexByPath.get(resolved);
	};

	(elements || []).forEach((el, i) => {
		const from = vec3(el.from);
		const to = vec3(el.to);
		const rotation = [0, 0, 0];
		let origin = [8, 8, 8];
		if (el.rotation) {
			origin = vec3(el.rotation.origin, [8, 8, 8]);
			const axisIndex = { x: 0, y: 1, z: 2 }[el.rotation.axis] ?? 1;
			rotation[axisIndex] = Number(el.rotation.angle) || 0;
		}
		const faces = {};
		for (const dir of FACE_NAMES) {
			const f = el.faces && el.faces[dir];
			if (!f) continue;
			faces[dir] = {
				uv: Array.isArray(f.uv) ? f.uv.map(Number) : defaultJavaUV(dir, from, to),
				texture: textureForFace(f.texture),
				rotation: Number(f.rotation) || 0,
			};
		}
		project.outliner.push({
			kind: 'cube',
			uuid: uuid(),
			name: el.name || el.__comment || ('cube_' + (i + 1)),
			from, to, origin, rotation,
			inflate: 0,
			visible: true,
			faces,
		});
	});

	for (const texPath of texturePaths) {
		const found = bridge ? await bridge.resolveTexture(file.path, texPath) : null;
		project.textures.push({
			uuid: uuid(),
			name: texPath,
			dataUrl: found ? found.dataUrl : null,
			uvWidth: 16,
			uvHeight: 16,
			missing: !found,
			fps: 0, // sem o .mcmeta não há velocidade: fica no primeiro quadro
		});
	}
	const missing = project.textures.filter(t => t.missing).length;
	if (missing) project.warnings.push(`${missing} textura(s) não encontrada(s). Coloque o modelo em assets/<ns>/models/ com as texturas em assets/<ns>/textures/.`);
	if (!project.outliner.length) project.warnings.push('O modelo não possui elementos para exibir.');
	return project;
}

function defaultJavaUV(dir, from, to) {
	switch (dir) {
		case 'north': return [16 - to[0], 16 - to[1], 16 - from[0], 16 - from[1]];
		case 'south': return [from[0], 16 - to[1], to[0], 16 - from[1]];
		case 'east': return [16 - to[2], 16 - to[1], 16 - from[2], 16 - from[1]];
		case 'west': return [from[2], 16 - to[1], to[2], 16 - from[1]];
		case 'up': return [from[0], from[2], to[0], to[2]];
		case 'down': return [from[0], 16 - to[2], to[0], 16 - from[2]];
	}
	return [0, 0, 16, 16];
}

export function countElements(nodes) {
	let n = 0;
	for (const node of nodes) n += node.kind === 'group' ? countElements(node.children) : node.kind === 'point' ? 0 : 1;
	return n;
}
