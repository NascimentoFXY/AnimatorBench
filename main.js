// AnimatorBench — processo principal do Electron
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const updater = require('./updater.js');

let mainWindow = null;
// Fechar a janela pergunta antes à interface (alterações não salvas); ela responde com "force-close"
let forceClose = false;
let pendingFile = findModelArg(process.argv);
const startedWithFile = !!pendingFile;

// ---------- Modelos recentes (userData/recent.json) ----------
const MAX_RECENT = 30;
function recentPath() { return path.join(app.getPath('userData'), 'recent.json'); }
function readRecent() {
	try {
		const list = JSON.parse(fs.readFileSync(recentPath(), 'utf8'));
		return Array.isArray(list) ? list.filter(e => e && typeof e.path === 'string') : [];
	} catch (e) { return []; }
}
function writeRecent(list) {
	try { fs.writeFileSync(recentPath(), JSON.stringify(list.slice(0, MAX_RECENT), null, '\t')); } catch (e) { /* ignora */ }
	return list;
}
function addRecent(filePath) {
	const full = path.resolve(filePath);
	const list = readRecent().filter(e => path.resolve(e.path).toLowerCase() !== full.toLowerCase());
	list.unshift({ path: full, name: path.basename(full), time: Date.now() });
	writeRecent(list);
	if (process.platform === 'win32') app.addRecentDocument(full);
}

function findModelArg(argv) {
	return argv.slice(1).find(arg => /\.(abmodel|bbmodel|json)$/i.test(arg) && fs.existsSync(arg)) || null;
}

function createWindow() {
	// Testes automáticos rodam com a janela escondida (ANIMATORBENCH_SHOW=1 mostra)
	const hidden = !!process.env.ANIMATORBENCH_SCREENSHOT && !process.env.ANIMATORBENCH_SHOW;
	mainWindow = new BrowserWindow({
		show: !hidden,
		width: 1400,
		height: 860,
		minWidth: 900,
		minHeight: 560,
		backgroundColor: '#1e2127',
		title: 'AnimatorBench',
		icon: path.join(__dirname, 'assets', 'icon.png'),
		// Barra de título própria (menus em HTML, como no Blockbench) com os botões nativos do Windows sobrepostos
		titleBarStyle: 'hidden',
		titleBarOverlay: { color: '#17191e', symbolColor: '#c8ccd4', height: 34 },
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			backgroundThrottling: !hidden,
		},
	});
	if (process.env.ANIMATORBENCH_SCREENSHOT) {
		mainWindow.webContents.on('console-message', (event) => console.log(`[renderer:${event.level}] ${event.message}`));
	}
	mainWindow.loadFile(path.join(__dirname, 'index.html'));
	mainWindow.webContents.on('did-finish-load', () => {
		if (pendingFile) {
			sendOpenFile(pendingFile);
			pendingFile = null;
		}
		setupSmokeTest();
	});
	setupLiveReload();
	// Links externos abrem no navegador do sistema
	mainWindow.webContents.setWindowOpenHandler(({ url }) => {
		shell.openExternal(url);
		return { action: 'deny' };
	});
	// Os menus ficam na interface (HTML); sem menu nativo
	Menu.setApplicationMenu(null);
	mainWindow.on('close', (e) => {
		if (forceClose) return;
		const wc = mainWindow.webContents;
		if (wc.isCrashed() || wc.isLoading()) return;
		e.preventDefault();
		wc.send('app:close-request');
	});
}

ipcMain.on('window:command', (event, command) => {
	if (!mainWindow) return;
	if (command === 'devtools') mainWindow.webContents.toggleDevTools();
	else if (command === 'fullscreen') mainWindow.setFullScreen(!mainWindow.isFullScreen());
	else if (command === 'close') mainWindow.close();
	else if (command === 'force-close') { forceClose = true; mainWindow.close(); }
	else if (command === 'reload') mainWindow.webContents.reload();
});

