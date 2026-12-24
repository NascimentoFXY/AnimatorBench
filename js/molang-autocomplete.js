// Autocomplete de Molang para campos de texto (v-molang): ao digitar, mostra funções math.*, queries
// (q. / query.), variáveis (v. / variable.) e palavras-chave que combinam com a palavra sob o cursor.
// ↑/↓ escolhem, Enter/Tab completam, Esc fecha. Funções entram já com os parênteses.

import { highlightMolang } from './molang-field.js';

const MATH_DOCS = [
	['sin', 'graus', 'seno (ângulo em graus)'],
	['cos', 'graus', 'cosseno (ângulo em graus)'],
	['abs', 'valor', 'valor absoluto'],
	['clamp', 'valor, min, max', 'limita entre min e max'],
	['lerp', 'a, b, t', 'interpola de a até b (t de 0 a 1)'],
	['lerprotate', 'a, b, t', 'interpola ângulos pelo caminho mais curto'],
	['hermite_blend', 't', 'curva suave 3t² − 2t³'],
	['min', 'a, b', 'menor valor'],
	['max', 'a, b', 'maior valor'],
	['pow', 'base, expoente', 'potência'],
	['sqrt', 'valor', 'raiz quadrada'],
	['floor', 'valor', 'arredonda para baixo'],
	['ceil', 'valor', 'arredonda para cima'],
	['round', 'valor', 'arredonda'],
	['trunc', 'valor', 'tira a parte decimal'],
	['mod', 'a, b', 'resto da divisão'],
	['sign', 'valor', '−1, 0 ou 1'],
	['exp', 'valor', 'e elevado ao valor'],
	['ln', 'valor', 'logaritmo natural'],
	['asin', 'valor', 'arco-seno (resultado em graus)'],
	['acos', 'valor', 'arco-cosseno (resultado em graus)'],
	['atan', 'valor', 'arco-tangente (resultado em graus)'],
	['atan2', 'y, x', 'ângulo do vetor (graus)'],
	['random', 'min, max', 'número aleatório'],
	['random_integer', 'min, max', 'inteiro aleatório'],
	['die_roll', 'n, min, max', 'soma de n sorteios'],
	['die_roll_integer', 'n, min, max', 'soma de n sorteios inteiros'],
	['pi', '', 'π (3,14159…)'],
];
const QUERY_DOCS = [
	['anim_time', 'tempo da animação (s)'],
	['anim_length', 'duração da animação (s)'],
	['life_time', 'tempo de vida da entidade (s)'],
	['delta_time', 'tempo de um quadro (s)'],
	['modified_distance_moved', 'distância andada (pernas ao andar)'],
	['modified_move_speed', 'velocidade de movimento (0 a 1)'],
	['ground_speed', 'velocidade no chão'],
	['vertical_speed', 'velocidade vertical'],
	['yaw_speed', 'velocidade de giro'],
	['head_x_rotation', 'rotação X da cabeça (olhar)'],
	['head_y_rotation', 'rotação Y da cabeça (olhar)'],
	['target_x_rotation', 'rotação X até o alvo'],
	['target_y_rotation', 'rotação Y até o alvo'],
	['body_y_rotation', 'rotação Y do corpo'],
	['is_on_ground', '1 se está no chão'],
	['is_moving', '1 se está andando'],
	['is_sneaking', '1 se está agachado'],
	['is_sprinting', '1 se está correndo'],
	['is_swimming', '1 se está nadando'],
	['is_jumping', '1 se está pulando'],
	['is_alive', '1 se está vivo'],
	['health', 'vida atual'],
	['max_health', 'vida máxima'],
];
const KEYWORDS = [
	['math.', 'funções matemáticas'],
	['query.', 'informações da entidade (q.)'],
	['q.', 'informações da entidade'],
	['variable.', 'variáveis (v.)'],
	['v.', 'variáveis'],
	['return', 'valor final (com várias instruções ;)'],
];

