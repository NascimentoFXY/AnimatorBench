# AnimatorBench

Editor de animações para modelos low-poly no estilo Blockbench.
Usa as mesmas tecnologias do Blockbench: **Electron**, **three.js** e **Vue 2**.

## Estado atual (v0.1.0)

- Abre arquivos **.bbmodel** (cubos, meshes, grupos/bones, texturas embutidas, animações)
- **Modelos genéricos e Bedrock:** abre .bbmodel/.abmodel de qualquer formato do Blockbench (Genérico, Bedrock Entity…); a convenção dos eixos dos keyframes de cada formato é respeitada ao editar, salvar e exportar
- Abre **Bedrock .geo.json** (formato 1.12+ e o legado 1.8, com comentários no JSON). Dentro de um resource pack, a **textura** e as **animações** são encontradas sozinhas pela definição da entidade (entity/*.json → textures e animations); fora dele, procura um .png com o nome do modelo. Sem textura, **arraste um .png** para a janela. Localizadores e efeitos (som, partícula, timeline) são preservados. O projeto é salvo como .abmodel/.bbmodel (formato Bedrock Entity)
- **Animações Bedrock (.animation.json):** abrir (ou arrastar) um .animation.json com um modelo aberto **importa** as animações nele (bones ligados pelo nome; animação com o mesmo nome é substituída; Ctrl+Z desfaz). **Arquivo → Exportar animações Bedrock** (Ctrl+Shift+E) grava todas as animações, com os modificadores cozinhados, num .animation.json pronto para o resource pack — funciona também para modelos genéricos. Mantém catmull-rom, degrau, pre/post, Molang, loop/hold e os campos do Bedrock (override, blend_weight, anim_time_update…)
- Abre modelos **Java Block/Item (.json)**, resolvendo `parent` e texturas quando o arquivo está dentro de um resource pack (`assets/<ns>/models/...`)
- Viewport 3D com órbita/pan/zoom, grade, seleção por clique
- **Faces dos dois lados, como no Blockbench:** planos e cubos são desenhados pela frente e por trás. Só a frente em Java Block/Item e nas texturas marcadas assim no Blockbench (*Render Sides*). Num plano com as duas faces, onde a de um lado é transparente aparece o verso da outra.
- **Clique atravessa a transparência:** clicar num pixel transparente da textura (alpha de 0 a 10, em 255) seleciona o que está atrás.
- **Chão** (botão da barra, Visualizar ou botão direito): plano infinito em y = 0 com uma linha a cada bloco (16 px). Tapa o que passa para baixo dele, então dá para ver um pé afundando; olhando por baixo fica transparente. A escolha é lembrada; no vídeo/GIF sem ajudantes ele não aparece
- Outliner com hierarquia e visibilidade, lista de texturas, propriedades do elemento
- **Grupos da hierarquia:** os botões no topo do Outliner (também no menu Visualizar e na paleta F3) expandem ▾ ou recolhem ▸ todos os grupos e mostram ● ou escondem ○ todos os grupos no viewport. Cubos escondidos um a um continuam como estavam. Mostrar um grupo dentro de um pai escondido mostra o pai também
- Reprodução de animações de bones (rotação, posição, escala; linear, step, catmull-rom). Em loop, a curva catmull-rom olha os keyframes do outro lado da emenda, como no Blockbench
- Abrir via menu (Ctrl+O), arrastar e soltar, ou pela linha de comando / associação de arquivo
- **Salvar** (Ctrl+S), **Salvar como** (Ctrl+Shift+S) e **Exportar .bbmodel** (Ctrl+E):
  - **.abmodel** (projeto do AnimatorBench): guarda tudo, inclusive modificadores (IK, poles, física, limites) e as animações **sem bake**, para continuar editando. É um .bbmodel válido com um bloco extra `animatorbench`; as animações dele já vêm cozinhadas, então renomeado para .bbmodel abre no Blockbench.
  - **.bbmodel**: todos os modificadores ativos são **cozinhados automaticamente** em keyframes no arquivo salvo (o projeto aberto continua com os modificadores editáveis). Alvos/poles de IK não vão para o arquivo. Geometria, texturas e campos do Blockbench do arquivo original são preservados.
  - Modelos Java (.json) ainda não podem ser salvos.
  - **Salvar não congela o app:** o arquivo leva o estado do momento do comando e é preparado em segundo plano, então dá para continuar editando (o que mudar no meio fica como alteração não salva). Só as animações que mudaram desde o último salvamento são cozinhadas de novo. Trocar, abrir ou fechar abas espera o salvamento terminar.
- **Alterações não salvas:** ao sair (X, Alt+F4, Arquivo → Sair) ou fechar uma aba com alterações não salvas, o AnimatorBench pergunta: **Salvar e sair** (com várias abas, salva todas), **Sair sem salvar** ou **Cancelar** (Esc). Dá para desligar em Configurações → Salvar.
- **Salvamento automático:** a cada **5 minutos** (Configurações → Salvar; 0 desliga), a aba aberta é gravada no próprio .abmodel se tiver alterações. Espera terminar o play ou um arraste para não travar a edição. Um projeto aberto de .bbmodel ou .geo.json precisa ser salvo uma vez como .abmodel (Ctrl+S) para entrar no salvamento automático.

- **Timeline** com trilhas por bone (rotação, posição, escala), régua, cursor de tempo e keyframes arrastáveis (com snapping). Só aparecem os canais que têm keyframes. "Esconder todos" só limpa a lista da timeline: selecionar um bone o traz de volta (e ele fica), um por um ou vários de uma vez
- **Gizmos** para animar bones: **V** mover, **R** girar, **S** redimensionar (os cubos coloridos mudam um eixo; o do centro, todos: arraste para a direita ou para cima para crescer) — cada ajuste grava um keyframe no tempo atual
- Editor de keyframe (tempo, X/Y/Z, interpolação) e de animação (nome, duração, loop, snapping)
- Criar/excluir animações, desfazer/refazer (Ctrl+Z / Ctrl+Y)
- **Quantos elementos ver na timeline:** o dropdown ao lado dos olhos escolhe **Todos**, **Seleção** (só o selecionado: a timeline acompanha a seleção; com vários bones selecionados, mostra todos eles) ou **Até N** elementos: ficam os últimos que você selecionou, e o resto das vagas é preenchido na ordem do modelo. Os bones fixados aparecem sempre, fora da conta, e a linha de modificador acompanha o bone dela. Vale também para o editor de curvas e para o que age sobre "elementos visíveis" (Ctrl+A, Shift+A, Shift+Q). O olho (mostrar todos) desliga o filtro. Também no botão direito da timeline e no menu Animação, com atalho configurável; a escolha fica salva.
- **Barra da timeline como no Blockbench:** à esquerda, ícones de mostrar todos (olho: só os bones e modificadores com keyframes) e esconder todos, adicionar keyframe, **virar X/Y/Z** e onion skin; no centro, voltar ao começo, reproduzir/pausar e avançar ao fim; à direita, modo de rotação, tempo e velocidade.
- **Virar keyframe (X/Y/Z):** espelha os keyframes selecionados (ou, sem seleção, os do bone selecionado no tempo atual) no eixo: a posição inverte o próprio eixo e a rotação inverte os outros dois (escala não muda; Molang vira `-(expr)`). Também no menu Animação, com atalho configurável.
- **Copiar / colar pose absoluta** (Editar; **Ctrl+Shift+C** / **Ctrl+Shift+V**): copia a posição e a rotação dos bones selecionados no mundo, como aparecem na tela, no tempo do keyframe selecionado (ou do ponteiro, sem seleção). Colar é sempre **no ponteiro** e grava keyframes de posição e rotação para o bone ficar exatamente no mesmo lugar e ângulo, mesmo que o parente tenha se mexido (ex.: pé plantado no chão com o corpo andando). **Ctrl+Alt+V** cola em todos os quadros entre os keyframes selecionados (o bone fica parado no mundo o intervalo inteiro). Com um bone copiado e outro selecionado, cola nele. Se um modificador (IK, física) impedir o encaixe exato, o aviso mostra a diferença.
- **Autocomplete de Molang:** nos campos de valor do keyframe (X, Y, Z ou Valor) e no campo Molang, ao digitar aparece uma lista com as funções `math.*` (com os argumentos), as queries (`q.` / `query.`), as variáveis já usadas no projeto (`v.` / `variable.`) e palavras-chave, cada uma com uma descrição. ↑/↓ escolhem, **Enter** ou **Tab** completam (funções entram com o cursor dentro dos parênteses), **Esc** fecha e **Ctrl+Espaço** abre a lista. Digitar `sin` ou `anim` já sugere `math.sin()` e `q.anim_time`.
- **Keyframes de modificadores** (parâmetros animados, como Influência e Rigidez) aparecem na timeline como **losangos vazados**, na cor do tipo de modificador (IK laranja, Física turquesa, Corpo rígido lilás, Look At índigo, Limit Rotation rosa), para não confundir com os keyframes de rotação, posição e escala dos bones.
- **Interpolação na barra da timeline:** o dropdown ao lado de Euler/Quaternion (Linear, Suave, Degrau) muda a interpolação dos keyframes selecionados (mostra “Misturado” se forem diferentes). Keyframes novos herdam a interpolação do keyframe anterior do mesmo canal; se não houver anterior, usam a padrão (linear), que o dropdown muda quando nenhum keyframe está selecionado (fica salva).
- **Posição e rotação alinhadas:** ao criar um keyframe de posição depois de um de rotação (ou vice-versa), o outro canal ganha um keyframe só no tempo do último keyframe dele (ex.: rotação em 0,5 e 0,7 + posição em 0,9 → posição em 0,7), com o valor que a curva já tinha ali. Assim os dois canais ficam com keyframes nos mesmos tempos sem mudar o movimento até esse ponto. Vale para o ◆, o gizmo, os campos numéricos e o espelho; criar um keyframe entre keyframes que já existem não adiciona nada.
- **Nomes curtos:** quando todas as animações começam igual (`animation.robo.walk`, `animation.robo.run`), a lista, a timeline e os menus mostram só o que muda (`walk`, `run`), como no Blockbench. O nome completo aparece ao passar o mouse e no campo **Nome**, e é ele que vai para o arquivo.
- **Tocar várias animações juntas:** cada animação da lista tem um botão ▷. Na ativa ele reproduz/pausa; nas outras, faz a animação tocar **junto** com a ativa (os valores se somam, cada uma no próprio tempo e loop), como no Blockbench. Só a ativa é editada; o bake e a exportação ignoram as que tocam junto.
- **Espelhar animando** (botão ⇋ da barra, como no Blockbench): o ▾ abre as opções — **Ativado** e **Defasagem** (Off, 180° ou Personalizada em %). Com defasagem, o keyframe espelhado vai para o tempo deslocado (com volta ao início) e, em loop, o começo e o fim do outro lado ficam emendados. O mesmo menu tem **Substituir os keyframes do outro lado** (todos, daqui para trás ou daqui para frente; veja *Substituir o outro lado*). Pares reconhecidos: left/right no nome e sufixos/prefixos L/R (backLegL, leg.L, L_arm).
- **Constraints e Modificadores (como no Blender):** o bone tem dois painéis. **Constraints** (Limit Rotation, Look At) prendem ou orientam o bone; **Modificadores** (IK, Física, Corpo rígido) resolvem cadeias e simulam. Cada painel tem um botão largo **Adicionar constraint / Adicionar modificador** que abre o menu com categorias e ícones, e cada card pode ser recolhido pela setinha.
- **Duração pelo marcador laranja:** arraste o marcador do fim na régua da timeline; ele não passa para antes do último keyframe, então nenhum keyframe fica fora da animação.
- **Molang nos keyframes:** keyframe com expressão aparece na timeline com um **M** no centro. Qualquer campo X/Y/Z (ou Valor) aceita uma expressão Molang, avaliada a cada quadro na prévia, como no Minecraft (`q.anim_time` em segundos; `math.sin/cos` em graus; `math.*`, `v.*`, ternário, `return`). No painel do keyframe há modelos prontos (balanço, giro contínuo, tremor…) e botões para aplicar a expressão em X, Y ou Z de todos os keyframes selecionados. A expressão aparece colorida como numa IDE (funções, queries, variáveis, números e pares de parênteses; o que não existe fica sublinhado em vermelho, e o campo com erro ganha borda vermelha); passe o mouse para ver o valor no tempo atual. **Enter** ou **clicar fora** do campo aplica o texto, e **Esc** desiste. Mover, girar ou redimensionar num keyframe com Molang não apaga a expressão: o ajuste entra somado na frente dela (`12.5 + math.sin(…)`). Resetar o keyframe apaga. O .bbmodel leva a expressão como está.
- **Painéis redimensionáveis** (como no Blender): arraste as divisórias entre outliner, viewport, painel da direita, timeline e texturas; duplo clique volta ao tamanho padrão. Os tamanhos ficam salvos.

### Atalhos (configuráveis em Arquivo → Configurações)

| Tecla | Ação |
| --- | --- |
| V / R | Ferramenta mover / girar (eixos locais) |
| S | Ferramenta redimensionar (escala, sempre nos eixos do bone) |
| Shift+V / Shift+R | Ferramenta mover / girar (eixos globais) |
| Q | Adicionar keyframe (canal da ferramenta atual) |
| Shift+Q | Adicionar coluna de keyframes em todos os bones visíveis na timeline (nos canais que cada um mostra; bone sem keyframes: posição, rotação e escala) |
| Shift+A | Selecionar coluna de keyframes no tempo atual (só elementos visíveis na timeline) |
| Delete | Excluir keyframes selecionados |
| Espaço / ← / → | Reproduzir / quadro anterior / próximo quadro |
| Ctrl+Z / Ctrl+Y | Desfazer / refazer |
| Ctrl+T / Ctrl+O / Ctrl+W | Nova aba / abrir modelo / fechar aba |
| G | Mover com o mouse (estilo Blender). **X/Y/Z** trava no eixo (1ª vez no modo de eixos atual, local ou global; 2ª vez no outro; 3ª solta); **Shift+X/Y/Z** trava o plano (move nos outros dois eixos, ex.: Shift+Y = só no chão). Linhas coloridas mostram o eixo/plano e um texto no topo do viewport mostra o modo e o deslocamento. Digite um valor para mover exato (ex.: G, X, -2.5, Enter; Backspace apaga, - inverte). Clique/Enter confirma, Esc/botão direito cancela |
| L | Alternar eixos local / global do gizmo |
| Ctrl+clique | Selecionar vários bones (outliner, viewport, timeline) ou keyframes |
| Ctrl+arrastar o ponteiro | Move o ponteiro livre, sem o snapping de fps (entre quadros) |
| Shift+clique | Selecionar o bone; repetir no mesmo lugar sobe para o pai (pé → perna → cintura → raiz) |
| Ctrl+arrastar keyframe | Estica / encolhe no tempo os keyframes selecionados (o ponto fixo é o selecionado mais distante do arrastado) |
| Ctrl+A / Ctrl+I | Selecionar todos / inverter seleção de keyframes (só elementos visíveis na timeline; esconder um elemento tira os keyframes dele da seleção) |
| Ctrl+C / Ctrl+X / Ctrl+V / Ctrl+D | Copiar / recortar / colar no tempo atual / duplicar keyframes (sem keyframes selecionados, Ctrl+D **duplica a animação** selecionada: cópia completa com keyframes, modificadores e marcadores, logo abaixo dela, com o nome `_copy`; também pelo botão ⧉ da lista e por Animação › Duplicar animação) |
| T | Alternar interpolação (linear, suave, Bézier, degrau) |
| Alt+X | Resetar: keyframes selecionados voltam a 0, 0, 0 (escala 1; parâmetro de modificador = valor fixo); sem keyframes selecionados, grava rotação/posição 0, 0, 0 e escala 1 nos bones selecionados (também no botão ↺ do painel do keyframe) |
| Alt+R / Alt+G / Alt+S | Keyframe de repouso de rotação / posição / escala |
| ↑ / ↓ · Home / End | Próximo / anterior keyframe · início / fim |
| Num 1 / 3 / 7 (Ctrl inverte) · Num , | Vistas frontal / direita / cima · enquadrar seleção |
| \\ | Centralizar na seleção (leva o ponto de órbita para o centro da seleção, sem mudar o zoom; sem seleção, centraliza no modelo) |
| O | Onion skin (arraste o triângulo branco na régua para escolher o momento) |
| F / Shift+G | Enquadrar / grade |
| F3 | Paleta de comandos: digite parte do nome de qualquer ação (sem acento, em qualquer ordem) e Enter. As últimas usadas aparecem primeiro |
| Ctrl+Alt+Z | Histórico: lista com o nome de cada passo; clique num passo para voltar (ou avançar) até ele |
| Ctrl+G · Alt+1…9 | Criar conjunto de seleção com os bones selecionados · selecionar o conjunto N |
| Shift+E | Intermediária (breakdowner): pose entre o keyframe anterior e o próximo nos bones selecionados. Mova o mouse (0% = anterior, 100% = próximo, passa um pouco dos dois lados; Shift = fino), 0–9 = 0%–90%, clique/Enter confirma, Esc cancela |
| Ctrl+Tab | Alternar timeline / editor de curvas |
| Ctrl+Shift+L | Biblioteca de animações |
| Ctrl+Shift+M | Espelhar alvo do IK para o outro lado (do tempo atual até o fim) |
| Ctrl+R | Inverter trecho (keyframes selecionados de trás para frente) |
| M · Alt+← / Alt+→ | Adicionar marcador (M de novo no mesmo tempo remove) · marcador anterior / próximo (arraste o marcador na régua; duplo clique renomeia/exclui) |
| P · Alt+P | Intervalo de preview (keyframes selecionados, ou entre os dois marcadores em volta do ponteiro) · limpar. Com intervalo, o play toca só o trecho, em loop |
| Num 5 | Perspectiva / ortográfica |
| Shift+P | Caminho de movimento dos bones selecionados |

### Modificadores

- **Cada animação tem os seus modificadores:** um IK, Física ou Look At criado numa animação só existe nela (o painel mostra "Modificadores · desta animação"). Trocar de animação troca os modificadores, os alvos/poles no viewport e a física. O bake e o .bbmodel cozinham em cada animação só os modificadores dela. O .abmodel (versão 2) guarda os modificadores dentro de cada animação; um .abmodel antigo, com modificadores do projeto inteiro, abre com uma cópia deles em cada animação, que depois podem ser editadas ou removidas separadamente. Para reaproveitar um modificador, use o **⧉** no card dele: copia para uma animação ou para todas as outras (mesmas configurações; se a animação já tem esse modificador, ele é atualizado; se já tem outro do mesmo tipo no mesmo bone, é ignorada). Os keyframes não vão junto: o alvo do IK/Look At começa no repouso e é animado em cada animação.
- **Nova animação (+ ou Animação › Nova):** abre uma janela com nome, duração e loop, e a escolha dos **modificadores dos bones**: "Copiar de" mostra a animação selecionada (ou outra, ou nenhuma) e a lista dos modificadores dela (IK, Física, Look At, Ruído…), todos marcados. Desmarque os que não quer (Todos/Nenhum para marcar de uma vez). Os marcados vão com as mesmas configurações; os keyframes não vão junto (alvos de IK/Look At começam no repouso). Animações que já chegam com movimento (prontas, da biblioteca ou importadas) herdam os IKs da animação selecionada **desligados**, para não travarem os membros no alvo parado; ligue no card quando quiser.
- **Copiar modificador para outro bone:** clique no card do modificador (fica com contorno azul) e aperte **Ctrl+C**, ou use **⧉ → Copiar para outro bone**; depois selecione um ou mais bones e aperte **Ctrl+V**. Cada bone ganha o mesmo modificador com as mesmas configurações (rigidez, cadeia, limites, influência, pole etc.). O IK refaz a cadeia com o mesmo tamanho a partir do novo bone, ganha um alvo novo e, se o original tinha pole animável, um pole também. Se o bone já tem um modificador do mesmo tipo, as configurações dele são substituídas. Keyframes não vão junto. Clicar fora do card faz o Ctrl+C voltar a copiar keyframes; o Ctrl+V cola o que foi copiado por último.

Funcionam como os *bone constraints* do Blender: agem sobre a pose depois dos keyframes. O Blockbench e o Minecraft não têm modificadores, então use **Cozinhar (bake)** para gravar o resultado em keyframes de rotação. O bake é enxuto: os keyframes são curvas suaves (*catmullrom*, suportadas pelo Blockbench e pelo Minecraft) organizados para não tremer: os bones de uma mesma cadeia (IK, física, corpo rígido, ruído; ex.: coxa e canela) recebem keyframes **nos mesmos tempos**, em uma **grade regular** (a cada N quadros, nunca mais perto que 2; o bake testa vários espaçamentos e fica com o que precisa de menos keyframes), e só o trecho que passa da precisão ganha um keyframe a mais no meio. **Cantos** do movimento (o joelho chega no limite do Limit Rotation e para, o pé encosta no chão) viram keyframes fixos, e a grade é regular entre eles. Tremidas de um quadro do resultado (IK preso num limite, física) são suavizadas em vez de copiadas keyframe por keyframe, e os valores são ajustados juntos com uma leve suavização. **Física** tem regra própria: o balanço não é suavizado, os keyframes ficam com espaçamento igual e o bake confere também a *velocidade* do movimento (é o que o deixava duro); pano quase parado continua com poucos keyframes. Em animações com loop, a curva é ajustada para emendar o fim no começo sem frear. A precisão vale para o erro médio de cada trecho; um pico isolado (um canto entre dois quadros) pode chegar ao dobro. Keyframes desencontrados ou amontoados (um por quadro aqui, longe ali) faziam a curva suave oscilar entre eles. A precisão fica ao lado do botão (*máxima* 0,1°, *alta* 0,3°, *média* 0,5° (padrão), *leve* 1°, *mínima* 2°). Comparado a um keyframe por quadro, sobram bem menos keyframes (na precisão mínima, um passo simples fica com um a cada ~7 quadros), sem tremer ou "quebrar" o movimento. Constraints de um bone só (Limit Rotation, Look At) não separam o bone da cadeia dele; bones de mais de uma cadeia (ex.: a cintura com IK nas duas pernas) ficam em grupo próprio, para os tempos de uma perna não amarrarem os da outra. A mesma precisão vale ao salvar .bbmodel. Depois do bake o modificador é desativado, e a animação reproduz igual em qualquer programa.

- **Sliders dos modificadores** (rigidez, gravidade, influência, ângulos, coxa virtual...): enquanto você arrasta, só o número muda; a pose e a física são recalculadas uma vez, ao soltar (evita travar com simulações pesadas). As setas do teclado aplicam a cada passo.
- **Copiar/colar keyframes de parâmetros** (Ctrl+C / Ctrl+V na timeline, como os outros keyframes): colam no tempo atual, mantendo os intervalos. Vão para o modificador do **mesmo tipo** no bone selecionado (ex.: a rigidez animada da orelha esquerda colada na direita); com o próprio bone (ou nenhum outro) selecionado, voltam ao modificador de origem; em outra animação, vão para o modificador igual no mesmo bone. Para escolher o destino, clique no card do modificador e cole. Copiando junto keyframes do bone, tudo vai para o bone selecionado. Se o destino não tem esse modificador, um aviso explica.
- **Ordem de avaliação:** os modificadores são calculados do pai para os filhos (como no Blender), não na ordem da lista. Ex.: um Look At na cabeça e uma física nas orelhas/cauda filhas dela: a cabeça gira primeiro e a física dos filhos segue o giro e volta ao offset 0 quando ela para. Modificadores no mesmo nível seguem a ordem da lista.
- **Inverse Kinematics (IK):** selecione o bone final da cadeia (ex.: o pé) e use **+** no painel *Modificadores*. É criado um **alvo** (losango amarelo) que você move e anima com keyframes de posição. Opções: *Afeta até* (quais parentes giram), *Dobrar para* (direção do joelho/cotovelo), *Dobra segue o giro (Y) do bone final* (o joelho aponta para onde o pé está virado), *Ângulo do pole* (gira os bones da cadeia no próprio eixo para a frente deles apontar para o pole, sem mudar a dobra; o outro lado recebe o ângulo espelhado), *Limites* (o IK respeita os modificadores **Limit Rotation** dos bones da cadeia, local ou global e animáveis: prende cada eixo e reaproxima a ponta do alvo dentro dos limites; **+ Limit Rotation** cria um em cada bone da cadeia; ex.: limite o Z da coxa para as pernas não ficarem em X. Arquivos antigos com limites dentro do IK viram modificadores Limit Rotation), *Offset* (X/Y/Z em px, no espaço do bone final: qual ponto do bone vai até o alvo, ou seja, onde o IK passa a agir; 0 = o pivô, ou a ponta do membro no joelho virtual; ex.: a sola do pé em vez do tornozelo. **Pivô** zera e **Ponta do bone** leva o ponto para a ponta dos cubos. É animável pelo losango, aparece como uma linha rosa tracejada no viewport, o IK do outro lado recebe o X espelhado, e **Alvo no bone** passa a levar o alvo até esse ponto), *Influência* e *Manter rotação do bone final*. Com o espelhamento ligado, o bone do outro lado ganha o mesmo IK. O próprio bone final também pode ser editado: **girar** (R) grava só a rotação dele, compensando o IK para o giro seguir o mouse sem saltos; **mover** (V ou G) desloca o alvo junto, em vez de gravar posição no bone. **Alt + mover/girar um bone pai** (ex.: o quadril ou o root) leva junto o alvo e o pole dos IK e o ponto dos Look At dos bones filhos: eles ganham keyframe de posição no mesmo tempo e o membro acompanha o corpo, em vez de ficar preso no lugar. Sem Alt, o alvo fica parado (pé plantado). Não vale para bones da própria cadeia do IK, cujo giro vai para o canal Ajuste.
- **Parâmetros animáveis (como no Blender):** os parâmetros numéricos dos modificadores (IK: *Influência* e *Ângulo do pole*; Look At: *Ângulo* e *Influência*; Física: *Rigidez*, *Gravidade*, *Amortecimento* e *Influência*) têm um **losango** ao lado. Clique para inserir um keyframe do valor atual no tempo atual; depois, mude o tempo e mexa no slider: o valor é gravado num keyframe daquele tempo. Losango vazio = parâmetro fixo; contornado = animado; cheio = há keyframe no tempo atual (clique para removê-lo; removendo o último, o parâmetro volta a ser fixo). Os keyframes aparecem na timeline numa linha do modificador (⚙, na cor do tipo dele) e podem ser arrastados, apagados e ter a interpolação trocada como os outros. A física é recalculada com os valores de cada quadro (ex.: cauda mole que endurece, ou física que some com a influência indo a 0). Os keyframes de parâmetro são da animação (cada animação tem os seus), vão no .abmodel e entram no bake; o .bbmodel não os leva.
- **Ajuste (por cima dos modificadores):** girar com o gizmo um bone cuja rotação é controlada por um modificador (bones da cadeia do IK, bones da Física) grava keyframes no canal **Ajuste** (lilás na timeline) em vez de Rotação. O ajuste é somado ao resultado do modificador, então o bone fica exatamente onde o gizmo deixou, com a física/IK ligados; serve para corrigir sobreposições num trecho da simulação (crie um keyframe de Ajuste zerado antes e depois do trecho para ele valer só ali). Na Física, a opção *Girar edita a pose base* volta ao comportamento antigo (o giro muda a pose que a simulação segue). No bake e ao salvar .bbmodel o Ajuste entra na rotação cozinhada; o .abmodel o guarda editável.
- **Look At:** selecione um bone (ex.: a cabeça) e use **+ → Look At**. Aparece uma esfera azul à frente dele: o bone gira para olhar para ela. Mova/anime a esfera com keyframes de posição. No painel: *Eixo que aponta* (qual lado do bone olha para o ponto: frente −Z, cima, lado…), *Ângulo* (gira o bone em volta da direção do olhar, ex.: inclinar a cabeça) e *Influência* — ângulo e influência são animáveis (losango). *Ponto à frente* recoloca a esfera na frente do bone. Entra no bake e no .bbmodel como os outros.
- **Falso Parente:** faz um bone acompanhar outro **sem mudar a hierarquia do modelo** (como o *Child Of* do Blender). Ex.: pernas que não são filhas do tronco passam a ir junto quando o tronco se move. Selecione as pernas, depois **Ctrl+clique no tronco por último** e use **+ → Falso Parente**; ou selecione só a perna e escolha o parente no painel. Os keyframes do bone continuam valendo por cima, e o gizmo grava só o movimento dele. *Seguir posição* e *Seguir rotação* podem ser desligados separadamente; a influência é animável (soltar e prender no meio da animação). O IK, a física e os limites do bone são calculados depois, já com o parente aplicado (com IK na perna, o pé continua no alvo). O movimento que os dois já recebem de um parente em comum não conta duas vezes. A escala do parente não é seguida, e o Limit Rotation local mede o giro total, com o do falso parente. Parentes reais e bones que dependem do próprio bone não aparecem na lista. O bake grava posição e rotação nos mesmos tempos. Animações novas herdam o Falso Parente, como o IK.
- **Cores por tipo:** IK amarelo, Física verde, Look At azul, Falso Parente laranja (card do painel, selo e linha do modificador na timeline).
- **Física (cadeia):** overlapping action para caudas, orelhas, antenas e cabelo. Selecione o **primeiro** bone da cadeia (ex.: o início da cauda) e use **+ → Física**: a cadeia começa sempre no bone do modificador e desce pelos filhos dele. Cada articulação ganha inércia: quando o corpo gira, a cadeia atrasa, balança e se acomoda. Ajuste *Rigidez* (rapidez com que alcança a animação: 0 = mole, 1 = sem física), *Amortecimento* (0 = balança bastante, 0,5 = um balanço suave, 1 = sem balanço, só atraso suave; nunca trava a cadeia), *Gravidade* e *Influência*. Reage tanto ao giro quanto à translação do corpo (andar, pular, parar: atrasa ao arrancar e continua ao parar). Cada segmento segue o anterior já simulado, então o atraso cresce até a ponta; antes do quadro 0 a cadeia já começa acomodada (sem cair ou ir para o lado); **Cadeia** (como o *Chain Length* do Blender) diz quantos níveis de bones entram a partir dele: 1 = só ele, 2 = ele e os filhos, e assim por diante; **0 = todos os filhos**, com ramificações (ex.: vários fios de cabelo ou uma cauda com duas pontas, todos na mesma simulação). O card mostra os bones incluídos. Com dois bones selecionados (Ctrl+clique), o de cima é o início e a cadeia vai até o de baixo. Arquivos antigos (bone inicial + pontas escolhidas) viram cadeia a partir do inicial, com o tamanho até a ponta mais funda. A simulação é calculada para a animação inteira (em loop, se o fim voltar à pose do começo, o fim emenda no começo; se não for um ciclo, a cadeia começa assentada na pose inicial; saltos instantâneos do corpo, como keyframes "step", não dão tranco), então dá para arrastar a timeline e dar play antes do bake. K num bone da cadeia edita a **pose base**, o "offset 0" da simulação; girar com o gizmo grava um **Ajuste** por cima da simulação, ou edita a pose base se *Girar edita a pose base* estiver marcado (a física daquela cadeia pausa durante a edição e é recalculada ao soltar).
- **Pole (+ Pole):** um ponto animável (esfera ciano) para onde o joelho/cotovelo aponta, como o pole target do Blender. Substitui a direção fixa de *Dobrar para*. Alvo e pole existem só antes do bake: depois do bake (modificador desativado) somem do viewport e da timeline e não fazem parte do modelo.
- Exemplo para testar: `examples/ik_legs.bbmodel`.

**Rotação Euler / Quaternion** (barra da timeline): os keyframes são sempre gravados em Euler, compatíveis com o Blockbench e o Minecraft, que interpolam cada eixo separadamente. Com rotações grandes em vários eixos, isso faz caminhos estranhos. O modo Quaternion mostra o caminho mais curto, e **Converter p/ Euler** insere keyframes intermediários para que o arquivo reproduza esse mesmo caminho em qualquer programa. O gizmo grava valores contínuos, sem saltos de 180°.

**Espelhar** (barra de ferramentas): keyframes de bones com prefixo ou sufixo `left`/`right` são copiados espelhados para o bone do outro lado. O primeiro keyframe de um canal criado depois do início também cria um keyframe de repouso no quadro 0.

**Substituir o outro lado** (▾ do espelhamento, menu Animação ou botão direito; `Shift+M` = todos): os keyframes dos bones selecionados vão espelhados no lugar dos keyframes do outro lado, com a *Defasagem* do menu (180° transforma uma perna animada no ciclo de caminhada). **Todos** troca a animação inteira; **Daqui para frente** troca do ponteiro até o fim; **Daqui para trás**, do início até o ponteiro. Nos trechos, os keyframes de fora ficam como estão e o ponteiro ganha um keyframe com o valor do espelho ali. Vale para rotação, posição, escala e ajuste, inclusive Molang (sem defasagem). Num loop, o app avisa se o começo e o fim do outro lado deixarem de emendar.

**Espelhar o alvo do IK:** o alvo (losango amarelo) e o pole do IK de um bone left/right têm como par o alvo/pole do IK do bone do outro lado. **⇋ Espelhar alvo** no card do IK (ou `Ctrl+Shift+M` com o alvo ou o bone selecionado) espelha o alvo **do tempo atual até o fim**: a posição no tempo atual e todos os keyframes seguintes vão espelhados para o alvo do outro lado, cujos keyframes desse trecho são substituídos (os de antes ficam). Shift+clique no botão (ou Animação › Espelhar alvo do IK, animação inteira) faz o mesmo desde o início. A posição final do alvo é espelhada no plano YZ do modelo e convertida para o repouso do alvo do outro lado, então fica certa mesmo se os repousos dos dois alvos não forem simétricos. O espelhamento automático left/right e o Espelhar c/ offset (`Shift+M`, com o alvo selecionado) também valem para os alvos e poles. O IK do outro lado precisa existir.

**Rotação somada em vários keyframes:** selecione keyframes em tempos diferentes (Ctrl+clique, caixa ou Ctrl+A) e gire ou mova o bone com o gizmo: o mesmo giro/deslocamento é **somado** a cada keyframe selecionado, sem substituir os valores. Com keyframes num tempo só, o gizmo funciona normalmente (grava no tempo atual).

Na timeline, arrastar numa área vazia desenha uma caixa de seleção de keyframes. Ao arrastar o ponteiro (ou keyframes, a caixa de seleção, marcadores e o fim da animação) até uma borda, a timeline rola para aquele lado, mais rápido quanto mais perto da borda. Ao selecionar um bone, a timeline rola até ele. A tela inicial lista os modelos recentes e pode abrir o último ao iniciar.

**Menu do botão direito** (como no Blender): clique com o botão direito (sem arrastar; arrastar continua movendo a câmera) no viewport ou na timeline. Ele abre com o **último item usado debaixo do cursor**, então repetir uma ação é só clicar com o direito e depois com o esquerdo, sem mover o mouse. O menu muda conforme o que está selecionado: bone (keyframe, zerar, mover, pose absoluta, copiar/colar, espelhar, interpolação, adicionar constraint/modificador, controle, enquadrar), nada selecionado (vistas, colar, grade, hitboxes, controles, onion skin), alvo/pole, ou timeline (keyframes, coluna, virar, interpolação, seleção). Clicar com o direito num bone não selecionado seleciona ele antes. Submenus abrem ao passar o mouse; no teclado, ↑/↓ andam, → abre o submenu, Enter executa e Esc fecha. O último item de cada menu fica salvo.

**Painel direito** (como o editor de propriedades do Blender): em cima ficam sempre **Animações**, **Propriedades da animação** e **Keyframe** (com rolagem própria). Embaixo, uma barra de abas vertical escolhe o que aparece: **Projeto**, **Poses**, **Conjuntos de seleção**, e com um bone selecionado **Controle**, **Hitbox**, **Constraints** e **Modificadores**. O número na aba é quantos itens o bone tem, e a última aba escolhida fica salva.

**Controles dos bones** (como os *custom shapes* / EZ Controls do Blender): selecione um bone e, na aba **Controle** (◎) do editor de propriedades, clique em **+ Adicionar controle** (com vários bones selecionados, todos ganham um; **Criar em todos os bones** põe um círculo do tamanho de cada bone em todos). O controle é uma forma de linha presa ao bone: acompanha a animação, fica desenhado por cima do modelo e **clicar nele seleciona o bone** (tem prioridade sobre os cubos). Formas: círculo, quadrado, pé (retângulo arredondado), triângulo, losango, estrela, engrenagem, cruz, seta, seta dupla, 4 setas, girar (círculo com setas), alfinete (dedos), esfera, cubo e pirâmide. Ajuste **tamanho** (⤢ ajusta ao bone), **cor** (padrão: esquerda azul, direita vermelha, centro amarelo), **plano** (X/Y/Z: Y = deitado, como um anel na cintura), **girar**, **deslocar** e **escala** por eixo. Com vários bones selecionados, as mudanças valem para todos; com o espelhamento ligado, o bone do outro lado recebe a forma espelhada (deslocamento em X invertido, azul ↔ vermelho). **Visualizar → Mostrar/esconder controles** (Shift+C). Os controles são salvos no .abmodel e entram no Ctrl+Z.

### Modo Modelar (editar o modelo)

`Tab` ou o botão **Modelar** da barra troca a tela de animação pela de modelagem: o modelo fica em repouso, sem animação nem modificadores, e as edições seguem as regras do Blockbench 5.

- **Seleção:** clique no modelo pega o cubo; `Shift`+clique sobe para o bone e, de novo, para o pai. Na hierarquia, `Ctrl` soma e `Shift` seleciona o intervalo.
- **Ferramentas:** Mover (`V`), Redimensionar (`S`, arraste a seta do lado que cresce; `Alt` = os dois lados), Girar (`R`), Pivô (`P`, a geometria não se move) e `G`. O snap de posição daqui é separado do snap da animação.
- **Pivô:** Centralizar (`Shift+P`, média dos itens diretos do bone, como no Blockbench), centro da caixa, base, pivô do pai ou origem.
- **Hierarquia:** selecionar no modelo abre os grupos e centraliza o item na lista; arraste para dentro, antes ou depois de outro item (`Alt` duplica). *Manter no lugar* compensa posição e rotação; desligado, os números ficam como estão. Duplo clique ou `F2` renomeia.
- **Bones e cubos:** novo bone (`Ctrl+G`), novo cubo (`Ctrl+N`), agrupar (`Ctrl+Shift+G`), desagrupar (`Ctrl+Shift+U`), duplicar, excluir, espelhar em X/Y/Z, inflar e trocar a textura. O olho da hierarquia, neste modo, fica salvo no arquivo.
- **Animações:** continuam ligadas aos bones. Alvos de IK e Look At acompanham o bone; excluir um bone exclui os keyframes e modificadores dele. Tudo entra no desfazer.
- **Arquivo:** campos que o AnimatorBench não usa são preservados. Meshes, localizadores e null objects se movem com o bone.
- **Limites:** não edita vértices de mesh nem o desenho do UV, e não abre modelos Java `.json` (use o `.bbmodel`).

### Ferramentas de produtividade

- **Editor de curvas** (Ctrl+Tab ou o botão de curva na barra da timeline): valor × tempo de cada eixo (X vermelho, Y verde, Z azul) dos canais dos bones selecionados. Arraste um ponto para mudar tempo e valor (Shift trava o tempo, Ctrl trava o valor); caixa de seleção no fundo; roda = zoom no valor, Ctrl+roda = zoom no tempo, Shift+roda ou botão do meio/Alt+arrastar = mover a vista, **F** enquadra. Na lista à esquerda, clique nos eixos para esconder/mostrar e duplo clique num canal para ver só ele.
- **Interpolação Bézier** (T, menu de interpolação ou "Bézier" no painel do keyframe): keyframes Bézier mostram alças no editor de curvas; arrastar uma alça move a outra junto (Alt solta). Sem alças editadas, a curva é um ease in/out. O .bbmodel guarda as alças (como o Blockbench); o .animation.json do Bedrock não tem Bézier, então esses trechos viram keyframes lineares a cada quadro só no arquivo exportado.
- **Ciclos** (Animação ou menu da timeline → Curvas): **Fechar loop** copia o primeiro keyframe de cada canal para o fim; **Deslocar fase** empurra a animação dos bones selecionados N quadros dentro do loop (dá a volta no fim), para atrasar cauda/orelhas ou defasar um lado.
- **Limpar canais** remove keyframes que a curva já reproduz (o movimento não muda); **Decimar** remove enquanto a curva se afastar menos que a tolerância; **Suavizar** aproxima os keyframes selecionados da média dos vizinhos. Valem para os keyframes selecionados, senão para os bones selecionados, senão para tudo.
- **Marcadores e intervalo de preview**: ver atalhos M e P. Os marcadores e o intervalo ficam na animação (salvos no .abmodel) e aparecem também no editor de curvas.
- **Biblioteca de poses** (aba Poses): salva a pose do tempo atual (dos bones selecionados ou do modelo inteiro) com miniatura. Clique aplica no tempo atual (com bones selecionados, só neles); ⇋ aplica espelhada (left ↔ right). "Deste projeto" fica no .abmodel; "Global" vale para qualquer modelo com os mesmos nomes de bones.
- **Conjuntos de seleção** (aba Conjuntos, Ctrl+G, Alt+1…9): grupos de bones para selecionar de uma vez (ex.: "pernas", "rosto"). Salvos no .abmodel.
- **IK ↔ FK** (card do IK): **IK → FK** grava a pose do IK em keyframes de rotação e desliga o IK; **FK → IK** (com o IK desligado) liga o IK com o alvo seguindo o pé em cada keyframe da cadeia, sem a pose saltar.
- **Ruído / Onda** (Adicionar modificador → Procedural): rotação procedural somada por cima da animação (respiração, tremor, balanço). Onda = seno; Ruído = movimento orgânico (semente 🎲). Amplitude por eixo, frequência, fase, cadeia de filhos com atraso por nível e queda de amplitude. "Fechar loop" ajusta a frequência para ciclos inteiros na duração da animação. Amplitudes, frequência e influência são animáveis; cozinhe (bake) para exportar.
- **Caminho de movimento** (Shift+P): linha da trajetória da ponta de cada bone selecionado na animação inteira, com pontos a cada quadro e pontos brancos nos keyframes.
- **Vista ortográfica** (Num 5): sem perspectiva; zoom, enquadrar e as vistas numéricas funcionam igual.
- **Referência no viewport** (aba Projeto → Referência, ou Visualizar): imagem ou vídeo por cima do viewport, com opacidade, tamanho e posição. O vídeo segue a timeline (com atraso ajustável) para copiar o movimento quadro a quadro.
- **Validar para o Minecraft** (Arquivo ou aba Projeto): nomes de bones repetidos, keyframes vazios/inválidos ou depois do fim, Molang com erro, loops que não fecham (clique no item para ir até o bone/tempo), Bézier e modificadores que serão convertidos.
- **Importar animações de outro modelo** (Arquivo): escolhe um .bbmodel/.abmodel/.animation.json e faz a correspondência de bones pelos nomes mais parecidos (dá para trocar cada um); as animações marcadas entram neste projeto.
- **Biblioteca de animações** (aba com ícone de filme no painel direito, Ctrl+Shift+L):
  - **Prontas:** caminhada, corrida, parado, olhar em volta, pulo, ataque, dano, morte, voar (asas ou braços) e abanar a cauda, geradas para o modelo aberto. Os bones são escolhidos pelos nomes (pernas, braços/patas da frente, corpo, cabeça, cauda, asas, raiz); a janela mostra a escolha para conferir antes de criar. Em quadrúpedes, o passo é em diagonal. Se um movimento sair invertido, use amplitude negativa (os eixos variam por modelo).
  - **Minhas:** "★ Salvar na biblioteca" (aqui ou nas propriedades da animação) guarda a animação selecionada para usar em **qualquer modelo**. Clique adiciona como animação nova: os bones são achados pelo mesmo nome, depois pelo papel (a perna esquerda de um jogador vai para a pata de trás esquerda de um gato) e por fim pelo nome mais parecido. ⇋ adiciona espelhada, ⟳ troca pela versão da animação selecionada, e dá para renomear, pôr tags e buscar.
  - A biblioteca fica num arquivo do app (vale para todos os projetos); **Exportar/Importar** gera um `.ablib` para levar a outro PC ou compartilhar.
- **Animation controller** (Arquivo): gera o .animation_controllers.json do Bedrock com um estado por animação e a condição Molang de entrada (sugestões: idle = estado inicial, walk = `q.modified_move_speed > 0.1`, attack, hurt, death).
- **Exportar vídeo / GIF** (Arquivo): grava o viewport (câmera atual, sem grade/gizmo/ajudantes se quiser) em GIF animado ou WebM, com largura, fps, repetições e trecho (animação inteira ou intervalo de preview).
- **Inverter trecho** (Ctrl+R, menu Animação ou clique direito na timeline): os keyframes selecionados ficam de trás para frente no mesmo intervalo ("abrir" vira "fechar", "sentar" vira "levantar"), com as interpolações e alças Bézier acompanhando.
- **Fixar bones no topo da timeline** (estrela ★ ao passar o mouse no nome do bone, ou menu Animação): os fixados ficam sempre em cima, na ordem em que foram fixados. Ficam salvos no .abmodel.
- **Camada de ajuste** (aditiva, botão "＋ Camada de ajuste" nas propriedades da animação): cria uma animação ligada à atual, que toca por baixo enquanto você anima por cima. O gizmo grava só a diferença, então dá para corrigir a cabeça ou um braço sem tocar nos keyframes originais. "Achatar na base" soma tudo na animação original e apaga a camada (se não achatar, ela é exportada como uma animação separada).
- **Prévia de transição** (botão nas propriedades da animação ou menu Animação): toca a animação de origem, troca para a de destino com o blend (como o `blend_transition` do animation controller) e repete, para ver se a troca idle → walk fica suave. Esc ou Espaço para parar.
- **Arquivo alterado no disco**: se o arquivo aberto for salvo por outro programa (ex.: você mexeu no modelo no Blockbench), aparece um aviso: "Só o modelo" recarrega cubos/bones e mantém as animações, modificadores e hitboxes feitas aqui; "Recarregar tudo" abre o arquivo como está no disco.
- **Recuperação após travamento**: a cada 30 s as abas com alterações não salvas são gravadas num arquivo de recuperação (que é apagado ao sair normalmente). Se o app fechar de repente (travou, acabou a energia), ao abrir ele oferece "Recuperar" as alterações.

Também: snap de rotação (graus) e de posição na barra de ferramentas, Ctrl/Shift+clique para selecionar vários keyframes, Ctrl+roda para zoom da timeline (em torno do ponto sob o mouse) e abas para vários modelos.

Ainda não suportado: salvar as alterações, modelos Bedrock `.geo.json`, expressões Molang (avaliadas como 0).

### Skill de estilo (para o Claude animar como você)

Em **Arquivo › Pasta de referência do estilo…** (ou em Configurações › *Skill de estilo*), escolha a pasta onde ficam as suas animações. **Atualizar skill** lê todos os .abmodel/.bbmodel dela (e das subpastas), mede o seu jeito de animar e grava uma skill do Claude Code em `~/.claude/skills/animatorbench-style/SKILL.md`, que o Claude lê sempre que for criar ou editar animações. A skill traz:

- **por tipo de animação** (pelo nome: walk/andar, run, idle, attack/ataque, jump, hurt, death, fly…; nomes genéricos como `new` ficam em *Outras*): duração típica, loop, espaço entre keyframes, interpolação, pausas e modificadores usados;
- **por parte do corpo** (perna/braço/cabeça/cauda/asa/corpo…, lado E/D e segmento da cadeia, pelo nome do bone): eixo principal, amplitude, centro, quantas vezes oscila por ciclo e o pico em % do ciclo em relação à referência (o atraso/overlap entre as partes);
- **amostras de keyframes** reais da animação mais completa de cada tipo, o detalhe de todas as animações e a lista dos arquivos.

A mesma animação salva no .abmodel e exportada em .bbmodel conta uma vez (vale a do .abmodel, com os keyframes como você fez). Com **Atualizar sozinha ao salvar** ligado, salvar um arquivo dentro da pasta atualiza a skill em segundo plano. A seção **Notas do usuário** do SKILL.md é sua: escreva ali correções e preferências ("a cabeça nunca gira mais que 15°") e elas são mantidas a cada atualização. Dica: dê nomes de tipo às animações (`walk`, `attack_slam`…) para elas caírem no grupo certo.

## Atualização automática

O executável se atualiza pela branch **main** de [NascimentoFXY/AnimatorBench](https://github.com/NascimentoFXY/AnimatorBench): ao abrir (e a cada 6 h) compara o commit da main com o da versão em uso; havendo um novo, baixa o código daquele commit em segundo plano e **aplica quando você fecha o programa**: a próxima abertura já usa a versão nova. Nada muda com o programa aberto.

- Como funciona: `bootstrap.js` é o ponto de entrada do executável; se existir uma versão aplicada em `%APPDATA%/AnimatorBench/update/current`, carrega o `main.js` dela, senão o da instalação. `updater.js` verifica, baixa (zip do commit, extraído com o `tar` do Windows), confere os arquivos e deixa em `update/staged`; ao fechar, `staged` vira `current`.
- Segurança: uma versão que não abre a interface duas vezes seguidas é descartada (volta para a da instalação) e aquele commit não é baixado de novo.
- Compatibilidade: se a main passar a exigir outro Electron (ou outro formato de inicialização, `animatorbench.bootstrap` no package.json), o programa avisa que é preciso baixar um instalador novo, em vez de se atualizar.
- Por isso `lib/` (three e vue prontos para o navegador) fica no repositório: a versão baixada precisa delas. Rode `npm run vendor` e faça commit de `lib/` ao trocar a versão do three/vue.
- O build grava o commit em `build-info.json` (`scripts/buildinfo.js`, rodado pelo `npm run dist`). Gere o executável a partir de um commit que já esteja na main.
- Desligar ou verificar na hora: **Configurações › Atualizações**. No `npm start` (desenvolvimento) não há atualização automática.

## Desenvolvimento

```powershell
npm install
npm start
```

`npm start` copia as bibliotecas para `lib/` (`scripts/vendor.js`) e abre o app.

## Gerar executável

```powershell
npm run dist
```

Gera em `dist/`: `AnimatorBench-<versão>-portable.exe` e `AnimatorBench-<versão>-setup.exe`.

## Estrutura

| Arquivo | Função |
| --- | --- |
| `main.js` | Processo principal do Electron: janela, menu, diálogos, leitura de arquivos e texturas |
| `preload.js` | Ponte segura (contextBridge) entre o processo principal e a interface |
| `js/formats.js` | Parsers `.bbmodel` e Java `.json` → modelo interno |
| `js/controls.js` | Formas dos controles dos bones (polilinhas, cores padrão, miniaturas do seletor) |
| `js/viewport.js` | Cena three.js: geometria dos cubos/meshes, UVs, câmera, seleção |
| `js/animation.js` | Amostragem de keyframes e aplicação da pose |
| `js/app.js` | Interface em Vue 2 |
| `js/tools.js` | Ferramentas de produtividade (paleta, histórico, poses, ciclos, curvas, validador, vídeo, retarget, gerador, controller) |
| `js/modeling.js` · `js/model-edit.js` | Modo Modelar: tela e comandos · contas sobre o JSON do Blockbench |
| `bootstrap.js` · `updater.js` | Entrada do executável e atualização automática pela branch main |
| `js/stylegen.js` | Skill de estilo: analisa as animações da pasta de referência e gera o SKILL.md do Claude |
| `js/graph.js` | Editor de curvas (Bézier) |
| `js/gif.js` | Codificador de GIF animado |
| `assets/icon.svg` · `assets/logo.svg` | Ícone e logo (vetor). `icon-app.svg` é o ícone sobre o bloco escuro, usado na janela, no .exe e no instalador (`icon.png` / `icon.ico` gerados a partir dele) |
| `examples/` | Modelos de teste |


#### IK com joelho virtual / coxa virtual (membros de 1 bone)

Em modelos simples (como os do Minecraft), a perna ou o braço é um bone só. Ao criar um IK num bone sem bones filhos cujo parente tem vários membros (ex.: frontLegL no corpo do gato), o IK liga o **joelho virtual**: uma **coxa invisível** é criada acima do bone, como um bone pai a mais na hierarquia, presa ao parente (o quadril virtual fica acima do pivô, na linha do bone). O bone vira a canela: o pivô dele é o joelho. O IK resolve as duas partes — o joelho se desloca e o bone gira para a ponta chegar ao alvo (que começa no pé). O **pole** (direção fixa em “Dobrar para” ou um pole animável com **+ Pole**) dobra esse joelho virtual. **Coxa virtual** ajusta o comprimento (padrão: metade do bone; animável). O viewport mostra quadril virtual → joelho → alvo. O bake grava rotação **e posição** do bone.

#### Física em animações com loop

Em animações com **Loop: Repetir**, a física (cauda, orelhas etc.) termina exatamente na pose do primeiro quadro, para o loop emendar sem salto. A simulação roda algumas voltas para aquecer (quando a animação fecha o ciclo) e a diferença que sobra entre o fim e o começo é distribuída suavemente pelo ciclo inteiro, medida em relação ao bone onde a cadeia se prende. Vale também se a animação em si não fecha o ciclo: a cadeia volta à mesma pose local do quadro 0. O bake grava o último keyframe igual ao primeiro.

#### Limit Rotation (rosa)

Como o *Limit Rotation* do Blender: selecione o bone, **+ → Limit Rotation**, marque os eixos X/Y/Z e defina mín./máx. em graus relativos ao repouso (os mesmos números dos campos do keyframe). Os keyframes podem pedir mais; o modificador prende o resultado. Ao ligar um eixo, a faixa começa do repouso até o ângulo pedido no tempo atual (nada pula). **Espaço**: *Local* compara os ângulos em relação ao parente (os dos keyframes); *Global* compara a rotação do bone no modelo em relação ao repouso, não importa como os parentes giraram (ex.: manter a cabeça nivelada com o corpo inclinado). Em cada eixo, o card mostra o ângulo atual no espaço escolhido. O espaço é animável: com um keyframe Local e outro Global, o resultado muda aos poucos entre os dois. Espaço, mín., máx. e influência são animáveis (losango). Com o espelhamento ligado, cria nos dois lados (X igual, Y/Z invertidos). O bake grava a rotação limitada em keyframes.

**Ver o limite no viewport:** com o bone selecionado (ou o card em foco), cada eixo limitado aparece como um **leque** na cor do eixo (X vermelho, Y verde, Z azul), saindo do pivô: é por onde o membro pode girar entre o mín. e o máx., com os outros eixos como estão agora. A **linha branca** é o ângulo atual; um **tracejado vermelho** aparece quando os keyframes pedem mais do que o limite (até onde iria sem o Limit Rotation). Num eixo de torção (girar não move a ponta do membro), o leque usa uma direção perpendicular para continuar visível. Os leques acompanham a reprodução e o gizmo e não aparecem no vídeo/GIF exportado. Liga/desliga em "Mostrar os limites no viewport" no card ou em Visualizar › Mostrar limites de rotação.


#### Corpo rígido (roxo)

Simula uma cadeia de bones como peças rígidas ligadas por juntas soltas (como um ragdoll), com gravidade, quique, atrito e resistência do ar, colidindo com o **chão**, com as **hitboxes dos outros bones do modelo** e **entre si**. Selecione um bone (ele sozinho vira o corpo) ou dois com Ctrl+clique (a cadeia entre eles, ex.: tail1 e tail4) e use **+ → Corpo rígido**.

- **Preso:** o primeiro bone fica preso ao parente (cauda, corrente, capa). **Solto:** o conjunto inteiro se solta e cai (objeto, ragdoll).
- **Começa em (s):** antes disso o corpo segue a animação; a partir dele, cai com a velocidade que tinha (como se fosse arremessado).
- **Seguir anim.:** 0 = juntas soltas; valores maiores puxam a forma para a da animação, como músculos. Gravidade, Seguir anim. e Influência são animáveis.
- Partes que já se tocam na pose inicial (como a junta com o parente) não colidem entre si.
- O bake grava rotações (e posição do primeiro bone, no modo solto).

#### Hitboxes

Cada bone tem uma cápsula de colisão, calculada automaticamente dos cubos dele. Na aba **Hitbox** do editor de propriedades dá para ligar/desligar a colisão do bone e mudar **raio**, **comprimento**, **eixo** e **deslocamento**; ↺ volta ao automático. Com o espelhamento ligado, o bone do outro lado recebe a mesma mudança. **Visualizar → Mostrar hitboxes** (Shift+H) desenha as cápsulas (a do bone selecionado em amarelo). Os tamanhos alterados são salvos no .abmodel.

## Desenvolvimento: atualização ao vivo

Com `npm start`, o app acompanha as mudanças no código sem precisar fechar e abrir:

- **.css**: o estilo é trocado na hora, sem recarregar (nada se perde).
- **.js / index.html**: a janela recarrega sozinha e reabre as abas que estavam abertas, com as animações, modificadores, hitboxes, tempo e seleção (mesmo as mudanças não salvas). Texturas arrastadas para um .geo.json e o histórico de desfazer não são mantidos.
- **main.js / preload.js**: precisam reiniciar o `npm start`.

O app empacotado (.exe) não tem isso.