async function openModelDialog() {
	const result = await dialog.showOpenDialog(mainWindow, {
		title: 'Abrir modelo',
		properties: ['openFile'],
		filters: [
			{ name: 'Modelos', extensions: ['abmodel', 'bbmodel', 'json'] },
			{ name: 'Projeto AnimatorBench', extensions: ['abmodel'] },
			{ name: 'Blockbench Model', extensions: ['bbmodel'] },
			{ name: 'Bedrock (.geo.json / .animation.json)', extensions: ['json'] },
			{ name: 'Java Block/Item Model', extensions: ['json'] },
		],
	});
	if (!result.canceled && result.filePaths[0]) sendOpenFile(result.filePaths[0]);
}

function sendOpenFile(filePath) {
	try {
		const content = fs.readFileSync(filePath, 'utf8');
		mainWindow.webContents.send('file:open', { path: filePath, name: path.basename(filePath), content });
		addRecent(filePath);
	} catch (err) {
		dialog.showErrorBox('Erro ao abrir arquivo', String(err.message || err));
	}
}

// ---------- Atualização ao vivo (só no npm start, não no app empacotado) ----------
// Mudou .css: troca só o estilo (nada se perde). Mudou .js/.html: a interface guarda as abas abertas
// (animações, modificadores, hitboxes, tempo) e recarrega. Mudou main.js/preload.js: a interface guarda as
// abas num arquivo e o app reinicia sozinho (o processo principal só lê esses arquivos ao abrir).
let liveWatchers = [];
function setupLiveReload() {
	if (app.isPackaged || (process.env.ANIMATORBENCH_SCREENSHOT && !process.env.ANIMATORBENCH_LIVE) || liveWatchers.length) return;
	let timer = null, kind = null;
	let relaunchTimer = null;
	const fireMain = () => {
		if (!mainWindow) return;
		clearTimeout(relaunchTimer);
		relaunchTimer = setTimeout(() => {
			if (!mainWindow) return;
			mainWindow.webContents.send('dev:relaunch');
			// Se a interface não responder (travada), reinicia mesmo assim
			setTimeout(() => devRelaunch(), 4000);
		}, 300);
	};
	const fire = (file) => {
		if (!file || !mainWindow) return;
		const ext = path.extname(String(file)).toLowerCase();
		if (!['.js', '.css', '.html'].includes(ext)) return;
		kind = kind === 'reload' || ext !== '.css' ? 'reload' : 'css';
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (mainWindow) mainWindow.webContents.send(kind === 'css' ? 'dev:css' : 'dev:reload');
			kind = null;
		}, 150);
	};
	const watch = (target, recursive) => {
		try { liveWatchers.push(fs.watch(path.join(__dirname, target), { recursive }, (ev, file) => fire(file || target))); }
		catch (e) { /* ignora */ }
	};
	watch('index.html', false);
	watch('js', true);
	watch('css', true);
	for (const f of ['main.js', 'preload.js']) {
		try { liveWatchers.push(fs.watch(path.join(__dirname, f), () => fireMain())); } catch (e) { /* ignora */ }
	}
}
let relaunching = false;
function devRelaunch() {
	if (relaunching) return;
	relaunching = true;
	// Sem os arquivos da linha de comando: a sessão salva já reabre as abas (senão o modelo abriria duas vezes)
	app.relaunch({ args: process.argv.slice(1).filter(arg => !/\.(abmodel|bbmodel|json)$/i.test(arg)) });
	app.exit(0);
}
// Sessão guardada antes de reiniciar (abas, animações, tempo); lida uma vez ao abrir
const devSessionFile = () => path.join(app.getPath('userData'), 'dev-session.json');
ipcMain.handle('dev:relaunch', (event, json) => {
	if (app.isPackaged) return false;
	try { if (json) fs.writeFileSync(devSessionFile(), json, 'utf8'); } catch (e) { /* reinicia sem as abas */ }
	devRelaunch();
	return true;
});
ipcMain.handle('dev:session-take', () => {
	if (app.isPackaged) return null;
	try { const s = fs.readFileSync(devSessionFile(), 'utf8'); fs.unlinkSync(devSessionFile()); return s; } catch (e) { return null; }
});
ipcMain.handle('dev:read', (event, filePath) => {
	// Só no modo de desenvolvimento: reabre os arquivos que estavam abertos antes de recarregar
	if (app.isPackaged || !/\.(abmodel|bbmodel|json)$/i.test(filePath) || !fs.existsSync(filePath)) return null;
	return { path: filePath, name: path.basename(filePath), content: fs.readFileSync(filePath, 'utf8') };
});