const PREVIEW_NOTE = ' — na prévia vale 0';
const PREVIEW_VALUES = new Set(['anim_time', 'anim_length', 'life_time', 'delta_time', 'is_on_ground', 'is_alive', 'health', 'max_health']);

// Lista de sugestões para a palavra (com pontos) que termina no cursor
export function molangSuggestions(word, variables = []) {
	const w = word.toLowerCase();
	const dot = w.lastIndexOf('.');
	const out = [];
	if (dot >= 0) {
		const ns = w.slice(0, dot), part = w.slice(dot + 1);
		if (ns === 'math') {
			for (const [name, args, doc] of MATH_DOCS) if (name.startsWith(part)) out.push({ text: 'math.' + name + (name === 'pi' ? '' : '()'), label: 'math.' + name + (name === 'pi' ? '' : '(' + args + ')'), doc, caret: name === 'pi' ? 0 : -1 });
		} else if (ns === 'q' || ns === 'query') {
			for (const [name, doc] of QUERY_DOCS) if (name.startsWith(part)) out.push({ text: ns + '.' + name, label: ns + '.' + name, doc: doc + (PREVIEW_VALUES.has(name) ? '' : PREVIEW_NOTE) });
		} else if (ns === 'v' || ns === 'variable') {
			for (const name of variables) if (name.startsWith(part)) out.push({ text: ns + '.' + name, label: ns + '.' + name, doc: 'variável usada no projeto' });
		}
		return out;
	}
	if (!w) return [];
	for (const [text, doc] of KEYWORDS) if (text.startsWith(w) && text !== w) out.push({ text, label: text, doc, reopen: text.endsWith('.') });
	// Atalho: "sin" sugere math.sin(), "anim" sugere q.anim_time
	if (w.length >= 2) {
		for (const [name, args, doc] of MATH_DOCS) if (name.startsWith(w)) out.push({ text: 'math.' + name + (name === 'pi' ? '' : '()'), label: 'math.' + name + (name === 'pi' ? '' : '(' + args + ')'), doc, caret: name === 'pi' ? 0 : -1 });
		for (const [name, doc] of QUERY_DOCS) if (name.startsWith(w) || name.includes('_' + w)) out.push({ text: 'q.' + name, label: 'q.' + name, doc: doc + (PREVIEW_VALUES.has(name) ? '' : PREVIEW_NOTE) });
	}
	return out.slice(0, 40);
}

// Nomes de variáveis (v.x / variable.x) usados nas expressões do projeto
function projectVariables(getTexts) {
	const set = new Set();
	for (const t of getTexts()) {
		const re = /\b(?:v|variable)\.([a-z_][a-z0-9_]*)/gi;
		let m;
		while ((m = re.exec(String(t)))) set.add(m[1].toLowerCase());
	}
	return [...set].sort();
}

// Sugestão com as cores do campo; os nomes dos argumentos (depois do parêntese) ficam apagados
function paintLabel(code, label) {
	const cut = label.indexOf('(');
	const name = cut < 0 ? label : label.slice(0, cut);
	for (const t of highlightMolang(name)) {
		const span = document.createElement('span');
		span.className = t.cls;
		span.textContent = t.text;
		code.appendChild(span);
	}
	if (cut >= 0) code.append(label.slice(cut));
}

let popup = null;
let state = null; // { el, items, index, start, end }

function ensurePopup() {
	if (popup) return popup;
	popup = document.createElement('div');
	popup.className = 'molang-ac';
	popup.addEventListener('mousedown', (e) => {
		e.preventDefault(); // não tira o foco do campo
		const li = e.target.closest('[data-i]');
		if (li && state) accept(Number(li.dataset.i));
	});
	document.body.appendChild(popup);
	return popup;
}

function close() {
	state = null;
	if (popup) popup.style.display = 'none';
}

