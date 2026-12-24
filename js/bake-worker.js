// Ajusta as curvas do bake fora da interface (salvar e exportar não congelam o app)
import { fitRotationCurves } from './bake-fit.js';

self.onmessage = ({ data: { id, tracks, tolerance, opts } }) => {
	try { self.postMessage({ id, fitted: fitRotationCurves(tracks, tolerance, opts) }); }
	catch (e) { self.postMessage({ id, error: String((e && e.message) || e) }); }
};
self.postMessage({ ready: true });
