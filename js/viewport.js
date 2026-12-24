// Viewport 3D (three.js) — monta a cena a partir do Project interno
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { solveModifiers, ikEffectorLocal, limitRotationFans } from './modifiers.js';
import { boneHitbox } from './rigidbody.js';
import { controlPolylines } from './controls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

const DEG = Math.PI / 180;

// Cantos de cada face vistos de fora: [superior-esquerdo, superior-direito, inferior-esquerdo, inferior-direito]
// Cada canto é [x, y, z] onde 0 = mínimo e 1 = máximo do cubo.
const FACE_CORNERS = {
	north: [[1, 1, 0], [0, 1, 0], [1, 0, 0], [0, 0, 0]],
	south: [[0, 1, 1], [1, 1, 1], [0, 0, 1], [1, 0, 1]],
	east: [[1, 1, 1], [1, 1, 0], [1, 0, 1], [1, 0, 0]],
	west: [[0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 0, 1]],
	up: [[0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]],
	down: [[0, 0, 1], [1, 0, 1], [0, 0, 0], [1, 0, 0]],
};
const CLICK_THROUGH_ALPHA = 10; // de 0 a 255: até aqui o clique atravessa o pixel
const OPPOSITE_FACE = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
const FACE_NORMALS = {
	north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0],
};

