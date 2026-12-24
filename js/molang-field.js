// Campo de texto de Molang (<molang-field>): colore a expressão como numa IDE e aplica o texto com
// Enter ou ao sair do campo. As cores ficam numa camada atrás do <input>, cujo texto fica transparente.

import { compileMolang, isMolangText, isMathName } from './molang.js';

const TOKEN = /(\s+)|((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?f?)|([a-z_][a-z0-9_]*(?:\.[a-z0-9_]*)*)|('[^']*'?)|(&&|\|\||<=|>=|==|!=|\?\?|->|[+\-*/<>!?:=])|([()[\]{}])|([,;])|([\s\S])/gi;
const QUERY = new Set(['query', 'q']);
const VARIABLE = new Set(['variable', 'v', 'temp', 't', 'context', 'c']);
const KEYWORD = new Set(['return', 'true', 'false', 'this']);

// Divide o texto em pedaços { text, cls }. Aceita expressão pela metade: juntar os pedaços devolve o texto
export function highlightMolang(src) {
	const out = [];
	const add = (text, cls) => { if (text) out.push({ text, cls: cls ? 'mo-' + cls : '' }); };
	let depth = 0;
	for (const m of String(src).matchAll(TOKEN)) {
		const text = m[0];
		if (m[1]) add(text, '');
		else if (m[2]) add(text, 'num');
		else if (m[3]) {
			const dot = text.indexOf('.');
			const ns = (dot < 0 ? text : text.slice(0, dot)).toLowerCase();
			const rest = dot < 0 ? '' : text.slice(dot + 1);
			if (ns === 'math') {
				add(text.slice(0, text.length - rest.length), 'ns');
				add(rest, isMathName(rest.toLowerCase()) ? (rest.toLowerCase() === 'pi' ? 'num' : 'fn') : 'bad');
			} else if (QUERY.has(ns) || VARIABLE.has(ns)) {
				add(text.slice(0, text.length - rest.length), 'ns');
				add(rest, QUERY.has(ns) ? 'query' : 'var');
			} else add(text, dot < 0 && KEYWORD.has(ns) ? 'key' : 'bad');
		} else if (m[4]) add(text, 'str');
		else if (m[5]) add(text, 'op');
		else if (m[6]) {
			// Parênteses do mesmo par têm a mesma cor; um fechamento sobrando fica como erro
			if ('([{'.includes(text)) add(text, 'p' + depth++ % 3);
			else if (depth > 0) add(text, 'p' + --depth % 3);
			else add(text, 'bad');
		} else add(text, m[7] ? 'op' : 'bad');
	}
	return out;
}

export const MolangField = {
	// live: avisa a cada letra (evento input), para v-model. Sem ele, só o evento commit
	props: { value: { default: '' }, live: Boolean, placeholder: String },
	data() {
		return { text: this.toText(this.value), dirty: false };
	},
	computed: {
		isMolang() { return isMolangText(this.text); },
		error() { return this.isMolang && !!compileMolang(this.text).error; },
		tokens() { return this.isMolang ? highlightMolang(this.text) : []; },
	},
	watch: {
		// Enquanto a pessoa digita, a pose pode ser redesenhada: o texto dela não é trocado
		value(v) { if (this.live || !this.dirty) this.text = this.toText(v); },
		text() { this.$nextTick(this.syncScroll); },
	},
	mounted() { this.syncScroll(); },
	beforeDestroy() { this.stopListening(); },
	methods: {
		toText(v) { return v === null || v === undefined ? '' : String(v); },
		onInput(e) {
			this.text = e.target.value;
			this.dirty = true;
			if (this.live) this.$emit('input', this.text);
		},
		onFocus() {
			this.stopListening();
			// Captura: aplica antes que o clique mude a seleção de keyframes (senão o texto iria para outro)
			this._outside = (e) => {
				if (this.$el.contains(e.target) || (e.target.closest && e.target.closest('.molang-ac'))) return;
				this.$refs.input.blur();
			};
			window.addEventListener('pointerdown', this._outside, true);
			// O navegador não avisa toda rolagem interna do campo: acompanha enquanto ele está em foco
			const follow = () => { this.syncScroll(); this._frame = requestAnimationFrame(follow); };
			follow();
		},
		stopListening() {
			window.removeEventListener('pointerdown', this._outside, true);
			cancelAnimationFrame(this._frame);
		},
		onBlur() {
			this.stopListening();
			this.commit();
			requestAnimationFrame(this.syncScroll);
		},
		commit() {
			if (this.dirty && !this.live && this.text !== this.toText(this.value)) this.$emit('commit', this.text);
			this.dirty = false;
			// O valor pode ter sido normalizado (1.50 vira 1.5)
			this.$nextTick(() => { if (!this.dirty) this.text = this.toText(this.value); });
		},
		// Esc desiste do que foi digitado
		cancel() {
			if (this.live) return;
			this.text = this.toText(this.value);
			this.dirty = false;
			this.$nextTick(() => this.$refs.input && this.$refs.input.blur());
		},
		syncScroll() {
			const { input, colors } = this.$refs;
			if (input && colors) colors.scrollLeft = input.scrollLeft;
		},
	},
	// As teclas são ouvidas no <span>: as que o autocomplete usa (Enter, Esc) não chegam até ele
	template: `
	<span class="molang-field" :class="{ molang: isMolang, error }" @keydown.enter="commit" @keydown.esc="cancel">
		<span class="molang-colors" ref="colors" aria-hidden="true"><span v-for="(t, i) in tokens" :key="i" :class="t.cls">{{ t.text }}</span></span>
		<input type="text" ref="input" v-molang :value="text" :placeholder="placeholder" @input="onInput" @focus="onFocus" @blur="onBlur">
	</span>`,
};
