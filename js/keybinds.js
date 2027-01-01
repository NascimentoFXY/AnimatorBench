// Atalhos de teclado configuráveis (salvos em localStorage)
export const ACTIONS = [
	{ id: 'new_tab', label: 'Nova aba', category: 'Arquivo', default: 'Ctrl+T' },
	{ id: 'open_model', label: 'Abrir modelo', category: 'Arquivo', default: 'Ctrl+O' },
	{ id: 'open_player', label: 'Abrir o modelo do player (Steve) para animar', category: 'Arquivo', default: '' },
	{ id: 'open_player_model', label: 'Abrir o modelo do player (Steve) para modelar', category: 'Arquivo', default: '' },
	{ id: 'close_tab', label: 'Fechar aba', category: 'Arquivo', default: 'Ctrl+W' },
	{ id: 'save', label: 'Salvar', category: 'Arquivo', default: 'Ctrl+S' },
	{ id: 'save_as', label: 'Salvar como (.abmodel / .bbmodel)', category: 'Arquivo', default: 'Ctrl+Shift+S' },
	{ id: 'export_bbmodel', label: 'Exportar .bbmodel (modificadores cozinhados)', category: 'Arquivo', default: 'Ctrl+E' },
	{ id: 'export_bedrock_model', label: 'Exportar modelo Bedrock (.geo.json)', category: 'Arquivo', default: '' },
	{ id: 'export_bedrock_animations', label: 'Exportar animações Bedrock (.animation.json)', category: 'Arquivo', default: 'Ctrl+Shift+E' },
	{ id: 'settings', label: 'Configurações', category: 'Arquivo', default: 'Ctrl+,' },
	{ id: 'import_from_model', label: 'Importar animações de outro modelo (retarget)', category: 'Arquivo', default: '' },
	{ id: 'export_video', label: 'Exportar vídeo / GIF da animação', category: 'Arquivo', default: '' },
	{ id: 'export_controller', label: 'Exportar animation controller do Bedrock', category: 'Arquivo', default: '' },
	{ id: 'validate', label: 'Validar para o Minecraft', category: 'Arquivo', default: '' },

	{ id: 'undo', label: 'Desfazer', category: 'Editar', default: 'Ctrl+Z' },
	{ id: 'redo', label: 'Refazer', category: 'Editar', default: 'Ctrl+Y' },
	{ id: 'command_palette', label: 'Paleta de comandos (buscar qualquer ação)', category: 'Editar', default: 'F3' },
	{ id: 'show_history', label: 'Histórico de edições', category: 'Editar', default: 'Ctrl+Alt+Z' },
	{ id: 'add_selection_set', label: 'Criar conjunto de seleção com os bones selecionados', category: 'Editar', default: 'Ctrl+G' },
	{ id: 'deselect', label: 'Limpar seleção', category: 'Editar', default: 'Escape' },
	{ id: 'select_all', label: 'Selecionar todos os keyframes (visíveis na timeline)', category: 'Editar', default: 'Ctrl+A' },
	{ id: 'invert_selection', label: 'Inverter seleção de keyframes (visíveis na timeline)', category: 'Editar', default: 'Ctrl+I' },
	{ id: 'copy', label: 'Copiar keyframes', category: 'Editar', default: 'Ctrl+C' },
	{ id: 'cut', label: 'Recortar keyframes', category: 'Editar', default: 'Ctrl+X' },
	{ id: 'paste', label: 'Colar keyframes no tempo atual', category: 'Editar', default: 'Ctrl+V' },
	{ id: 'duplicate', label: 'Duplicar keyframes no tempo atual (sem keyframes selecionados: duplica a animação)', category: 'Editar', default: 'Ctrl+D' },
	{ id: 'duplicate_animation', label: 'Duplicar a animação selecionada', category: 'Animação', default: '' },
	{ id: 'duplicate_animation_mirror', label: 'Duplicar a animação espelhada (troca esquerda e direita)', category: 'Animação', default: 'Ctrl+Shift+D' },
	{ id: 'copy_world_pose', label: 'Copiar pose absoluta (posição e rotação no mundo) dos bones', category: 'Editar', default: 'Ctrl+Shift+C' },
	{ id: 'paste_world_pose', label: 'Colar pose absoluta no tempo atual', category: 'Editar', default: 'Ctrl+Shift+V' },
	{ id: 'paste_world_pose_range', label: 'Colar pose absoluta em todos os quadros dos keyframes selecionados', category: 'Editar', default: 'Ctrl+Alt+V' },

	{ id: 'tool_move', label: 'Ferramenta Mover (eixos locais)', category: 'Ferramentas', default: 'V' },
	{ id: 'tool_rotate', label: 'Ferramenta Girar (eixos locais)', category: 'Ferramentas', default: 'R' },
	{ id: 'tool_scale', label: 'Ferramenta Redimensionar (escala)', category: 'Ferramentas', default: 'S' },
	{ id: 'tool_move_global', label: 'Ferramenta Mover (eixos globais)', category: 'Ferramentas', default: 'Shift+V' },
	{ id: 'tool_rotate_global', label: 'Ferramenta Girar (eixos globais)', category: 'Ferramentas', default: 'Shift+R' },
	{ id: 'grab', label: 'Mover com o mouse (estilo Blender)', category: 'Ferramentas', default: 'G' },
	{ id: 'toggle_space', label: 'Alternar eixos local / global', category: 'Ferramentas', default: 'L' },
	{ id: 'select_parent', label: 'Selecionar bone pai', category: 'Ferramentas', default: '' },
	{ id: 'add_ik', label: 'Adicionar modificador IK ao bone', category: 'Ferramentas', default: '' },
	{ id: 'toggle_mirror', label: 'Alternar espelhamento automático left / right', category: 'Ferramentas', default: '' },
	{ id: 'toggle_onion', label: 'Alternar onion skin', category: 'Animação', default: 'O' },

	{ id: 'toggle_modeling', label: 'Alternar modo Animar / Modelar', category: 'Ferramentas', default: 'Tab' },
	// mode: 'model' = só vale no modo Modelar (pode repetir tecla do modo Animar)
	{ id: 'model_pivot', label: 'Ferramenta Pivô (a geometria não se move)', category: 'Modelar', default: 'P', mode: 'model' },
	{ id: 'model_center_pivot', label: 'Centralizar pivô na geometria', category: 'Modelar', default: 'Shift+P', mode: 'model' },
	{ id: 'model_center_pivot_box', label: 'Pivô no centro da caixa da geometria', category: 'Modelar', default: '', mode: 'model' },
	{ id: 'model_center_pivot_base', label: 'Pivô na base da geometria', category: 'Modelar', default: '', mode: 'model' },
	{ id: 'model_apply_rotation', label: 'Aplicar rotação (fica 0, 0, 0 sem mudar o modelo)', category: 'Modelar', default: 'Ctrl+Alt+R', mode: 'model' },
	{ id: 'model_align_rotation', label: 'Alinhar a rotação do bone aos cubos (sem mudar o modelo)', category: 'Modelar', default: 'Ctrl+Alt+A', mode: 'model' },
	{ id: 'model_align_rotation_chain', label: 'Alinhar a rotação do bone e dos bones de dentro aos cubos', category: 'Modelar', default: 'Ctrl+Alt+Shift+A', mode: 'model' },
	{ id: 'model_add_cube', label: 'Novo cubo', category: 'Modelar', default: 'Ctrl+N', mode: 'model' },
	{ id: 'model_add_group', label: 'Novo bone', category: 'Modelar', default: 'Ctrl+G', mode: 'model' },
	{ id: 'model_group', label: 'Agrupar a seleção em um bone', category: 'Modelar', default: 'Ctrl+Shift+G', mode: 'model' },
	{ id: 'model_ungroup', label: 'Desagrupar bone', category: 'Modelar', default: 'Ctrl+Shift+U', mode: 'model' },
	{ id: 'model_rename', label: 'Renomear', category: 'Modelar', default: 'F2', mode: 'model' },
	{ id: 'model_flip_x', label: 'Espelhar modelo em X', category: 'Modelar', default: '', mode: 'model' },
	{ id: 'model_flip_y', label: 'Espelhar modelo em Y', category: 'Modelar', default: '', mode: 'model' },
	{ id: 'model_flip_z', label: 'Espelhar modelo em Z', category: 'Modelar', default: '', mode: 'model' },

	{ id: 'add_keyframe', label: 'Adicionar keyframe', category: 'Animação', default: 'Q' },
	{ id: 'add_keyframe_column', label: 'Adicionar coluna de keyframes (todos os bones visíveis na timeline)', category: 'Animação', default: 'Shift+Q' },
	{ id: 'select_keyframe_column', label: 'Selecionar coluna de keyframes (visíveis na timeline)', category: 'Animação', default: 'Shift+A' },
	{ id: 'delete_keyframes', label: 'Excluir keyframes selecionados', category: 'Animação', default: 'Delete' },
	{ id: 'delete_keyframes_alt', label: 'Excluir keyframes selecionados (alternativo)', category: 'Animação', default: 'Backspace' },
	{ id: 'cycle_interpolation', label: 'Alternar interpolação (linear, suave, degrau)', category: 'Animação', default: 'T' },
	{ id: 'reset_keyframes', label: 'Resetar keyframes (tudo para 0, 0, 0)', category: 'Animação', default: 'Alt+X' },
	{ id: 'reset_rotation', label: 'Zerar rotação (keyframe)', category: 'Animação', default: 'Alt+R' },
	{ id: 'reset_position', label: 'Zerar posição (keyframe)', category: 'Animação', default: 'Alt+G' },
	{ id: 'reset_scale', label: 'Zerar escala (keyframe)', category: 'Animação', default: 'Alt+S' },
	{ id: 'toggle_rotation_mode', label: 'Alternar rotação Euler / quaternion', category: 'Animação', default: '' },
	{ id: 'mirror_selected', label: 'Espelhar os keyframes selecionados para o outro lado', category: 'Animação', default: 'Alt+M' },
	{ id: 'mirror_offset', label: 'Substituir o outro lado pelo espelho (animação inteira)', category: 'Animação', default: 'Shift+M' },
	{ id: 'mirror_after', label: 'Substituir o outro lado pelo espelho (daqui para frente)', category: 'Animação', default: '' },
	{ id: 'mirror_before', label: 'Substituir o outro lado pelo espelho (daqui para trás)', category: 'Animação', default: '' },
	{ id: 'mirror_ik_target', label: 'Espelhar alvo do IK para o outro lado (do tempo atual até o fim)', category: 'Animação', default: 'Ctrl+Shift+M' },
	{ id: 'mirror_ik_target_all', label: 'Espelhar alvo do IK para o outro lado (animação inteira)', category: 'Animação', default: '' },
	{ id: 'bake_modifiers', label: 'Cozinhar modificadores (bake) em keyframes', category: 'Animação', default: '' },
	{ id: 'bake_rotations', label: 'Converter rotações para Euler compatível', category: 'Animação', default: '' },
	{ id: 'play', label: 'Reproduzir / pausar', category: 'Animação', default: 'Space' },
	{ id: 'prev_frame', label: 'Quadro anterior', category: 'Animação', default: 'ArrowLeft' },
	{ id: 'next_frame', label: 'Próximo quadro', category: 'Animação', default: 'ArrowRight' },
	{ id: 'prev_keyframe', label: 'Keyframe anterior', category: 'Animação', default: 'ArrowDown' },
	{ id: 'next_keyframe', label: 'Próximo keyframe', category: 'Animação', default: 'ArrowUp' },
	{ id: 'goto_start', label: 'Ir para o início', category: 'Animação', default: 'Home' },
	{ id: 'goto_end', label: 'Ir para o fim', category: 'Animação', default: 'End' },
	{ id: 'flip_x', label: 'Virar keyframes em X', category: 'Animação', default: '' },
	{ id: 'flip_y', label: 'Virar keyframes em Y', category: 'Animação', default: '' },
	{ id: 'flip_z', label: 'Virar keyframes em Z', category: 'Animação', default: '' },
	{ id: 'timeline_show_all', label: 'Timeline: mostrar todos os bones com keyframes', category: 'Animação', default: '' },
	{ id: 'timeline_hide_all', label: 'Timeline: esconder todos os bones', category: 'Animação', default: '' },
	{ id: 'timeline_only_selected', label: 'Timeline: ver só o selecionado / todos', category: 'Animação', default: '' },
	{ id: 'timeline_modifiers', label: 'Timeline: ver só keyframes de modificadores / todos', category: 'Animação', default: '' },
	{ id: 'breakdown', label: 'Intermediária (breakdowner) entre o keyframe anterior e o próximo', category: 'Animação', default: 'Shift+E' },
	{ id: 'toggle_graph', label: 'Alternar timeline / editor de curvas', category: 'Animação', default: 'Ctrl+Tab' },
	{ id: 'add_marker', label: 'Adicionar marcador no tempo atual (de novo: remove)', category: 'Animação', default: 'M' },
	{ id: 'reverse_keys', label: 'Inverter trecho (keyframes selecionados de trás para frente)', category: 'Animação', default: 'Ctrl+R' },
	{ id: 'toggle_pin', label: 'Fixar / soltar bones selecionados no topo da timeline', category: 'Animação', default: '' },
	{ id: 'add_layer', label: 'Criar camada de ajuste (aditiva) da animação', category: 'Animação', default: '' },
	{ id: 'flatten_layer', label: 'Achatar camada de ajuste na base', category: 'Animação', default: '' },
	{ id: 'preview_transition', label: 'Prévia de transição entre animações', category: 'Animação', default: '' },
	{ id: 'prev_marker', label: 'Ir para o marcador anterior', category: 'Animação', default: 'Alt+ArrowLeft' },
	{ id: 'next_marker', label: 'Ir para o próximo marcador', category: 'Animação', default: 'Alt+ArrowRight' },
	{ id: 'set_preview_range', label: 'Intervalo de preview (keyframes selecionados ou entre marcadores)', category: 'Animação', default: 'P' },
	{ id: 'clear_preview_range', label: 'Limpar intervalo de preview', category: 'Animação', default: 'Alt+P' },
	{ id: 'toggle_loop_ends', label: 'Loop: manter o primeiro e o último keyframe iguais', category: 'Animação', default: '' },
	{ id: 'close_loop', label: 'Ciclo: fechar loop (fim = início)', category: 'Animação', default: '' },
	{ id: 'anim_speed', label: 'Mudar a velocidade da animação (keyframes e FPS)', category: 'Animação', default: '' },
	{ id: 'phase_shift', label: 'Ciclo: deslocar fase', category: 'Animação', default: '' },
	{ id: 'clean_channels', label: 'Limpar canais (remove keyframes redundantes)', category: 'Animação', default: '' },
	{ id: 'decimate', label: 'Decimar keyframes', category: 'Animação', default: '' },
	{ id: 'smooth_keys', label: 'Suavizar keyframes selecionados', category: 'Animação', default: '' },
	{ id: 'set_bezier', label: 'Interpolação Bézier nos keyframes selecionados', category: 'Animação', default: '' },
	{ id: 'generate_cycle', label: 'Gerar animação pronta (caminhada, corrida, pulo, ataque…)', category: 'Animação', default: '' },
	{ id: 'save_to_library', label: 'Salvar animação na biblioteca', category: 'Animação', default: '' },
	{ id: 'open_anim_library', label: 'Abrir a biblioteca de animações', category: 'Animação', default: 'Ctrl+Shift+L' },
	{ id: 'update_style_skill', label: 'Atualizar a skill de estilo (analisa a pasta de referência)', category: 'Arquivo', default: '' },
	{ id: 'pick_style_folder', label: 'Escolher a pasta de referência do estilo', category: 'Arquivo', default: '' },
	{ id: 'save_pose', label: 'Salvar pose na biblioteca', category: 'Animação', default: '' },

	{ id: 'frame_model', label: 'Enquadrar modelo', category: 'Visualizar', default: 'F' },
	{ id: 'expand_groups', label: 'Expandir todos os grupos da hierarquia', category: 'Visualizar', default: '' },
	{ id: 'collapse_groups', label: 'Recolher todos os grupos da hierarquia', category: 'Visualizar', default: '' },
	{ id: 'show_groups', label: 'Mostrar todos os grupos do modelo', category: 'Visualizar', default: '' },
	{ id: 'hide_groups', label: 'Esconder todos os grupos do modelo', category: 'Visualizar', default: '' },
	{ id: 'hide_selected', label: 'Esconder os bones selecionados', category: 'Visualizar', default: 'H' },
	{ id: 'hide_unselected', label: 'Esconder todos, menos os selecionados', category: 'Visualizar', default: 'Shift+H' },
	{ id: 'show_all', label: 'Mostrar todos os bones (tudo que está escondido)', category: 'Visualizar', default: 'Alt+H' },
	{ id: 'toggle_grid', label: 'Alternar grade', category: 'Visualizar', default: 'Shift+G' },
	{ id: 'toggle_ground', label: 'Mostrar / esconder o chão (grade de 1 bloco)', category: 'Visualizar', default: '' },
	{ id: 'toggle_hitboxes', label: 'Mostrar / esconder hitboxes (colisão)', category: 'Visualizar', default: 'Ctrl+H' },
	{ id: 'toggle_controls', label: 'Mostrar / esconder controles dos bones', category: 'Visualizar', default: 'Shift+C' },
	{ id: 'frame_selected', label: 'Enquadrar seleção', category: 'Visualizar', default: 'NumpadDecimal' },
	{ id: 'center_selected', label: 'Centralizar na seleção', category: 'Visualizar', default: '\\' },
	{ id: 'view_front', label: 'Vista frontal', category: 'Visualizar', default: 'Numpad1' },
	{ id: 'view_back', label: 'Vista traseira', category: 'Visualizar', default: 'Ctrl+Numpad1' },
	{ id: 'view_right', label: 'Vista direita', category: 'Visualizar', default: 'Numpad3' },
	{ id: 'view_left', label: 'Vista esquerda', category: 'Visualizar', default: 'Ctrl+Numpad3' },
	{ id: 'view_top', label: 'Vista de cima', category: 'Visualizar', default: 'Numpad7' },
	{ id: 'view_bottom', label: 'Vista de baixo', category: 'Visualizar', default: 'Ctrl+Numpad7' },
	{ id: 'toggle_ortho', label: 'Alternar perspectiva / ortográfica', category: 'Visualizar', default: 'Numpad5' },
	{ id: 'toggle_motion_path', label: 'Caminho de movimento dos bones selecionados', category: 'Visualizar', default: 'Shift+P' },
	{ id: 'toggle_limit_fans', label: 'Mostrar / esconder os limites de rotação (Limit Rotation) no viewport', category: 'Visualizar', default: '' },
	{ id: 'load_reference', label: 'Imagem / vídeo de referência no viewport', category: 'Visualizar', default: '' },
	{ id: 'fullscreen', label: 'Tela cheia', category: 'Visualizar', default: 'F11' },
	{ id: 'devtools', label: 'Ferramentas de desenvolvedor', category: 'Visualizar', default: 'F12' },
];