// ---------- Resolução de recursos de modelos Java (texturas e parents) ----------

// Retorna { assetsRoot, namespace } se o modelo estiver dentro de assets/<ns>/models/...
function findAssetsContext(modelPath) {
	const parts = path.resolve(modelPath).split(path.sep);
	for (let i = parts.length - 2; i >= 2; i--) {
		if (parts[i] === 'models' && parts[i - 2] === 'assets') {
			return { assetsRoot: parts.slice(0, i - 1).join(path.sep), namespace: parts[i - 1] };
		}
	}
	return null;
}

function splitResourceId(id, defaultNs) {
	const clean = id.replace(/^#/, '');
	const idx = clean.indexOf(':');
	return idx >= 0 ? { ns: clean.slice(0, idx), id: clean.slice(idx + 1) } : { ns: defaultNs, id: clean };
}

function resourceCandidates(modelPath, ref, folder, ext) {
	const ctx = findAssetsContext(modelPath);
	const dir = path.dirname(modelPath);
	const candidates = [];
	if (ctx) {
		const { ns, id } = splitResourceId(ref, ctx.namespace);
		candidates.push(path.join(ctx.assetsRoot, ns, folder, id + ext));
	}
	const { id } = splitResourceId(ref, 'minecraft');
	candidates.push(path.join(dir, id + ext));
	candidates.push(path.join(dir, path.basename(id) + ext));
	return candidates;
}

ipcMain.handle('resource:texture', (event, modelPath, ref) => {
	for (const file of resourceCandidates(modelPath, ref, 'textures', '.png')) {
		if (fs.existsSync(file)) {
			const data = fs.readFileSync(file).toString('base64');
			return { path: file, dataUrl: 'data:image/png;base64,' + data };
		}
	}
	return null;
});

ipcMain.handle('resource:parent', (event, modelPath, ref) => {
	for (const file of resourceCandidates(modelPath, ref, 'models', '.json')) {
		if (fs.existsSync(file)) {
			return { path: file, content: fs.readFileSync(file, 'utf8') };
		}
	}
	return null;
});

// ---------- Bedrock: textura e animações a partir do resource pack ----------

// Pasta do resource pack: a que contém models/ e (manifest.json ou textures/)
function findBedrockPack(filePath) {
	let dir = path.dirname(path.resolve(filePath));
	for (let i = 0; i < 10; i++) {
		if (fs.existsSync(path.join(dir, 'models')) && (fs.existsSync(path.join(dir, 'manifest.json')) || fs.existsSync(path.join(dir, 'textures')))) return dir;
		const up = path.dirname(dir);
		if (up === dir) break;
		dir = up;
	}
	return null;
}
function listFiles(dir, test, out = [], limit = 6000) {
	let entries;
	try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
	for (const e of entries) {
		if (out.length >= limit) break;
		const full = path.join(dir, e.name);
		if (e.isDirectory()) listFiles(full, test, out, limit);
		else if (test(e.name)) out.push(full);
	}
	return out;
}
const readPng = (file) => ({ path: file, name: path.basename(file), dataUrl: 'data:image/png;base64,' + fs.readFileSync(file).toString('base64') });

// Definições de entidade/attachable que citam a geometria
ipcMain.handle('bedrock:entities', (event, geoPath, identifier) => {
	const rpRoot = findBedrockPack(geoPath);
	if (!rpRoot || typeof identifier !== 'string') return { rpRoot, entities: [] };
	const entities = [];
	for (const folder of ['entity', 'attachables']) {
		for (const file of listFiles(path.join(rpRoot, folder), n => /\.json$/i.test(n))) {
			const content = fs.readFileSync(file, 'utf8');
			if (content.includes('"' + identifier + '"')) entities.push({ path: file, content });
		}
	}
	return { rpRoot, entities };
});
// Textura: caminhos da entidade (textures/...), depois .png com o nome do modelo
ipcMain.handle('bedrock:texture', (event, geoPath, rpRoot, refs, identifier) => {
	const tries = [];
	for (const ref of refs || []) if (rpRoot && typeof ref === 'string') tries.push(path.join(rpRoot, ref + '.png'), path.join(rpRoot, ref));
	const dir = path.dirname(geoPath);
	const base = path.basename(geoPath).replace(/(\.geo)?\.json$/i, '');
	const short = String(identifier || '').replace(/^geometry\./, '');
	const last = short.split('.').pop();
	for (const n of [base, short, last]) if (n) tries.push(path.join(dir, n + '.png'));
	for (const file of tries) if (/\.png$/i.test(file) && fs.existsSync(file)) return readPng(file);
	if (rpRoot) {
		const wanted = new Set([base, short, last].filter(Boolean).map(n => n.toLowerCase() + '.png'));
		const found = listFiles(path.join(rpRoot, 'textures'), n => wanted.has(n.toLowerCase()), [], 1);
		if (found.length) return readPng(found[0]);
	}
	return null;
});
// Arquivos de animação do pack que contêm alguma das animações pedidas
ipcMain.handle('bedrock:animations', (event, rpRoot, names) => {
	if (!rpRoot || !Array.isArray(names) || !names.length) return [];
	const out = [];
	for (const file of listFiles(path.join(rpRoot, 'animations'), n => /\.json$/i.test(n))) {
		const content = fs.readFileSync(file, 'utf8');
		if (names.some(n => content.includes('"' + n + '"'))) out.push({ path: file, content });
	}
	return out;
});
// .png arrastado para a janela (textura)
ipcMain.handle('file:read-image', (event, filePath) => {
	if (!/\.png$/i.test(filePath) || !fs.existsSync(filePath)) return null;
	return readPng(filePath);
});

ipcMain.handle('dialog:open-model', () => openModelDialog());
// Escolhe um modelo e devolve o conteúdo, sem abrir aba (importar animações de outro modelo)
ipcMain.handle('dialog:pick-model', async () => {
	const result = await dialog.showOpenDialog(mainWindow, {
		title: 'Importar animações de outro modelo',
		properties: ['openFile'],
		filters: [{ name: 'Modelos com animações', extensions: ['abmodel', 'bbmodel', 'json'] }],
	});
	if (result.canceled || !result.filePaths[0]) return null;
	const filePath = result.filePaths[0];
	return { path: filePath, name: path.basename(filePath), content: fs.readFileSync(filePath, 'utf8') };
});

// Lista de recentes: remove da lista os arquivos que não existem mais
ipcMain.handle('recent:list', () => readRecent().filter(e => fs.existsSync(e.path)));
ipcMain.handle('recent:remove', (event, filePath) => writeRecent(readRecent().filter(e => e.path !== filePath)).filter(e => fs.existsSync(e.path)));
ipcMain.handle('recent:open', (event, filePath) => {
	// Só abre caminhos que estão na lista de recentes
	if (!readRecent().some(e => e.path === filePath)) return false;
	if (!fs.existsSync(filePath)) { writeRecent(readRecent().filter(e => e.path !== filePath)); return false; }
	sendOpenFile(filePath);
	return true;
});
// ---------- Salvar ----------
// kind: 'abmodel' | 'bbmodel' | 'any' (o usuário escolhe pelo filtro)
ipcMain.handle('dialog:save', async (event, defaultPath, kind) => {
	const filters = {
		abmodel: [{ name: 'Projeto AnimatorBench (com modificadores)', extensions: ['abmodel'] }],
		bbmodel: [{ name: 'Blockbench Model (modificadores cozinhados)', extensions: ['bbmodel'] }],
		animation: [{ name: 'Animações Bedrock (.animation.json)', extensions: ['json'] }],
		geometry: [{ name: 'Modelo Bedrock (.geo.json)', extensions: ['json'] }],
		controller: [{ name: 'Animation Controller Bedrock (.animation_controllers.json)', extensions: ['json'] }],
		webm: [{ name: 'Vídeo WebM', extensions: ['webm'] }],
		gif: [{ name: 'GIF animado', extensions: ['gif'] }],
		library: [{ name: 'Biblioteca de animações AnimatorBench', extensions: ['ablib'] }],
	};
	const result = await dialog.showSaveDialog(mainWindow, {
		title: kind === 'bbmodel' ? 'Exportar .bbmodel' : kind === 'animation' ? 'Exportar animações Bedrock' : kind === 'geometry' ? 'Exportar modelo Bedrock' : kind === 'controller' ? 'Exportar animation controller' : kind === 'webm' || kind === 'gif' ? 'Exportar vídeo' : kind === 'library' ? 'Exportar biblioteca de animações' : 'Salvar projeto',
		defaultPath,
		filters: kind === 'any' ? [...filters.abmodel, ...filters.bbmodel] : filters[kind],
	});
	return result.canceled || !result.filePath ? null : result.filePath;
});
// .geo.json / .animation.json ligados ao projeto, lidos antes de gravar por cima só o que mudou
ipcMain.handle('file:read-pack', async (event, filePath) => {
	if (typeof filePath !== 'string' || !/\.json$/i.test(filePath) || !path.isAbsolute(filePath)) return { folder: false, content: null };
	if (!fs.existsSync(filePath)) return { folder: fs.existsSync(path.dirname(filePath)), content: null };
	return { folder: true, content: await fs.promises.readFile(filePath, 'utf8') };
});
ipcMain.handle('file:save', async (event, filePath, content) => {
	ownWrites.set(path.resolve(filePath), Date.now()); // não avisa "alterado no disco" pelo próprio salvamento
	if (!/\.(abmodel|bbmodel|json|ablib)$/i.test(filePath)) throw new Error('Extensão inválida: use .abmodel, .bbmodel ou .animation.json');
	const tmp = filePath + '.tmp';
	await fs.promises.writeFile(tmp, content, 'utf8'); // sem travar a janela
	ownWrites.set(path.resolve(filePath), Date.now());
	await fs.promises.rename(tmp, filePath); // grava inteiro ou nada (não corrompe o arquivo se algo falhar)
	if (!/\.(json|ablib)$/i.test(filePath)) addRecent(filePath); // animações exportadas não entram nos recentes
	return { path: filePath, name: path.basename(filePath) };
});
// Arquivos binários (vídeo/GIF exportados): conteúdo em base64
ipcMain.handle('file:save-binary', (event, filePath, base64) => {
	if (!/\.(webm|gif|png)$/i.test(filePath)) throw new Error('Extensão inválida: use .webm, .gif ou .png');
	fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
	return { path: filePath, name: path.basename(filePath) };
});
// ---------- Arquivos abertos alterados no disco (ex.: editados no Blockbench) ----------
const fileWatchers = new Map();
const ownWrites = new Map();
ipcMain.handle('file:watch', (event, paths) => {
	const want = new Set((paths || []).filter(p => typeof p === 'string' && fs.existsSync(p)).map(p => path.resolve(p)));
	for (const [p, w] of fileWatchers) if (!want.has(p)) { w.close(); fileWatchers.delete(p); }
	for (const p of want) {
		if (fileWatchers.has(p)) continue;
		let timer = null;
		try {
			const w = fs.watch(p, () => {
				clearTimeout(timer);
				timer = setTimeout(() => {
					if (Date.now() - (ownWrites.get(p) || 0) < 3000 || !fs.existsSync(p) || !mainWindow) return;
					mainWindow.webContents.send('file:changed', p);
				}, 400);
			});
			w.on('error', () => { w.close(); fileWatchers.delete(p); });
			fileWatchers.set(p, w);
		} catch (e) { /* sem permissão: não vigia */ }
	}
	return true;
});
// Só relê arquivos que estão sendo vigiados (abertos em alguma aba)
ipcMain.handle('file:reread', (event, filePath) => {
	const p = path.resolve(String(filePath || ''));
	if (!fileWatchers.has(p) || !fs.existsSync(p)) return null;
	return { path: filePath, name: path.basename(filePath), content: fs.readFileSync(p, 'utf8') };
});

// ---------- Skill de estilo (pasta de referência → ~/.claude/skills/animatorbench-style/SKILL.md) ----------
ipcMain.handle('dialog:pick-folder', async (event, title) => {
	const result = await dialog.showOpenDialog(mainWindow, { title: title || 'Escolher pasta', properties: ['openDirectory'] });
	return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
});
// Modelos com animações dentro da pasta (e subpastas, até 4 níveis)
ipcMain.handle('style:list-files', async (event, dir) => {
	const out = [];
	const walk = async (d, depth) => {
		let entries;
		try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch (e) { return; }
		for (const e of entries) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) { if (depth < 4 && !e.name.startsWith('.') && e.name !== 'node_modules') await walk(p, depth + 1); continue; }
			if (!/\.(abmodel|bbmodel)$/i.test(e.name)) continue;
			try {
				const st = await fs.promises.stat(p);
				if (st.size > 40 * 1024 * 1024) continue;
				out.push({ path: p, name: e.name, mtime: st.mtimeMs, content: await fs.promises.readFile(p, 'utf8') });
			} catch (err) { /* ilegível: ignora */ }
		}
	};
	if (dir && fs.existsSync(dir)) await walk(path.resolve(dir), 0);
	return out;
});
const styleSkillFile = () => path.join(app.getPath('home'), '.claude', 'skills', 'animatorbench-style', 'SKILL.md');
ipcMain.handle('style:write-skill', (event, md) => {
	const file = styleSkillFile();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file + '.tmp', String(md), 'utf8');
	fs.renameSync(file + '.tmp', file);
	return file;
});
ipcMain.handle('style:skill-info', () => {
	const file = styleSkillFile();
	try { return { path: file, mtime: fs.statSync(file).mtimeMs, content: fs.readFileSync(file, 'utf8') }; } catch (e) { return { path: file, mtime: 0, content: '' }; }
});
ipcMain.handle('style:open-skill', () => {
	const file = styleSkillFile();
	if (fs.existsSync(file)) shell.showItemInFolder(file);
	return fs.existsSync(file);
});