export class Viewport {
	constructor(container) {
		this.container = container;
		this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
		this.renderer.setPixelRatio(window.devicePixelRatio);
		this.renderer.setClearColor(0x2a2e36);
		container.appendChild(this.renderer.domElement);

		this.scene = new THREE.Scene();
		this.camera = new THREE.PerspectiveCamera(45, 1, 0.5, 4000);
		this.perspCamera = this.camera;
		this.camera.position.set(-38, 34, -48);
		this.controls = new OrbitControls(this.camera, this.renderer.domElement);
		this.controls.target.set(0, 8, 0);
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.15;
		this.controls.screenSpacePanning = true;
		// O zoom do OrbitControls é bloqueado enquanto se gira a câmera; usamos um zoom próprio
		this.controls.enableZoom = false;
		this.setupWheelZoom();

		this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6a6a7a, 1.6));
		const sun = new THREE.DirectionalLight(0xffffff, 1.4);
		sun.position.set(-20, 60, -35);
		this.scene.add(sun);
		const fill = new THREE.DirectionalLight(0xffffff, 0.45);
		fill.position.set(30, -10, 40);
		this.scene.add(fill);

		this.gridGroup = this.createGrid();
		this.scene.add(this.gridGroup);
		this.ground = this.createGround();
		this.scene.add(this.ground);

		this.modelRoot = new THREE.Group();
		this.scene.add(this.modelRoot);
		this.objectsByUuid = new Map();
		this.bones = [];
		this.locators = new Map();
		this.afterPose = () => { solveModifiers(this); this.updateModifierLines(); this.updateKneeLines(); this.updateOffsetLines(); };
		this.materials = [];
		this.textures = [];
		this.onSelect = null;
		this.onFrame = null;

		this.setupGizmo();
		this.raycaster = new THREE.Raycaster();
		this.setupPicking();

		this.resizeObserver = new ResizeObserver(() => this.resize());
		this.resizeObserver.observe(container);
		this.resize();

		this.timer = new THREE.Timer();
		this.renderer.setAnimationLoop(() => this.loop());
	}

	createGrid() {
		const group = new THREE.Group();
		const grid = new THREE.GridHelper(64, 64, 0x4b5261, 0x363b45);
		grid.material.transparent = true;
		grid.material.opacity = 0.9;
		group.add(grid);
		// Linhas da grade que caem na borda de um bloco: com o chão ligado saem, para a linha do chão aparecer
		// (cada volta do GridHelper gera uma linha em X e uma em Z: 4 vértices)
		const full = [...Array((64 + 1) * 4).keys()];
		const inner = full.filter(i => (Math.floor(i / 4) - 32 + 8) % 16 !== 0);
		this.setPixelGridEdges = (on) => grid.geometry.setIndex(on ? null : inner);
		// Contorno do bloco 16x16
		const block = new THREE.LineSegments(
			new THREE.EdgesGeometry(new THREE.PlaneGeometry(16, 16).rotateX(-Math.PI / 2)),
			new THREE.LineBasicMaterial({ color: 0x8892a6 })
		);
		block.position.y = 0.01;
		group.add(block);
		// Eixos (X vermelho, Z azul)
		const axis = (color, to) => new THREE.Line(
			new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.02, 0), to]),
			new THREE.LineBasicMaterial({ color })
		);
		group.add(axis(0xe2524d, new THREE.Vector3(8, 0.02, 0)));
		group.add(axis(0x4d7fe2, new THREE.Vector3(0, 0.02, 8)));
		// Marcador de norte (direção -Z)
		const north = new THREE.Mesh(
			new THREE.ConeGeometry(0.9, 2, 3).rotateX(-Math.PI / 2),
			new THREE.MeshBasicMaterial({ color: 0x8892a6 })
		);
		north.position.set(0, 0.02, -10);
		group.add(north);
		return group;
	}

	// Chão infinito com linhas a cada bloco (16 px), alinhadas ao contorno do bloco central (-8 a 8).
	// Um retângulo cobre a tela e cada pixel calcula onde o raio da câmera bate em y = 0: não há borda, e
	// funciona em perspectiva e na vista ortográfica. Escreve a profundidade, então tapa o que está abaixo.
	createGround() {
		const material = new THREE.ShaderMaterial({
			transparent: true,
			uniforms: {
				camWorld: { value: new THREE.Matrix4() }, projInv: { value: new THREE.Matrix4() }, viewProj: { value: new THREE.Matrix4() },
				fill: { value: new THREE.Color(0x3a404b) }, line: { value: new THREE.Color(0x6a7388) }, opacity: { value: 1 },
			},
			vertexShader: 'varying vec2 vNdc; void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }',
			fragmentShader: `
				varying vec2 vNdc;
				uniform mat4 camWorld, projInv, viewProj;
				uniform vec3 fill, line;
				uniform float opacity;
				const float GROUND_Y = -0.03; // um fio abaixo do zero: a sola encostada no chão não pisca
				void main() {
					vec4 onNear = projInv * vec4(vNdc, -1.0, 1.0);
					vec3 origin = isOrthographic ? (camWorld * vec4(onNear.xyz / onNear.w, 1.0)).xyz : camWorld[3].xyz;
					vec3 dir = isOrthographic ? -camWorld[2].xyz : mat3(camWorld) * (onNear.xyz / onNear.w);
					dir = normalize(dir);
					float t = (GROUND_Y - origin.y) / (abs(dir.y) < 1e-6 ? 1e-6 : dir.y);
					vec3 hit = origin + dir * t;
					// Linhas com ~1 pixel; onde os blocos ficam menores que alguns pixels elas somem (sem chiado)
					vec2 block = (hit.xz - 8.0) / 16.0;
					vec2 px = max(fwidth(block), 1e-6);
					vec2 dist = abs(fract(block - 0.5) - 0.5) / px;
					vec2 on = (1.0 - smoothstep(0.5, 1.5, dist)) * (1.0 - smoothstep(0.02, 0.35, px));
					if (t <= 0.0 || abs(dir.y) < 1e-6) discard;
					vec4 clip = viewProj * vec4(hit, 1.0);
					gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 0.9999999);
					float horizon = isOrthographic ? 1.0 : smoothstep(0.0, 0.05, abs(dir.y));
					gl_FragColor = vec4(mix(fill, line, max(on.x, on.y)), opacity * horizon);
					#include <colorspace_fragment>
				}`,
		});
		const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
		mesh.frustumCulled = false;
		mesh.renderOrder = -1;
		mesh.raycast = () => {};
		mesh.visible = false;
		const forward = new THREE.Vector3();
		mesh.onBeforeRender = (renderer, scene, camera) => {
			const u = material.uniforms;
			u.camWorld.value.copy(camera.matrixWorld);
			u.projInv.value.copy(camera.projectionMatrixInverse);
			u.viewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
			material.uniformsNeedUpdate = true;
			// Vista por baixo: quase transparente e sem tapar, para ver a sola dos pés
			const below = camera.isOrthographicCamera ? camera.getWorldDirection(forward).y > 0 : camera.matrixWorld.elements[13] < 0;
			u.opacity.value = below ? 0.35 : 1;
			material.depthWrite = !below;
		};
		return mesh;
	}
	setGroundVisible(visible) {
		this.ground.visible = visible;
		this.setPixelGridEdges(!visible);
	}

	resize() {
		const w = this.container.clientWidth || 1;
		const h = this.container.clientHeight || 1;
		this.renderer.setSize(w, h, false);
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
	}

	loop() {
		this.timer.update();
		const delta = Math.min(this.timer.getDelta(), 0.1);
		if (this.onFrame) this.onFrame(delta);
		this.controls.update();
		if (this.camera.isOrthographicCamera) this.updateOrthoFrustum();
		this.updateLimitFans();
		this.renderer.render(this.scene, this.camera);
	}

	// Vista ortográfica: troca a câmera (mesma posição/alvo). O tamanho do quadro segue a distância
	// até o alvo, então o zoom da roda, o enquadrar e as vistas numéricas funcionam igual.
	setOrtho(on) {
		if (on === !!this.camera.isOrthographicCamera) return;
		const from = this.camera;
		let cam;
		if (on) {
			if (!this.orthoCamera) { this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -4000, 4000); this.orthoCamera.fov = 45; }
			cam = this.orthoCamera;
		} else cam = this.perspCamera;
		cam.position.copy(from.position);
		cam.quaternion.copy(from.quaternion);
		cam.up.copy(from.up);
		this.camera = cam;
		this.controls.object = cam;
		if (this.gizmo) this.gizmo.camera = cam;
		if (on) this.updateOrthoFrustum();
		this.controls.update();
	}
	updateOrthoFrustum() {
		const cam = this.camera;
		const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
		const half = cam.position.distanceTo(this.controls.target) * Math.tan(this.perspCamera.fov * DEG / 2);
		if (cam.top === half && cam.right === half * w / h) return;
		cam.top = half; cam.bottom = -half;
		cam.right = half * w / h; cam.left = -cam.right;
		cam.updateProjectionMatrix();
	}

	// Caminho de movimento: linha da trajetória da ponta de cada bone, pontos nos keyframes
	// paths: [{ points: [Vector3 mundo], keys: [índices com keyframe] }]
	setMotionPaths(paths) {
		if (this.motionGroup) {
			this.scene.remove(this.motionGroup);
			this.motionGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
			this.motionGroup = null;
		}
		if (!paths.length) return;
		const colors = [0xffb340, 0x40d0ff, 0xff60c0, 0x80ff60, 0xc080ff, 0xffff60];
		const group = new THREE.Group();
		paths.forEach((p, i) => {
			const color = colors[i % colors.length];
			const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(p.points), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false }));
			line.renderOrder = 7;
			line.raycast = () => {};
			group.add(line);
			// Pontinhos a cada quadro e pontos maiores nos keyframes
			const frames = new THREE.Points(new THREE.BufferGeometry().setFromPoints(p.points), new THREE.PointsMaterial({ color, size: 3, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.6 }));
			frames.renderOrder = 7;
			frames.raycast = () => {};
			group.add(frames);
			const keys = p.keys.map(k => p.points[k]);
			if (keys.length) {
				const dots = new THREE.Points(new THREE.BufferGeometry().setFromPoints(keys), new THREE.PointsMaterial({ color: 0xffffff, size: 7, sizeAttenuation: false, depthTest: false }));
				dots.renderOrder = 8;
				dots.raycast = () => {};
				group.add(dots);
			}
		});
		this.motionGroup = group;
		this.scene.add(group);
	}

	// Esconde tudo que não é o modelo (grade, gizmo, locators, linhas, contornos) para exportar vídeo
	hideHelpers() {
		this.helpersHidden = true;
		this.clearLimitFans();
		const keep = new Set([this.scene]);
		this.modelRoot.traverse(o => {
			if (o.isMesh && o.userData.selectable && !o.userData.locator) for (let p = o; p; p = p.parent) keep.add(p);
		});
		const hidden = [];
		this.scene.traverse(o => {
			if (keep.has(o) || o.isLight || !o.visible) return;
			if (o.isMesh && o.userData.selectable && !o.userData.locator) return;
			// Filhos de meshes do modelo (ex.: arestas) também somem
			hidden.push(o);
		});
		for (const o of hidden) o.visible = false;
		return hidden;
	}
	restoreHelpers(hidden) {
		this.helpersHidden = false;
		for (const o of hidden) o.visible = true;
	}

	// Leques do Limit Rotation (limitFanMods: modificadores a mostrar; refeitos a cada quadro para
	// acompanhar a pose, a reprodução e o gizmo)
	clearLimitFans() {
		if (!this.limitGroup) return;
		this.scene.remove(this.limitGroup);
		this.limitGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
		this.limitGroup = null;
	}
	updateLimitFans() {
		this.clearLimitFans();
		const mods = this.limitFanMods;
		if (!mods || !mods.length || this.helpersHidden || !this.modelRoot) return;
		if (!this.limitMats) {
			const fan = (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
			const line = (c, o = 0.9) => new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o, depthTest: false });
			this.limitMats = {
				X: { fan: fan(0xff4d4d), line: line(0xff6b6b) }, Y: { fan: fan(0x4fdc5a), line: line(0x6be476) }, Z: { fan: fan(0x4d8dff), line: line(0x6ea4ff) },
				current: line(0xffffff, 1), requested: new THREE.LineDashedMaterial({ color: 0xff3b3b, dashSize: 1, gapSize: 0.7, depthTest: false, transparent: true }),
				dot: new THREE.PointsMaterial({ color: 0xffffff, size: 7, sizeAttenuation: false, depthTest: false }),
				reqDot: new THREE.PointsMaterial({ color: 0xff3b3b, size: 6, sizeAttenuation: false, depthTest: false }),
			};
		}
		const M = this.limitMats;
		const group = new THREE.Group();
		const add = (o, order) => { o.renderOrder = order; o.raycast = () => {}; group.add(o); };
		for (const mod of mods) {
			let data;
			try { data = limitRotationFans(this, mod); } catch (e) { data = null; }
			if (!data) continue;
			const p = data.pivot;
			for (const ax of data.axes) {
				const mat = M[ax.axis];
				// leque (triângulos do pivô até o arco)
				const pos = [];
				for (let k = 0; k < ax.arc.length - 1; k++) pos.push(p.x, p.y, p.z, ax.arc[k].x, ax.arc[k].y, ax.arc[k].z, ax.arc[k + 1].x, ax.arc[k + 1].y, ax.arc[k + 1].z);
				const g = new THREE.BufferGeometry();
				g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
				add(new THREE.Mesh(g, mat.fan), 5);
				// borda: mín. → arco → máx.
				add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, ...ax.arc, p]), mat.line), 6);
				// ângulo atual
				add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, ax.current]), M.current), 7);
				add(new THREE.Points(new THREE.BufferGeometry().setFromPoints([ax.current]), M.dot), 8);
				// pedido pelos keyframes, fora do limite (tracejado vermelho)
				if (ax.requested) {
					const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([p, ax.requested]), M.requested);
					l.computeLineDistances();
					add(l, 7);
					add(new THREE.Points(new THREE.BufferGeometry().setFromPoints([ax.requested]), M.reqDot), 8);
				}
			}
		}
		this.limitGroup = group;
		this.scene.add(group);
	}

	setGridVisible(visible) {
		this.gridGroup.visible = visible;
	}

	// Zoom pela roda do mouse — funciona inclusive durante órbita/pan
	setupWheelZoom() {
		this.renderer.domElement.addEventListener('wheel', (e) => {
			e.preventDefault();
			const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
			const scale = Math.pow(0.9, -delta / 100);
			const offset = this.camera.position.clone().sub(this.controls.target);
			const dist = THREE.MathUtils.clamp(offset.length() * scale, 1, 3000);
			offset.setLength(dist);
			this.camera.position.copy(this.controls.target).add(offset);
		}, { passive: false });
	}

	getCameraState() {
		return { position: this.camera.position.toArray(), target: this.controls.target.toArray() };
	}

	setCameraState(state) {
		if (!state) return;
		this.camera.position.fromArray(state.position);
		this.controls.target.fromArray(state.target);
		this.controls.update();
	}

	// ------------------------------------------------------------------
	// Gizmo (mover / girar bones)
	// ------------------------------------------------------------------

	setupGizmo() {
		this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
		this.gizmo.setMode('rotate');
		this.gizmo.setSpace('local');
		this.space = 'local';
		this.gizmo.setSize(0.9);
		this.scene.add(this.gizmo.getHelper());
		this.onGizmoStart = null;
		this.onGizmoChange = null;
		this.onGizmoEnd = null;
		this.gizmo.addEventListener('dragging-changed', (e) => {
			this.controls.enabled = !e.value;
		});
		this.gizmo.addEventListener('mouseDown', () => {
			// Escala: o arraste parte de 1, então obj.scale vira o fator do arraste (o app aplica sobre a
			// escala de cada bone; sem isto, um bone em escala 0 nunca voltaria a crescer)
			if (this.gizmo.getMode() === 'scale') {
				this.gizmo._scaleStart.set(1, 1, 1);
				this.scaleFrom = this.lastPointer;
			}
			if (this.onGizmoPrepare) this.onGizmoPrepare(); if (this.onGizmoStart) this.onGizmoStart();
		});
		this.gizmo.addEventListener('mouseUp', () => this.onGizmoEnd && this.onGizmoEnd());
		this.gizmo.addEventListener('objectChange', () => {
			if (this.gizmo.object && this.gizmo.getMode() === 'scale') {
				this.scaleDragged = true;
				// Cubo do centro: 100 px para a direita ou para cima = +1×. O padrão do TransformControls divide
				// pela distância do clique ao centro (quase zero ali), e a escala disparava
				if (this.gizmo.axis === 'XYZ' && this.scaleFrom) {
					const [x, y] = this.lastPointer, [x0, y0] = this.scaleFrom;
					this.gizmo.object.scale.setScalar(Math.max(0, 1 + (x - x0 - (y - y0)) / 100));
				}
			}
			if (this.gizmo.object && this.onGizmoChange) this.onGizmoChange(this.gizmo.object, this.gizmo.getMode());
		});
		this.setupCircularRotation();
		this.modeling = false;
		this.modelHandle = new THREE.Group();
		this.scene.add(this.modelHandle);
		const pts = [], cols = [];
		[[1, .32, .3], [.42, .88, .42], [.35, .6, 1]].forEach((c, i) => { for (const s of [-1, 1]) { pts.push(new THREE.Vector3().setComponent(i, s * 1.5)); cols.push(...c); } });
		const geo = new THREE.BufferGeometry().setFromPoints(pts);
		geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
		this.modelPivot = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }));
		this.modelPivot.renderOrder = 9;
		this.modelPivot.raycast = () => {};
		this.modelPivot.visible = false;
		this.scene.add(this.modelPivot);
	}

	// Rotação circular: o ângulo segue o mouse girando em volta do centro do gizmo
	// (substitui o comportamento padrão do TransformControls, que é linear).
	setupCircularRotation() {
		const el = this.renderer.domElement;
		el.addEventListener('pointerdown', (e) => {
			const gizmo = this.gizmo;
			if (e.button !== 0 || !gizmo.object || gizmo.getMode() !== 'rotate') return;
			if (!['X', 'Y', 'Z', 'E'].includes(gizmo.axis)) return;
			e.stopImmediatePropagation();
			e.preventDefault();
			// Antes de medir a pose inicial (ex.: pausa a física da cadeia para girar a pose base)
			if (this.onGizmoPrepare) this.onGizmoPrepare();
			this.modelRoot.updateMatrixWorld(true);

			const obj = gizmo.object;
			const axisName = gizmo.axis;
			const center = obj.getWorldPosition(new THREE.Vector3());
			const startWorldQuat = obj.getWorldQuaternion(new THREE.Quaternion());
			const parentWorldQuat = obj.parent.getWorldQuaternion(new THREE.Quaternion());
			const parentInv = parentWorldQuat.clone().invert();
			const unit = new THREE.Vector3(axisName === 'X' ? 1 : 0, axisName === 'Y' ? 1 : 0, axisName === 'Z' ? 1 : 0);
			const axis = axisName === 'E'
				? this.camera.getWorldDirection(new THREE.Vector3()).negate()
				: (this.space === 'local' ? unit.applyQuaternion(startWorldQuat) : unit);
			const toCamera = this.camera.position.clone().sub(center).normalize();
			const facing = axis.dot(toCamera);
			const sign = facing >= 0 ? 1 : -1;

			// Ângulo medido no plano do anel (estável); se o anel estiver quase de lado,
			// usa o ângulo na tela em volta do centro.
			const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axis, center);
			const basisU = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
			const basisW = new THREE.Vector3().crossVectors(axis, basisU);
			const usePlane = Math.abs(facing) > 0.2;
			const raycaster = new THREE.Raycaster();
			const hit = new THREE.Vector3();
			const angleAt = (ev) => {
				const rect = el.getBoundingClientRect();
				if (usePlane) {
					raycaster.setFromCamera(new THREE.Vector2(
						((ev.clientX - rect.left) / rect.width) * 2 - 1,
						-((ev.clientY - rect.top) / rect.height) * 2 + 1
					), this.camera);
					if (raycaster.ray.intersectPlane(plane, hit)) {
						hit.sub(center);
						return Math.atan2(hit.dot(basisW), hit.dot(basisU));
					}
				}
				const p = center.clone().project(this.camera);
				const cx = rect.left + (p.x + 1) / 2 * rect.width, cy = rect.top + (1 - p.y) / 2 * rect.height;
				// Na tela, o ângulo cresce no sentido horário (y para baixo); a rotação positiva é anti-horária
				return -sign * Math.atan2(ev.clientY - cy, ev.clientX - cx);
			};
			let lastAngle = angleAt(e);
			let total = 0;

			gizmo.enabled = false;
			this.controls.enabled = false;
			el.setPointerCapture(e.pointerId);
			// A rotação só começa depois de o mouse andar alguns pixels: um clique simples
			// num anel vale como clique de seleção (com Ctrl/Shift)
			let started = false;
			const downAt = [e.clientX, e.clientY];

			const move = (ev) => {
				if (!started) {
					if (Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) < 4) return;
					started = true;
					lastAngle = angleAt(ev);
					if (this.onGizmoStart) this.onGizmoStart();
				}
				const a = angleAt(ev);
				let d = a - lastAngle;
				if (d > Math.PI) d -= Math.PI * 2;
				if (d < -Math.PI) d += Math.PI * 2;
				lastAngle = a;
				total += d;
				// Snap no ângulo do próprio arraste (não nos componentes Euler, que distorce o eixo)
				const step = this.rotationSnapRad || 0;
				const applied = step > 0 ? Math.round(total / step) * step : total;
				const q = new THREE.Quaternion().setFromAxisAngle(axis, applied);
				// Pai atual (o IK pode ter mudado o pai durante o arraste): a rotação no mundo segue o mouse
				obj.parent.updateWorldMatrix(true, false);
				obj.quaternion.copy(obj.parent.getWorldQuaternion(new THREE.Quaternion()).invert()).multiply(q).multiply(startWorldQuat);
				if (this.onGizmoChange) this.onGizmoChange(obj, 'rotate');
			};
			const up = (ev) => {
				el.removeEventListener('pointermove', move);
				el.removeEventListener('pointerup', up);
				el.removeEventListener('pointercancel', up);
				gizmo.enabled = true;
				this.controls.enabled = true;
				if (started) { if (this.onGizmoEnd) this.onGizmoEnd(); return; }
				if (this.onGizmoCancel) this.onGizmoCancel();
				if (ev.type === 'pointerup' && this.onSelect) {
					this.onSelect(this.pick(ev.clientX, ev.clientY), { ctrl: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey });
				}
			};
			el.addEventListener('pointermove', move);
			el.addEventListener('pointerup', up);
			el.addEventListener('pointercancel', up);
		}, { capture: true });
	}

	setTransformMode(mode) {
		this.gizmo.setMode(mode);
	}

	// Snaps: rotação em graus, posição em pixels (aplicados ao arraste, no espaço dos eixos do gizmo)
	setSnaps(rotationDeg, position) {
		this.rotationSnapRad = rotationDeg > 0 ? rotationDeg * Math.PI / 180 : 0;
		this.positionSnap = position > 0 ? position : 0;
		this.gizmo.setTranslationSnap(this.positionSnap || null);
	}

	// ------------------------------------------------------------------
	// Onion skin: contorno do bone (e filhos) em outro momento da animação
	// entries: [{ geometry, matrix }] com matrizes de mundo já calculadas
	// ------------------------------------------------------------------
	setOnion(entries) {
		this.clearOnion();
		if (!this.onionMaterial) {
			this.onionMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthTest: false });
		}
		this.onionGroup = new THREE.Group();
		this.onionGroup.renderOrder = 3;
		for (const { geometry, matrix } of entries) {
			const line = new THREE.LineSegments(this.edgesOf(geometry), this.onionMaterial);
			line.matrixAutoUpdate = false;
			line.matrix.copy(matrix);
			line.renderOrder = 3;
			line.raycast = () => {};
			this.onionGroup.add(line);
		}
		this.scene.add(this.onionGroup);
	}

	clearOnion() {
		if (this.onionGroup) {
			this.scene.remove(this.onionGroup);
			this.onionGroup = null;
		}
	}

	// Arestas por geometria ficam em cache (o onion é recalculado a cada mudança)
	edgesOf(geometry) {
		if (!this.edgesCache) this.edgesCache = new WeakMap();
		let edges = this.edgesCache.get(geometry);
		if (!edges) { edges = new THREE.EdgesGeometry(geometry, 1); this.edgesCache.set(geometry, edges); }
		return edges;
	}

	// Eixos do gizmo: 'local' (do bone) ou 'world' (globais)
	setSpace(space) {
		this.space = space;
		this.gizmo.setSpace(space);
	}

	// ------------------------------------------------------------------
	// Mover com o mouse (G, estilo Blender): X/Y/Z restringem o eixo,
	// clique ou Enter confirma, botão direito ou Esc cancela.
	// ------------------------------------------------------------------

	startGrab(uuid) {
		const obj = this.modeling ? this.gizmo.object : uuid ? this.objectsByUuid.get(uuid) : null;
		if (!obj || this.grab) return false;
		if (this.onGizmoPrepare) { this.onGizmoPrepare(); this.modelRoot.updateMatrixWorld(true); }
		const el = this.renderer.domElement;
		const center = obj.getWorldPosition(new THREE.Vector3());
		const viewNormal = this.camera.getWorldDirection(new THREE.Vector3());
		this.grab = {
			obj,
			startPosition: obj.position.clone(),
			startWorld: center.clone(),
			plane: new THREE.Plane().setFromNormalAndCoplanarPoint(viewNormal, center),
			startHit: null,
			axis: null,
			pointer: this.lastPointer ? this.lastPointer.slice() : null,
		};
		this.controls.enabled = false;
		this.gizmo.enabled = false;
		el.classList.add('grabbing');
		if (this.onGizmoStart) this.onGizmoStart();
		this.grab.move = (ev) => this.updateGrab(ev.clientX, ev.clientY);
		this.grab.down = (ev) => {
			ev.preventDefault();
			ev.stopImmediatePropagation();
			this.endGrab(ev.button !== 0);
		};
		this.grab.context = (ev) => ev.preventDefault();
		window.addEventListener('pointermove', this.grab.move, true);
		window.addEventListener('pointerdown', this.grab.down, true);
		window.addEventListener('contextmenu', this.grab.context, true);
		if (this.grab.pointer) this.grab.startHit = this.planeHit(...this.grab.pointer);
		return true;
	}

	planeHit(clientX, clientY) {
		const rect = this.renderer.domElement.getBoundingClientRect();
		this.raycaster.setFromCamera(new THREE.Vector2(
			((clientX - rect.left) / rect.width) * 2 - 1,
			-((clientY - rect.top) / rect.height) * 2 + 1
		), this.camera);
		const hit = new THREE.Vector3();
		return this.raycaster.ray.intersectPlane(this.grab.plane, hit) ? hit : null;
	}

	// Raio do mouse na cena
	mouseRay(clientX, clientY) {
		const rect = this.renderer.domElement.getBoundingClientRect();
		this.raycaster.setFromCamera(new THREE.Vector2(
			((clientX - rect.left) / rect.width) * 2 - 1,
			-((clientY - rect.top) / rect.height) * 2 + 1
		), this.camera);
		return this.raycaster.ray;
	}

	updateGrab(clientX, clientY) {
		const g = this.grab;
		if (!g) return;
		g.pointer = [clientX, clientY];
		const hit = this.planeHit(clientX, clientY);
		if (!hit) return;
		if (!g.startHit) { g.startHit = hit; return; }
		const delta = hit.clone().sub(g.startHit);
		const ray = this.mouseRay(clientX, clientY);
		const pxWorld = this.modelRoot.getWorldScale(new THREE.Vector3()).x || 1; // 1 px do modelo no mundo
		const typed = g.typed !== undefined && g.typed !== '' && g.typed !== '-' && Number.isFinite(Number(g.typed)) ? Number(g.typed) : null;
		const step = this.positionSnap || 0;
		if (g.axis && !g.planeLock) {
			// Eixo: ponto da reta do eixo mais perto do raio do mouse (a diferença desde o começo)
			const dir = g.axisVector;
			if (typed !== null) delta.copy(dir).multiplyScalar(typed * pxWorld);
			else {
				const along = (r) => {
					const w0 = g.startWorld.clone().sub(r.origin);
					const b = dir.dot(r.direction), d = dir.dot(w0), e = r.direction.dot(w0);
					const den = 1 - b * b;
					return den < 1e-4 ? null : (b * e - d) / den;
				};
				const t = along(ray);
				if (t === null) {
					// Eixo apontando para a câmera: usa o movimento vertical da tela
					const amount = -(clientY - g.startClient[1]) * 0.05 * g.startWorld.distanceTo(this.camera.position) / 20;
					delta.copy(dir).multiplyScalar(amount);
				} else {
					if (g.startAlong === undefined) g.startAlong = t;
					let len = t - g.startAlong;
					if (step) len = Math.round(len / (step * pxWorld)) * step * pxWorld;
					delta.copy(dir).multiplyScalar(len);
				}
			}
		} else if (g.axis && g.planeLock) {
			// Plano (Shift + eixo): move nos outros dois eixos; o eixo travado não muda
			const n = g.axisVector;
			const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, g.startWorld);
			const p = new THREE.Vector3();
			if (Math.abs(n.dot(ray.direction)) > 0.05 && ray.intersectPlane(plane, p)) {
				if (!g.startPlaneHit) g.startPlaneHit = p.clone();
				delta.copy(p).sub(g.startPlaneHit);
			} else delta.sub(n.clone().multiplyScalar(delta.dot(n))); // plano de lado: projeta o movimento da tela
			if (step) for (const u of g.planeAxes) {
				const c = delta.dot(u);
				delta.addScaledVector(u, Math.round(c / (step * pxWorld)) * step * pxWorld - c);
			}
		}
		// Converte o deslocamento do mundo para o espaço do pai do bone
		const parentInv = g.obj.parent.matrixWorld.clone().invert();
		const a = g.startWorld.clone().applyMatrix4(parentInv);
		const offset = g.startWorld.clone().add(delta).applyMatrix4(parentInv).sub(a);
		if (!g.axis && step) offset.set(Math.round(offset.x / step) * step, Math.round(offset.y / step) * step, Math.round(offset.z / step) * step);
		g.obj.position.copy(g.startPosition).add(offset);
		if (this.onGizmoChange) this.onGizmoChange(g.obj, 'translate');
		this.reportGrab();
	}

	// Como no Blender: X/Y/Z trava no eixo (1ª vez no modo de eixos atual, 2ª no outro, 3ª solta);
	// Shift+X/Y/Z trava o plano (move nos outros dois eixos).
	setGrabAxis(axisName, plane) {
		const g = this.grab;
		if (!g) return;
		plane = !!plane;
		const other = this.space === 'local' ? 'global' : 'local';
		if (g.axis === axisName && g.planeLock === plane) {
			if (g.axisSpace === this.space) g.axisSpace = other; else g.axis = null;
		} else {
			g.axis = axisName;
			g.planeLock = plane;
			g.axisSpace = this.space;
		}
		g.startAlong = undefined;
		g.startPlaneHit = null;
		if (g.axis) {
			const q = g.axisSpace === 'local' ? g.obj.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
			const unit = (n) => new THREE.Vector3(n === 'X' ? 1 : 0, n === 'Y' ? 1 : 0, n === 'Z' ? 1 : 0).applyQuaternion(q).normalize();
			g.axisVector = unit(axisName);
			g.planeAxes = ['X', 'Y', 'Z'].filter(n => n !== axisName).map(unit);
			g.startClient = g.pointer ? g.pointer.slice() : [0, 0];
		}
		this.updateGrabGuides();
		if (g.pointer) this.updateGrab(...g.pointer); else this.reportGrab();
	}

	// Valor digitado durante o G (px no eixo travado), como no Blender: G X 4 Enter
	typeGrab(key) {
		const g = this.grab;
		if (!g) return;
		let t = g.typed || '';
		if (key === 'Backspace') t = t.slice(0, -1);
		else if (key === '-') t = t.startsWith('-') ? t.slice(1) : '-' + t;
		else if (key === '.' || key === ',') { if (!t.includes('.')) t += '.'; }
		else t += key;
		g.typed = t;
		if (g.pointer) this.updateGrab(...g.pointer); else this.reportGrab();
	}

	// Linhas do eixo/plano travado (vermelho X, verde Y, azul Z), passando pela posição inicial
	updateGrabGuides() {
		this.clearGrabGuides();
		const g = this.grab;
		if (!g || !g.axis) return;
		const colors = { X: 0xff5a5a, Y: 0x6be26b, Z: 0x5a9bff };
		const names = g.planeLock ? ['X', 'Y', 'Z'].filter(n => n !== g.axis) : [g.axis];
		const vecs = g.planeLock ? g.planeAxes : [g.axisVector];
		const L = Math.max(200, this.camera.position.distanceTo(g.startWorld) * 20);
		this.grabGuides = names.map((n, i) => {
			const v = vecs[i];
			const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([g.startWorld.clone().addScaledVector(v, -L), g.startWorld.clone().addScaledVector(v, L)]),
				new THREE.LineBasicMaterial({ color: colors[n], depthTest: false, transparent: true, opacity: 0.85 }));
			line.renderOrder = 8;
			line.raycast = () => {};
			this.scene.add(line);
			return line;
		});
	}
	clearGrabGuides() {
		for (const l of this.grabGuides || []) { this.scene.remove(l); l.geometry.dispose(); l.material.dispose(); }
		this.grabGuides = [];
	}

	// Avisa a interface do estado do G (texto no viewport)
	reportGrab() {
		const g = this.grab;
		if (!this.onGrabInfo) return;
		if (!g) { this.onGrabInfo(null); return; }
		const off = g.obj.position.clone().sub(g.startPosition);
		this.onGrabInfo({ axis: g.axis, plane: !!g.planeLock, space: g.axisSpace, typed: g.typed || '', offset: [off.x, off.y, off.z] });
	}

	// cancel = true restaura a posição inicial
	endGrab(cancel) {
		const g = this.grab;
		if (!g) return;
		window.removeEventListener('pointermove', g.move, true);
		window.removeEventListener('pointerdown', g.down, true);
		setTimeout(() => window.removeEventListener('contextmenu', g.context, true), 0);
		this.grab = null;
		this.clearGrabGuides();
		this.reportGrab();
		this.controls.enabled = true;
		this.gizmo.enabled = true;
		this.renderer.domElement.classList.remove('grabbing');
		if (this.onGrabEnd) this.onGrabEnd(cancel);
	}

	attachGizmo(uuid) {
		const obj = uuid ? this.objectsByUuid.get(uuid) : null;
		if (obj) this.gizmo.attach(obj);
		else this.gizmo.detach();
	}

	// ------------------------------------------------------------------
	// Construção do modelo
	// ------------------------------------------------------------------

	clear() {
		this.gizmo.detach();
		this.clearModel();
		this.materials.forEach(m => m.dispose());
		this.textures.forEach(t => t && t.dispose());
		this.materials = [];
		this.textures = [];
	}

	// Só a geometria: texturas, materiais e câmera ficam
	clearModel() {
		this.select(null);
		this.modelRoot.traverse(obj => {
			if (obj.geometry) obj.geometry.dispose();
		});
		this.modelRoot.clear();
		(this.meshMaterials || []).forEach(m => m.dispose());
		this.meshMaterials = [];
		this.objectsByUuid.clear();
		if (this.controlLines) this.controlLines.clear();
		this.bones = [];
		this.locators = new Map();
		this.clearModifierLines();
	}

	async loadProject(project, { frame = true } = {}) {
		this.clear();
		this.project = project;
		await this.createMaterials(project);
		this.modelRoot.position.fromArray(project.offset);
		this.buildModel(project.outliner);
		if (frame) this.frameModel();
	}

	// Monta (ou remonta, no modo Modelar) os objetos a partir da hierarquia
	buildModel(outliner) {
		if (this.gizmo.object !== this.modelHandle) this.gizmo.detach();
		this.clearModel();
		for (const node of outliner) {
			const obj = this.buildNode(node, [0, 0, 0]);
			if (obj) this.modelRoot.add(obj);
		}
		this.syncLocators();
	}

	// Alça do modo Modelar: um ponto solto na cena que o gizmo e o G arrastam; o app aplica no modelo.
	// Posição no espaço do modelo; null solta o gizmo
	setModelHandle(position, quaternion, mode) {
		if (!position) { this.modelPivot.visible = false; this.gizmo.detach(); return; }
		this.modelHandle.position.fromArray(position).add(this.modelRoot.position);
		this.modelHandle.quaternion.copy(quaternion);
		this.modelHandle.updateMatrixWorld(true);
		this.gizmo.setMode(mode);
		this.gizmo.setSpace('local');
		this.gizmo.attach(this.modelHandle);
	}

	// Marca do pivô do que está selecionado
	setModelPivot(position, quaternion) {
		this.modelPivot.visible = !!position;
		if (!position) return;
		this.modelPivot.position.fromArray(position).add(this.modelRoot.position);
		this.modelPivot.quaternion.copy(quaternion);
	}

	// Lado em que o eixo do gizmo foi pego: -1 na seta negativa, 1 na positiva
	handleSide(axis) {
		const unit = new THREE.Vector3().setComponent(axis, 1).applyQuaternion(this.modelHandle.quaternion);
		return this.gizmo.pointStart && this.gizmo.pointStart.dot(unit) < 0 ? -1 : 1;
	}

	async createMaterials(project) {
		// Lados desenhados, como no Blockbench: os dois, menos em Java Block/Item (só a frente), e cada textura
		// pode escolher o seu
		const sideOf = (sides) => (sides === 'front' || (sides !== 'double' && project.modelFormat === 'java_block') ? THREE.FrontSide : THREE.DoubleSide);
		this.frontMaterials = new Map();
		this.backMaterials = new Map();
		this.missingMaterial = new THREE.MeshLambertMaterial({ color: 0x9e9ea8, side: sideOf() });
		this.materials.push(this.missingMaterial);
		this.textureMaterials = [];
		this.flipbooks = [];
		for (const tex of project.textures) {
			let material;
			if (tex.dataUrl) {
				const texture = await loadTexture(tex.dataUrl);
				texture.magFilter = THREE.NearestFilter;
				texture.minFilter = THREE.NearestFilter;
				texture.generateMipmaps = false;
				texture.colorSpace = THREE.SRGBColorSpace;
				const img = texture.image;
				// Texturas animadas (faixa vertical): cada face mostra só um quadro da faixa
				const frames = Math.ceil(tex.uvWidth / tex.uvHeight / (img.width / img.height) - 0.05);
				if (frames > 1) {
					texture.repeat.set(1, 1 / frames);
					texture.offset.set(0, 1 - 1 / frames);
					this.flipbooks.push({ texture, tex, frames });
				}
				tex.pixelWidth = img.width;
				tex.pixelHeight = img.height;
				this.textures.push(texture);
				material = new THREE.MeshLambertMaterial({ map: texture, transparent: true, alphaTest: 0.05, side: sideOf(tex.renderSides) });
			} else {
				material = new THREE.MeshLambertMaterial({ color: 0xc040c0, side: sideOf(tex.renderSides) });
			}
			this.materials.push(material);
			this.textureMaterials.push(material);
		}
	}

	// Quadro das texturas animadas no instante da timeline (mesma conta do Blockbench)
	setTextureTime(time) {
		for (const { texture, tex, frames } of this.flipbooks || []) {
			let frame = Math.floor(Math.max(0, time || 0) * (tex.fps || 0) + 1e-6);
			if (tex.frameOrderType === 'custom' && tex.frameOrder) {
				const order = tex.frameOrder.trim().split(/\s+/).map(n => parseInt(n, 10));
				const at = order[frame % order.length];
				if (!isNaN(at)) frame = at;
			} else if (tex.frameOrderType === 'backwards') {
				frame = frames - (frame % frames) - 1;
			} else if (tex.frameOrderType === 'back_and_forth') {
				const span = frames * 2 - 2, k = frame % span;
				frame = k < frames ? k : span - k;
			}
			texture.offset.y = 1 - (frame % frames + 1) / frames;
		}
	}

	materialFor(textureIndex) {
		return textureIndex !== null && textureIndex !== undefined && this.textureMaterials[textureIndex]
			? this.textureMaterials[textureIndex]
			: this.missingMaterial;
	}

	// Versão do material que só desenha a frente
	frontOnly(material) {
		if (material.side === THREE.FrontSide) return material;
		let front = this.frontMaterials.get(material);
		if (!front) {
			front = material.clone();
			front.side = THREE.FrontSide;
			this.materials.push(front);
			this.frontMaterials.set(material, front);
		}
		return front;
	}

	// Versão que só desenha o verso, um pouco atrás: aparece onde a face do outro lado é transparente
	backOnly(material) {
		let back = this.backMaterials.get(material);
		if (!back) {
			back = material.clone();
			back.side = THREE.BackSide;
			back.polygonOffset = true;
			back.polygonOffsetFactor = 1;
			back.polygonOffsetUnits = 4;
			this.materials.push(back);
			this.backMaterials.set(material, back);
		}
		return back;
	}

	uvSizeFor(textureIndex) {
		const tex = this.project.textures[textureIndex];
		return tex ? [tex.uvWidth, tex.uvHeight] : [16, 16];
	}

	buildNode(node, parentOrigin) {
		let obj;
		if (node.kind === 'group') {
			obj = new THREE.Group();
			for (const child of node.children) {
				const c = this.buildNode(child, node.origin);
				if (c) obj.add(c);
			}
			this.bones.push(obj);
		} else if (node.kind === 'cube') {
			obj = this.buildCube(node);
		} else if (node.kind === 'mesh') {
			obj = this.buildMesh(node);
		}
		if (!obj) return null;
		obj.name = node.name;
		obj.userData.uuid = node.uuid;
		obj.userData.node = node;
		obj.position.set(
			node.origin[0] - parentOrigin[0],
			node.origin[1] - parentOrigin[1],
			node.origin[2] - parentOrigin[2]
		);
		obj.rotation.order = node.kind === 'mesh' ? 'XYZ' : 'ZYX'; // como no Blockbench
		obj.rotation.set(node.rotation[0] * DEG, node.rotation[1] * DEG, node.rotation[2] * DEG);
		obj.visible = node.visible;
		obj.userData.basePosition = obj.position.clone();
		obj.userData.baseRotation = obj.rotation.clone();
		obj.userData.baseScale = obj.scale.clone();
		this.objectsByUuid.set(node.uuid, obj);
		return obj;
	}

	buildCube(cube) {
		const inf = cube.inflate || 0;
		const min = [0, 1, 2].map(i => Math.min(cube.from[i], cube.to[i]) - inf - cube.origin[i]);
		const max = [0, 1, 2].map(i => Math.max(cube.from[i], cube.to[i]) + inf - cube.origin[i]);

		const positions = [], normals = [], uvs = [], indices = [];
		const geometry = new THREE.BufferGeometry();
		const materials = [], backs = [];
		let vertexCount = 0;
		const materialIndex = (material) => {
			let i = materials.indexOf(material);
			if (i < 0) { i = materials.length; materials.push(material); }
			return i;
		};

		for (const dir in FACE_CORNERS) {
			const face = cube.faces[dir];
			if (!face) continue;
			const corners = FACE_CORNERS[dir].map(c => [0, 1, 2].map(i => (c[i] ? max[i] : min[i])));
			const [uw, uh] = this.uvSizeFor(face.texture);
			const [u1, v1, u2, v2] = face.uv;
			// UV na ordem cíclica TL, TR, BR, BL
			let cycle = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]];
			const steps = (((Math.round(face.rotation / 90)) % 4) + 4) % 4;
			if (steps) cycle = cycle.map((_, i) => cycle[(i - steps + 4) % 4]);
			const uvByCorner = [cycle[0], cycle[1], cycle[3], cycle[2]]; // TL, TR, BL, BR

			for (let i = 0; i < 4; i++) {
				positions.push(...corners[i]);
				normals.push(...FACE_NORMALS[dir]);
				uvs.push(uvByCorner[i][0] / uw, 1 - uvByCorner[i][1] / uh);
			}
			// Plano com as duas faces no mesmo lugar: cada lado mostra a sua e, onde ela é transparente, o verso
			// da outra (asas com um lado só pintado aparecem dos dois, como no Blockbench)
			const axis = FACE_NORMALS[dir].findIndex(n => n !== 0);
			const paired = max[axis] - min[axis] < 1e-3 && cube.faces[OPPOSITE_FACE[dir]];
			const material = this.materialFor(face.texture);
			geometry.addGroup(indices.length, 6, materialIndex(paired ? this.frontOnly(material) : material));
			if (paired && material.side === THREE.DoubleSide) backs.push([indices.length, material]);
			const b = vertexCount;
			indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
			vertexCount += 4;
		}
		// Os versos por último, para as frentes ganharem
		for (const [start, material] of backs) geometry.addGroup(start, 6, materialIndex(this.backOnly(material)));
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
		geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
		geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
		geometry.setIndex(indices);
		const mesh = new THREE.Mesh(geometry, materials.length ? materials : this.missingMaterial);
		mesh.userData.selectable = true;
		return mesh;
	}

	buildMesh(node) {
		const positions = [], uvs = [], indices = [];
		const geometry = new THREE.BufferGeometry();
		const materials = [];
		let vertexCount = 0;
		for (const key in node.faces) {
			const face = node.faces[key];
			let keys = face.vertices.filter(k => node.vertices[k]);
			if (keys.length < 3) continue;
			if (keys.length === 4) keys = sortQuad(keys, node.vertices);
			const [uw, uh] = this.uvSizeFor(face.texture);
			const start = indices.length;
			for (const k of keys) {
				positions.push(...node.vertices[k].map(Number));
				const uv = face.uv[k] || [0, 0];
				uvs.push(uv[0] / uw, 1 - uv[1] / uh);
			}
			for (let i = 1; i < keys.length - 1; i++) {
				indices.push(vertexCount, vertexCount + i, vertexCount + i + 1);
			}
			vertexCount += keys.length;
			const material = this.materialFor(face.texture);
			let matIndex = materials.indexOf(material);
			if (matIndex < 0) { matIndex = materials.length; materials.push(material); }
			geometry.addGroup(start, indices.length - start, matIndex);
		}
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
		geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
		geometry.setIndex(indices);
		geometry.computeVertexNormals();
		const doubleSided = materials.map(m => {
			const clone = m.clone();
			clone.side = THREE.DoubleSide;
			this.meshMaterials.push(clone);
			return clone;
		});
		const mesh = new THREE.Mesh(geometry, doubleSided.length ? doubleSided : this.missingMaterial);
		mesh.userData.selectable = true;
		return mesh;
	}

	// ------------------------------------------------------------------
	// Câmera e seleção
	// ------------------------------------------------------------------

	frameModel() {
		const box = new THREE.Box3().setFromObject(this.modelRoot);
		if (box.isEmpty()) {
			this.controls.target.set(0, 8, 0);
			this.camera.position.set(-38, 34, -48);
			return;
		}
		const center = box.getCenter(new THREE.Vector3());
		const size = box.getSize(new THREE.Vector3()).length();
		const dist = Math.max(size, 8) / (2 * Math.tan(this.camera.fov * DEG / 2)) * 1.15;
		const dir = new THREE.Vector3(-0.55, 0.45, -0.7).normalize();
		this.controls.target.copy(center);
		this.camera.position.copy(center).addScaledVector(dir, dist);
		this.camera.near = Math.max(0.05, dist / 200);
		this.camera.far = dist * 50;
		this.camera.updateProjectionMatrix();
	}

	// ------------------------------------------------------------------
	// Alvos dos modificadores (localizadores animáveis, como os "empties" do Blender)
	// ------------------------------------------------------------------

	syncLocators() {
		const attached = this.gizmo && this.gizmo.object && this.gizmo.object.userData.locator ? this.gizmo.object.userData.uuid : null;
		for (const [id, obj] of this.locators) {
			if (obj.parent) obj.parent.remove(obj);
			this.objectsByUuid.delete(id);
		}
		this.locators = new Map();
		for (const mod of (this.project && this.project.modifiers) || []) {
			if (mod.type !== 'ik' && mod.type !== 'lookat') continue;
			// Look At: o ponto do olhar é uma esfera (como o pole)
			const helpers = [[mod.target, mod.targetName, mod.targetPosition, mod.type === 'lookat' ? 'look' : 'target']];
			if (mod.poleTarget) helpers.push([mod.poleTarget, mod.poleName, mod.polePosition, 'pole']);
			for (const [id, name, position, kind] of helpers) {
				const obj = this.buildLocator(id, name, position, kind);
				// Alvo e pole só existem enquanto o modificador está ativo (antes do bake)
				obj.visible = mod.enabled && !this.modeling;
				this.modelRoot.add(obj);
				this.locators.set(id, obj);
				this.objectsByUuid.set(id, obj);
			}
		}
		// O gizmo estava num alvo/pole antigo: passa para o recriado (ou solta, se sumiu/está desligado)
		if (attached) {
			const o = this.objectsByUuid.get(attached);
			if (o && o.visible) this.gizmo.attach(o); else this.gizmo.detach();
		}
		this.clearModifierLines();
	}

	// kind: 'target' (losango amarelo) ou 'pole' (esfera ciano)
	buildLocator(id, name, position, kind) {
		if (!this.locatorGeometry) {
			this.locatorGeometry = new THREE.OctahedronGeometry(1.1, 0);
			this.poleGeometry = new THREE.IcosahedronGeometry(0.8, 0);
			this.locatorMaterial = new THREE.MeshBasicMaterial({ color: 0xffb400, wireframe: true, depthTest: false, transparent: true });
			this.poleMaterial = new THREE.MeshBasicMaterial({ color: 0x35d0e8, wireframe: true, depthTest: false, transparent: true });
			this.lookMaterial = new THREE.MeshBasicMaterial({ color: 0x4aa8ff, wireframe: true, depthTest: false, transparent: true });
		}
		const group = new THREE.Group();
		group.name = name;
		const mesh = new THREE.Mesh(kind === 'target' ? this.locatorGeometry : this.poleGeometry, kind === 'pole' ? this.poleMaterial : kind === 'look' ? this.lookMaterial : this.locatorMaterial);
		mesh.renderOrder = 6;
		mesh.userData = { uuid: id, selectable: true, locator: true };
		group.add(mesh);
		group.position.fromArray(position);
		group.rotation.order = 'ZYX';
		group.userData = {
			uuid: id, locator: true, kind,
			basePosition: group.position.clone(), baseRotation: group.rotation.clone(), baseScale: group.scale.clone(),
		};
		return group;
	}

	// Linha tracejada do bone final até o alvo de cada IK
	updateModifierLines() {
		const mods = ((this.project && this.project.modifiers) || []).filter(m => m.type === 'ik' || m.type === 'lookat');
		if (!this.modifierLines) this.modifierLines = new Map();
		const wanted = new Map();
		for (const mod of mods) {
			const end = this.objectsByUuid.get(mod.bone);
			wanted.set(mod.uuid, [end, this.objectsByUuid.get(mod.target), mod.type === 'lookat' ? 0x4aa8ff : 0xffb400, mod.enabled]);
			if (mod.poleTarget) {
				// O pole liga ao primeiro bone acima do final (joelho/cotovelo)
				const mid = end && !mod.virtualKnee && end.parent && end.parent.userData.uuid ? end.parent : end;
				wanted.set(mod.uuid + ':pole', [mid, this.objectsByUuid.get(mod.poleTarget), 0x35d0e8, mod.enabled]);
			}
		}
		for (const m of (this.project && this.project.modifiers) || []) {
			if (m.type === 'fakeparent' && m.parent) wanted.set(m.uuid, [this.objectsByUuid.get(m.bone), this.objectsByUuid.get(m.parent), 0xff9d5c, m.enabled]);
		}
		for (const [id, line] of this.modifierLines) {
			if (!wanted.has(id)) { this.scene.remove(line); line.geometry.dispose(); this.modifierLines.delete(id); }
		}
		for (const [id, [from, to, color, enabled]] of wanted) {
			if (!from || !to) continue;
			let line = this.modifierLines.get(id);
			if (!line) {
				line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
					new THREE.LineDashedMaterial({ color, dashSize: 0.6, gapSize: 0.4, depthTest: false, transparent: true, opacity: 0.8 }));
				line.renderOrder = 6;
				line.raycast = () => {};
				this.scene.add(line);
				this.modifierLines.set(id, line);
			}
			line.visible = enabled && !this.modeling;
			const pos = line.geometry.attributes.position;
			const a = from.getWorldPosition(new THREE.Vector3()), b = to.getWorldPosition(new THREE.Vector3());
			pos.setXYZ(0, a.x, a.y, a.z); pos.setXYZ(1, b.x, b.y, b.z);
			pos.needsUpdate = true;
			line.geometry.computeBoundingSphere();
			line.computeLineDistances();
		}
	}

	// Hitboxes (cápsulas de colisão): filhas de cada bone, então acompanham a pose sozinhas
	updateHitboxes(show, selected) {
		if (!this.hitboxMeshes) this.hitboxMeshes = new Map();
		const seen = new Set();
		if (show && this.project) {
			for (const [id, obj] of this.objectsByUuid) {
				if (!obj.userData.node || obj.userData.node.kind !== 'group') continue;
				const hb = boneHitbox(this.project, obj);
				if (!hb.enabled) continue;
				seen.add(id);
				const sel = id === selected;
				const key = JSON.stringify([hb.radius, hb.length, hb.axis, hb.center, sel]);
				let mesh = this.hitboxMeshes.get(id);
				if (mesh && mesh.userData.key === key && mesh.parent === obj) continue;
				if (mesh) { mesh.parent && mesh.parent.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose(); }
				const geo = new THREE.CapsuleGeometry(hb.radius, Math.max(0, hb.length - 2 * hb.radius), 3, 12);
				const mat = new THREE.MeshBasicMaterial({ color: sel ? 0xffd24a : 0xff8c3a, wireframe: true, transparent: true, opacity: sel ? 0.9 : 0.35, depthTest: false });
				mesh = new THREE.Mesh(geo, mat);
				mesh.position.fromArray(hb.center);
				if (hb.axis === 'x') mesh.rotation.z = Math.PI / 2;
				else if (hb.axis === 'z') mesh.rotation.x = Math.PI / 2;
				mesh.renderOrder = 5;
				mesh.raycast = () => {};
				mesh.userData = { hitbox: true, key };
				obj.add(mesh);
				this.hitboxMeshes.set(id, mesh);
			}
		}
		for (const [id, mesh] of this.hitboxMeshes) {
			if (seen.has(id)) continue;
			mesh.parent && mesh.parent.remove(mesh);
			mesh.geometry.dispose(); mesh.material.dispose();
			this.hitboxMeshes.delete(id);
		}
	}

	// Controles (formas de linha dos bones): filhos do bone, acompanham a pose; desenhados por cima
	// do modelo. selected: uuids selecionados (o controle fica mais claro).
	updateControls(controls, selected, show) {
		if (!this.controlLines) this.controlLines = new Map();
		const seen = new Set();
		const sel = new Set(selected || []);
		if (show && controls) {
			for (const id in controls) {
				const obj = this.objectsByUuid.get(id);
				const c = controls[id];
				if (!obj || !c) continue;
				seen.add(id);
				const isSel = sel.has(id);
				const key = JSON.stringify([c, isSel]);
				let line = this.controlLines.get(id);
				if (line && line.userData.key === key && line.parent === obj) continue;
				if (line) { line.parent && line.parent.remove(line); line.geometry.dispose(); line.material.dispose(); }
				const pos = [];
				for (const pl of controlPolylines(c, THREE)) for (let i = 0; i < pl.length - 1; i++) pos.push(...pl[i], ...pl[i + 1]);
				const geo = new THREE.BufferGeometry();
				geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
				const color = new THREE.Color(c.color || '#ffd23c');
				if (isSel) color.lerp(new THREE.Color(0xffffff), 0.55);
				const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: isSel ? 1 : 0.85, depthTest: false });
				line = new THREE.LineSegments(geo, mat);
				line.renderOrder = 7;
				line.raycast = () => {};
				line.userData = { control: true, uuid: id, key };
				obj.add(line);
				this.controlLines.set(id, line);
			}
		}
		for (const [id, line] of this.controlLines) {
			if (seen.has(id)) continue;
			line.parent && line.parent.remove(line);
			line.geometry.dispose(); line.material.dispose();
			this.controlLines.delete(id);
		}
	}

	// Controle sob o cursor: distância na tela até as linhas (até 7 px), o mais perto ganha
	pickControl(clientX, clientY, maxDist = 7) {
		if (!this.controlLines || !this.controlLines.size) return null;
		const rect = this.renderer.domElement.getBoundingClientRect();
		const px = clientX - rect.left, py = clientY - rect.top;
		const a = new THREE.Vector3(), b = new THREE.Vector3();
		const toScreen = (v) => { v.project(this.camera); return [(v.x + 1) / 2 * rect.width, (1 - v.y) / 2 * rect.height, v.z]; };
		let best = null, bestD = maxDist;
		for (const [id, line] of this.controlLines) {
			if (!isVisibleInTree(line)) continue;
			line.updateWorldMatrix(true, false);
			const arr = line.geometry.attributes.position.array;
			for (let i = 0; i < arr.length; i += 6) {
				const p = toScreen(a.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(line.matrixWorld));
				const q = toScreen(b.set(arr[i + 3], arr[i + 4], arr[i + 5]).applyMatrix4(line.matrixWorld));
				if (p[2] > 1 || q[2] > 1) continue; // atrás da câmera
				const dx = q[0] - p[0], dy = q[1] - p[1];
				const len2 = dx * dx + dy * dy;
				const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - p[0]) * dx + (py - p[1]) * dy) / len2)) : 0;
				const d = Math.hypot(px - (p[0] + dx * t), py - (p[1] + dy * t));
				if (d < bestD) { bestD = d; best = id; }
			}
		}
		return best;
	}

	// Coxa virtual: linha tracejada quadril virtual → joelho (pivô do bone) → alvo, com pontos no quadril e no joelho
	updateKneeLines() {
		if (!this.kneeLines) this.kneeLines = new Map();
		const mods = ((this.project && this.project.modifiers) || []).filter(m => m.type === 'ik' && m.virtualKnee && m.enabled);
		const wanted = new Set();
		for (const mod of mods) {
			const pts = this.kneePoints && this.kneePoints.get(mod.uuid);
			if (!pts) continue;
			wanted.add(mod.uuid);
			let entry = this.kneeLines.get(mod.uuid);
			if (!entry) {
				const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]),
					new THREE.LineDashedMaterial({ color: 0xffb400, dashSize: 0.6, gapSize: 0.4, depthTest: false, transparent: true, opacity: 0.85 }));
				const dot = new THREE.Mesh(new THREE.SphereGeometry(0.6, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffb400, depthTest: false, transparent: true, opacity: 0.9 }));
				line.renderOrder = dot.renderOrder = 6;
				line.raycast = dot.raycast = () => {};
				const hip = dot.clone();
				hip.scale.setScalar(0.75);
				this.scene.add(line); this.scene.add(dot); this.scene.add(hip);
				entry = { line, dot, hip };
				this.kneeLines.set(mod.uuid, entry);
			}
			const pos = entry.line.geometry.attributes.position;
			pts.forEach((p, i) => pos.setXYZ(i, p.x, p.y, p.z));
			pos.needsUpdate = true;
			entry.line.geometry.computeBoundingSphere();
			entry.line.computeLineDistances();
			entry.dot.position.copy(pts[1]);
			entry.hip.position.copy(pts[0]);
		}
		for (const [id, e] of this.kneeLines) {
			if (wanted.has(id)) continue;
			this.scene.remove(e.line); this.scene.remove(e.dot); this.scene.remove(e.hip);
			e.line.geometry.dispose(); e.dot.geometry.dispose();
			this.kneeLines.delete(id);
		}
	}

	// Offset do IK: linha tracejada do pivô do bone final até o ponto que vai ao alvo, com um ponto ali
	updateOffsetLines() {
		if (!this.offsetLines) this.offsetLines = new Map();
		const wanted = new Set();
		for (const mod of (this.project && this.project.modifiers) || []) {
			if (mod.type !== 'ik' || !mod.enabled) continue;
			const end = this.objectsByUuid.get(mod.bone);
			if (!end) continue;
			const local = ikEffectorLocal(this, mod, end);
			const base = mod.virtualKnee ? null : new THREE.Vector3();
			if (base && local.lengthSq() < 1e-8) continue;
			if (!base && !(Number(mod.offsetX) || Number(mod.offsetY) || Number(mod.offsetZ)) && !this.hasOffsetKeys(mod)) continue;
			wanted.add(mod.uuid);
			let e = this.offsetLines.get(mod.uuid);
			if (!e) {
				const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
					new THREE.LineDashedMaterial({ color: 0xff7ad9, dashSize: 0.4, gapSize: 0.3, depthTest: false, transparent: true, opacity: 0.9 }));
				const dot = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff7ad9, depthTest: false, transparent: true, opacity: 0.95 }));
				line.renderOrder = dot.renderOrder = 6;
				line.raycast = dot.raycast = () => {};
				this.scene.add(line); this.scene.add(dot);
				e = { line, dot };
				this.offsetLines.set(mod.uuid, e);
			}
			end.updateWorldMatrix(true, false);
			const a = end.getWorldPosition(new THREE.Vector3()), b = end.localToWorld(local.clone());
			const pos = e.line.geometry.attributes.position;
			pos.setXYZ(0, a.x, a.y, a.z); pos.setXYZ(1, b.x, b.y, b.z); pos.needsUpdate = true;
			e.line.geometry.computeBoundingSphere();
			e.line.computeLineDistances();
			e.dot.position.copy(b);
		}
		for (const [id, e] of this.offsetLines) {
			if (wanted.has(id)) continue;
			this.scene.remove(e.line); this.scene.remove(e.dot);
			e.line.geometry.dispose(); e.dot.geometry.dispose();
			this.offsetLines.delete(id);
		}
	}
	hasOffsetKeys(mod) {
		const p = this.preparedAnimation;
		const tr = p && p.tracks.find(t => t.target === mod.uuid);
		return !!(tr && ['offsetX', 'offsetY', 'offsetZ'].some(k => tr.channels['param:' + k]));
	}

	clearModifierLines() {
		for (const line of (this.modifierLines || new Map()).values()) { this.scene.remove(line); line.geometry.dispose(); }
		this.modifierLines = new Map();
	}

	// Vistas fixas (teclado numérico, como no Blender): mantém o alvo e a distância
	setView(name) {
		const dirs = {
			front: [0, 0, -1], back: [0, 0, 1], right: [1, 0, 0], left: [-1, 0, 0],
			top: [0, 1, 0.0001], bottom: [0, -1, 0.0001],
		};
		const d = dirs[name];
		if (!d) return;
		const dist = this.camera.position.distanceTo(this.controls.target);
		this.camera.position.copy(this.controls.target).addScaledVector(new THREE.Vector3(...d).normalize(), dist);
		this.camera.lookAt(this.controls.target);
	}

	// Enquadra os elementos dados (mantém a direção atual da câmera)
	frameObjects(uuids) {
		const box = new THREE.Box3();
		for (const id of uuids) {
			const obj = this.objectsByUuid.get(id);
			if (obj) box.expandByObject(obj);
		}
		if (box.isEmpty()) { this.frameModel(); return; }
		const center = box.getCenter(new THREE.Vector3());
		const size = box.getSize(new THREE.Vector3()).length();
		const dist = Math.max(size, 4) / (2 * Math.tan(this.camera.fov * DEG / 2)) * 1.3;
		const dir = this.camera.position.clone().sub(this.controls.target).normalize();
		this.controls.target.copy(center);
		this.camera.position.copy(center).addScaledVector(dir, dist);
	}

	// Centraliza a câmera na seleção (sem a seleção, no modelo): move o ponto de órbita para o
	// centro dela, mantendo a distância e a direção da câmera (sem zoom)
	centerObjects(uuids) {
		const box = new THREE.Box3();
		for (const id of uuids || []) {
			const obj = this.objectsByUuid.get(id);
			if (obj) box.expandByObject(obj);
		}
		if (box.isEmpty() && this.modelRoot) box.setFromObject(this.modelRoot);
		if (box.isEmpty()) return;
		const delta = box.getCenter(new THREE.Vector3()).sub(this.controls.target);
		this.controls.target.add(delta);
		this.camera.position.add(delta);
		this.controls.update();
	}

	// Seleção no estilo Blockbench: contorno das arestas de cada cubo do elemento/bone selecionado
	// Aceita um uuid ou uma lista de uuids (multisseleção)
	select(uuids) {
		for (const line of this.outlines || []) {
			line.parent && line.parent.remove(line);
			line.geometry.dispose();
		}
		this.outlines = [];
		if (!this.outlineMaterial) {
			// Arestas visíveis fortes + arestas ocultas (atrás do modelo) suaves
			this.outlineMaterial = new THREE.LineBasicMaterial({ color: 0x3e90ff, depthFunc: THREE.LessEqualDepth });
			this.outlineHiddenMaterial = new THREE.LineBasicMaterial({ color: 0x3e90ff, transparent: true, opacity: 0.22, depthTest: false });
		}
		const list = Array.isArray(uuids) ? uuids : (uuids ? [uuids] : []);
		const meshes = new Set();
		for (const uuid of list) {
			const obj = this.objectsByUuid.get(uuid);
			if (obj) obj.traverse((child) => { if (child.isMesh && child.userData.selectable) meshes.add(child); });
		}
		meshes.forEach((child) => {
			const edges = new THREE.EdgesGeometry(child.geometry, 1);
			for (const [material, order] of [[this.outlineHiddenMaterial, 4], [this.outlineMaterial, 5]]) {
				const line = new THREE.LineSegments(edges, material);
				line.renderOrder = order;
				line.raycast = () => {};
				child.add(line);
				this.outlines.push(line);
			}
		});
	}

	setNodeVisible(uuid, visible) {
		const obj = this.objectsByUuid.get(uuid);
		if (obj) obj.visible = visible;
	}

	setupPicking() {
		const el = this.renderer.domElement;
		let down = null;
		el.addEventListener('pointerdown', e => {
			// Clique sem arrastar seleciona, mesmo em cima do gizmo (arrastar move/gira)
			down = [e.clientX, e.clientY];
			this.scaleDragged = false;
		});
		el.addEventListener('pointermove', e => { this.lastPointer = [e.clientX, e.clientY]; });
		el.addEventListener('pointerup', e => {
			if (!down || e.button !== 0) return;
			const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
			down = null;
			// Na escala, um arraste curto já redimensionou: não é clique de seleção
			if (moved > 4 || this.gizmo.dragging || this.scaleDragged) return;
			const uuid = this.pick(e.clientX, e.clientY);
			if (this.onSelect) this.onSelect(uuid, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
		});
	}

	// O ponto atingido é um pixel transparente da textura? O clique passa por ele e pega o que está atrás
	isTransparentHit(hit) {
		const m = hit.object.material, material = Array.isArray(m) ? m[hit.face.materialIndex] : m;
		const map = material && material.map;
		if (!map || !hit.uv) return false;
		const img = map.image, w = img.width, h = img.height;
		this.texturePixels = this.texturePixels || new WeakMap();
		let pixels = this.texturePixels.get(img);
		if (!pixels) {
			const canvas = document.createElement('canvas');
			canvas.width = w;
			canvas.height = h;
			const ctx = canvas.getContext('2d', { willReadFrequently: true });
			ctx.drawImage(img, 0, 0);
			pixels = ctx.getImageData(0, 0, w, h).data;
			this.texturePixels.set(img, pixels);
		}
		// repeat/offset: quadro atual das texturas animadas
		const u = hit.uv.x * map.repeat.x + map.offset.x, v = hit.uv.y * map.repeat.y + map.offset.y;
		const x = THREE.MathUtils.clamp(Math.floor(u * w), 0, w - 1);
		const y = THREE.MathUtils.clamp(Math.floor((1 - v) * h), 0, h - 1);
		return pixels[(y * w + x) * 4 + 3] <= CLICK_THROUGH_ALPHA;
	}

	pick(clientX, clientY) {
		const rect = this.renderer.domElement.getBoundingClientRect();
		const pointer = new THREE.Vector2(
			((clientX - rect.left) / rect.width) * 2 - 1,
			-((clientY - rect.top) / rect.height) * 2 + 1
		);
		this.raycaster.setFromCamera(pointer, this.camera);
		const hits = this.raycaster.intersectObject(this.modelRoot, true)
			.filter(h => h.object.userData.selectable && isVisibleInTree(h.object) && !this.isTransparentHit(h));
		const locator = hits.find(h => h.object.userData.locator);
		if (locator) return locator.object.userData.uuid;
		// Controles (formas dos bones) têm prioridade sobre os cubos
		const control = this.pickControl(clientX, clientY);
		if (control) return control;
		return hits.length ? hits[0].object.userData.uuid : null;
	}

	// ------------------------------------------------------------------
	// Pose (usado pelo animador)
	// ------------------------------------------------------------------

	resetPose() {
		for (const obj of this.objectsByUuid.values()) {
			obj.position.copy(obj.userData.basePosition);
			obj.rotation.copy(obj.userData.baseRotation);
			obj.scale.copy(obj.userData.baseScale);
			obj.userData.fakeParent = null; // preenchido pelo modificador Falso Parente
		}
	}

	dispose() {
		this.renderer.setAnimationLoop(null);
		this.resizeObserver.disconnect();
		this.clear();
		this.renderer.dispose();
	}
}

function isVisibleInTree(obj) {
	for (let o = obj; o; o = o.parent) if (!o.visible) return false;
	return true;
}

function loadTexture(dataUrl) {
	return new Promise((resolve, reject) => {
		new THREE.TextureLoader().load(dataUrl, resolve, undefined, reject);
	});
}

// Ordena os 4 vértices de um quad para que formem um polígono sem auto-interseção
function sortQuad(keys, vertices) {
	const p = keys.map(k => new THREE.Vector3(...vertices[k].map(Number)));
	const orders = [[0, 1, 2, 3], [0, 2, 1, 3], [0, 1, 3, 2]];
	let best = orders[0], bestLen = Infinity;
	for (const order of orders) {
		let len = 0;
		for (let i = 0; i < 4; i++) len += p[order[i]].distanceTo(p[order[(i + 1) % 4]]);
		if (len < bestLen - 1e-6) { bestLen = len; best = order; }
	}
	return best.map(i => keys[i]);
}
