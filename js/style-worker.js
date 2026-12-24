// Monta a skill de estilo fora da interface (a pasta de referência pode ter centenas de arquivos)
import { buildStyleSkill } from './stylegen.js';

self.onmessage = async ({ data }) => {
	try { self.postMessage({ result: await buildStyleSkill(...data) }); }
	catch (e) { self.postMessage({ error: String((e && e.message) || e) }); }
};
