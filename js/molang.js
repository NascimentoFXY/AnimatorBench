// Avaliador de Molang (subconjunto usado em animações do Bedrock/Blockbench) para a prévia.
// Suporta números, + - * /, parênteses, comparações, && || !, ternário (a ? b : c), ??,
// várias instruções com ";" (variable.x = ...; return ...), query.* / q.*, math.* e variable.* / v.*.
// Funções trigonométricas usam GRAUS, como no Minecraft.

const DEG = Math.PI / 180;

// Valores das queries na prévia (não há entidade: velocidade, chão etc. ficam 0)
function queryValue(name, ctx) {
	switch (name) {
		case 'anim_time': return ctx.time;
		case 'life_time': return ctx.time;
		case 'delta_time': return 1 / (ctx.fps || 24);
		case 'anim_length': return ctx.length || 0;
		case 'is_on_ground': return 1;
		case 'is_alive': return 1;
		case 'health': case 'max_health': return 20;
		default: return ctx.queries && name in ctx.queries ? ctx.queries[name] : 0;
	}
}

// Aleatório determinístico (a prévia não "pisca" a cada quadro)
function seeded(a, b, seed) {
	const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
	return a + (x - Math.floor(x)) * (b - a);
}

const MATH = {
	pi: () => Math.PI,
	abs: Math.abs,
	sin: (d) => Math.sin(d * DEG),
	cos: (d) => Math.cos(d * DEG),
	asin: (x) => Math.asin(x) / DEG,
	acos: (x) => Math.acos(x) / DEG,
	atan: (x) => Math.atan(x) / DEG,
	atan2: (y, x) => Math.atan2(y, x) / DEG,
	clamp: (v, a, b) => Math.min(Math.max(v, a), b),
	lerp: (a, b, t) => a + (b - a) * t,
	lerprotate: (a, b, t) => { let d = ((b - a) % 360 + 540) % 360 - 180; return a + d * t; },
	hermite_blend: (t) => 3 * t * t - 2 * t * t * t,
	min: Math.min,
	max: Math.max,
	floor: Math.floor,
	ceil: Math.ceil,
	round: Math.round,
	trunc: Math.trunc,
	sqrt: Math.sqrt,
	pow: Math.pow,
	exp: Math.exp,
	ln: Math.log,
	mod: (a, b) => a % b,
	sign: Math.sign,
	random: (a, b) => seeded(a, b, a * 31 + b * 17),
	random_integer: (a, b) => Math.round(seeded(a, b, a * 13 + b * 7)),
	die_roll: (n, a, b) => seeded(a, b, n) * n,
	die_roll_integer: (n, a, b) => Math.round(seeded(a, b, n + 1)) * n,
};

export function isMathName(name) {
	return Object.prototype.hasOwnProperty.call(MATH, name);
}

function tokenize(src) {
	const tokens = [];
	let i = 0;
	while (i < src.length) {
		const c = src[i];
		if (/\s/.test(c)) { i++; continue; }
		if (/[0-9.]/.test(c)) {
			const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?f?/i.exec(src.slice(i));
			tokens.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue;
		}
		if (/[a-z_]/i.test(c)) {
			const m = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)*/i.exec(src.slice(i));
			tokens.push({ t: 'id', v: m[0].toLowerCase() }); i += m[0].length; continue;
		}
		const two = src.slice(i, i + 2);
		if (['&&', '||', '<=', '>=', '==', '!=', '??', '->'].includes(two)) { tokens.push({ t: 'op', v: two }); i += 2; continue; }
		if ('+-*/()<>!?:,;={}[]'.includes(c)) { tokens.push({ t: 'op', v: c }); i++; continue; }
		if (c === "'") { const j = src.indexOf("'", i + 1); tokens.push({ t: 'str', v: src.slice(i + 1, j < 0 ? src.length : j) }); i = j < 0 ? src.length : j + 1; continue; }
		throw new Error('caractere inesperado "' + c + '"');
	}
	return tokens;
}

