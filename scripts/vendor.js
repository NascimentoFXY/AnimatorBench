// Copia as bibliotecas usadas pela interface de node_modules para lib/
// (o renderer as carrega como módulos ES via importmap em index.html)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const files = [
	['node_modules/three/build/three.module.js', 'lib/three/three.module.js'],
	['node_modules/three/build/three.core.js', 'lib/three/three.core.js'],
	['node_modules/three/examples/jsm/controls/OrbitControls.js', 'lib/three/addons/controls/OrbitControls.js'],
	['node_modules/three/examples/jsm/controls/TransformControls.js', 'lib/three/addons/controls/TransformControls.js'],
	['node_modules/three/LICENSE', 'lib/three/LICENSE'],
	['node_modules/vue/dist/vue.esm.browser.js', 'lib/vue/vue.esm.browser.js'],
	['node_modules/vue/LICENSE', 'lib/vue/LICENSE'],
];

for (const [from, to] of files) {
	const src = path.join(root, from);
	const dest = path.join(root, to);
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
}
console.log(`vendor: ${files.length} arquivos copiados para lib/`);