// ---------- Atualização automática (branch main do GitHub; aplicada ao fechar) ----------
ipcMain.handle('update:info', () => updater.info());
// A interface montou sem erro: a versão em uso é boa (o bootstrap continua usando)
ipcMain.handle('update:healthy', () => { updater.markHealthy(); return true; });
ipcMain.handle('update:check', () => updater.check(true));
ipcMain.handle('update:set-enabled', (event, on) => updater.setEnabled(on));

// ---------- Biblioteca de animações (userData/animation-library.json) ----------
const libraryFile = () => path.join(app.getPath('userData'), 'animation-library.json');
ipcMain.handle('library:load', () => {
	try { const data = JSON.parse(fs.readFileSync(libraryFile(), 'utf8')); return Array.isArray(data.animations) ? data.animations : []; } catch (e) { return []; }
});
ipcMain.handle('library:save', (event, json) => {
	const tmp = libraryFile() + '.tmp';
	fs.writeFileSync(tmp, json, 'utf8');
	fs.renameSync(tmp, libraryFile());
	return true;
});
ipcMain.handle('dialog:pick-library', async () => {
	const result = await dialog.showOpenDialog(mainWindow, {
		title: 'Importar biblioteca de animações',
		properties: ['openFile'],
		filters: [{ name: 'Biblioteca de animações AnimatorBench', extensions: ['ablib'] }],
	});
	if (result.canceled || !result.filePaths[0]) return null;
	const filePath = result.filePaths[0];
	return { path: filePath, name: path.basename(filePath), content: fs.readFileSync(filePath, 'utf8') };
});

