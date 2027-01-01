// Ponte segura entre o processo principal e a interface
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('animatorbench', {
	openModelDialog: () => ipcRenderer.invoke('dialog:open-model'),
	openDroppedFile: (file) => ipcRenderer.invoke('file:read-dropped', webUtils.getPathForFile(file)),
	resolveTexture: (modelPath, ref) => ipcRenderer.invoke('resource:texture', modelPath, ref),
	resolveParent: (modelPath, ref) => ipcRenderer.invoke('resource:parent', modelPath, ref),
	recentList: () => ipcRenderer.invoke('recent:list'),
	recentRemove: (filePath) => ipcRenderer.invoke('recent:remove', filePath),
	openRecent: (filePath) => ipcRenderer.invoke('recent:open', filePath),
	startupInfo: () => ipcRenderer.invoke('app:startup-info'),
	saveDialog: (defaultPath, kind) => ipcRenderer.invoke('dialog:save', defaultPath, kind),
	saveFile: (filePath, content) => ipcRenderer.invoke('file:save', filePath, content),
	readPackFile: (filePath) => ipcRenderer.invoke('file:read-pack', filePath),
	saveBinary: (filePath, base64) => ipcRenderer.invoke('file:save-binary', filePath, base64),
	pickModel: () => ipcRenderer.invoke('dialog:pick-model'),
	libraryLoad: () => ipcRenderer.invoke('library:load'),
	updateInfo: () => ipcRenderer.invoke('update:info'),
	updateHealthy: () => ipcRenderer.invoke('update:healthy'),
	updateCheck: () => ipcRenderer.invoke('update:check'),
	updateSetEnabled: (on) => ipcRenderer.invoke('update:set-enabled', on),
	pickFolder: (title) => ipcRenderer.invoke('dialog:pick-folder', title),
	styleListFiles: (dir) => ipcRenderer.invoke('style:list-files', dir),
	styleWriteSkill: (md) => ipcRenderer.invoke('style:write-skill', md),
	styleSkillInfo: () => ipcRenderer.invoke('style:skill-info'),
	styleOpenSkill: () => ipcRenderer.invoke('style:open-skill'),
	librarySave: (json) => ipcRenderer.invoke('library:save', json),
	pickLibrary: () => ipcRenderer.invoke('dialog:pick-library'),
	watchFiles: (paths) => ipcRenderer.invoke('file:watch', paths),
	rereadFile: (filePath) => ipcRenderer.invoke('file:reread', filePath),
	recoverySave: (json) => ipcRenderer.invoke('recovery:save', json),
	recoveryClear: () => ipcRenderer.invoke('recovery:clear'),
	recoveryLoad: () => ipcRenderer.invoke('recovery:load'),
	recoveryRead: (filePath) => ipcRenderer.invoke('recovery:read', filePath),
	bedrockEntities: (geoPath, identifier) => ipcRenderer.invoke('bedrock:entities', geoPath, identifier),
	bedrockTexture: (geoPath, rpRoot, refs, identifier) => ipcRenderer.invoke('bedrock:texture', geoPath, rpRoot, refs, identifier),
	bedrockAnimations: (rpRoot, names) => ipcRenderer.invoke('bedrock:animations', rpRoot, names),
	readDroppedImage: (file) => ipcRenderer.invoke('file:read-image', webUtils.getPathForFile(file)),
	devRead: (filePath) => ipcRenderer.invoke('dev:read', filePath),
	devRelaunch: (json) => ipcRenderer.invoke('dev:relaunch', json),
	devSessionTake: () => ipcRenderer.invoke('dev:session-take'),
	window: (command) => ipcRenderer.send('window:command', command),
	on: (channel, callback) => {
		const allowed = ['file:open', 'dev:css', 'dev:reload', 'dev:relaunch', 'app:close-request', 'file:changed', 'update:status'];
		if (!allowed.includes(channel)) return;
		ipcRenderer.on(channel, (event, data) => callback(data));
	},
});