// Compila para uma árvore de funções (ctx) => número
function parse(src) {
	const tk = tokenize(src);
	let p = 0;
	const peek = () => tk[p];
	const isOp = (v) => tk[p] && tk[p].t === 'op' && tk[p].v === v;
	const expect = (v) => { if (!isOp(v)) throw new Error('esperado "' + v + '"'); p++; };

	const primary = () => {
		const tok = tk[p++];
		if (!tok) throw new Error('expressão incompleta');
		if (tok.t === 'num') { const v = tok.v; return () => v; }
		if (tok.t === 'str') return () => 0;
		if (tok.t === 'op' && tok.v === '(') { const e = expr(); expect(')'); return e; }
		if (tok.t === 'op' && tok.v === '-') { const e = unary(); return (c) => -e(c); }
		if (tok.t === 'op' && tok.v === '!') { const e = unary(); return (c) => (e(c) ? 0 : 1); }
		if (tok.t === 'id') {
			const name = tok.v;
			const dot = name.indexOf('.');
			const ns = dot < 0 ? name : name.slice(0, dot);
			const rest = dot < 0 ? '' : name.slice(dot + 1);
			let args = null;
			if (isOp('(')) {
				p++;
				args = [];
				if (!isOp(')')) { do { args.push(expr()); } while (isOp(',') && ++p); }
				expect(')');
			}
			if (ns === 'math') {
				const fn = MATH[rest];
				if (!fn) throw new Error('math.' + rest + ' não existe');
				if (rest === 'pi') return () => Math.PI;
				const a = args || [];
				return (c) => fn(...a.map(x => x(c)));
			}
			if (ns === 'query' || ns === 'q') return (c) => queryValue(rest, c);
			if (ns === 'variable' || ns === 'v' || ns === 'temp' || ns === 't' || ns === 'context' || ns === 'c') {
				const key = (ns[0] === 't' ? 't.' : 'v.') + rest;
				return (c) => (c.vars && key in c.vars ? c.vars[key] : 0);
			}
			if (name === 'true') return () => 1;
			if (name === 'false') return () => 0;
			if (name === 'this') return () => 0;
			throw new Error('"' + name + '" desconhecido');
		}
		throw new Error('símbolo inesperado "' + tok.v + '"');
	};
	const unary = () => primary();
	const binary = (next, ops) => () => {
		let left = next();
		while (peek() && peek().t === 'op' && ops.includes(peek().v)) {
			const op = tk[p++].v;
			const l = left, r = next();
			switch (op) {
				case '*': left = (c) => l(c) * r(c); break;
				case '/': left = (c) => { const d = r(c); return d === 0 ? 0 : l(c) / d; }; break;
				case '+': left = (c) => l(c) + r(c); break;
				case '-': left = (c) => l(c) - r(c); break;
				case '<': left = (c) => (l(c) < r(c) ? 1 : 0); break;
				case '>': left = (c) => (l(c) > r(c) ? 1 : 0); break;
				case '<=': left = (c) => (l(c) <= r(c) ? 1 : 0); break;
				case '>=': left = (c) => (l(c) >= r(c) ? 1 : 0); break;
				case '==': left = (c) => (l(c) === r(c) ? 1 : 0); break;
				case '!=': left = (c) => (l(c) !== r(c) ? 1 : 0); break;
				case '&&': left = (c) => (l(c) && r(c) ? 1 : 0); break;
				case '||': left = (c) => (l(c) || r(c) ? 1 : 0); break;
				case '??': left = (c) => { const v = l(c); return v || v === 0 ? v : r(c); }; break;
			}
		}
		return left;
	};
	const mul = binary(unary, ['*', '/']);
	const add = binary(mul, ['+', '-']);
	const cmp = binary(add, ['<', '>', '<=', '>=']);
	const eq = binary(cmp, ['==', '!=']);
	const and = binary(eq, ['&&']);
	const or = binary(and, ['||']);
	const coalesce = binary(or, ['??']);
	function expr() {
		const cond = coalesce();
		if (isOp('?')) {
			p++;
			const a = expr();
			if (isOp(':')) { p++; const b = expr(); return (c) => (cond(c) ? a(c) : b(c)); }
			return (c) => (cond(c) ? a(c) : 0);
		}
		return cond;
	}
	// Instruções: "v.x = expr;", "return expr;" ou só uma expressão
	const statements = [];
	let returns = null;
	while (p < tk.length) {
		if (isOp(';')) { p++; continue; }
		const tok = peek();
		if (tok.t === 'id' && tok.v === 'return') { p++; returns = expr(); continue; }
		if (tok.t === 'id' && tk[p + 1] && tk[p + 1].t === 'op' && tk[p + 1].v === '=') {
			const name = tok.v, dot = name.indexOf('.');
			const ns = dot < 0 ? name : name.slice(0, dot);
			const key = (ns[0] === 't' ? 't.' : 'v.') + name.slice(dot + 1);
			p += 2;
			const e = expr();
			statements.push((c) => { (c.vars = c.vars || {})[key] = e(c); });
			continue;
		}
		const e = expr();
		if (!statements.length && p >= tk.length) return e; // expressão simples
		returns = e;
	}
	return (c) => { for (const s of statements) s(c); return returns ? returns(c) : 0; };
}

const cache = new Map();

// Compila (com cache). Devolve { fn } ou { error }
export function compileMolang(src) {
	const key = String(src);
	if (cache.has(key)) return cache.get(key);
	let result;
	try {
		const fn = parse(key);
		result = { fn: (ctx) => { const v = fn(Object.assign({ vars: {} }, ctx)); return Number.isFinite(v) ? v : 0; } };
	} catch (e) {
		result = { error: e.message || String(e) };
	}
	cache.set(key, result);
	return result;
}