// ---------- Recuperação após travamento ----------
// A interface grava aqui o estado das abas com alterações; ao sair normalmente, apaga.
// Se o arquivo existir ao abrir, o app fechou sem salvar (travou, falta de energia…).
const recoveryFile = () => path.join(app.getPath('userData'), 'recovery.json');
ipcMain.handle('recovery:save', (event, json) => {
	const tmp = recoveryFile() + '.tmp';
	fs.writeFileSync(tmp, json, 'utf8');
	fs.renameSync(tmp, recoveryFile());
	return true;
});
ipcMain.handle('recovery:clear', () => { try { fs.unlinkSync(recoveryFile()); } catch (e) { /* não existia */ } return true; });
ipcMain.handle('recovery:load', () => {
	try { return JSON.parse(fs.readFileSync(recoveryFile(), 'utf8')); } catch (e) { return null; }
});
// Lê um arquivo listado no estado de recuperação
ipcMain.handle('recovery:read', (event, filePath) => {
	let data = null;
	try { data = JSON.parse(fs.readFileSync(recoveryFile(), 'utf8')); } catch (e) { return null; }
	if (!data || !Array.isArray(data.tabs) || !data.tabs.some(t => t.path === filePath) || !fs.existsSync(filePath)) return null;
	return { path: filePath, name: path.basename(filePath), content: fs.readFileSync(filePath, 'utf8') };
});
ipcMain.handle('app:startup-info', () => ({ hasStartupFile: startedWithFile }));

