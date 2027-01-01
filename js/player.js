// Modelo do player que vem com o app (o Steve, braços de 4 px), para animar ou modelar sem abrir
// arquivo. Formato Bedrock Entity com box UV: salva em .abmodel/.bbmodel e abre no Blockbench. A textura é
// própria, no mapa de skin 64x64: arrastar um .png de skin para a janela troca a textura.
import { boxUV } from './bedrock.js';

const SKIN = 'data:image/png;base64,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';

// Ids fixos: as animações feitas num player encontram os bones em outro, e a recuperação também
const id = (n) => 'ab000000-0000-4000-8000-' + String(n).padStart(12, '0');

// Mesmos bones, pais, pivôs, cubos e UV do player do Minecraft Bedrock (geometry.humanoid.custom), com o X
// invertido, como o Blockbench mostra. Frente = -Z; lado direito do player = +X
const BONES = [
	{ name: 'root', pivot: [0, 0, 0] },
	{ name: 'waist', parent: 'root', pivot: [0, 12, 0] },
	{ name: 'body', parent: 'waist', pivot: [0, 24, 0], from: [-4, 12, -2], to: [4, 24, 2], uv: [16, 16] },
	{ name: 'jacket', parent: 'body', pivot: [0, 24, 0], from: [-4, 12, -2], to: [4, 24, 2], uv: [16, 32], inflate: 0.25 },
	{ name: 'head', parent: 'body', pivot: [0, 24, 0], from: [-4, 24, -4], to: [4, 32, 4], uv: [0, 0] },
	{ name: 'hat', parent: 'head', pivot: [0, 24, 0], from: [-4, 24, -4], to: [4, 32, 4], uv: [32, 0], inflate: 0.5 },
	{ name: 'cape', parent: 'body', pivot: [0, 24, 3] },
	{ name: 'rightArm', parent: 'body', pivot: [5, 22, 0], from: [4, 12, -2], to: [8, 24, 2], uv: [40, 16] },
	{ name: 'rightSleeve', parent: 'rightArm', pivot: [5, 22, 0], from: [4, 12, -2], to: [8, 24, 2], uv: [40, 32], inflate: 0.25 },
	{ name: 'rightItem', parent: 'rightArm', pivot: [6, 15, 1] },
	{ name: 'leftArm', parent: 'body', pivot: [-5, 22, 0], from: [-8, 12, -2], to: [-4, 24, 2], uv: [32, 48] },
	{ name: 'leftSleeve', parent: 'leftArm', pivot: [-5, 22, 0], from: [-8, 12, -2], to: [-4, 24, 2], uv: [48, 48], inflate: 0.25 },
	{ name: 'leftItem', parent: 'leftArm', pivot: [-6, 15, 1] },
	{ name: 'rightLeg', parent: 'root', pivot: [1.9, 12, 0], from: [-0.1, 0, -2], to: [3.9, 12, 2], uv: [0, 16] },
	{ name: 'rightPants', parent: 'rightLeg', pivot: [1.9, 12, 0], from: [-0.1, 0, -2], to: [3.9, 12, 2], uv: [0, 32], inflate: 0.25 },
	{ name: 'leftLeg', parent: 'root', pivot: [-1.9, 12, 0], from: [-3.9, 0, -2], to: [0.1, 12, 2], uv: [16, 48] },
	{ name: 'leftPants', parent: 'leftLeg', pivot: [-1.9, 12, 0], from: [-3.9, 0, -2], to: [0.1, 12, 2], uv: [0, 48], inflate: 0.25 },
];

// Arquivo pronto para o openFile. Sem caminho: o primeiro Salvar pergunta onde gravar
export function playerFile() {
	const elements = [], roots = [], groups = new Map();
	let n = 100;
	const cube = (b) => {
		const e = {
			name: b.name, box_uv: true, rescale: false, locked: false, render_order: 'default', allow_mirror_modeling: true,
			from: b.from, to: b.to, autouv: 0, color: 0, origin: b.pivot, rotation: [0, 0, 0], inflate: b.inflate || 0,
			uv_offset: b.uv, faces: boxUV(b.from, b.to, b.uv, false), type: 'cube', uuid: id(n++),
		};
		elements.push(e);
		return e.uuid;
	};
	BONES.forEach((b, i) => {
		const group = {
			name: b.name, origin: b.pivot, rotation: [0, 0, 0], color: 0, uuid: id(i + 1), export: true, mirror_uv: false,
			isOpen: true, locked: false, visibility: true, autouv: 0, children: [],
		};
		if (b.from) group.children.push(cube(b));
		groups.set(b.name, group);
		(b.parent ? groups.get(b.parent).children : roots).push(group);
	});
	const textures = [{
		name: 'player.png', path: '', folder: '', namespace: '', id: '0', width: 64, height: 64, uv_width: 64, uv_height: 64,
		particle: false, use_as_default: false, layers_enabled: false, sync_to_project: '', render_mode: 'default', render_sides: 'auto',
		frame_time: 1, frame_order_type: 'loop', frame_order: '', frame_interpolate: false, visible: true, internal: true, saved: false,
		uuid: id(50), source: SKIN,
	}];
	const bb = {
		meta: { format_version: '4.10', model_format: 'bedrock', box_uv: true },
		name: 'player', model_identifier: 'player', visible_box: [2, 3, 1],
		variable_placeholders: '', variable_placeholder_buttons: [], timeline_setups: [], unhandled_root_fields: {},
		resolution: { width: 64, height: 64 },
		elements, outliner: roots, textures, animations: [],
	};
	return { name: 'player.bbmodel', path: null, builtin: 'player', content: JSON.stringify(bb) };
}
