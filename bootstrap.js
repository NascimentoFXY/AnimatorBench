// AnimatorBench — inicialização do executável.
// Se o atualizador já aplicou uma versão mais nova (baixada da branch main do GitHub, em
// userData/update/current), carrega o main.js dela; senão, o da própria instalação.
// Uma versão que falha ao abrir duas vezes seguidas é deixada de lado (volta para a embutida).
const { app } = require('electron');
const path = require('path');
const fs = require('fs');

// Sobe este número quando o formato da pasta de atualização mudar (versões antigas ignoram as novas)
const BOOTSTRAP_VERSION = 1;
let dir = __dirname;
try {
	const allowed = app.isPackaged || process.env.ANIMATORBENCH_UPDATER_TEST;
	const current = path.join(app.getPath('userData'), 'update', 'current');
	const infoFile = path.join(current, 'update-info.json');
	if (allowed && fs.existsSync(infoFile)) {
		const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
		const ok = info.bootstrap === BOOTSTRAP_VERSION && fs.existsSync(path.join(current, 'main.js')) && fs.existsSync(path.join(current, 'index.html'));
		if (ok && (info.ok || (info.tries || 0) < 2)) {
			// conta a tentativa; o main.js marca ok quando a interface carrega
			if (!info.ok) { info.tries = (info.tries || 0) + 1; fs.writeFileSync(infoFile, JSON.stringify(info, null, '\t')); }
			dir = current;
		} else if (ok && !info.ok) {
			// falhou ao abrir: não usa mais esta versão (o atualizador não baixa este commit de novo)
			const bad = path.join(app.getPath('userData'), 'update', 'bad-sha.txt');
			fs.writeFileSync(bad, String(info.sha || ''));
			fs.rmSync(current, { recursive: true, force: true });
		}
	}
} catch (e) {
	dir = __dirname;
}
global.animatorbenchBoot = { appDir: dir, installDir: __dirname, bootstrap: BOOTSTRAP_VERSION, updated: dir !== __dirname };
require(path.join(dir, 'main.js'));