ipcMain.handle('file:read-dropped', (event, filePath) => {
	if (!/\.(abmodel|bbmodel|json)$/i.test(filePath)) return null;
	sendOpenFile(filePath);
	return true;
});

// ---------- Teste automatizado (uso em desenvolvimento) ----------
// ANIMATORBENCH_SCREENSHOT=<arquivo.png> captura a janela após 2.5s e encerra o app.
function setupSmokeTest() {
	const target = process.env.ANIMATORBENCH_SCREENSHOT;
	if (!target) return;
	const script = process.env.ANIMATORBENCH_SCRIPT;
	setTimeout(async () => {
		// Janela escondida quase não redesenha; o screencast mantém os quadros (para mouse real e captura da tela)
		if (process.env.ANIMATORBENCH_FRAMES) {
			const dbg = mainWindow.webContents.debugger;
			dbg.attach('1.3');
			dbg.on('message', (e, method, p) => { if (method === 'Page.screencastFrame') dbg.sendCommand('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); });
			await dbg.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 10, maxWidth: 200, maxHeight: 200 });
		}
		let result = null;
		if (script) result = await mainWindow.webContents.executeJavaScript(script).catch(err => console.log('script error', err));
		// O script pode pedir input real: { events: [{ type, x, y, ... } | { wait: ms }], after: 'js' }
		if (result && result.events) {
			const wc = mainWindow.webContents;
			const wait = (ms) => new Promise(r => setTimeout(r, ms));
			for (const ev of result.events) {
				if (ev.wait) { await wait(ev.wait); continue; }
				wc.sendInputEvent(Object.assign({}, ev, { x: Math.round(ev.x), y: Math.round(ev.y) }));
				await wait(16);
			}
			await wait(150);
			if (result.after) await wc.executeJavaScript(result.after).catch(err => console.log('after error', err));
		}
		setTimeout(async () => {
			const image = await mainWindow.webContents.capturePage();
			fs.writeFileSync(target, image.toPNG());
			forceClose = true;
			app.quit();
		}, 600);
	}, 2500);
}

// ---------- Ciclo de vida ----------

const gotLock = process.env.ANIMATORBENCH_SCREENSHOT ? true : app.requestSingleInstanceLock();
if (!gotLock) {
	app.quit();
} else {
	app.on('second-instance', (event, argv) => {
		const file = findModelArg(argv);
		if (mainWindow) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.focus();
			if (file) sendOpenFile(file);
		}
	});
	app.whenReady().then(() => {
		createWindow();
		updater.start((info) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:status', info); });
	});
	app.on('window-all-closed', () => app.quit());
}
