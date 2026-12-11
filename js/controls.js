// Controles (como os "custom shapes" / EZ Controls do Blender): formas de linha em volta dos bones,
// desenhadas por cima do modelo, que acompanham a pose e selecionam o bone ao clicar.
// Cada forma é uma lista de polilinhas em unidades de raio 1, no plano XZ (normal +Y, "deitada");
// o eixo do controle (X/Y/Z) escolhe a normal do plano.

const TAU = Math.PI * 2;

function ring(n = 48, r = 1, y = 0) {
	const pts = [];
	for (let i = 0; i <= n; i++) { const a = i / n * TAU; pts.push([Math.cos(a) * r, y, Math.sin(a) * r]); }
	return pts;
}
function poly(points2d, close = true) {
	const pts = points2d.map(([x, z]) => [x, 0, z]);
	if (close) pts.push(pts[0]);
	return pts;
}
function arc(a0, a1, n = 32, r = 1) {
	const pts = [];
	for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; pts.push([Math.cos(a) * r, 0, Math.sin(a) * r]); }
	return pts;
}

export const CONTROL_SHAPES = {
	circle: { label: 'Círculo', build: () => [ring()] },
	square: { label: 'Quadrado', build: () => [poly([[-1, -1], [1, -1], [1, 1], [-1, 1]])] },
	roundrect: { label: 'Pé (retângulo arredondado)', build: () => {
		const pts = [], r = 0.45, w = 0.6, h = 1;
		const corners = [[w - r, h - r, 0], [-(w - r), h - r, Math.PI / 2], [-(w - r), -(h - r), Math.PI], [w - r, -(h - r), Math.PI * 1.5]];
		for (const [cx, cz, a0] of corners) for (let i = 0; i <= 8; i++) { const a = a0 + i / 8 * Math.PI / 2; pts.push([cx + Math.cos(a) * r, 0, cz + Math.sin(a) * r]); }
		pts.push(pts[0]);
		return [pts];
	} },
	triangle: { label: 'Triângulo', build: () => [poly([[0, -1], [0.95, 0.75], [-0.95, 0.75]])] },
	diamond: { label: 'Losango', build: () => [poly([[0, -1], [1, 0], [0, 1], [-1, 0]])] },
	star: { label: 'Estrela', build: () => {
		const p = [];
		for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i / 10 * TAU, r = i % 2 ? 0.45 : 1; p.push([Math.cos(a) * r, Math.sin(a) * r]); }
		return [poly(p)];
	} },
	gear: { label: 'Engrenagem', build: () => {
		const pts = [], teeth = 10;
		for (let i = 0; i < teeth; i++) {
			const a = i / teeth * TAU, s = TAU / teeth;
			for (const [t, r] of [[0, 0.8], [0.15, 1], [0.45, 1], [0.6, 0.8]]) { const b = a + t * s; pts.push([Math.cos(b) * r, 0, Math.sin(b) * r]); }
		}
		pts.push(pts[0]);
		return [pts, ring(24, 0.4)];
	} },
	plus: { label: 'Cruz', build: () => [poly([[-0.3, -1], [0.3, -1], [0.3, -0.3], [1, -0.3], [1, 0.3], [0.3, 0.3], [0.3, 1], [-0.3, 1], [-0.3, 0.3], [-1, 0.3], [-1, -0.3], [-0.3, -0.3]])] },
	arrow: { label: 'Seta', build: () => [poly([[-0.25, 1], [0.25, 1], [0.25, -0.2], [0.6, -0.2], [0, -1], [-0.6, -0.2], [-0.25, -0.2]])] },
	arrow2: { label: 'Seta dupla', build: () => [poly([[0, -1], [0.55, -0.45], [0.2, -0.45], [0.2, 0.45], [0.55, 0.45], [0, 1], [-0.55, 0.45], [-0.2, 0.45], [-0.2, -0.45], [-0.55, -0.45]])] },
	arrows4: { label: '4 setas (mover)', build: () => {
		const p = [];
		const arm = [[0.15, 0.15], [0.15, 0.6], [0.35, 0.6], [0, 1], [-0.35, 0.6], [-0.15, 0.6], [-0.15, 0.15]];
		for (let k = 0; k < 4; k++) {
			const a = k * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
			for (const [x, z] of arm.slice(0, k === 0 ? arm.length : arm.length)) p.push([x * c - z * s, x * s + z * c]);
		}
		// remove pontos repetidos entre braços (o último de um = o primeiro do próximo)
		return [poly(p.filter((q, i) => i === 0 || Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) > 1e-6))];
	} },
	rotate: { label: 'Girar (círculo com setas)', build: () => {
		const a0 = 0.35, a1 = Math.PI - 0.35;
		const head = (a, dir) => {
			const c = [Math.cos(a), 0, Math.sin(a)], t = [-Math.sin(a) * dir, 0, Math.cos(a) * dir];
			const n = [Math.cos(a), 0, Math.sin(a)];
			return [[c[0] - t[0] * 0.3 + n[0] * 0.18, 0, c[2] - t[2] * 0.3 + n[2] * 0.18], c, [c[0] - t[0] * 0.3 - n[0] * 0.18, 0, c[2] - t[2] * 0.3 - n[2] * 0.18]];
		};
		return [arc(a0, a1), arc(Math.PI + a0, TAU - a0), head(a1, 1), head(TAU - a0, 1), head(a0, -1), head(Math.PI + a0, -1)];
	} },
	pin: { label: 'Alfinete (dedos)', build: () => [[[0, 0, 0], [0, 0, -0.6]], ring(24, 0.4).map(([x, y, z]) => [x, y, z - 1])] },
	sphere: { label: 'Esfera', build: () => [ring(), ring().map(([x, y, z]) => [x, z, y]), ring().map(([x, y, z]) => [y, x, z])] },
	cube: { label: 'Cubo', build: () => {
		const v = (x, y, z) => [x, y, z];
		const segs = [];
		for (const s of [-1, 1]) {
			segs.push([v(-1, s, -1), v(1, s, -1), v(1, s, 1), v(-1, s, 1), v(-1, s, -1)]);
		}
		for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) segs.push([v(x, -1, z), v(x, 1, z)]);
		return segs;
	} },
	pyramid: { label: 'Pirâmide', build: () => [poly([[-1, -1], [1, -1], [1, 1], [-1, 1]]), [[-1, 0, -1], [0, 1.4, 0], [1, 0, -1]], [[-1, 0, 1], [0, 1.4, 0], [1, 0, 1]]] },
};