const STORAGE_KEY = 'animatorbench.keybinds';
const MODIFIERS = ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified'];

export function defaultKeybinds() {
	return Object.fromEntries(ACTIONS.map(a => [a.id, a.default]));
}

export function loadKeybinds() {
	const binds = defaultKeybinds();
	try {
		const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
		// Migração: G passou a ser "mover com o mouse"; a grade antiga em G vai para o novo padrão
		if (saved.toggle_grid === 'G' && !('grab' in saved)) delete saved.toggle_grid;
		// Shift+H passou a ser "esconder todos, menos os selecionados"; as hitboxes vão para o novo padrão
		if (saved.toggle_hitboxes === 'Shift+H' && !('hide_unselected' in saved)) delete saved.toggle_hitboxes;
		for (const id in saved) if (id in binds && typeof saved[id] === 'string') binds[id] = saved[id];
	} catch (e) { /* armazenamento indisponível: usa padrões */ }
	return binds;
}

export function saveKeybinds(binds) {
	try { localStorage.setItem(STORAGE_KEY, JSON.stringify(binds)); } catch (e) { /* ignora */ }
}

// Converte um KeyboardEvent em texto como "Ctrl+Shift+Q"; null para teclas modificadoras sozinhas
export function eventToCombo(e) {
	if (MODIFIERS.includes(e.key)) return null;
	let key = e.key;
	if (key === ' ' || e.code === 'Space') key = 'Space';
	else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3); // letras independentes do layout/Shift
	else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
	else if (/^Numpad/.test(e.code)) key = e.code; // teclado numérico separado dos números de cima
	else if (key === '+') key = 'Plus';
	else if (key.length === 1) key = key.toUpperCase();
	const parts = [];
	if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
	if (e.shiftKey) parts.push('Shift');
	if (e.altKey) parts.push('Alt');
	parts.push(key);
	return parts.join('+');
}

const KEY_LABELS = {
	Space: 'Espaço', Delete: 'Del', Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
	Backspace: '⌫', Home: 'Home', End: 'End', NumpadDecimal: 'Num ,', Numpad1: 'Num 1', Numpad3: 'Num 3', Numpad7: 'Num 7', Enter: 'Enter', Plus: '+', Ctrl: 'Ctrl', Shift: 'Shift', Alt: 'Alt',
};

export function formatCombo(combo) {
	if (!combo) return '';
	return combo.split('+').map(p => KEY_LABELS[p] || p).join(' + ');
}
