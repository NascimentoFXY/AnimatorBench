// Codificador de GIF animado (sem dependências): paleta global de 256 cores por corte de mediana
// (histograma de 15 bits de todos os quadros) e compressão LZW.
// frames: Uint8ClampedArray RGBA de w×h; delay em centésimos de segundo. Devolve Uint8Array.
export function encodeGif(frames, w, h, delay) {
	const palette = buildPalette(frames);
	const lookup = new Int16Array(32768).fill(-1);
	const nearest = (key) => {
		let c = lookup[key];
		if (c >= 0) return c;
		const r = (key >> 10) << 3 | 4, g = ((key >> 5) & 31) << 3 | 4, b = (key & 31) << 3 | 4;
		let best = 0, bd = Infinity;
		for (let i = 0; i < palette.length; i++) {
			const p = palette[i];
			const d = (p[0] - r) * (p[0] - r) * 2 + (p[1] - g) * (p[1] - g) * 4 + (p[2] - b) * (p[2] - b) * 3;
			if (d < bd) { bd = d; best = i; }
		}
		lookup[key] = best;
		return best;
	};
	const out = new ByteWriter();
	out.str('GIF89a');
	out.u16(w); out.u16(h);
	out.byte(0xf7); out.byte(0); out.byte(0); // paleta global de 256 cores
	for (let i = 0; i < 256; i++) { const p = palette[i] || [0, 0, 0]; out.byte(p[0]); out.byte(p[1]); out.byte(p[2]); }
	// Loop infinito
	out.bytes([0x21, 0xff, 0x0b]); out.str('NETSCAPE2.0'); out.bytes([3, 1, 0, 0, 0]);
	const idx = new Uint8Array(w * h);
	for (const data of frames) {
		for (let i = 0, j = 0; i < idx.length; i++, j += 4) idx[i] = nearest((data[j] >> 3) << 10 | (data[j + 1] >> 3) << 5 | (data[j + 2] >> 3));
		out.bytes([0x21, 0xf9, 4, 0x04]); out.u16(Math.max(2, delay)); out.bytes([0, 0]);
		out.byte(0x2c); out.u16(0); out.u16(0); out.u16(w); out.u16(h); out.byte(0);
		lzw(idx, 8, out);
	}
	out.byte(0x3b);
	return out.result();
}

function buildPalette(frames) {
	const hist = new Uint32Array(32768);
	const step = Math.max(1, Math.floor(frames.length / 24)); // até ~24 quadros de amostra
	for (let f = 0; f < frames.length; f += step) {
		const d = frames[f];
		for (let j = 0; j < d.length; j += 8) hist[(d[j] >> 3) << 10 | (d[j + 1] >> 3) << 5 | (d[j + 2] >> 3)]++;
	}
	const colors = [];
	for (let k = 0; k < 32768; k++) if (hist[k]) colors.push(k);
	const comp = (k, c) => c === 0 ? k >> 10 : c === 1 ? (k >> 5) & 31 : k & 31;
	if (colors.length <= 256) return colors.map(k => [comp(k, 0) << 3 | 4, comp(k, 1) << 3 | 4, comp(k, 2) << 3 | 4]);
	let boxes = [colors];
	while (boxes.length < 256) {
		// Divide a caixa com mais pixels × maior extensão
		let bi = -1, bs = 0, bc = 0;
		boxes.forEach((box, i) => {
			if (box.length < 2) return;
			let n = 0;
			const lo = [31, 31, 31], hi = [0, 0, 0];
			for (const k of box) { n += hist[k]; for (let c = 0; c < 3; c++) { const v = comp(k, c); if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; } }
			const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
			const c = ext.indexOf(Math.max(...ext));
			const score = n * (ext[c] + 1);
			if (score > bs) { bs = score; bi = i; bc = c; }
		});
		if (bi < 0) break;
		const box = boxes[bi].sort((a, b) => comp(a, bc) - comp(b, bc));
		let total = 0;
		for (const k of box) total += hist[k];
		let acc = 0, cut = 1;
		for (let i = 0; i < box.length - 1; i++) { acc += hist[box[i]]; if (acc >= total / 2) { cut = i + 1; break; } }
		boxes.splice(bi, 1, box.slice(0, cut), box.slice(cut));
	}
	return boxes.map(box => {
		let n = 0, r = 0, g = 0, b = 0;
		for (const k of box) { const c = hist[k]; n += c; r += c * comp(k, 0); g += c * comp(k, 1); b += c * comp(k, 2); }
		return [Math.round(r / n * 8 + 4), Math.round(g / n * 8 + 4), Math.round(b / n * 8 + 4)].map(v => Math.min(255, v));
	});
}

function lzw(indices, minCode, out) {
	out.byte(minCode);
	const clear = 1 << minCode, eoi = clear + 1;
	let size = minCode + 1, next = eoi + 1;
	let dict = new Map();
	let cur = 0, bits = 0;
	const block = [];
	const emit = (code) => {
		cur |= code << bits; bits += size;
		while (bits >= 8) { block.push(cur & 255); cur >>= 8; bits -= 8; if (block.length === 255) { out.byte(255); out.bytes(block); block.length = 0; } }
	};
	emit(clear);
	let prefix = indices[0];
	for (let i = 1; i < indices.length; i++) {
		const k = indices[i];
		const key = prefix * 256 + k;
		const found = dict.get(key);
		if (found !== undefined) { prefix = found; continue; }
		emit(prefix);
		if (next < 4096) {
			dict.set(key, next++);
			if (next > (1 << size) && size < 12) size++;
		} else {
			emit(clear);
			dict = new Map(); size = minCode + 1; next = eoi + 1;
		}
		prefix = k;
	}
	emit(prefix);
	emit(eoi);
	if (bits > 0) block.push(cur & 255);
	if (block.length) { out.byte(block.length); out.bytes(block); }
	out.byte(0);
}

class ByteWriter {
	constructor() { this.buf = new Uint8Array(1 << 20); this.n = 0; }
	grow(k) { if (this.n + k > this.buf.length) { const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k)); b.set(this.buf); this.buf = b; } }
	byte(v) { this.grow(1); this.buf[this.n++] = v; }
	bytes(a) { this.grow(a.length); for (const v of a) this.buf[this.n++] = v; }
	u16(v) { this.byte(v & 255); this.byte((v >> 8) & 255); }
	str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
	result() { return this.buf.slice(0, this.n); }
}
