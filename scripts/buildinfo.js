// Grava build-info.json com o commit do Git usado no build: o atualizador compara com a branch main
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
let info = { sha: null };
try {
	const run = (cmd) => execSync(cmd, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
	info = { sha: run('git rev-parse HEAD'), date: run('git log -1 --format=%cI'), message: run('git log -1 --format=%s'), dirty: !!run('git status --porcelain') };
} catch (e) { /* sem git: o atualizador trata como versão desconhecida e baixa a main */ }
fs.writeFileSync(path.join(root, 'build-info.json'), JSON.stringify(info, null, '\t'));
console.log('build-info: ' + (info.sha ? info.sha.slice(0, 7) + (info.dirty ? ' (com alterações não commitadas)' : '') : 'sem git'));
