// AnimatorBench — atualização automática pela branch main do GitHub.
// 1. Ao abrir (e a cada 6 h) compara o commit da main com o desta versão.
// 2. Se houver um novo e compatível (mesmo Electron e mesmo formato de inicialização), baixa o código
//    daquele commit em segundo plano para userData/update/staged.
// 3. Ao FECHAR o programa, a versão baixada vira a atual (userData/update/current); a próxima abertura
//    já usa ela (bootstrap.js). Nada é trocado com o programa aberto.
// Só roda no executável (no "npm start" o código vem do próprio repositório).
const { app, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const REPO = 'NascimentoFXY/AnimatorBench';
const BRANCH = 'main';
const CHECK_EVERY = 6 * 60 * 60 * 1000;
const UA = { 'User-Agent': 'AnimatorBench-updater', Accept: 'application/vnd.github+json' };

const boot = global.animatorbenchBoot || { appDir: path.join(__dirname), bootstrap: 1, updated: false };
const updateRoot = () => path.join(app.getPath('userData'), 'update');
const settingsFile = () => path.join(updateRoot(), 'settings.json');

let state = { status: 'idle', message: '', current: null, available: null, error: null, checkedAt: 0 };
let notify = () => {};
let timer = null;

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function settings() { return { enabled: true, ...readJson(settingsFile(), {}) }; }
function setEnabled(on) {
	fs.mkdirSync(updateRoot(), { recursive: true });
	fs.writeFileSync(settingsFile(), JSON.stringify({ ...settings(), enabled: !!on }, null, '\t'));
	if (on) scheduleCheck(2000);
	else { clearTimeout(timer); timer = null; }
	return info();
}

// Versão em uso: o commit da pasta atualizada, ou o gravado no build (build-info.json)
function currentVersion() {
	const upd = readJson(path.join(boot.appDir, 'update-info.json'), null);
	if (upd && upd.sha) return { sha: upd.sha, date: upd.date, message: upd.message, source: 'update' };
	const b = readJson(path.join(boot.installDir || boot.appDir, 'build-info.json'), null);
	if (b && b.sha) return { sha: b.sha, date: b.date, message: b.message, source: 'build' };
	return { sha: null, source: 'dev' };
}

function info() {
	const cur = currentVersion();
	const staged = readJson(path.join(updateRoot(), 'staged', 'update-info.json'), null);
	return {
		enabled: settings().enabled, packaged: app.isPackaged, status: state.status, error: state.error, checkedAt: state.checkedAt,
		current: cur, staged: staged && staged.sha ? { sha: staged.sha, date: staged.date, message: staged.message } : null,
		repo: REPO, branch: BRANCH,
	};
}

function set(status, extra) {
	Object.assign(state, { status, error: null }, extra || {});
	notify(info());
}

async function getJson(url) {
	const res = await net.fetch(url, { headers: UA });
	if (!res.ok) throw new Error('GitHub respondeu ' + res.status);
	return res.json();
}

function extractZip(zip, dest) {
	const tar = process.platform === 'win32' && process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
	return new Promise((resolve, reject) => {
		execFile(fs.existsSync(tar) ? tar : 'tar', ['-xf', zip, '-C', dest], { windowsHide: true }, (err) => err ? reject(err) : resolve());
	});
}

// Verifica e, se houver versão nova compatível, baixa e deixa pronta para aplicar ao fechar
async function check(manual) {
	if (state.status === 'checking' || state.status === 'downloading') return info();
	const allowed = app.isPackaged || process.env.ANIMATORBENCH_UPDATER_TEST;
	if (!allowed) { set('dev', { message: 'Atualização automática só no executável (aqui o código vem do repositório).' }); return info(); }
	if (!manual && !settings().enabled) return info();
	set('checking');
	try {
		const commit = await getJson(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`);
		const sha = commit.sha;
		const meta = { sha, date: commit.commit && commit.commit.committer && commit.commit.committer.date, message: ((commit.commit && commit.commit.message) || '').split('\n')[0] };
		const cur = currentVersion();
		const staged = readJson(path.join(updateRoot(), 'staged', 'update-info.json'), null);
		const bad = (() => { try { return fs.readFileSync(path.join(updateRoot(), 'bad-sha.txt'), 'utf8').trim(); } catch (e) { return ''; } })();
		state.checkedAt = Date.now();
		if (sha === cur.sha) { set('up-to-date'); return info(); }
		if (staged && staged.sha === sha) { set('ready', { available: meta }); return info(); }
		if (sha === bad) { set('skipped', { error: 'A versão ' + sha.slice(0, 7) + ' falhou ao abrir antes; aguardando a próxima.' }); return info(); }
		// Compatibilidade: mesmo Electron (major) e mesmo formato do bootstrap
		const pkg = await getJson(`https://raw.githubusercontent.com/${REPO}/${sha}/package.json`).catch(() => null);
		const want = pkg && pkg.devDependencies && String(pkg.devDependencies.electron || '').replace(/[^\d.]/g, '').split('.')[0];
		const have = String(process.versions.electron).split('.')[0];
		const needBoot = (pkg && pkg.animatorbench && pkg.animatorbench.bootstrap) || 1;
		if (!pkg || (want && want !== have) || needBoot !== boot.bootstrap) {
			set('needs-installer', { available: meta, error: 'A versão nova precisa de um instalador novo (Electron ' + (want || '?') + '). Baixe em github.com/' + REPO + '.' });
			return info();
		}
		set('downloading', { available: meta });
		const root = updateRoot();
		const tmp = path.join(root, 'download');
		fs.rmSync(tmp, { recursive: true, force: true });
		fs.mkdirSync(tmp, { recursive: true });
		const res = await net.fetch(`https://codeload.github.com/${REPO}/zip/${sha}`, { headers: { 'User-Agent': UA['User-Agent'] } });
		if (!res.ok) throw new Error('download respondeu ' + res.status);
		const zip = path.join(tmp, 'src.zip');
		fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
		await extractZip(zip, tmp);
		const top = fs.readdirSync(tmp, { withFileTypes: true }).find(d => d.isDirectory());
		if (!top) throw new Error('arquivo baixado vazio');
		const src = path.join(tmp, top.name);
		for (const need of ['main.js', 'preload.js', 'index.html', 'js/app.js', 'lib/three/three.module.js', 'lib/vue/vue.esm.browser.js']) {
			if (!fs.existsSync(path.join(src, need))) throw new Error('versão incompleta (falta ' + need + ')');
		}
		fs.writeFileSync(path.join(src, 'update-info.json'), JSON.stringify({ ...meta, bootstrap: boot.bootstrap, ok: false, tries: 0, downloadedAt: new Date().toISOString() }, null, '\t'));
		const stagedDir = path.join(root, 'staged');
		fs.rmSync(stagedDir, { recursive: true, force: true });
		fs.renameSync(src, stagedDir);
		fs.rmSync(tmp, { recursive: true, force: true });
		set('ready', { available: meta });
	} catch (err) {
		set('error', { error: String(err && err.message || err) });
	}
	return info();
}

// Ao fechar: a versão baixada vira a atual
function applyOnQuit() {
	const root = updateRoot();
	const stagedDir = path.join(root, 'staged');
	if (!fs.existsSync(path.join(stagedDir, 'update-info.json'))) return false;
	try {
		const current = path.join(root, 'current');
		const old = path.join(root, 'old');
		fs.rmSync(old, { recursive: true, force: true });
		if (fs.existsSync(current)) fs.renameSync(current, old);
		fs.renameSync(stagedDir, current);
		fs.rmSync(old, { recursive: true, force: true });
		return true;
	} catch (e) {
		return false;
	}
}

// A interface abriu com esta versão: ela é boa (o bootstrap continua usando)
function markHealthy() {
	if (!boot.updated) return;
	const file = path.join(boot.appDir, 'update-info.json');
	const upd = readJson(file, null);
	if (upd && !upd.ok) { upd.ok = true; upd.tries = 0; try { fs.writeFileSync(file, JSON.stringify(upd, null, '\t')); } catch (e) { /* ignora */ } }
}

function scheduleCheck(delay) {
	clearTimeout(timer);
	timer = setTimeout(async () => { await check(false); scheduleCheck(CHECK_EVERY); }, delay);
}

function start(onChange) {
	notify = onChange || (() => {});
	app.on('will-quit', () => applyOnQuit());
	if ((app.isPackaged || process.env.ANIMATORBENCH_UPDATER_TEST) && settings().enabled) scheduleCheck(process.env.ANIMATORBENCH_UPDATER_TEST ? 500 : 15000);
}

module.exports = { start, check, info, setEnabled, markHealthy, applyOnQuit };