// Valor de uma expressão no tempo t (0 se tiver erro)
export function evalMolang(src, ctx) {
	const c = compileMolang(src);
	return c.fn ? c.fn(ctx) : 0;
}

// Expressão tocada s vezes mais rápido: o tempo (e a duração, que encolhe junto) é multiplicado por s. Um número
// que já multiplica o tempo absorve o fator: q.anim_time * 360 -> q.anim_time * 720
export function scaleMolangTime(text, s) {
	return String(text).replace(/\b(?:q|query)\.(?:anim_time|life_time|anim_length)\b(\s*\*\s*(\d*\.?\d+)(?![\w.]))?/gi, (all, mul, n, at, src) => {
		const name = mul ? all.slice(0, -mul.length) : all;
		const num = (v) => String(Number(v.toPrecision(8)));
		if (/[/%]\s*$/.test(src.slice(0, at))) return '(' + name + ' * ' + num(s) + ')' + (mul || ''); // divisor: não pode juntar
		const f = num(s * (n === undefined ? 1 : Number(n)));
		return f === '1' ? name : name + ' * ' + f;
	});
}
export function isMolangText(value) {
	return typeof value === 'string' && value.trim() !== '' && !/^-?\d*\.?\d+(e-?\d+)?$/i.test(value.trim());
}

// ---------------------------------------------------------------------------
// Editar um valor que tem Molang (gizmo, slider…): a expressão fica e o ajuste entra como número
// na frente dela: "número + molang".
// ---------------------------------------------------------------------------
const OFFSET = /^\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([+-])\s*(\S[\s\S]*)$/i;
const round4 = (n) => Math.round(n * 10000) / 10000;

// Operador que "ganha" da soma fora de parênteses (a > b, a ? b : c…): a expressão precisa ir entre parênteses
function needsParens(src) {
	let depth = 0;
	for (const c of src.replace(/'[^']*'?/g, '')) {
		if ('([{'.includes(c)) depth++;
		else if (')]}'.includes(c)) depth--;
		else if (depth === 0 && '?<>=!&|'.includes(c)) return true;
	}
	return false;
}

// Soma um número ao valor de um eixo (número ou expressão). Somar de novo atualiza o mesmo número
export function addToValue(value, delta) {
	if (!isMolangText(value)) return round4((Number(value) || 0) + delta);
	const src = String(value).trim();
	if (Math.abs(delta) < 5e-4 || compileMolang(src).error) return value;
	// Várias instruções ou return: soma no valor que elas devolvem (o return, ou a última)
	if (src.includes(';') || /^return\b/i.test(src)) {
		const ret = [...src.matchAll(/\breturn\b/gi)].pop();
		const body = src.replace(/[;\s]+$/, '');
		const at = ret ? ret.index + ret[0].length : body.lastIndexOf(';') + 1;
		const semi = src.indexOf(';', at);
		const end = semi < 0 ? src.length : semi;
		const part = src.slice(at, end);
		if (!part.trim() || (!ret && /^[^=!<>]*=[^=]/.test(part))) return value;
		const out = src.slice(0, at) + (at ? ' ' : '') + addToValue(part.trim(), delta) + src.slice(end);
		return compileMolang(out).error ? value : out;
	}
	const m = OFFSET.exec(src);
	const own = m && !needsParens(m[3]);
	const total = round4((own ? Number(m[1]) : 0) + delta);
	const sign = own ? m[2] : '+';
	const rest = own ? m[3] : needsParens(src) ? '(' + src + ')' : src;
	if (total === 0 && sign === '+') return rest;
	return total + ' ' + sign + ' ' + rest;
}

// Ponto de keyframe com os valores pedidos no tempo de ctx: eixo em Molang mantém a expressão
export function pointWithValues(old, values, ctx) {
	const out = {};
	['x', 'y', 'z'].forEach((axis, i) => {
		const cur = old && old[axis];
		out[axis] = isMolangText(cur) ? addToValue(cur, values[i] - evalMolang(cur, ctx)) : round4(values[i]);
	});
	return out;
}

// Modelos prontos para o painel do keyframe
export const MOLANG_PRESETS = [
	{ label: 'Balanço (seno)', expr: 'math.sin(q.anim_time * 360) * 10' },
	{ label: 'Balanço (cosseno)', expr: 'math.cos(q.anim_time * 360) * 10' },
	{ label: 'Respiração lenta', expr: 'math.sin(q.anim_time * 180) * 3' },
	{ label: 'Giro contínuo', expr: 'q.anim_time * 360' },
	{ label: 'Tremor rápido', expr: 'math.sin(q.anim_time * 2880) * 1.5' },
	{ label: 'Quique (abs do seno)', expr: 'math.abs(math.sin(q.anim_time * 360)) * 4' },
	{ label: 'Andar (pernas, alterna)', expr: 'math.cos(q.anim_time * 360) * 30' },
];