export const CONTROL_COLORS = ['#ffd23c', '#3c8cff', '#ff4d4d', '#45d483', '#b48cff', '#ff9a3c', '#2fd4c4', '#ffffff'];

// Cor padrão pelo lado do bone (convenção do Blender: esquerda azul, direita vermelha, centro amarelo)
export function sideColor(name) {
	const n = String(name || '');
	if (/left|esq/i.test(n) || /(^|[._\s-])l([._\s-]|$)|[a-z]L$|_L\b/.test(n)) return '#3c8cff';
	if (/right|dir/i.test(n) || /(^|[._\s-])r([._\s-]|$)|[a-z]R$|_R\b/.test(n)) return '#ff4d4d';
	return '#ffd23c';
}

export function defaultControl(name, radius) {
	return {
		shape: 'circle',
		size: Math.max(2, Math.round((radius || 4) * 1.6 * 10) / 10),
		color: sideColor(name),
		axis: 'y', // normal do plano da forma (y = deitada, como um anel na cintura)
		rotation: [0, 0, 0],
		offset: [0, 0, 0],
		scale: [1, 1, 1],
	};
}

// Polilinhas da forma já com eixo, escala, tamanho, giro e deslocamento (espaço local do bone)
export function controlPolylines(c, THREE) {
	const shape = CONTROL_SHAPES[c.shape] || CONTROL_SHAPES.circle;
	const lines = shape.build();
	const m = new THREE.Matrix4();
	const sc = (c.scale || [1, 1, 1]).map(v => (Number(v) || 1) * (Number(c.size) || 1));
	const axisRot = new THREE.Matrix4();
	if (c.axis === 'x') axisRot.makeRotationZ(-Math.PI / 2);
	else if (c.axis === 'z') axisRot.makeRotationX(Math.PI / 2);
	const rot = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...(c.rotation || [0, 0, 0]).map(v => (Number(v) || 0) * Math.PI / 180), 'ZYX'));
	const off = c.offset || [0, 0, 0];
	m.makeTranslation(Number(off[0]) || 0, Number(off[1]) || 0, Number(off[2]) || 0).multiply(rot).multiply(axisRot).multiply(new THREE.Matrix4().makeScale(...sc));
	const v = new THREE.Vector3();
	return lines.map(pl => pl.map(p => v.set(p[0], p[1], p[2]).applyMatrix4(m).toArray()));
}

// Miniatura SVG da forma (para o seletor): vista de cima, levemente inclinada nas formas 3D
export function shapeIconPath(id) {
	const shape = CONTROL_SHAPES[id];
	if (!shape) return '';
	const solid = id === 'sphere' || id === 'cube' || id === 'pyramid';
	const proj = ([x, y, z]) => solid ? [x * 0.9 + z * 0.35, -y * 0.8 + z * 0.35] : [x, z];
	let d = '';
	for (const pl of shape.build()) {
		pl.forEach((p, i) => { const [a, b] = proj(p); d += (i ? 'L' : 'M') + (12 + a * 9).toFixed(1) + ' ' + (12 + b * 9).toFixed(1); });
	}
	return d;
}