function render() {
	const p = ensurePopup();
	if (!state || !state.items.length) { close(); return; }
	p.innerHTML = '';
	state.items.forEach((it, i) => {
		const row = document.createElement('div');
		row.className = 'molang-ac-item' + (i === state.index ? ' active' : '');
		row.dataset.i = i;
		const code = document.createElement('code');
		paintLabel(code, it.label);
		const doc = document.createElement('small');
		doc.textContent = it.doc || '';
		row.append(code, doc);
		p.appendChild(row);
	});
	const r = state.el.getBoundingClientRect();
	p.style.display = 'block';
	p.style.minWidth = Math.max(220, r.width) + 'px';
	const below = window.innerHeight - r.bottom;
	p.style.left = Math.min(r.left, window.innerWidth - 340) + 'px';
	if (below < 220 && r.top > below) { p.style.top = ''; p.style.bottom = (window.innerHeight - r.top + 2) + 'px'; }
	else { p.style.bottom = ''; p.style.top = (r.bottom + 2) + 'px'; }
	const active = p.children[state.index];
	if (active) active.scrollIntoView({ block: 'nearest' });
}

function update(el, getTexts) {
	const caret = el.selectionStart;
	if (caret === null || caret !== el.selectionEnd) { close(); return; }
	const before = el.value.slice(0, caret);
	const m = /[A-Za-z_][A-Za-z0-9_.]*$/.exec(before);
	// Não completa números (1.5) nem quando a palavra está vazia
	if (!m) { close(); return; }
	const word = m[0];
	const items = molangSuggestions(word, projectVariables(getTexts));
	if (!items.length || (items.length === 1 && items[0].text === word)) { close(); return; }
	const after = /^[A-Za-z0-9_.]*/.exec(el.value.slice(caret))[0];
	state = { el, getTexts, items, index: 0, start: caret - word.length, end: caret + after.length };
	render();
}

function accept(i) {
	if (!state) return;
	const { el, start, end, getTexts } = state;
	const it = state.items[i];
	let text = it.text;
	// Função seguida de "(": não duplica os parênteses
	if (text.endsWith('()') && el.value[end] === '(') text = text.slice(0, -2);
	el.value = el.value.slice(0, start) + text + el.value.slice(end);
	let pos = start + text.length;
	if (it.caret === -1 && text.endsWith('()')) pos -= 1; // cursor dentro dos parênteses
	el.setSelectionRange(pos, pos);
	el.dispatchEvent(new Event('input', { bubbles: true }));
	close();
	if (it.reopen) update(el, getTexts); // "math." já mostra as funções
}

export function installMolangAutocomplete(Vue, getTexts) {
	window.addEventListener('mousedown', (e) => { if (state && e.target !== state.el && !(popup && popup.contains(e.target))) close(); }, true);
	window.addEventListener('resize', close);
	Vue.directive('molang', {
		bind(el) {
			el.setAttribute('spellcheck', 'false');
			el.setAttribute('autocomplete', 'off');
			el._molangInput = () => update(el, getTexts);
			el._molangKey = (e) => {
				if (!state || state.el !== el) {
					if (e.key === ' ' && e.ctrlKey) { e.preventDefault(); update(el, getTexts); }
					return;
				}
				const n = state.items.length;
				if (e.key === 'ArrowDown') { state.index = (state.index + 1) % n; render(); }
				else if (e.key === 'ArrowUp') { state.index = (state.index - 1 + n) % n; render(); }
				else if (e.key === 'Enter' || e.key === 'Tab') accept(state.index);
				else if (e.key === 'Escape') close();
				else return;
				e.preventDefault();
				e.stopPropagation();
			};
			el._molangBlur = () => setTimeout(() => { if (state && state.el === el && document.activeElement !== el) close(); }, 0);
			el.addEventListener('input', el._molangInput);
			el.addEventListener('keydown', el._molangKey);
			el.addEventListener('blur', el._molangBlur);
		},
		unbind(el) {
			el.removeEventListener('input', el._molangInput);
			el.removeEventListener('keydown', el._molangKey);
			el.removeEventListener('blur', el._molangBlur);
			if (state && state.el === el) close();
		},
	});
}
