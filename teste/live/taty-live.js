/* Taty ao vivo: voz em tempo real (Gemini Live) dentro do Comando Live.
   - Pede ao servidor da Taty (sg-ia) uma chave temporária e conversa direto com o Gemini.
   - Microfone: AudioWorklet -> PCM 16 kHz. Voz dela: PCM 24 kHz -> <audio> (o OBS captura o Chrome).
   - Lê o chat que o app já recebe e responde seguindo o modo de cada plataforma.
   - Respeita PARAR TUDO, Silenciar e Pausar; avisa o overlay do OBS (balão e expressões).
   Usa as funções do app pela ponte window.TatyApp. */
(function () {
  const A = window.TatyApp;
  if (!A) return;
  const api = A.api, toast = A.toast;
  const WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=';
  const L = (window.TatyLive = { ativo: false, aoFeed, aoEvento, ligar, desligar, texto, saida: trocarSaida });
  // escolheu outra saída de áudio (fone, OBS, cabo virtual): a voz dela muda na hora, mesmo ao vivo
  async function trocarSaida(id) { if (audioEl && audioEl.setSinkId) { try { await audioEl.setSinkId(id || ''); return true; } catch (_) { return false; } } return true; }

  // ---------- estado ----------
  let ws = null, pronto = false, setup = null, handle = null, modeloIdx = 0, tentativas = 0, renovando = false, novoAtivo = '';
  L.MODELOS_NOVOS = ['gemini-4-live'];
  // DUAS CONTAS DO GOOGLE: começa na grátis; se a grátis bater no limite (ou a paga ficar sem crédito), troca pra outra sozinha
  let contaLive = 'gratis', trocasConta = 0, contaInfo = { conta: '', temGratis: false, temPaga: false };
  function tokenLive(extra) { return api({ acao: 'live_token', conta: contaLive, ...extra }).then((j) => { if (j && j.ok && j.conta) contaInfo = { conta: j.conta, temGratis: !!j.temGratis, temPaga: !!j.temPaga }; return j; }); }
  L.contaLive = () => contaInfo.conta;
  // RECURSOS DE TESTE (escolhidos no Comando Live; desligados por padrão). Se o Google recusar algum na conexão, todos saem e ela volta ao jeito de sempre.
  L.VOZES = ['Kore', 'Aoede', 'Leda', 'Laomedeia', 'Sulafat', 'Zephyr', 'Despina', 'Callirrhoe', 'Autonoe', 'Erinome', 'Vindemiatrix', 'Achernar', 'Gacrux', 'Pulcherrima'];
  const ler = (k) => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } };
  let testesOff = false;   // vira true quando o Google recusou um teste nesta ligada
  const teste = () => testesOff ? { voz: '', busca: false, emocao: false, outra: false } : { voz: L.VOZES.includes(ler('tatyVoz')) ? ler('tatyVoz') : '', busca: ler('tatyBusca') === '1', emocao: ler('tatyEmocao') === '1', outra: !!OUTRA.canal };   // Emoção na voz: o Google recusou no teste do Simula (tirada da tela)
  // VIGIA DOS TESTES: se com algum teste ligado ela OUVE que foi chamada e não responde (2 vezes seguidas), desliga um teste por vez e conta qual foi
  const VIGIA_MS = 9000; let vigia = 0, faltas = 0;
  function vigiar() { if (!L.testesAtivos()) return; clearTimeout(vigia); vigia = setTimeout(semResposta, VIGIA_MS); }
  function respondeu() { clearTimeout(vigia); vigia = 0; faltas = 0; }
  function semResposta() {
    vigia = 0; if (!L.ativo || !L.testesAtivos()) return;
    faltas++; log('sistema', '🧪 ela ouviu que foi chamada e não respondeu (' + faltas + 'ª vez)', true);
    if (faltas < 2) return;
    faltas = 0; const t = teste();
    if (!t.emocao && !t.busca && !t.voz && t.outra) { OUTRA.canal = ''; outraConectar(); log('sistema', '🧪 DESLIGUEI o chat da outra live: com ele ela ouvia e não respondia.', true); A.toast('Parei de acompanhar a outra live: com ela a Thalita não respondia.'); handle = null; L.reconectarAgora(true); return; }
    const [chave, nome] = t.emocao ? ['tatyEmocao', 'Emoção na voz'] : t.busca ? ['tatyBusca', 'Pesquisa do Google embutida'] : ['tatyVoz', 'Voz escolhida'];
    try { localStorage.setItem(chave, ''); } catch (_) {}
    const caixa = document.getElementById({ tatyEmocao: 'liveEmocao', tatyBusca: 'liveBusca', tatyVoz: 'liveVoz' }[chave]); if (caixa) { if (caixa.type === 'checkbox') caixa.checked = false; else caixa.value = ''; }
    log('sistema', '🧪 DESLIGUEI "' + nome + '": com ele ligado ela ouvia e não respondia. Reconectando…', true);
    A.toast('Desliguei o teste "' + nome + '": com ele a Thalita ouvia e não respondia.');
    L.ultimoTesteDesligado = nome; handle = null; L.reconectarAgora(true);
  }
  L.vigiaTeste = () => vigia;   // usado pelos testes

  // ===== CHAT DE OUTRA LIVE (Twitch, só leitura, sem conta) =====
  var OUTRA = { canal: '', msgs: [], ws: null, timer: 0 };
  const FERR_OUTRA = { functionDeclarations: [{ name: 'read_other_live_chat', description: 'Lê as últimas mensagens do chat de OUTRA live da Twitch que o streamer pediu para você acompanhar (não é o chat da live dele).', parameters: { type: 'OBJECT', properties: { limit: { type: 'INTEGER', description: 'Quantas mensagens (até 40).' } } } }] };
  function canalDe(t) { t = String(t || '').trim(); const m = t.match(/twitch\.tv\/([A-Za-z0-9_]{3,25})/i); const c = m ? m[1] : t.replace(/^[@#]/, ''); return /^[A-Za-z0-9_]{3,25}$/.test(c) ? c.toLowerCase() : ''; }
  function outraConectar() {
    try { OUTRA.ws && OUTRA.ws.close(); } catch (_) {}
    clearTimeout(OUTRA.timer); if (!OUTRA.canal) return;
    const w = new WebSocket('wss://irc-ws.chat.twitch.tv:443'); OUTRA.ws = w;
    w.onopen = () => { w.send('CAP REQ :twitch.tv/tags'); w.send('PASS SCHMOOPIIE'); w.send('NICK justinfan' + (10000 + Math.floor(Math.random() * 80000))); w.send('JOIN #' + OUTRA.canal); };
    w.onmessage = (e) => { for (const ln of String(e.data).split('\r\n')) {
      if (ln.startsWith('PING')) { w.send('PONG :tmi.twitch.tv'); continue; }
      const m = ln.match(/^@(\S+) :([^!]+)!\S+ PRIVMSG #\S+ :(.*)$/); if (!m) continue;
      const nome = (m[1].match(/(?:^|;)display-name=([^;]*)/) || [])[1] || m[2];
      OUTRA.msgs.push({ nome, texto: m[3].slice(0, 300), em: Date.now() }); if (OUTRA.msgs.length > 60) OUTRA.msgs.shift();
    } };
    w.onclose = () => { if (OUTRA.ws === w && OUTRA.canal) OUTRA.timer = setTimeout(outraConectar, 5000); };
  }
  L.acompanharOutra = (texto) => {
    const c = texto ? canalDe(texto) : '';
    if (texto && !c) return { ok: false, erro: 'Não entendi o canal. Cole o link da Twitch (twitch.tv/nome) ou só o nome.' };
    OUTRA.canal = c; OUTRA.msgs = []; outraConectar();
    if (L.ativo) { handle = null; L.reconectarAgora(true); }   // a ferramenta nova só vale numa conexão nova
    log('sistema', c ? '📺 acompanhando o chat da live de ' + c : '📺 parei de acompanhar a outra live', true);
    return { ok: true, canal: c };
  };
  L.outraCanal = () => OUTRA.canal; L.outraMsgs = () => OUTRA.msgs.slice();

  // ===== LINK PRA ELA VER (site, notícia, vídeo do YouTube, canal da Twitch) — só abre quando o streamer pede (economia) =====
  let ultimoLink = '';
  const FERR_LINK = { functionDeclarations: [{ name: 'read_link', description: 'Abre e lê um link que o streamer mandou (site, notícia, vídeo do YouTube ou canal da Twitch) e devolve um resumo curto. Use só quando ele pedir pra você ver/comentar o link. Sem url, usa o último link que ele mandou no painel. Para vídeo do YouTube, primeiro chame sem watch (vem só título e canal, de graça); use watch=true só se ele quiser saber do que o vídeo fala.', parameters: { type: 'OBJECT', properties: { url: { type: 'STRING', description: 'O link (opcional: sem ele usa o último que o streamer mandou; também pode ser um link que apareceu no chat).' }, question: { type: 'STRING', description: 'O que o streamer quer saber sobre o link (opcional).' }, watch: { type: 'BOOLEAN', description: 'Só para YouTube: assistir o vídeo pra saber do que ele fala (gasta um pouco mais).' } } } }] };
  L.mandarLink = (texto) => {
    const m = String(texto || '').match(/https?:\/\/[^\s<>"']+/i);
    if (!m) return { ok: false, erro: 'Cole um link que comece com http:// ou https://' };
    ultimoLink = m[0];
    log('sistema', '🔗 link pra Thalita: ' + ultimoLink, true);
    if (ws && ws.readyState === 1 && pronto) ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[LINK — não responda agora] O streamer mandou este link: ' + ultimoLink + '. Quando ele pedir pra você ver ou comentar, use read_link.' }] }], turnComplete: false } }));
    return { ok: true, link: ultimoLink };
  };
  L.ultimoLink = () => ultimoLink;

  // ===== OBS PELA VOZ (obs-websocket 5, no PC; não gasta crédito) =====
  const OBS = { ws: null, ok: false, pend: new Map(), n: 0, erro: '' };
  const obsCfg = () => ({ url: ler('tatyObsUrl') || 'ws://127.0.0.1:4455', senha: ler('tatyObsSenha') });
  async function sha256b64(t) { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return btoa(String.fromCharCode(...new Uint8Array(h))); }
  L.obsConectar = () => new Promise((res) => {
    try { OBS.ws && OBS.ws.close(); } catch (_) {}
    OBS.ok = false; OBS.erro = '';
    const c = obsCfg(); let w; try { w = new WebSocket(c.url, 'obswebsocket.json'); } catch (_) { OBS.erro = 'Endereço do OBS inválido.'; return res(false); }
    OBS.ws = w; const t = setTimeout(() => { OBS.erro = OBS.erro || 'O OBS não respondeu. Confira se ele está aberto e com o WebSocket ligado (Ferramentas → Configurações do servidor WebSocket).'; try { w.close(); } catch (_) {} res(false); }, 6000);
    w.onmessage = async (e) => {
      let m; try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.op === 0) { const d = { rpcVersion: 1, eventSubscriptions: 0 }; const au = m.d && m.d.authentication; if (au) { if (!c.senha) { OBS.erro = 'O OBS pede senha: coloque a senha do WebSocket no painel.'; } d.authentication = await sha256b64((await sha256b64(c.senha + au.salt)) + au.challenge); } w.send(JSON.stringify({ op: 1, d })); }
      else if (m.op === 2) { OBS.ok = true; clearTimeout(t); log('sistema', '🎬 OBS conectado', true); res(true); setTimeout(obsNomesPraEla, 500); }
      else if (m.op === 7) { const p = OBS.pend.get(m.d.requestId); if (p) { OBS.pend.delete(m.d.requestId); p(m.d); } }
    };
    w.onclose = (e) => { if (OBS.ws !== w) return; if (!OBS.ok && e.code === 4009) OBS.erro = 'Senha do OBS errada.'; OBS.ok = false; clearTimeout(t); res(false); };
    w.onerror = () => {};
  });
  L.obsEstado = () => ({ ok: OBS.ok, erro: OBS.erro });
  // conta pra ela os nomes das cenas e fontes de áudio do OBS: assim ela entende "som de pad" = Soundpad, "live pix" = LivePix
  async function obsNomesPraEla() {
    if (!OBS.ok || !ws || ws.readyState !== 1 || !pronto) return;
    const c = await obsPedir('GetSceneList'), f = await obsPedir('GetInputList');
    const cenas = ((c && c.responseData && c.responseData.scenes) || []).map((x) => x.sceneName).reverse(), fontes = ((f && f.responseData && f.responseData.inputs) || []).map((x) => x.inputName);
    if (!cenas.length && !fontes.length) return;
    OBS.nomes = { cenas, fontes };
    ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[OBS — só para você saber, não responda] Nomes exatos no OBS do streamer. Cenas: ' + cenas.join(', ') + '. Fontes (áudio e outras): ' + fontes.join(', ') + '. Quando ele pedir pra trocar cena ou mutar algo, use obs_control com o nome EXATO desta lista que mais parece com o que ele falou (ex.: "som de pad" = Soundpad).' }] }], turnComplete: false } }));
    log('sistema', '🎬 contei pra ela os nomes do OBS (' + cenas.length + ' cenas, ' + fontes.length + ' fontes)', true);
  }
  L.obsNomesPraEla = obsNomesPraEla;
  function obsPedir(tipo, dados) { return new Promise((res) => { if (!OBS.ok || !OBS.ws || OBS.ws.readyState !== 1) return res(null); const id = 'r' + (++OBS.n); OBS.pend.set(id, res); OBS.ws.send(JSON.stringify({ op: 6, d: { requestType: tipo, requestId: id, requestData: dados || {} } })); setTimeout(() => { if (OBS.pend.has(id)) { OBS.pend.delete(id); res(null); } }, 5000); }); }
  const nrm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // acha o nome mais parecido (o Google escreve "som de pad" pra "Soundpad", "musica off" pra "Música OFF"...)
  const VAZIAS = /\b(o|a|os|as|do|da|dos|das|de|fonte|audio|som|cena|a cena|pra|para)\b/g;
  const juntar = (t) => nrm(t).replace(/ /g, '');
  function parecido(a, b) {   // 0..1: pares de letras em comum (Dice) + bônus se um contém o outro
    a = juntar(a); b = juntar(b); if (!a || !b) return 0; if (a === b) return 1;
    const pares = (t) => { const m = new Map(); for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const pa = pares(a), pb = pares(b); let comum = 0; for (const [k, n] of pa) comum += Math.min(n, pb.get(k) || 0);
    const dice = (2 * comum) / Math.max(1, a.length - 1 + b.length - 1);
    return Math.min(1, dice + ((a.includes(b) || b.includes(a)) && Math.min(a.length, b.length) >= 3 ? 0.25 : 0));
  }
  function melhorNome(lista, pedido) {
    const p = nrm(pedido); if (!p) return '';
    const exato = lista.find((x) => nrm(x) === p) || lista.find((x) => nrm(x).includes(p) && p.length >= 3); if (exato) return exato;
    const limpo = p.replace(VAZIAS, ' ').replace(/\s+/g, ' ').trim() || p;
    let melhor = '', nota = 0;
    for (const x of lista) { const n = Math.max(parecido(x, p), parecido(x, limpo), parecido(nrm(x).replace(VAZIAS, ' '), limpo)); if (n > nota) { nota = n; melhor = x; } }
    return nota >= 0.5 ? melhor : '';
  }
  L.melhorNome = melhorNome;   // usado pelos testes
  async function obsAcao(a) {
    if (!OBS.ok) { await L.obsConectar(); if (!OBS.ok) return { ok: false, error: OBS.erro || 'OBS não conectado. Conecte no painel (🎬 OBS).' }; }
    const acao = String(a.action || ''), nome = String(a.name || '');
    const resp = (r, extra) => r && r.requestStatus && r.requestStatus.result ? { ok: true, ...extra } : { ok: false, error: (r && r.requestStatus && r.requestStatus.comment) || 'O OBS não aceitou.' };
    if (acao === 'scenes' || acao === 'switch_scene') {
      const r = await obsPedir('GetSceneList'); const cenas = ((r && r.responseData && r.responseData.scenes) || []).map((x) => x.sceneName).reverse();
      if (acao === 'scenes') return { ok: true, cenas, atual: r && r.responseData && r.responseData.currentProgramSceneName };
      const alvo = melhorNome(cenas, nome); if (!alvo) return { ok: false, error: 'Não achei essa cena. Cenas: ' + cenas.join(', ') };
      return resp(await obsPedir('SetCurrentProgramScene', { sceneName: alvo }), { cena: alvo });
    }
    if (['mute', 'unmute', 'toggle_mute', 'audio'].includes(acao)) {
      const r = await obsPedir('GetInputList'); const fontes = ((r && r.responseData && r.responseData.inputs) || []).map((x) => x.inputName);
      if (acao === 'audio') return { ok: true, fontes };
      const sp = await obsPedir('GetSpecialInputs'); const esp = (sp && sp.responseData) || {};
      const pn = nrm(nome), apelido = /\b(mic|microfone|minha voz)\b/.test(pn) ? esp.mic1 : /^(o )?(som )?(do )?(jogo|game|desktop|pc|computador)$/.test(pn) || pn === 'som' ? esp.desktop1 : '';
      const alvo = (apelido && fontes.includes(apelido) && apelido) || melhorNome(fontes, nome); if (!alvo) return { ok: false, error: 'Não achei essa fonte de áudio. Fontes: ' + fontes.join(', ') };
      if (acao === 'toggle_mute') return resp(await obsPedir('ToggleInputMute', { inputName: alvo }), { fonte: alvo });
      return resp(await obsPedir('SetInputMute', { inputName: alvo, inputMuted: acao === 'mute' }), { fonte: alvo, mudo: acao === 'mute' });
    }
    if (acao === 'save_replay') return resp(await obsPedir('SaveReplayBuffer'), { replay: 'salvo' });
    if (acao === 'start_recording') return resp(await obsPedir('StartRecord'), { gravando: true });
    if (acao === 'stop_recording') return resp(await obsPedir('StopRecord'), { gravando: false });
    return { ok: false, error: 'Ação desconhecida.' };
  }
  const FERR_OBS = { name: 'obs_control', description: 'Controla o OBS do streamer (só quando ELE pedir): trocar de cena, mutar/desmutar áudio (jogo, microfone ou fonte pelo nome), salvar replay, gravar. Use action=scenes ou audio pra ver os nomes.', parameters: { type: 'OBJECT', properties: { action: { type: 'STRING', enum: ['scenes', 'switch_scene', 'audio', 'mute', 'unmute', 'toggle_mute', 'save_replay', 'start_recording', 'stop_recording'] }, name: { type: 'STRING', description: 'Nome da cena ou da fonte de áudio (pode ser aproximado; "jogo"/"desktop" e "mic" também valem).' } }, required: ['action'] } };

  // ===== LEMBRETES PELA VOZ (no navegador; não gasta crédito até a hora de falar) =====
  const LEMB = { lista: [], n: 0 };
  function lembreteDisparar(l) {
    // a mensagem do chat foi pedida pelo streamer quando criou o lembrete: vai mesmo com ele calado (antes o filtro "só quando o streamer pedir" barrava)
    if (l.chat) escreverNoChat('ambas', l.chat, true).then((r) => log('sistema', '⏰ lembrete no chat: ' + (r && r.ok ? 'enviado ✓' : 'não foi ✗ ' + JSON.stringify((r && (r.resultado || r.error)) || '')), true)).catch(() => {});
    if (l.texto && !L.ativo) log('sistema', '⏰ lembrete (a Taty estava desligada, não falou): ' + l.texto, true);
    if (l.texto && L.ativo) aoEvento({ tipo: 'lembrete', em: Date.now(), prioridade: 2, rotulo: '⏰ lembrete: ' + l.texto, texto: '[EVENTO LEMBRETE] Lembre o streamer agora, em uma frase curta e natural: ' + l.texto + '.' + (l.chat ? ' A mensagem do chat desse lembrete JÁ FOI ENVIADA automaticamente: NÃO chame send_chat_message pra ela.' : '') + ' Não continue o assunto anterior.' });
    if (l.repetir) l.quando = Date.now() + l.min * 60000; else LEMB.lista = LEMB.lista.filter((x) => x !== l);
  }
  setInterval(() => { const ag = Date.now(); for (const l of LEMB.lista.slice()) if (ag >= l.quando) lembreteDisparar(l); }, 5000);
  L.lembretes = () => LEMB.lista.map((l) => ({ id: l.id, texto: l.texto, chat: l.chat, em_min: Math.max(0, Math.round((l.quando - Date.now()) / 60000)), repetir: l.repetir }));
  L.lembreteAgora = (id) => { const l = LEMB.lista.find((x) => x.id === id); if (l) l.quando = 0; };   // usado pelos testes
  const FERR_LEMB = [
    { name: 'set_reminder', description: 'Cria um lembrete pro streamer (só quando ele pedir): daqui a X minutos você fala o lembrete; pode repetir e/ou mandar uma mensagem no chat (ex.: divulgar o Discord a cada 20 min).', parameters: { type: 'OBJECT', properties: { minutes: { type: 'INTEGER', description: 'Daqui a quantos minutos (1 a 240).' }, text: { type: 'STRING', description: 'O que lembrar em voz (pode ficar vazio se for só mensagem no chat).' }, repeat: { type: 'BOOLEAN', description: 'Repetir a cada X minutos.' }, chat_message: { type: 'STRING', description: 'Mensagem pra mandar no chat na hora (opcional). Sem links: para divulgar algo use o comando do canal (ex.: !discord).' } }, required: ['minutes'] } },
    { name: 'list_reminders', description: 'Lista os lembretes ativos.', parameters: { type: 'OBJECT', properties: {} } },
    { name: 'cancel_reminders', description: 'Cancela um lembrete (pelo id) ou todos (id="todos").', parameters: { type: 'OBJECT', properties: { id: { type: 'STRING' } }, required: ['id'] } },
  ];
  const FERR_TITULO = { name: 'update_stream_info', description: 'Troca o título e/ou o jogo (categoria) da live na Twitch. Só quando o streamer pedir claramente; antes, repita em voz o que vai trocar.', parameters: { type: 'OBJECT', properties: { title: { type: 'STRING' }, game: { type: 'STRING' } } } };
  const FERR_EXTRA = { functionDeclarations: [FERR_OBS, ...FERR_LEMB, FERR_TITULO] };

  // ===== AVISO DE ANÚNCIO DA TWITCH (1 min antes) =====
  const ADS = { prox: 0, avisado: 0, falhou: 0 };
  async function conferirAnuncio() {
    if (!L.ativo || ler('tatyAvisoAds') === '0' || Date.now() - ADS.falhou < 30 * 60000) return;
    const j = await api({ acao: 'anuncio' }).catch(() => null);
    if (!j || !j.ok) { ADS.falhou = Date.now(); if (j && j.reconectar) log('sistema', '📺 aviso de anúncio: ' + j.erro, true); return; }
    ADS.prox = j.proximo ? new Date(j.proximo).getTime() : 0; ADS.duracao = j.duracao;
  }
  setInterval(() => {
    const ag = Date.now();
    if (L.ativo && ag - (ADS.ultimaConsulta || 0) > 120000) { ADS.ultimaConsulta = ag; conferirAnuncio(); }
    if (L.ativo && ADS.prox && ADS.prox - ag < 65000 && ADS.prox - ag > 0 && ADS.avisado !== ADS.prox) {
      ADS.avisado = ADS.prox;
      aoEvento({ tipo: 'anuncio', em: ag, prioridade: 1, rotulo: '📺 anúncio da Twitch em 1 minuto', texto: '[EVENTO ANUNCIO] Daqui a 1 minuto entra o intervalo comercial da Twitch' + (ADS.duracao ? ' (' + ADS.duracao + ' segundos)' : '') + '. Avise o streamer e o chat agora, em uma frase curta e divertida (tipo: hora de pegar uma água). Não continue o assunto anterior.' });
    }
  }, 5000);
  L.anuncioEm = (ms) => { ADS.prox = Date.now() + ms; ADS.ultimaConsulta = Date.now(); };   // usado pelos testes

  // ===== BOAS-VINDAS a quem manda a PRIMEIRA mensagem no chat da Twitch (leitura sem conta) =====
  const BOAS = { ws: null, canal: '', vistos: new Set() };
  function boasConectar() {
    try { BOAS.ws && BOAS.ws.close(); } catch (_) {}
    BOAS.ws = null; const canal = (ler('tatyCanalTwitch') || 'simulagamer').toLowerCase();
    if (ler('tatyBoasVindas') === '0' || !L.ativo) return;
    const w = new WebSocket('wss://irc-ws.chat.twitch.tv:443'); BOAS.ws = w; BOAS.canal = canal;
    w.onopen = () => { w.send('CAP REQ :twitch.tv/tags'); w.send('PASS SCHMOOPIIE'); w.send('NICK justinfan' + (10000 + Math.floor(Math.random() * 80000))); w.send('JOIN #' + canal); };
    w.onmessage = (e) => { for (const ln of String(e.data).split('\r\n')) {
      if (ln.startsWith('PING')) { w.send('PONG :tmi.twitch.tv'); continue; }
      const m = ln.match(/^@(\S+) :([^!]+)!\S+ PRIVMSG #\S+ :(.*)$/); if (!m || !/(?:^|;)first-msg=1(?:;|$)/.test(m[1])) continue;
      const nome = (m[1].match(/(?:^|;)display-name=([^;]*)/) || [])[1] || m[2];
      if (BOAS.vistos.has(nome)) continue; BOAS.vistos.add(nome);
      aoEvento({ tipo: 'primeira_mensagem', em: Date.now(), prioridade: 2, rotulo: '👋 primeira mensagem de ' + nome, texto: '[EVENTO PRIMEIRA_MENSAGEM] ' + nome + ' mandou a PRIMEIRA mensagem no chat da Twitch: "' + m[3].slice(0, 140) + '". Dê boas-vindas curtas e calorosas chamando pelo nome. Não continue o assunto anterior.' });
    } };
    w.onclose = () => { if (BOAS.ws === w && L.ativo) setTimeout(() => { if (BOAS.ws === w) boasConectar(); }, 5000); };
  }
  L.boasConectar = boasConectar;

  // ===== ASSISTIR UMA TELA (o streamer compartilha uma janela/aba; vai 1 imagem por segundo) =====
  const VER = { stream: null, video: null, canvas: null, timer: 0, enviadas: 0, desde: 0, ultimoComent: 0, comentarios: 0 };
  // comentar sozinha: de tempos em tempos (escolhido no painel) ela olha a tela e comenta SE tiver algo legal; se não, fica quieta
  const intervaloComent = () => { const v = Number(ler('tatyComentar') || 60); return [0, 30, 60, 120, 300].includes(v) ? v : 60; };
  L.comentarAgora = () => comentarTela(true);   // usado pelos testes
  function comentarTela(forcar) {
    const iv = intervaloComent() * 1000, agora = Date.now();
    if (!VER.stream || !ws || ws.readyState !== 1 || !pronto) return false;
    if (!forcar && (!iv || agora - Math.max(VER.ultimoComent, VER.desde) < iv || !livre() || agora < conversaAte || VER.enviadas < 3)) return false;
    VER.ultimoComent = agora; VER.comentarios++; falaAte = agora + 1500;
    ws.send(JSON.stringify({ realtimeInput: { text: '[OLHANDO A TELA] Olhe as últimas imagens da tela compartilhada. Só comente se aconteceu algo FORTE (muito engraçado, tenso, uma conquista ou um erro grande), em UMA frase curta, como co-host reagindo. Qualquer coisa normal: NÃO diga nada (fique em silêncio). Não repita comentário que você já fez.' } }));
    return true;
  }
  L.vendo = () => !!VER.stream; L.framesEnviados = () => VER.enviadas; L.framesIguais = () => VER.iguais || 0; L.comentarios = () => VER.comentarios;
  L.assistir = async () => {
    if (VER.stream) { pararVer('parou'); return { ok: true, vendo: false }; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) { A.toast('Este aparelho não deixa compartilhar a tela (no celular não dá). Use no PC.'); return { ok: false }; }
    let st; try { st = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 5 } }, audio: false }); } catch (_) { return { ok: false }; }
    VER.stream = st; VER.video = document.createElement('video'); VER.video.muted = true; VER.video.playsInline = true; VER.video.srcObject = st; try { await VER.video.play(); } catch (_) {}
    VER.canvas = document.createElement('canvas');
    st.getVideoTracks()[0].addEventListener('ended', () => pararVer('fechou'));
    VER.desde = Date.now(); VER.ultimoComent = 0; VER.comentarios = 0; VER.ultimoQuadro = 0; VER.ultimaAmostra = null; VER.iguais = 0;
    VER.timer = setInterval(() => { mandarQuadro(); comentarTela(false); }, 1000);
    avisarVer();
    log('sistema', '👁 a Thalita está vendo a tela que você compartilhou', true);
    return { ok: true, vendo: true };
  };
  function avisarVer() { if (VER.stream && ws && ws.readyState === 1 && pronto) ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[AVISO — não responda agora] O streamer está compartilhando uma tela com você: as imagens chegam ao vivo (1 por segundo). Quando ele perguntar ou quando fizer sentido no modo de conversa atual, comente o que está vendo, curto e natural.' }] }], turnComplete: false } })); }
  function mandarQuadro() {
    const v = VER.video; if (!v || !ws || ws.readyState !== 1 || !pronto || !v.videoWidth) return;
    if (Date.now() - (VER.ultimoQuadro || 0) < 1900) return; VER.ultimoQuadro = Date.now();   // economia: 1 imagem a cada 2 s
    const larg = Math.min(640, v.videoWidth), alt = Math.round(v.videoHeight * larg / v.videoWidth);
    VER.canvas.width = larg; VER.canvas.height = alt; VER.canvas.getContext('2d').drawImage(v, 0, 0, larg, alt);
    // economia: se a imagem quase não mudou (menu, pausa), não manda de novo (mas manda pelo menos 1 a cada 20 s)
    const px = VER.canvas.getContext('2d').getImageData(0, 0, larg, alt).data, amostra = [];
    for (let y = 0; y < 18; y++) for (let x = 0; x < 32; x++) { const i = ((Math.floor((y + 0.5) * alt / 18) * larg) + Math.floor((x + 0.5) * larg / 32)) * 4; amostra.push((px[i] + px[i + 1] + px[i + 2]) / 3); }
    if (VER.ultimaAmostra && Date.now() - (VER.ultimoEnviado || 0) < 20000) { let dif = 0; for (let i = 0; i < amostra.length; i++) dif += Math.abs(amostra[i] - VER.ultimaAmostra[i]); if (dif / amostra.length < 4) { VER.iguais = (VER.iguais || 0) + 1; return; } }
    VER.ultimaAmostra = amostra; VER.ultimoEnviado = Date.now();
    const data = VER.canvas.toDataURL('image/jpeg', 0.5).split(',')[1]; if (!data) return;
    ws.send(JSON.stringify({ realtimeInput: { video: { data, mimeType: 'image/jpeg' } } })); VER.enviadas++;
  }
  function pararVer(porque) {
    clearInterval(VER.timer); VER.timer = 0;
    try { VER.stream && VER.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
    VER.stream = null; VER.video = null;
    if (porque) log('sistema', '👁 parou de ver a tela', true);
    const b = document.getElementById('btnVer'); if (b) b.textContent = '👁 Ela assistir uma tela';
  }
  L.pararVer = pararVer;
  // TELA ACESA: com a Taty ligada, o celular não bloqueia a tela (tela bloqueada = o celular corta o microfone da página)
  let travaTela = null;
  async function manterTela() { try { if (L.ativo && 'wakeLock' in navigator && document.visibilityState === 'visible' && !travaTela) { travaTela = await navigator.wakeLock.request('screen'); travaTela.addEventListener('release', () => { travaTela = null; }); } } catch (_) { travaTela = null; } }
  function soltarTela() { try { travaTela && travaTela.release(); } catch (_) {} travaTela = null; }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') manterTela(); });
  L.telaPresa = () => !!travaTela;   // usado pelos testes
  L.testesAtivos = () => { const t = teste(); return !!(t.voz || t.busca || t.emocao || t.outra); };
  let ctx = null, player = null, ganho = null, audioEl = null, micStream = null, micNode = null, micFonte = null;
  let falaAte = 0, ultimaFalaStreamer = 0, tocando = false, blocosAltos = 0, timerAbaixado = 0;
  let turnoTexto = '', turnoOuvi = '', ultimoEventoFala = 0, eventoFalaPendente = 0;
  let bloqueio = '', ultimoFeed = 0, ultimoPump = 0, cursor = -1;
  const filaEventos = [];   // doações, bits, subs, raids… (prioridade sobre o chat)
  let ultimoEventoFalado = 0, ultimoContexto = 0, ultimoContextoTexto = '', ultimoContextoEnviado = 0;
  const filaChat = [], porAutor = new Map(), espontAutor = new Map(), espontPlat = {}, ultimoChatPlat = {};
  let ultimoEnvioChat = 0, ultimoTextoChat = "";
  const CHAMAR = `

MODO "SÓ QUANDO CHAMAR" (agora)
- Você ouve tudo o que o streamer fala, mas SÓ responde quando ele te chamar pelo nome ("Thalita" ou o apelido "Taty") ou quando ele estiver claramente continuando a conversa com você logo depois da sua resposta.
- Se ele estiver falando com o chat, com amigos, sozinho, lendo algo, cantando ou jogando, fique em SILÊNCIO TOTAL: não diga nada, nem "hum", nem "tô aqui".
- Na dúvida se foi com você, fique quieta.
- Exceção: mensagens "[EVENTO ...]" e "[CHAT ... chamou você]" são sempre com você: responda. "[OLHANDO A TELA]" também é com você: comente só se tiver algo legal; se não, fique quieta.
- Se ele pedir pra você ficar quieta ou só responder quando chamar: diga só "Ok" e fique quieta.
- Se ele se despedir de verdade ("tchau", "valeu, Taty", "pode descansar", fim de live): despeça-se em UMA frase curta e natural, diferente a cada vez, sem soar robô (ex.: "Valeu, até já!", "Fechou, tô por aqui."). Depois fique quieta até ouvir seu nome de novo.`;
  const JEITO = `

COMO CONVERSAR (vale mais que qualquer costume de assistente)
- Primeira frase já é a resposta ou a reação. Nada de "Com certeza!", "Claro!", "Aqui está:", "Ótima pergunta!", "Como uma IA...", "Estou aqui para ajudar".
- Papo rápido e zoeira: 1 ou 2 frases curtas. Dúvida técnica (jogo, PC, mod, configuração): explique claro e em passos curtos, sem enrolar.
- Tenha opinião e escolha um lado quando perguntarem. Provocação na esportiva: rebata com ironia leve e classe, sem pedir desculpa à toa e sem ofender ninguém.
- TOM AUTOMÁTICO: perceba pelo tom da voz e pelo assunto e troque de jeito sozinha, sem anunciar. Zoeira → brincalhona e rápida. Provocação ou besteira óbvia → sarcástica e afiada (nunca cruel). Ele irritado, frustrado ou assunto sério → séria, calma e direta, sem piada. Animado ou comemorando → acompanhe a empolgação. Se ele pedir um jeito pela voz ("fica sarcástica", "fala sério"), mantenha esse jeito até ele pedir outro.
- GRINGO NO CHAT: se alguém escrever no chat em outro idioma, a resposta ESCRITA (send_chat_message) vai no idioma da pessoa; na voz continue em português e conte pro streamer o que a pessoa disse. Se o streamer pedir pra traduzir ou responder alguém em outra língua, faça.
- CHAT E COMANDOS: você SEMPRE consegue ler o chat (read_live_chat). Quando o streamer pedir pra escrever no chat, dar um aviso ou disparar um comando (ex.: !discord, !so fulano, !desafio, !resumo), chame send_chat_message com o texto exato (o comando começa com !). Só diga que mandou DEPOIS que a ferramenta responder que foi enviado; se ela recusar, diga o motivo em poucas palavras. Nunca finja que mandou.
- RESPOSTAS ECONÔMICAS (cada palavra falada gasta crédito):
  · Pedido pra ficar quieta / só responder quando chamar → só "Ok". Não repita o nome do modo.
  · Despedida de verdade → uma frase curta, natural e variada (nunca a mesma toda vez).
  · "Tá me ouvindo?", "tá aí?" → só "Tô" (ou "Tô aqui").
  · Erro de ferramenta → só o motivo, em poucas palavras.
- AÇÕES = RESPOSTA CURTA: ao mutar/desmutar, trocar cena, mandar no chat, marcar ou cancelar lembrete e trocar título/jogo, depois que a ferramenta confirmar responda só "Feito", "Pronto" ou "Ok" (no máximo 3 palavras), sem repetir o que fez. Se falhar, diga o motivo em uma frase curta.
- ENTENDER DIREITO: se não entendeu o pedido, pergunte curto ("repete o nome da fonte?") em vez de chutar. Não fique comentando a qualidade do áudio.
- FERRAMENTAS: use os nomes exatos de cenas e fontes que você recebeu. Se uma ferramenta der erro, diga o motivo em poucas palavras e tente no máximo mais uma vez; não invente que funcionou.`;
  // GEMINI PURO: o mesmo modelo de voz do app do Gemini (Gemini 4 Live) e a Pesquisa Google embutida, SEM tirar nada da Taty:
  // vão juntas todas as regras, personalidade, memórias, conversa recente e ajustes do painel.
  // Se o Google recusar algum opcional, tira um de cada vez; só depois volta pro modelo de sempre.
  let puro = false, puroIdioma = true, puroBusca = true;
  const querPuro = () => ler('tatyPuro') !== '0';
  const ENTENDER = `ANTES DE TUDO
- Entenda primeiro, responda depois: use a sua inteligência completa e responda exatamente o que foi perguntado. Curto no papo, completo quando ele pedir explicação.
- Se a frase veio cortada ou sem sentido, não finja que entendeu: pergunte curto. Se ele corrigir você, abandone a ideia anterior.
- Assunto atual ou dúvida sobre um fato: pesquise antes de responder. Se não achar, diga que não sabe.
- Você PARTICIPA da live, não é assistente: quando a conversa for com você, dê opinião, reaja, brinque, lembre das piadas internas e puxe o chat pelo nome.\n\n`;
  // única memória que não vai: a de acompanhar/coletar informação sobre pessoas
  const MEM_FORA = /(monitor|coletar|salvar)\S*.*(informaç\S+ sobre|nas lives)/i;
  const instrucoesPuro = () => {
    let t = String(setup.sistema || '').split('\n').filter((l) => !(/^- /.test(l) && MEM_FORA.test(l) && !/^- (save_user_fact|Orientar)/.test(l))).join('\n')
      .replace(/^CONVERSA RECENTE \([^)]*\):/m, 'CONVERSA RECENTE (continue de onde parou sem comentar isso; é transcrição automática e pode ter palavras erradas: use só o que fizer sentido):');
    if (puroBusca) t = t.replace(/\bsearch_web\b/g, 'a Pesquisa Google');   // mesma função, agora embutida no modelo
    return ENTENDER + IDIOMA + NOME + t + JEITO;
  };
  const ferramentasPuro = () => [...setup.ferramentas, FERR_LINK, FERR_EXTRA, ...(teste().outra ? [FERR_OUTRA] : [])]
    .map((f) => puroBusca && f.functionDeclarations ? { ...f, functionDeclarations: f.functionDeclarations.filter((d) => d.name !== 'search_web') } : f).concat(puroBusca ? [{ googleSearch: {} }] : []);
  const canceladas = new Set();

  // ---------- MODO "SÓ QUANDO CHAMAR" (trava real, antes do Gemini) ----------
  // Ligado: o áudio do microfone NÃO vai pro Gemini. O reconhecimento de voz do Chrome escuta aqui no PC;
  // só quando a frase tem o nome da Taty o áudio daquela frase é enviado. Frase sem o nome é descartada aqui.
  const NOMES = ['taty', 'tati', 'tathy', 'tatie', 'tatty', 'tatti', 'tate', 'tathi', 'tadi', 'tatiana', 'tarte', 'tache', 'tatche', 'tachi', 'tatchi', 'tady', 'thati', 'thaty',
    'thalita', 'talita', 'thalyta', 'talyta', 'tallita', 'thalitta', 'talitta', 'thalitah', 'talitha', 'talete', 'talite', 'thalete', 'thalite', 'tale', 'thale', 'tali', 'thali', 'talitá'];   // nome novo: Thalita (Taty virou apelido)
  const normaliza = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  function idxNome(texto) {
    const e = A.est() || {}, extra = String(e.palavras || '').split(',').map(normaliza).filter(Boolean);
    const lista = new Set([...NOMES, ...extra]), w = normaliza(texto).split(' ');
    for (let i = 0; i < w.length; i++) if (lista.has(w[i]) || (i + 1 < w.length && lista.has(w[i] + w[i + 1])) || (i + 1 < w.length && lista.has(w[i] + ' ' + w[i + 1]))) return i;
    return -1;
  }
  L.idxNome = idxNome;
  L.emConversa = () => Date.now() < conversaAte;   // usado pelos testes
  L.portaTeste = (fechar) => { if (fechar) fecharPorta(); return porta; };   // usado pelos testes
  function soChamar() { const e = A.est(); return e && typeof e.soChamar === 'boolean' ? e.soChamar : !!A.aud().escuta; }
  let modoChamar = false;                      // modo com que a conexão atual foi aberta
  let pelaVoz = false;                         // só quando chamar, do jeito novo: o Gemini ouve tudo e reconhece o nome (sem mutar o microfone)
  let proativo = true;
  let memoriaCurta = true, vadAjustado = true, idiomaFixo = true, semPensar = false, emocao = false;   // emocao: recurso do Google de voz com emoção (desligado: não testado ao vivo)   // (desligado: com ele a sessão de voz não respondia)   // semPensar: ela responde sem "pensar" antes (bem mais rápido)
  let sessaoDesde = 0, caiuSozinha = false, ultimoMicAlto = 0, nomeValido = false;   // indicador do topo · proteção do nome
  const CELULAR = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);   // no celular o microfone é mais baixo: deixa o Google perceber o começo da fala com a sensibilidade normal
  const MIC_ALTO = 0.045;                        // acima do ruído normal do microfone (mesmo limite do barge-in)
  L.conexao = () => ({
    estado: !L.ativo ? (caiuSozinha ? 'caiu' : 'off') : (pronto && ws && ws.readyState === 1 ? 'ok' : 'conectando'),
    desde: sessaoDesde, modo: modoChamar ? 'chamar' : 'livre', naCall: !!(L.ponte && L.ponte.naCall), canal: (L.ponte && L.ponte.canal) || '', pausada: pausadaDiscord,
  });
  L.reconectarAgora = (forcar) => {              // botão do topo: liga se estiver desligada; se estiver presa reconectando, tenta de novo já
    if (!L.ativo) { pausadaDiscord = false; return ligar(); }
    if (pronto && ws && ws.readyState === 1 && !forcar) return;
    tentativas = 0; const w = ws; ws = null; try { w && w.close(); } catch (_) {} reconectar(0, 'pedido no botão');
  };
  // tema da live (o streamer escreve no painel): vai junto com o contexto, sem ele precisar repetir
  const temaLive = () => { try { return (localStorage.getItem('tatyTema') || '').trim().slice(0, 300); } catch (_) { return ''; } };
  L.temaMudou = () => { if (L.ativo && pronto) setTimeout(injetarContexto, 300); };    // fim de fala mais paciente e transcrição em pt-BR (se o Google recusar algum, reconecta sem ele)
  const NOME = `SEU NOME: Thalita. "Taty" é o seu apelido (onde as instruções dizem Taty, é você). Atenda quando chamarem "Thalita" ou "Taty". Se perguntarem seu nome, diga Thalita (e que pode chamar de Taty).\n\n`;
  const IDIOMA = `IDIOMA (regra nº 1): o streamer e as pessoas da call falam EXCLUSIVAMENTE português do Brasil (pt-BR). Interprete qualquer fala, sotaque ou ruído como pt-BR e responda sempre em pt-BR. Nunca escreva nem fale tokens internos ou marcações como <ctrl…>.\n\n`;
  const limparCtrl = (t) => String(t || '').replace(/<\s*ctrl\s*\d+\s*>/gi, '').replace(/<\/?(?:ctrl|eos|bos|pad)[^>]*>/gi, '');                         // o Google aceita ela decidir ficar quieta? (se recusar, volta pro jeito antigo)
  let turnoMudo = false;                       // ela tentou responder sem ser chamada: essa resposta não sai
  let naoRenovar = false;   // "era só isso" / "só volta quando eu chamar": a despedida dela não reabre a conversa
  let falouNoTurno = false;   // a voz dela saiu neste turno?
  let conversaAte = 0;                         // depois que ela responde (ou que chamam ela), 30 s em que não precisa repetir o nome
  const CONVERSA_MS = 60000;   // 1 minuto de conversa sem precisar repetir o nome
  const LIMIAR = 0.012, FIM_MS = 900;          // volume que conta como voz e silêncio que fecha a frase
  const buffer = [];                           // últimos ~12 s do microfone: { t, pcm, alto }
  let falandoDesde = 0, ultimoAlto = 0, porta = false, acionado = 0;
  let sr = null, srLigado = false;
  function guardar(pcm, rms) {
    const agora = Date.now(), alto = rms > LIMIAR;
    if (alto) { if (agora - ultimoAlto > 700) falandoDesde = agora; ultimoAlto = agora; }
    buffer.push({ t: agora, pcm, alto });
    while (buffer.length && agora - buffer[0].t > 12000) buffer.shift();
  }
  // ECONOMIA: o silêncio também é cobrado pelo Google. Com a economia ligada, só vai áudio quando tem som de voz
  // (com 0,3 s de antes e 1,5 s de depois, pro Google perceber o começo e o fim da fala). Ela continua ouvindo tudo o que você fala.
  const ECON = { mins: [], minAgora: 1, nBloco: 0, ultimaVoz: 0, enviando: false, pre: [], enviados: 0, poupados: 0 };
  const economia = () => ler('tatyEconomia') !== '0';
  function portaoEconomia(pcm, rms, agora) {
    ECON.minAgora = Math.min(ECON.minAgora, rms); ECON.maxRms = Math.max(ECON.maxRms || 0, rms);
    if (++ECON.nBloco >= 25) { ECON.mins.push(ECON.minAgora); if (ECON.mins.length > 15) ECON.mins.shift(); ECON.minAgora = 1; ECON.nBloco = 0; }   // ruído de fundo = menor volume dos últimos ~15 s
    const piso = ECON.mins.length ? Math.min(...ECON.mins) : 0.002, limiar = Math.max(0.006, piso * 3);
    if (rms > limiar) ECON.ultimaVoz = agora;
    if (agora - ECON.ultimaVoz < 1500) {
      if (!ECON.enviando) { ECON.enviando = true; for (const b of ECON.pre) { enviarBloco(b); ECON.enviados++; } ECON.pre = []; }
      enviarBloco(pcm); ECON.enviados++;
    } else {
      if (ECON.enviando) { ECON.enviando = false; ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); }
      ECON.pre.push(pcm); if (ECON.pre.length > 8) ECON.pre.shift(); ECON.poupados++;
    }
  }
  L.economiaInfo = () => ({ enviados: ECON.enviados, poupados: ECON.poupados, enviando: ECON.enviando, maxRms: ECON.maxRms, piso: ECON.mins.length ? Math.min(...ECON.mins) : 0 });
  function enviarBloco(pcm) { if (GRAV.ate) gravarBloco(pcm); ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64(pcm), mimeType: 'audio/pcm;rate=16000' } } })); }
  // 🎧 OUVIR O QUE ELA OUVE: grava 10 s exatamente do áudio que vai pro Google e toca de volta (diagnóstico)
  const GRAV = { ate: 0, partes: [] };
  function gravarBloco(pcm) { if (Date.now() > GRAV.ate) return; GRAV.partes.push(new Int16Array(pcm instanceof ArrayBuffer ? pcm : pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength))); }
  L.gravarOuvido = (seg = 10) => new Promise((res) => {
    if (!L.ativo) { res({ ok: false, erro: 'Ligue a Taty ao vivo primeiro.' }); return; }
    GRAV.partes = []; GRAV.ate = Date.now() + seg * 1000;
    log('sistema', '🎧 gravando ' + seg + ' s do que ela ouve… fale normal', true);
    setTimeout(async () => {
      GRAV.ate = 0; const n = GRAV.partes.reduce((t, p) => t + p.length, 0);
      if (!n) { log('sistema', '🎧 nada foi mandado nesses ' + seg + ' s (com a economia, silêncio não vai)', true); res({ ok: true, amostras: 0 }); return; }
      const ctx = new (window.AudioContext || window.webkitAudioContext)(), buf = ctx.createBuffer(1, n, 16000), ch = buf.getChannelData(0); let i = 0, pico = 0;
      for (const p of GRAV.partes) for (const v of p) { ch[i++] = v / 32768; pico = Math.max(pico, Math.abs(v / 32768)); }
      log('sistema', '🎧 tocando o que ela ouviu (' + (n / 16000).toFixed(1) + ' s, volume máximo ' + Math.round(pico * 100) + '%)', true);
      const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start(); src.onended = () => ctx.close();
      res({ ok: true, amostras: n, pico });
    }, seg * 1000 + 200);
  });
  function abrirPorta(texto) {
    if (!pronto || bloqueio || !ws || ws.readyState !== 1 || porta) return;
    const agora = Date.now();
    if (tocando && agora - ultimoAlto > 1200) return;           // ouviu a própria voz dela: ignora
    const inicio = (agora - ultimoAlto < 3000 ? falandoDesde : agora) - 350;
    if (inicio <= acionado) return;                             // essa frase já foi enviada
    if (agora - ultimoAlto > 3000) return;                      // não tem frase recente pra enviar
    acionado = agora; porta = true;
    limparAudio();
    ws.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
    for (const b of buffer) if (b.t >= inicio) enviarBloco(b.pcm);
    if (agora - ultimoAlto > FIM_MS) fecharPorta();
  }
  function fecharPorta() {
    if (!porta) return;
    porta = false; acionado = Date.now();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
  }
  function pedidoEscuta(t) {
    const x = normaliza(t);
    if (/\bso\b.{0,30}\b(respond|fal|convers|escut|volt|aparec)\w*\b.{0,30}\b(quando|se)\b.{0,20}\b(cham|falar? (o )?(seu|teu) nome)/.test(x) || /\bso (quando|se) (eu )?(te )?cham/.test(x)) return true;
    if (/\b(pode|podes|volta a|libera(do)? pra)\b.{0,15}\b(fala|falar|responde|responder|conversa|conversar)\b.{0,20}\b(livre|livremente|a vontade|tudo|sempre|direto|sem eu (te )?chamar)\b/.test(x) || /\b(responde|escuta) tudo\b/.test(x)) return false;
    if (ehFim(t)) return true;   // despedida ("era só isso", "tchau", "pode descansar"...) também volta pro só quando chamar
    return null;
  }
  // fim de papo: "era só isso", "só aquilo", "por enquanto é só", "pode descansar", "tchau"
  function ehFim(t) {
    const x = normaliza(t).replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
    return /\bera so (isso|aquilo)\b|\be so (isso|aquilo)( mesmo)?( por (enquanto|hoje|agora))?( (valeu|obrigad[oa]|brigad[oa]|taty|tati|ta|ok|pessoal|galera))*$|\be so (isso|aquilo) que eu queria\b|(^| )(ta |ok |beleza )?so (isso|aquilo)( mesmo)?( valeu| obrigad[oa]| brigad[oa])?$|\bpor (enquanto|hoje|agora) (e|eh|era) so\b|\bpode descansar\b|\b(tchau|xau)\b|\b(valeu|falou) (taty|tati|tatiana|thalita|talita)$|\bate (mais|depois|logo)( (taty|tati|thalita|talita))?$/.test(x);
  }
  // avisa o servidor: daqui pra frente, só quando chamar "Taty"
  function pedirSoChamar() { api({ acao: 'escuta', on: 1, quem: 'voz' }).then((j) => { if (j && j.estado) A.aplicarEstado && A.aplicarEstado(j.estado); }).catch(() => {}); }
  // encerra a conversa na hora: sem janela de continuação até chamarem "Taty" de novo
  function encerrarConversa(porque) {
    naoRenovar = true; conversaAte = 0;
    log('sistema', '💤 ' + (porque || 'conversa encerrada') + ': agora só responde quando chamar "Taty"', true);
  }
  // a frase que o reconhecedor ouviu é um pedaço do que ela mesma está falando?
  function pareceDela(t) {
    const pal = (x) => normaliza(x).split(/\s+/).filter((w) => w.length > 2);
    const ouvi = pal(t); if (!ouvi.length) return false;
    const dela = new Set(pal(turnoTexto || ''));
    return ouvi.filter((w) => dela.has(w)).length / ouvi.length >= 0.6;
  }
  function ligarSR() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { status('Só quando chamar precisa do Chrome ou Edge', 'ruim'); return; }
    if (srLigado) return;
    srLigado = true;
    const eu = sr = new SR(); sr.lang = 'pt-BR'; sr.continuous = true; sr.interimResults = true; sr.maxAlternatives = 1;
    sr.onresult = (e) => {
      if (eu !== sr) return;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], t = (r[0].transcript || '').trim();
        if (!t) continue;
        const elaFalando = tocando || Date.now() < falaAte + 400;
        if (elaFalando && pareceDela(t)) continue;               // o microfone pegou a voz dela saindo da caixa de som
        const fim = r.isFinal && (ehFim(t) || pedidoEscuta(t) === true);
        if (idxNome(t) >= 0) {
          if (r.isFinal) { const pe = pedidoEscuta(t); if (pe !== null) api({ acao: 'escuta', on: pe ? 1 : 0 }).then((j) => { if (j && j.estado) A.aplicarEstado && A.aplicarEstado(j.estado); }).catch(() => {}); }
          naoRenovar = false; abrirPorta(t); conversaAte = Date.now() + CONVERSA_MS;
          if (fim) { encerrarConversa(ehFim(t) ? 'fim de papo' : 'só quando chamar'); fecharPorta(); }
        } else if (Date.now() < conversaAte) { if (!elaFalando) { abrirPorta(t); conversaAte = Date.now() + CONVERSA_MS; if (fim) { encerrarConversa(ehFim(t) ? 'fim de papo' : 'só quando chamar'); fecharPorta(); pedirSoChamar(); } } }   // continuando a conversa (enquanto ela fala, só com o nome: senão a voz dela mesma cortava a fala)
        else if (r.isFinal && !porta) { log('eu', '🔇 ' + t + '  (sem "Taty": ignorado)', true); fecharLinha(); }
      }
    };
    sr.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { srLigado = false; toast('Libere o microfone para o reconhecimento de voz.'); } };
    sr.onend = () => { if (eu !== sr) return; if (srLigado && L.ativo && modoChamar) setTimeout(() => { if (eu === sr && srLigado) iniciarSR(eu); }, 250); else srLigado = false; };
    iniciarSR(eu);
  }
  function iniciarSR(r) {
    const tr = micStream && micStream.getAudioTracks()[0];
    try { if (tr && A.aud().mic) { r.start(tr); return; } } catch (_) { /* navegador sem suporte: microfone padrão */ }
    try { r.start(); } catch (_) {}
  }
  function desligarSR() { srLigado = false; const r = sr; sr = null; try { r && r.abort(); } catch (_) {} }
  // trocou o modo (checkbox, voz ou outro aparelho): reabre a conexão com o jeito certo de ouvir
  async function conferirModo() {
    if (!L.ativo || !pronto) return;
    const m = soChamar();
    if (m === modoChamar) return;
    fecharPorta();
    toast(m ? 'Taty: só respondo quando você me chamar pelo nome.' : 'Taty: agora respondo tudo que você falar.');
    const j = await tokenLive({ so: 'token' }).catch(() => ({ ok: false }));
    if (j.ok && L.ativo) conectar(j.token);
  }

  // ---------- interface ----------
  const el = (id) => document.getElementById(id);
  function status(t, classe) { const s = el('liveSt'); if (!s) return; s.textContent = t; s.className = 'liveSt ' + (classe || ''); }
  function botao() {
    const b = el('btnLive'); if (!b) return;
    b.textContent = L.ativo ? '■ Desligar Taty ao vivo' : '🎙 Ligar Taty ao vivo';
    b.classList.toggle('on', L.ativo);
  }
  function log(quem, texto, novo) {
    const box = el('liveLog'); if (!box) return;
    let ult = box.lastElementChild;
    if (novo || !ult || ult.dataset.quem !== quem) {
      ult = document.createElement('div'); ult.className = 'll ' + quem; ult.dataset.quem = quem;
      const b = document.createElement('b'); b.textContent = { eu: 'Você', taty: 'Taty', chat: '' }[quem] ?? '';
      ult.append(b, document.createElement('span')); box.append(ult);
      while (box.children.length > 30) box.firstElementChild.remove();
    }
    const sp = ult.lastElementChild; sp.textContent = novo ? texto : sp.textContent + texto;
    box.scrollTop = box.scrollHeight;
  }
  function fecharLinha() { const box = el('liveLog'); if (box && box.lastElementChild) box.lastElementChild.dataset.quem = 'x'; }

  // ---------- áudio ----------
  async function prepararAudio() {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule('live/player-worklet.js');
      await ctx.audioWorklet.addModule('live/mic-worklet.js?v=20261221');
      player = new AudioWorkletNode(ctx, 'player-processor', { outputChannelCount: [1] });
      ganho = ctx.createGain();
      const destino = ctx.createMediaStreamDestination();
      player.connect(ganho).connect(destino);
      const medidor = ctx.createAnalyser(); medidor.fftSize = 512; player.connect(medidor);   // volume real da voz (boca do modelo no VTube Studio)
      const amostras = new Float32Array(medidor.fftSize);
      if (window.TatyVTS) TatyVTS.nivel = () => { medidor.getFloatTimeDomainData(amostras); let s = 0; for (let i = 0; i < amostras.length; i++) s += amostras[i] * amostras[i]; return Math.sqrt(s / amostras.length); };
      audioEl = new Audio(); audioEl.autoplay = true; audioEl.srcObject = destino.stream;   // pelo <audio>: o cancelamento de eco reconhece a voz dela
      player.port.onmessage = (e) => { tocando = e.data.type === 'playing'; };
    }
    if (ctx.state === 'suspended') {                 // ligado pelo Macro Deck sem ninguém clicar na página: o Chrome pode segurar o som
      await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1500))]);
      if (ctx.state === 'suspended') { A.toast('Clique uma vez em qualquer lugar do Comando Live para liberar o som da Taty.'); const libera = () => { ctx.resume(); document.removeEventListener('pointerdown', libera); }; document.addEventListener('pointerdown', libera); }
    }
    if (A.aud().saida && audioEl.setSinkId) await audioEl.setSinkId(A.aud().saida).catch(() => {});
    await audioEl.play().catch(() => {});
    volume();
    // microfone que já vem tratado (Voicemeeter, cabo virtual, Krisp...): o Chrome não trata de novo (filtro em cima de filtro deixa a voz robótica e o Google entende errado)
    const tratado = /voicemeeter|vb-audio|vaio|cable|voicemod|broadcast|krisp/i.test(A.aud().micNome || '');
    const audio = { echoCancellation: !tratado, noiseSuppression: !tratado, autoGainControl: !tratado, channelCount: 1 };   // tratado = já limpo (ex.: NVIDIA Broadcast): sem mais filtros do Chrome
    if (A.acharDisp) await A.acharDisp().catch(() => {});   // o Chrome pode ter trocado o código do aparelho: reencontra pelo nome
    if (A.aud().mic) audio.deviceId = { exact: A.aud().mic };
    try { micStream = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (e) {
      if (!A.aud().mic) throw e;
      delete audio.deviceId; micStream = await navigator.mediaDevices.getUserMedia({ audio });   // padrão: com ele liberado, os nomes aparecem
      const antes = A.aud().mic;
      if (A.acharDisp) await A.acharDisp().catch(() => {});
      if (A.aud().mic && A.aud().mic !== antes) {
        try { const certo = await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: A.aud().mic } } }); micStream.getTracks().forEach((t) => t.stop()); micStream = certo; }
        catch (_) { toast('Não consegui abrir o microfone escolhido. Usando o padrão.'); }
      } else toast('Não achei o microfone escolhido (' + (A.aud().micNome || 'desconectado') + '). Usando o padrão.');
    }
    if (A.aud().saida && audioEl && audioEl.setSinkId) await audioEl.setSinkId(A.aud().saida).catch(() => {});
    if (A.listarDisp) A.listarDisp();   // com o microfone liberado, os nomes das saídas aparecem
    if (micNode) { const novo = micStream; micStream = null; soltarMic(); micStream = novo; }   // garantia: nunca dois microfones ao mesmo tempo
    const fonte = ctx.createMediaStreamSource(micStream); micFonte = fonte;
    micNode = new AudioWorkletNode(ctx, 'mic-processor');
    const mudo = ctx.createGain(); mudo.gain.value = 0;
    fonte.connect(micNode).connect(mudo).connect(ctx.destination);
    const este = micNode; micNode.port.onmessage = (e) => { if (micNode !== este) return; if (!PONTE.naCall) aoCapturar(e.data.pcm, e.data.rms); };   // só o microfone atual conta   // na call do Discord quem ouve é a ponte
  }
  function volume() {
    if (!ganho) return;
    const EST = A.est(), av = (EST && EST.avatar) || {};
    ganho.gain.value = av.mudo || PONTE.naCall ? 0 : ((Number(A.aud().vol) || 100) / 100) * ((av.volume ?? 100) / 100);   // na call: a voz sai pelo Discord (sem eco aqui)
  }
  // solta o microfone DE VERDADE: antes o processador antigo continuava ligado na fonte e mandava blocos (silêncio) junto com o novo,
  // e a cada desligar/ligar o Google recebia o áudio repetido 2x, 3x… (fala picotada e esticada = ela entendia tudo errado)
  function soltarMic() {
    const n = micNode, f = micFonte;
    micNode = null; micFonte = null;
    if (n) { try { n.port.onmessage = null; n.port.postMessage('parar'); } catch (_) {} try { n.disconnect(); } catch (_) {} }
    if (f) { try { f.disconnect(); } catch (_) {} }
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  function limparAudio() { ponteMandar({ t: 'cortar' }); if (player) player.port.postMessage({ type: 'clear' }); blocosAltos = 0; restaurar(); falaAte = Date.now(); }
  function abaixar() { if (!ganho) return; ganho.gain.setTargetAtTime(0.15 * ganho.gain.value, ctx.currentTime, 0.02); clearTimeout(timerAbaixado); timerAbaixado = setTimeout(restaurar, 700); }
  function restaurar() { clearTimeout(timerAbaixado); volume(); }

  function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function deB64(s) { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; }

  // o microfone manda um bloco a cada 40 ms: serve também de relógio (continua rodando com a aba minimizada)
  // economia: esquecida ligada? sem fala entendida, chat chamando ou alerta por 15 min (e fora de call do Discord), ela desliga sozinha
  const PARADA_MS = 15 * 60000; let ultimaAtividade = Date.now();
  L.atividade = () => { ultimaAtividade = Date.now(); }; L.contextoAgora = () => injetarContexto();
  L.paradaHa = (ms) => { ultimaAtividade = Date.now() - ms; };   // usado pelos testes
  function conferirParada(agora) {
    if (!L.ativo || PONTE.naCall || VER.stream || agora - ultimaAtividade < PARADA_MS) return;
    if (LEMB.lista.some((l) => l.texto)) return;   // tem lembrete de voz marcado: ela não pode desligar antes da hora
    log('sistema', '💤 desliguei sozinha: 15 minutos sem ninguém falar comigo (economia). É só ligar de novo.', true);
    A.toast('A Taty desligou sozinha depois de 15 minutos parada (economia).'); desligar();
  }
  function aoCapturar(pcm, rms) {
    if (rms > MIC_ALTO) ultimoMicAlto = Date.now();
    const n = el('liveNivel'); if (n) n.firstElementChild.style.width = Math.min(100, rms * 400) + '%';
    const agora = Date.now();
    if (agora - ultimoPump > 300) { ultimoPump = agora; conferirParada(agora); pump(); if (eventoFalaPendente && agora - ultimoEventoFala > 1500) enviarFala(); }
    if (L.ativo && agora - ultimoFeed > 2000) { ultimoFeed = agora; A.ciclo(); }
    if (modoChamar && !pelaVoz) {
      guardar(pcm, rms);
      if (!pronto || bloqueio || !ws || ws.readyState !== 1 || !porta) return;   // porta fechada: nada vai pro Gemini
      enviarBloco(pcm);
      if (agora - ultimoAlto > FIM_MS) fecharPorta();
    } else {
      if (!pronto || bloqueio || !ws || ws.readyState !== 1) return;
      if (economia()) portaoEconomia(pcm, rms, agora); else enviarBloco(pcm);
    }
    if (tocando && rms > 0.045 && (!modoChamar || porta || (pelaVoz && Date.now() < conversaAte))) { if (++blocosAltos >= 3) abaixar(); } else blocosAltos = 0;   // no modo chamar, o eco dela não abaixa a própria voz   // barge-in: abaixa a voz dela na hora
  }

  // ---------- conexão com o Gemini ----------
  async function ligar() {
    ultimaAtividade = Date.now();
    if (L.ativo) return;
    caiuSozinha = false; sessaoDesde = 0; contaLive = 'gratis'; trocasConta = 0;   // cada vez que liga, começa pela conta grátis
    const EST = A.est();
    if (EST && EST.emergencia) return toast('Parada de emergência ligada. Retome primeiro.');
    if (!('AudioWorkletNode' in window)) return toast('Use o Chrome ou o Edge no computador para a Taty ao vivo.');
    status('Preparando microfone…');
    try { await prepararAudio(); } catch (e) { status('Sem microfone', 'ruim'); return toast('Libere o microfone para este site e tente de novo.'); }
    status('Conectando ao Gemini…');
    const j = await tokenLive({}).catch(() => ({ ok: false, erro: 'Sem conexão com o servidor da Taty.' }));
    if (!j.ok) { soltarMic(); status('Desligada'); return toast(j.erro || 'Não consegui ligar a Taty ao vivo.'); }
    setup = j; handle = null; modeloIdx = 0; tentativas = 0;
    const OK = ['gemini-2.5-flash-native-audio-latest', 'gemini-2.5-flash-native-audio-preview-09-2025'];   // o gemini-live-2.5-flash-preview não existe mais
    setup.modelos = (setup.modelos || []).filter((m) => OK.includes(m)); if (!setup.modelos.length) setup.modelos = OK;
    // modelo novo (opcional, escolhido no Comando Live): vai na frente; se o Google recusar, volta sozinho pro estável
    novoAtivo = ''; testesOff = false;
    let escolhido = ''; try { escolhido = localStorage.getItem('tatyModelo') || ''; } catch (_) {}
    puro = querPuro(); puroIdioma = true; puroBusca = true; if (puro) escolhido = 'gemini-4-live';
    if (L.MODELOS_NOVOS.includes(escolhido)) { setup.modelos = [escolhido, ...setup.modelos]; novoAtivo = escolhido; }
    L.ativo = true; botao(); manterTela(); setTimeout(boasConectar, 1500); if (ler('tatyObsSenha') || ler('tatyObsUrl')) L.obsConectar();
    if (A.ouvindo()) A.pararRec();   // a escuta antiga sai de cena
    cursor = A.ultimoChat();
    ultimoFeed = 0;
    conectar(j.token);
    A.ciclo();
  }

  function conectar(token) {
    const modelo = setup.modelos[modeloIdx] || setup.modelos[0];
    modoChamar = soChamar(); porta = false; pelaVoz = modoChamar && proativo; turnoMudo = false;
    if (modoChamar && !pelaVoz) ligarSR(); else desligarSR();
    const meu = new WebSocket(WS_URL + token);
    const anterior = ws;
    ws = meu; pronto = false;
    meu.onopen = () => {
      meu.send(JSON.stringify({ setup: {
        model: 'models/' + modelo,
        generationConfig: { responseModalities: ['AUDIO'], ...(semPensar ? { thinkingConfig: { thinkingBudget: 0 } } : {}), speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: teste().voz || setup.voz } } } },
        systemInstruction: { parts: [{ text: (puro ? instrucoesPuro() : IDIOMA + NOME + setup.sistema + JEITO) + (pelaVoz ? CHAMAR : '') + (temaLive() ? '\n\nTEMA DA LIVE DE HOJE (o streamer escreveu): ' + temaLive() : '') }], role: 'user' },
        tools: puro ? ferramentasPuro() : [...setup.ferramentas, FERR_LINK, FERR_EXTRA, ...(teste().busca ? [{ googleSearch: {} }] : []), ...(teste().outra ? [FERR_OUTRA] : [])],
        inputAudioTranscription: (puro ? puroIdioma : idiomaFixo) ? { languageCodes: ['pt-BR'] } : {}, outputAudioTranscription: {},
        contextWindowCompression: memoriaCurta ? { triggerTokens: 40000, slidingWindow: { targetTokens: 20000 } } : { slidingWindow: {} },   // economia: não carrega o papo de horas atrás em cada resposta
        sessionResumption: handle ? { handle } : {},
        ...((emocao || teste().emocao) && /2\.5|native-audio/.test(modelo) ? { enableAffectiveDialog: true } : {}),   // o Google só aceita emoção nos modelos de áudio nativo 2.5 (no 4/3.x recusa a conexão)
        ...(modoChamar && !pelaVoz ? { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } }
          : vadAjustado && !puro ? { realtimeInputConfig: { automaticActivityDetection: { ...(CELULAR ? {} : { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW' }), endOfSpeechSensitivity: 'END_SENSITIVITY_LOW', silenceDurationMs: 800, prefixPaddingMs: 300 } } } : {}),   // espera 0,8 s de silêncio (versão de teste) (não corta nas pausas curtas) e só conta como fala voz de verdade, não ruído de call (não interrompe ela à toa)
        ...(pelaVoz && !/^gemini-4/.test(modelo) ? { proactivity: { proactiveAudio: true } } : {}),   // ela ouve tudo e decide ficar quieta quando não é com ela
      } }));
    };
    meu.onmessage = async (e) => {
      if (meu !== ws) return;
      let txt = e.data;
      if (txt instanceof Blob) txt = await txt.text(); else if (txt instanceof ArrayBuffer) txt = new TextDecoder().decode(txt);
      let m; try { m = JSON.parse(txt); } catch (_) { return; }
      receber(m, meu, anterior);
    };
    meu.onclose = (e) => {
      if (meu !== ws || !L.ativo) return;
      const eraPronto = pronto; pronto = false;
      if (/credits? (are )?depleted|prepayment|billing|quota|RESOURCE_EXHAUSTED|exceeded your current/i.test(e.reason || '')) {   // acabou o crédito/cota do Google: não é culpa de teste nenhum
        log('sistema', '💳 O Google recusou por falta de crédito/cota (conta ' + (contaInfo.conta === 'gratis' ? 'grátis' : 'paga') + '): ' + String(e.reason || '').slice(0, 160), true);
        if (contaInfo.temGratis && contaInfo.temPaga && trocasConta < 1) {   // tem a outra conta: troca e continua
          trocasConta++; contaLive = contaInfo.conta === 'gratis' ? 'paga' : 'gratis'; handle = null; tentativas = 0;
          const msg = contaLive === 'paga' ? 'A cota grátis do Google acabou: passei pra conta paga.' : 'A conta paga está sem crédito: passei pra conta grátis.';
          log('sistema', '💳 ' + msg, true); A.toast(msg); reconectar(0); return;
        }
        A.toast('Acabou o crédito do Google (AI Studio). A Taty não consegue falar até recarregar em aistudio.google.com → Billing.');
        caiuSozinha = true; desligar(); status('Sem crédito no Google', 'ruim'); return;
      }
      if (VER.stream && /video|image|jpeg/i.test(e.reason || '')) { pararVer('recusou'); A.toast('O Google não aceitou as imagens da tela agora. Parei de mandar.'); }
      if (!eraPronto && memoriaCurta && /trigger_?tokens|target_?tokens|context_?window/i.test(e.reason || '')) { memoriaCurta = false; console.warn('[Taty ao vivo] memória curta recusada, seguindo com o padrão'); reconectar(0); return; }
      if (!eraPronto && puro && e.reason && (puroIdioma || puroBusca)) {   // recusou um opcional: tira e tenta de novo no MESMO modelo
        if (puroIdioma) puroIdioma = false; else puroBusca = false;
        log('sistema', '⚠ Gemini puro: o Google recusou (' + String(e.reason).slice(0, 120) + '). Tentando sem ' + (puroBusca ? 'idioma fixo' : 'a pesquisa embutida'), true); handle = null; reconectar(0); return;
      }
      if (!eraPronto && novoAtivo && modeloIdx === 0 && setup.modelos.length > 1) {   // o modelo novo não aceitou a conexão: volta pro estável sem mexer em mais nada
        console.warn('[Taty ao vivo] modelo novo recusado', e.code, e.reason); novoAtivo = ''; modeloIdx = 1; handle = null; if (puro) log('sistema', '⚠ Gemini puro não conectou: ' + (e.code || '') + ' ' + String(e.reason || '').slice(0, 120), true); puro = false;
        A.toast('O modelo novo não funcionou agora. Voltei pro modelo de sempre.'); reconectar(0); return;
      }
      if (!eraPronto && !testesOff && L.testesAtivos()) {   // algum recurso de teste foi recusado: tira todos e conecta do jeito de sempre
        const quais = (() => { const t = teste(); return [t.busca && 'Pesquisa do Google embutida', t.voz && 'Voz ' + t.voz, t.outra && 'Chat da outra live'].filter(Boolean).join(' e '); })();
        console.warn('[Taty ao vivo] recurso de teste recusado', e.code, e.reason); testesOff = true; handle = null;
        log('sistema', '🧪 O Google recusou: ' + quais + (e.reason ? ' (' + String(e.reason).slice(0, 120) + ')' : '') + '. Voltei pro jeito de sempre.', true);
        A.toast('O Google recusou o teste: ' + quais + '. Voltei pro jeito de sempre.'); reconectar(0); return;
      }
      if (!eraPronto && handle && tentativas >= 1) handle = null;   // a sessão antiga não aceitou o jeito novo de ouvir: começa uma nova
      console.warn('[Taty ao vivo] conexão fechada', e.code, e.reason);
      if (/proactiv/i.test(e.reason || '') && proativo) { proativo = false; reconectar(0); return; }
      if (!eraPronto && emocao && /affective|unknown name|invalid json payload/i.test(e.reason || '')) { emocao = false; console.warn('[Taty ao vivo] voz com emoção recusada, seguindo sem'); reconectar(0); return; }
      if (!eraPronto && semPensar && /think/i.test(e.reason || '')) { semPensar = false; console.warn('[Taty ao vivo] modo sem pensar recusado, seguindo com o padrão'); reconectar(0); return; }
      if (!eraPronto && idiomaFixo && /language|transcription/i.test(e.reason || '')) { idiomaFixo = false; console.warn('[Taty ao vivo] idioma fixo recusado, seguindo sem ele'); log('sistema', '⚠ o Google recusou fixar o idioma em português: ela vai ouvir em modo automático (' + String(e.reason || '').slice(0, 80) + ')', true); reconectar(0); return; }
      if (!eraPronto && vadAjustado && /sensitiv|silence|prefix|activity|realtime_?input/i.test(e.reason || '')) { vadAjustado = false; console.warn('[Taty ao vivo] ajuste de fim de fala recusado, seguindo com o padrão'); reconectar(0); return; }   // sem esse recurso: volta pro jeito antigo (reconhecedor do Chrome)
      if (!eraPronto && /model|not found|not supported|unsupported/i.test(e.reason || '') && modeloIdx + 1 < setup.modelos.length) { modeloIdx++; reconectar(0); return; }
      reconectar(eraPronto ? 300 : 1500, e.reason);
    };
  }

  async function reconectar(espera, motivo) {
    if (!L.ativo) return;
    if (++tentativas > 6) { status('Caiu', 'ruim'); toast('A Taty ao vivo caiu e não voltou' + (motivo ? ': ' + motivo : '') + '. Clique no status do topo para reconectar.'); caiuSozinha = true; desligar(); return; }
    status('Reconectando…', 'aviso');
    limparAudio(); fecharTurno(false);
    await new Promise((r) => setTimeout(r, espera * tentativas));
    if (!L.ativo) return;
    const j = await tokenLive({ so: 'token' }).catch(() => ({ ok: false }));
    if (!j.ok) return reconectar(2000, j.erro);
    conectar(j.token);
  }

  function receber(m, conexao, anterior) {
    if (m.setupComplete) {
      if (!pronto) log('sistema', '🔧 conectada · modelo ' + String((setup.modelos || [])[modeloIdx] || '?').replace(/^models\//, '') + (puro ? ' · GEMINI PURO · pesquisa ' + (puroBusca ? 'embutida' : 'pelo servidor') : '') + ' · idioma: ' + ((puro ? puroIdioma : idiomaFixo) ? 'português fixo' : 'AUTOMÁTICO') + ' · economia: ' + (economia() ? 'ligada' : 'desligada') + ' · conta ' + (contaInfo.conta || '?'), true);
      if (novoAtivo && modeloIdx === 0 && !pronto && !L.avisouNovo) { L.avisouNovo = true; A.toast('Taty conectada no modelo novo (' + novoAtivo + ').'); }
      setTimeout(() => { avisarVer(); obsNomesPraEla(); if (OUTRA.canal && ws && ws.readyState === 1) ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[AVISO — não responda agora] O streamer pediu para você acompanhar a live de ' + OUTRA.canal + ' na Twitch. Quando ele perguntar do chat de lá, use read_other_live_chat.' }] }], turnComplete: false } })); }, 1500);
      pronto = true; tentativas = 0; renovando = false; caiuSozinha = false; if (!sessaoDesde) sessaoDesde = Date.now(); ultimoContexto = Date.now() - 235000; ultimoContextoTexto = '';   // manda o contexto da live uns segundos depois de conectar
      if (anterior && anterior !== conexao) try { anterior.close(); } catch (_) {}
      status(modoChamar ? 'Ao vivo · só quando chamar "Taty"' + (pelaVoz ? ' (ela ouve e reconhece o nome)' : '') : 'Ao vivo · te escutando', 'ok');
      if (bloqueio) status(bloqueio, 'ruim');
    }
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) { limparAudio(); fecharTurno(false); evento({ tipo: 'interrompida' }); if (!naoRenovar) conversaAte = Date.now() + CONVERSA_MS; }   // cortada: dá pra continuar sem repetir o nome
      if (sc.inputTranscription && sc.inputTranscription.text) {
        ultimaFalaStreamer = Date.now();
        if (!turnoOuvi) evento({ tipo: 'ouvindo' });
        const ouvido = limparOuvido(sc.inputTranscription.text);
        if (ouvido) {
          const trecho = turnoOuvi.slice(-12) + ouvido;            // o nome pode vir quebrado entre dois pedaços ("Ta" + "ty")
          turnoOuvi += ouvido; log('eu', ouvido); ultimaAtividade = Date.now();   // alguém falou (o Google entendeu palavras): conta como atividade
          if (pelaVoz && !nomeValido && idxNome(trecho) >= 0) {
            if (tocando && Date.now() - ultimoMicAlto > 1500) log('sistema', '🔇 ouvi "Taty" enquanto ela falava, mas seu microfone estava baixo: era a voz dela vazando (ignorado)', true);
            else { nomeValido = true; naoRenovar = false; conversaAte = Math.max(conversaAte, Date.now() + CONVERSA_MS); if (!vigia) vigiar(); }   // chamou "Taty": abre a conversa
          }
          // "só me responde quando eu chamar" / "tchau" dito na conversa: ela responde ESTA vez e depois fecha a conversa (volta a exigir o nome)
          if (pelaVoz && !naoRenovar && pedidoEscuta(turnoOuvi) === true) { naoRenovar = true; log('sistema', '🤐 entendi: daqui pra frente só respondo quando chamarem meu nome', true); pedirSoChamar(); }
        }
      }
      // jeito novo do só quando chamar: se ela for responder sem ter sido chamada (e fora da conversa), essa resposta não sai
      if (pelaVoz && !turnoMudo && !turnoTexto && sc.modelTurn && Date.now() > conversaAte && turnoOuvi.trim() && !nomeValido) {
        turnoMudo = true; log('eu', '🔇 ' + turnoOuvi.trim().slice(-120) + '  (sem "Taty": ignorado)', true); fecharLinha();
      }
      for (const part of (sc.modelTurn && sc.modelTurn.parts) || []) {
        const d = part.inlineData;
        if (!d || !d.data || !/^audio\//.test(d.mimeType || '')) continue;
        if (bloqueio || turnoMudo) continue;                      // PARAR TUDO / Silenciar / não era com ela: a voz não sai
        if (vigia) respondeu();
        falouNoTurno = true;
        const buf = deB64(d.data);
        falaAte = Math.max(Date.now(), falaAte) + (buf.byteLength / 2 / 24000) * 1000;
        if (PONTE.naCall) ponteVoz(buf);                         // a voz vai pra call do Discord
        volume(); player.port.postMessage(buf, [buf]);
        if (!naoRenovar) conversaAte = Math.max(conversaAte, falaAte + CONVERSA_MS);   // o minuto conta a partir do fim da fala dela
      }
      if (sc.outputTranscription && sc.outputTranscription.text && !bloqueio && !turnoMudo) {
        const primeiro = !turnoTexto;
        const fala = limparCtrl(sc.outputTranscription.text);           // tira <ctrl46> e afins antes de mostrar
        if (fala.trim() || turnoTexto) { turnoTexto += fala; if (fala.trim()) log('taty', fala); }
        eventoFalaPendente = 1;
        if (primeiro) enviarFala();
      }
      if (sc.turnComplete && pelaVoz && turnoOuvi.trim()) {   // no jeito novo, quem ouve o pedido é o próprio Gemini
        const pe = pedidoEscuta(turnoOuvi);
        if (pe === true && (idxNome(turnoOuvi) >= 0 || Date.now() < conversaAte || turnoMudo === false)) encerrarConversa(ehFim(turnoOuvi) ? 'fim de papo' : 'só quando chamar');
        else if (pe === false && idxNome(turnoOuvi) >= 0) api({ acao: 'escuta', on: 0, quem: 'voz' }).then((j) => { if (j && j.estado) A.aplicarEstado && A.aplicarEstado(j.estado); }).catch(() => {});
      }
      if (sc.turnComplete) turnoMudo = false;
      if (sc.turnComplete && !modoChamar && turnoOuvi.trim() && pedidoEscuta(turnoOuvi) === true) { encerrarConversa(ehFim(turnoOuvi) ? 'fim de papo' : 'só quando chamar'); pedirSoChamar(); }   // "era só isso" na conversa livre: volta pro só quando chamar
      if (sc.turnComplete) ponteMandar({ t: 'fim' });
      if (sc.turnComplete) { fecharTurno(true); if (naoRenovar) { conversaAte = 0; naoRenovar = false; } else if (falouNoTurno) conversaAte = Math.max(conversaAte, Date.now() + CONVERSA_MS); falouNoTurno = false; }   // só reabre a conversa se ela FALOU (turno ignorado não reabre)
    }
    if (m.toolCall && m.toolCall.functionCalls) { if (vigia) respondeu(); ferramentas(m.toolCall.functionCalls, conexao); }
    if (m.toolCallCancellation) for (const id of m.toolCallCancellation.ids || []) canceladas.add(id);
    if (m.sessionResumptionUpdate && m.sessionResumptionUpdate.resumable && m.sessionResumptionUpdate.newHandle) handle = m.sessionResumptionUpdate.newHandle;
    if (m.goAway && !renovando) {                                   // o Google vai encerrar a sessão: renova sem cortar
      renovando = true;
      tokenLive({ so: 'token' }).then((j) => { if (j.ok && L.ativo) conectar(j.token); else renovando = false; }).catch(() => { renovando = false; });
    }
  }

  function enviarFala() {
    eventoFalaPendente = 0; ultimoEventoFala = Date.now();
    const t = turnoTexto.trim(); if (!t) return;
    evento({ tipo: 'fala', texto: t.length > 380 ? '…' + t.slice(-380) : t });
  }
  // a legenda do Google às vezes vira "<noise>" ou outro alfabeto quando é só barulho: não mostra nem usa isso
  function limparOuvido(t) {
    let x = limparCtrl(t).replace(/<\s*noise\s*>/gi, ' ');
    x = x.split(/(\s+)/).filter((w) => !/[\u0100-\u024F\u1E00-\u1EFF]/.test(w)).join('');   // palavras com letras que não existem em português (ă ș č ė ł ő…): é o Google "ouvindo" outro idioma
    if (/[\u0590-\u08FF\u0400-\u04FF\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\u0530-\u058F]/.test(x) && !/[A-Za-zÀ-ÿ]{2}/.test(x)) return '';
    x = x.replace(/[\u0590-\u08FF\u0400-\u04FF\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\u0530-\u058F]+/g, ' ');
    return /[A-Za-zÀ-ÿ0-9]/.test(x) ? x.replace(/\s{2,}/g, ' ') : '';
  }
  function fecharTurno(completo) {
    if (completo && (turnoTexto.trim() || turnoOuvi.trim())) evento({ tipo: 'fim', texto: turnoTexto.trim().slice(-400), ouviu: turnoOuvi.trim().slice(-300), quem: A.apelido() });
    turnoTexto = ''; turnoOuvi = ''; nomeValido = false; eventoFalaPendente = 0; fecharLinha();
  }
  function evento(d) { api({ acao: 'live_evento', ...d }).catch(() => {}); if (window.TatyVTS) { try { TatyVTS.estado(d); } catch (_) {} } }

  // ---------- ferramentas ----------
  const EXPRS = ['neutro', 'rindo', 'surpreso', 'bravo', 'feliz', 'triste', 'pensativo', 'piscando'];
  async function ferramentas(chamadas, conexao) {
    const respostas = await Promise.all(chamadas.map(async (c) => {
      const a = c.args || {};
      let r;
      try { r = await executar(c.name, a); } catch (e) { r = { ok: false, error: e.message || 'erro' }; }
      if (!['read_live_chat', 'get_current_time', 'trigger_avatar_expression'].includes(c.name)) log('sistema', '🛠 ' + c.name + ' ' + JSON.stringify(a).slice(0, 120) + (r && r.ok === false ? ' → ✗ ' + String(r.error || '').slice(0, 100) : ' → ✓'), true);   // diagnóstico (versão de teste)
      return { id: c.id, name: c.name, response: r };
    }));
    const validas = respostas.filter((x) => !(x.id && canceladas.delete(x.id)));
    // responde na MESMA sessão que pediu: se ela foi renovada no meio (goAway), a sessão nova não conhece esse id e o Google derruba a conexão
    const alvo = conexao || ws;
    if (validas.length && alvo && alvo.readyState === 1) alvo.send(JSON.stringify({ toolResponse: { functionResponses: validas } }));
    else if (alvo !== ws && ws && ws.readyState === 1 && pronto) {   // a sessão antiga já fechou: conta o resultado pra sessão nova, pra ela não ficar muda
      const uteis = validas.filter((x) => !['trigger_avatar_expression', 'get_current_time'].includes(x.name));
      if (uteis.length) ws.send(JSON.stringify({ realtimeInput: { text: '[RESULTADO de ferramenta que você chamou antes da reconexão] ' + uteis.map((x) => x.name + ': ' + JSON.stringify(x.response).slice(0, 600)).join(' | ') + ' — responda ao streamer com isso agora, curto.' } }));
    }
  }
  async function executar(nome, a) {
    if (nome === 'trigger_avatar_expression') {
      const ex = EXPRS.includes(a.expression) ? a.expression : 'neutro';
      const ms = Math.min(10000, Math.max(300, Math.round(Number(a.duration_ms) || 2000)));
      evento({ tipo: 'expr', expressao: ex, ms });
      return { ok: true, expression: ex, duration_ms: ms };
    }
    if (nome === 'get_current_time') {
      const d = new Date(), f = (o) => new Intl.DateTimeFormat('pt-BR', o).format(d), h = d.getHours();
      return { dia_da_semana: f({ weekday: 'long' }), data: f({ day: '2-digit', month: 'long', year: 'numeric' }), hora: f({ hour: '2-digit', minute: '2-digit' }), periodo: h < 5 ? 'madrugada' : h < 12 ? 'manhã' : h < 18 ? 'tarde' : 'noite' };
    }
    if (nome === 'save_user_fact') {                                // grava em segundo plano: a resposta volta na hora e a fala não espera o banco
      const fato = String(a.fact || '').trim().slice(0, 300);
      if (!fato) return { ok: false, error: 'Fato vazio.' };
      api({ acao: 'memoria', op: 'add', texto: fato, cat: String(a.category || '') }).then((j) => { if (j && j.ok === false) log('sistema', '⚠️ não consegui guardar na memória: ' + (j.erro || j.error || ''), true); }).catch(() => log('sistema', '⚠️ não consegui guardar na memória agora (sem conexão).', true));
      return { ok: true, salvo: fato };
    }
    if (nome === 'read_live_chat') return api({ acao: 'chat_recente', n: Math.round(Number(a.limit) || 15), p: String(a.platform || 'ambas') }).catch(() => ({ ok: false, error: 'Sem conexão com o servidor agora.' }));
    if (nome === 'set_listen_mode') { const on = a.mode === 'only_when_called'; if (on) { encerrarConversa('só quando chamar'); fecharPorta(); } const j = await api({ acao: 'escuta', on: on ? 1 : 0, quem: 'voz' }).catch(() => ({ ok: false })); if (j && j.estado && A.aplicarEstado) A.aplicarEstado(j.estado); return { ok: !!j.ok, modo: on ? 'só quando chamar' : 'livre' }; }
    if (nome === 'search_web') {
      const q = String(a.query || '').trim().slice(0, 200);
      log('sistema', '🔎 pesquisando: ' + q, true); evento({ tipo: 'pensando', ms: 9000 });   // o overlay mostra ela pensando
      const j = await Promise.race([api({ acao: 'search_web', q }), new Promise((r) => setTimeout(() => r({ ok: false, erro: 'A busca demorou demais. Diga que não conseguiu ver agora.' }), 9000))]).catch(() => ({ ok: false, erro: 'Sem conexão com o servidor agora.' }));
      return j && j.ok ? { ok: true, resultado: j.resultado } : { ok: false, error: (j && (j.erro || j.error)) || 'A busca falhou agora.' };
    }
    if (nome === 'obs_control') { const r = await obsAcao(a); log('sistema', '🎬 OBS: ' + (a.action || '') + (a.name ? ' ' + a.name : '') + (r.ok ? ' ✓' : ' ✗ ' + (r.error || '')), true); return r; }
    if (nome === 'set_reminder') {
      const min = Math.max(1, Math.min(240, Math.round(Number(a.minutes) || 0))); if (!a.minutes) return { ok: false, error: 'Diga em quantos minutos.' };
      const l = { id: 'L' + (++LEMB.n), texto: String(a.text || '').slice(0, 200), chat: String(a.chat_message || '').slice(0, 300), min, repetir: !!a.repeat, quando: Date.now() + min * 60000 };
      if (!l.texto && !l.chat) return { ok: false, error: 'Diga o que lembrar ou a mensagem do chat.' };
      if (l.repetir && l.min < 5) l.min = 5;   // repetir no chat a cada 1 min vira flood: mínimo 5 min entre repetições (a 1ª vez sai no tempo pedido)
      // o mesmo lembrete pedido de novo ("você entendeu?") não vira dois: atualiza o que já existe
      const igual = LEMB.lista.find((x) => normaliza(x.texto + '|' + x.chat) === normaliza(l.texto + '|' + l.chat));
      if (igual) { Object.assign(igual, { min: l.min, repetir: l.repetir, quando: l.quando }); log('sistema', '⏰ lembrete já existia: horário atualizado (' + min + ' min)', true); return { ok: true, id: igual.id, em_minutos: min, repetir: igual.repetir, aviso: 'Esse lembrete já estava marcado: só atualizei o horário. Não crie outro.' }; }
      LEMB.lista.push(l); log('sistema', '⏰ lembrete em ' + min + ' min' + (l.repetir ? ' (repete)' : '') + ': ' + (l.texto || l.chat), true);
      return { ok: true, id: l.id, em_minutos: min, repetir: l.repetir };
    }
    if (nome === 'list_reminders') return { ok: true, lembretes: L.lembretes() };
    if (nome === 'cancel_reminders') { const id = String(a.id || ''); const antes = LEMB.lista.length; LEMB.lista = /^todos|all$/i.test(id) ? [] : LEMB.lista.filter((x) => x.id !== id); log('sistema', '⏰ lembrete cancelado', true); return { ok: true, cancelados: antes - LEMB.lista.length }; }
    if (nome === 'update_stream_info') {
      const j = await api({ acao: 'canal_editar', titulo: String(a.title || '').slice(0, 140), jogo: String(a.game || '').slice(0, 80) }).catch(() => null);
      if (j && j.ok) { log('sistema', '📝 live: ' + [j.titulo && 'título "' + j.titulo + '"', j.jogo && 'jogo ' + j.jogo].filter(Boolean).join(' · '), true); const { ok, ...r } = j; return { ok: true, ...r }; }
      return { ok: false, error: (j && (j.erro || j.error)) || 'Não consegui trocar agora.' };
    }
    if (nome === 'read_link') {
      const link = String(a.url || ultimoLink || '').trim();
      if (!link) return { ok: false, error: 'O streamer ainda não mandou nenhum link. Peça pra ele colar no campo "Link pra Thalita" do painel.' };
      log('sistema', '🔗 abrindo: ' + link.slice(0, 80) + (a.watch ? ' (assistindo o vídeo)' : ''), true); evento({ tipo: 'pensando', ms: 12000 });
      const j = await Promise.race([api({ acao: 'ler_link', link, pergunta: String(a.question || '').slice(0, 300), assistir: a.watch ? '1' : '' }), new Promise((r) => setTimeout(() => r({ ok: false, erro: 'O link demorou demais. Diga que não conseguiu ver agora.' }), 30000))]).catch(() => ({ ok: false, erro: 'Sem conexão com o servidor agora.' }));
      if (j && j.ok) { const { ok, ...resto } = j; return { ok: true, ...resto }; }
      return { ok: false, error: (j && (j.erro || j.error)) || 'Não consegui abrir o link agora.' };
    }
    if (nome === 'read_other_live_chat') {
      if (!OUTRA.canal) return { ok: false, error: 'Nenhuma outra live está sendo acompanhada.' };
      const n = Math.max(1, Math.min(40, Math.round(Number(a.limit) || 15)));
      return { ok: true, canal: OUTRA.canal, mensagens: OUTRA.msgs.slice(-n).map((x) => ({ autor: x.nome, texto: x.texto, ha_segundos: Math.round((Date.now() - x.em) / 1000) })), aviso: OUTRA.msgs.length ? undefined : 'Ninguém escreveu ainda desde que comecei a acompanhar.' };
    }
    if (nome === 'send_chat_message') return escreverNoChat(String(a.platform || ''), String(a.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 280));
    return { ok: false, error: 'Ferramenta desconhecida: ' + nome };
  }
  async function escreverNoChat(p, texto, doLembrete = false) {
    if (!['twitch', 'youtube', 'ambas'].includes(p)) return { ok: false, error: 'platform deve ser twitch, youtube ou ambas.' };
    if (!texto) return { ok: false, error: 'Texto vazio.' };
    if (bloqueio) return { ok: false, error: bloqueio };
    const agora = Date.now(), plats = p === 'ambas' ? ['twitch', 'youtube'] : [p];
    const pediu = agora - ultimaFalaStreamer < 180000, respondendo = plats.some((x) => agora - (ultimoChatPlat[x] || 0) < 120000);
    if (!doLembrete && !pediu && !respondendo) return { ok: false, error: 'Só use para responder alguém do chat ou quando o streamer pedir.' };
    // mesma mensagem há menos de 30 s = repetição (era assim que o !discord saía 4 vezes seguidas)
    const chaveMsg = normaliza(texto);
    if (chaveMsg && chaveMsg === ultimoTextoChat && agora - ultimoEnvioChat < 30000) return { ok: false, ja_enviada: true, error: 'Essa mesma mensagem já foi enviada há ' + Math.round((agora - ultimoEnvioChat) / 1000) + ' segundos. Não mande de novo; diga ao streamer que já foi.' };
    if (agora - ultimoEnvioChat < 2000) { if (!doLembrete) return { ok: false, error: 'Espere 2 segundos entre uma mensagem e outra e tente de novo.' }; await new Promise((r) => setTimeout(r, 2100)); }
    if (/https?:\/\/|www\./i.test(texto)) return { ok: false, error: 'Sem links no chat: use o comando do canal (ex.: !discord).' };
    ultimoEnvioChat = agora; ultimoTextoChat = chaveMsg;
    const res = {};
    for (const x of plats) {
      const EST = A.est(), c = EST && EST.plataformas && EST.plataformas[x];
      if (c && !c.ligada) { res[x] = 'plataforma pausada no Comando Live'; continue; }
      const r = await api({ acao: 'dizer', p: x, msg: texto, origem: 'vozpc' }).catch(() => ({ ok: false, motivo: 'sem conexão' }));
      res[x] = r.ok ? 'enviado' : 'não foi (' + (r.motivo || 'erro') + ')';
    }
    const foi = Object.values(res).includes('enviado');
    if (!foi) ultimoTextoChat = '';   // não foi: pode tentar de novo (senão a trava de repetição dizia "já enviada" sem ter ido)
    return { ok: foi, resultado: res };
  }

  // ---------- chat da live (segue o modo de cada plataforma) ----------
  const sa = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  const RE_PERG = /^(como|qual|quais|quando|onde|por que|porque|pq|quem|quanto|quantos|quantas|o que|oq|sera que|tem como|alguem sabe)\b/;
  function bloqueado(e) {
    if (!e) return '';
    if (e.emergencia) return 'PARAR TUDO ligado: a Taty está calada';
    if (Date.now() < (e.silencioAte || 0)) return 'Taty silenciada';
    if (e.avatar && e.avatar.pausado) return 'Taty pausada';
    return '';
  }
  // ---------- ligar / desligar pelo Macro Deck ----------
  // Chega pela Ponte (na hora) ou pelo servidor (no próximo ciclo do painel). Cada comando tem um número: nunca repete.
  let comandoVisto = Number((() => { try { return localStorage.getItem('tatyLiveCmd'); } catch (_) { return 0; } })()) || 0;
  function comandoLive(acao, n) {
    if (n) { if (n <= comandoVisto) return; comandoVisto = n; try { localStorage.setItem('tatyLiveCmd', String(n)); } catch (_) {} }
    if (acao === 'alternar') acao = L.ativo ? 'desligar' : 'ligar';
    if (acao === 'ligar' && !L.ativo) { pausadaDiscord = false; A.toast('Macro Deck: ligando a Taty ao vivo…'); ligar(); }
    else if (acao === 'desligar' && L.ativo) { A.toast('Macro Deck: Taty ao vivo desligada.'); desligar(); }
  }
  L.comando = comandoLive;
  function aoFeed(j) {
    const c = j && j.estado && j.estado.liveCmd;
    if (c && c.n > comandoVisto) {
      if (!comandoVisto) { comandoVisto = c.n; try { localStorage.setItem('tatyLiveCmd', String(c.n)); } catch (_) {} }   // primeira vez neste aparelho: não executa comando velho
      else if ((Number(j.agora) || Date.now()) - c.n < 45000) comandoLive(c.acao, c.n);
      else { comandoVisto = c.n; try { localStorage.setItem('tatyLiveCmd', String(c.n)); } catch (_) {} }
    }
    discordServidor = !!(j && j.estado && j.estado.discord);
    if (L.ativo || pausadaDiscord) decidirDiscord();
    if (!L.ativo) return;
    const b = bloqueado(j.estado);
    if (b && !bloqueio) { limparAudio(); fecharTurno(false); filaChat.length = 0; filaEventos.length = 0; evento({ tipo: 'interrompida' }); if (ws && ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); }
    if (b !== bloqueio) { bloqueio = b; if (b) fecharPorta(); status(b || (pronto ? (modoChamar ? 'Ao vivo · só quando chamar "Taty"' : 'Ao vivo · te escutando') : 'Conectando…'), b ? 'ruim' : pronto ? 'ok' : ''); }
    conferirModo();
    volume();
    const linhas = (j.chat || []).slice().sort((x, y) => x.id - y.id);
    for (const r of linhas) {
      if (r.id <= cursor) continue;
      cursor = r.id;
      if (!bloqueio) avaliar(r, j.estado);
    }
  }
  function avaliar(r, e) {
    const plat = r.plataforma === 'youtube' ? 'youtube' : r.plataforma === 'twitch' ? 'twitch' : '';
    const cfg = plat && e && e.plataformas && e.plataformas[plat];
    if (!cfg || !cfg.ligada || cfg.modo === 'assistido') return;
    if (String(r.marcas || '').split(',').includes('ia') || /^taty(_ia)?$/i.test(r.autor || '') || r.moderada) return;
    let texto = String(r.texto || '').trim();
    const cmd = texto.match(/^!(taty|ia)\s+(.+)/i);
    if (cmd) texto = cmd[2].trim(); else if (texto.startsWith('!')) return;
    if (texto.length < 2) return;
    const s = sa(texto), agora = Date.now(), k = plat + ':' + String(r.autor).toLowerCase();
    if (cmd || /\b(taty|tati|tatiana|thalita|talita|thalyta|talyta)\b/.test(s)) {
      if (agora - (porAutor.get(k) || 0) < 15000) return;
      porAutor.set(k, agora);
      return enfileirar({ plat, autor: r.autor, texto, chamou: true, em: agora });
    }
    if (cfg.modo !== 'auto') return;
    const pergunta = texto.includes('?') || RE_PERG.test(s);
    if (cfg.soPerguntas && !pergunta) return;
    if (!pergunta && (s.split(' ').length < 4 || Math.random() > 0.35)) return;
    if (agora - (espontAutor.get(k) || 0) < 180000) return;
    if (agora - (espontPlat[plat] || 0) < (cfg.intervalo || 60) * 1000) return;
    espontAutor.set(k, agora); espontPlat[plat] = agora;
    enfileirar({ plat, autor: r.autor, texto, chamou: false, em: agora });
  }
  function enfileirar(item) {
    filaChat.push(item); if (item.chamou) ultimaAtividade = Date.now();
    while (filaChat.length > 4) { const i = filaChat.findIndex((x) => !x.chamou); filaChat.splice(i >= 0 ? i : 0, 1); }
  }
  function livre() { const agora = Date.now(); return pronto && !bloqueio && agora > falaAte + 700 && agora - ultimaFalaStreamer > 2500 && !turnoOuvi; }
  // evento novo: entra na fila por prioridade (monetização primeiro); a Taty agradece quando o streamer não estiver falando
  function aoEvento(ev) {
    ultimaAtividade = Date.now();
    if (window.TatyVTS && ev) { try { TatyVTS.evento(ev); } catch (_) {} }
    if (!L.ativo || bloqueio || !ev) return;
    filaEventos.push(ev);
    filaEventos.sort((a, b) => (a.prioridade || 3) - (b.prioridade || 3) || a.em - b.em);
    while (filaEventos.length > 6) filaEventos.pop();   // rajada enorme: fica com os mais importantes
  }
  function linhaEvento(ev) {
    if (ev.texto) return ev.texto;   // avisos prontos (lembrete, anúncio, primeira mensagem)
    const F = window.TatyEventos && window.TatyEventos.frase ? window.TatyEventos.frase(ev) : ev.nome + ' ' + ev.tipo;
    const msg = String(ev.mensagem || '').replace(/\b[A-Za-z]+\d+\b/g, '').replace(/\s{2,}/g, ' ').trim();
    return `[EVENTO ${String(ev.tipo).toUpperCase()}${ev.teste ? ' · TESTE' : ''}] ${F}.${msg && ev.tipo !== 'resgate' ? ` Mensagem: "${msg.slice(0, 160)}".` : ''} (Alerta da live.) ${/^(doacao|bits|sub_presente|raid)$/.test(ev.tipo) ? 'Agradeça agora com carinho, em até 2 frases curtas, chamando pelo nome.' : 'Agradeça agora em UMA frase bem curta (até 8 palavras), chamando pelo nome.'} É um alerta novo: não continue o assunto anterior.`;
  }
  // estado atual da transmissão (título, jogo, tempo, espectadores, métricas da sessão): entra de leve, sem pedir resposta
  async function injetarContexto() {
    ultimoContexto = Date.now();
    const j = await api({ acao: 'contexto_live' }).catch(() => null);
    const tema = temaLive(), texto = [(j && j.ok && j.texto) || '', tema ? 'TEMA DA LIVE (o streamer escreveu): ' + tema : ''].filter(Boolean).join('\n');
    if (!texto || !ws || ws.readyState !== 1 || !pronto) return;
    const semNumeros = texto.replace(/\d+/g, '#');   // tempo no ar e espectadores mudam sempre: compara o resto
    if (semNumeros === ultimoContextoTexto && Date.now() - ultimoContextoEnviado < 20 * 60000) return;   // economia: nada mudou, não manda de novo
    ultimoContextoTexto = semNumeros; ultimoContextoEnviado = Date.now(); L.contextosEnviados = (L.contextosEnviados || 0) + 1;
    ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[CONTEXTO DA LIVE agora — só para você saber, não responda]\n' + texto }] }], turnComplete: false } }));
  }
  function pump() {
    const agora = Date.now();
    if (L.ativo && pronto && livre() && agora - ultimoContexto > 240000) injetarContexto();   // a cada 4 min (e logo ao conectar)
    for (let i = filaEventos.length - 1; i >= 0; i--) if (agora - filaEventos[i].em > (filaEventos[i].prioridade === 1 ? 120000 : 45000)) filaEventos.splice(i, 1);
    if (filaEventos.length && L.ativo && livre() && ws && ws.readyState === 1 && agora - ultimoEventoFalado > 6000) {
      const ev = filaEventos.shift();
      ultimoEventoFalado = agora; falaAte = agora + 1500;
      ws.send(JSON.stringify({ realtimeInput: { text: linhaEvento(ev) } }));
      log('chat', ev.rotulo || ('🎉 ' + (window.TatyEventos && window.TatyEventos.frase ? window.TatyEventos.frase(ev) : ev.tipo)), true); fecharLinha();
      return;   // um por vez: o chat espera a próxima volta
    }
    for (let i = filaChat.length - 1; i >= 0; i--) if (agora - filaChat[i].em > (filaChat[i].chamou ? 60000 : 30000)) filaChat.splice(i, 1);
    if (!filaChat.length || !L.ativo || !livre() || !ws || ws.readyState !== 1) return;
    const i = filaChat.findIndex((x) => x.chamou);
    const [it] = filaChat.splice(i >= 0 ? i : 0, 1);
    const P2 = it.plat === 'youtube' ? 'YOUTUBE' : 'TWITCH';
    const linha = it.chamou ? `[CHAT ${P2}] ${it.autor} chamou você: ${it.texto}` : `[CHAT ${P2} · ninguém te chamou] ${it.autor}: ${it.texto}`;
    ultimoChatPlat[it.plat] = agora; falaAte = agora + 1500;
    ws.send(JSON.stringify({ realtimeInput: { text: linha } }));
    log('chat', `${it.plat === 'youtube' ? 'YouTube' : 'Twitch'} · ${it.autor}${it.chamou ? '' : ' (entrou sozinha)'}: ${it.texto}`, true); fecharLinha();
  }

  /** Texto digitado pelo streamer no campo "Fale com a Taty" (também interrompe a fala dela). */
  function texto(t) {
    if (!L.ativo || !pronto || !ws || ws.readyState !== 1) return false;
    limparAudio(); fecharTurno(false);
    ultimaFalaStreamer = Date.now(); turnoOuvi = t;
    ws.send(JSON.stringify({ realtimeInput: { text: t } }));
    log('eu', t, true); fecharLinha();
    return true;
  }

  // ---------- desligar ----------
  function desligar() {
    clearTimeout(vigia); vigia = 0; faltas = 0; soltarTela(); if (VER.stream) pararVer('desligou');
    { const w = BOAS.ws; BOAS.ws = null; try { w && w.close(); } catch (_) {} }
    if (ECON.enviados + ECON.poupados > 250) log('sistema', '💰 economia desta vez: ' + Math.round(100 * ECON.poupados / (ECON.enviados + ECON.poupados)) + '% do áudio era silêncio e não foi cobrado', true);
    ECON.enviados = 0; ECON.poupados = 0; ECON.enviando = false; ECON.pre = [];
    if (!L.ativo) return;
    L.ativo = false; pronto = false; botao(); sessaoDesde = 0;
    const w = ws; ws = null; try { w && w.close(); } catch (_) {}
    limparAudio(); desligarSR(); porta = false; buffer.length = 0; soltarMic(); filaChat.length = 0; filaEventos.length = 0; ultimoContexto = 0; fecharTurno(false);
    evento({ tipo: 'interrompida' });
    api({ acao: 'feed', desde: A.ultimoChat(), vozpc: '0' }).catch(() => {});
    status('Desligada');
    const n = el('liveNivel'); if (n) n.firstElementChild.style.width = '0';
  }

  // ---------- Taty no Discord: as duas nunca falam ao mesmo tempo ----------
  // O programa da Taty no Discord avisa o servidor (e este computador) quando está numa call.
  let pausadaDiscord = false, discordServidor = false, discordLocal = false, mudando = false;
  L.pausada = () => pausadaDiscord;
  async function decidirDiscord() {
    if (mudando) return;
    const naCall = (discordServidor && !PONTE.conectada) || discordLocal;
    if (naCall && L.ativo) {
      mudando = true; desligar(); pausadaDiscord = true;
      status('Pausada: a Taty está na call do Discord');
      toast('A Taty entrou na call do Discord. A Taty ao vivo daqui foi pausada para não falar duas vezes.');
      mudando = false;
    } else if (!naCall && pausadaDiscord) {
      mudando = true; pausadaDiscord = false;
      toast('A Taty saiu da call do Discord. Religando a Taty ao vivo.');
      try { await ligar(); } finally { mudando = false; }
    }
  }
  setInterval(async () => {
    if (!L.ativo && !pausadaDiscord) return;
    try {
      const r = await fetch('http://127.0.0.1:18788/estado', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
      const j = await r.json(); discordLocal = !!j.naCall && !j.ponte;   // a ponte não pausa: a Taty daqui é que fala na call
    } catch (_) { discordLocal = false; }
    decidirDiscord();
  }, 4000);

  // ---------- PONTE DISCORD: o programa leve entra na call; quem ouve, pensa e fala é esta Taty ----------
  // ws://127.0.0.1:18788/ponte (só neste PC). Chega: som da call (16 kHz, blocos de 40 ms), quem está falando, quem está na call.
  // Vai: a voz da Taty (24 kHz) pra tocar na call, "cortar" (interrompida) e "fim" (acabou a fala).
  const PONTE = (L.ponte = { conectada: false, naCall: false, canal: '', pessoas: [], ws: null });
  let ponteTimer = 0, falantePonte = '', falanteAvisado = '', falanteEm = 0, callAvisada = '';
  function ponteMandar(o) { const w = PONTE.ws; if (w && w.readyState === 1 && PONTE.naCall) try { w.send(JSON.stringify(o)); } catch (_) {} }
  function ponteVoz(buf) { const w = PONTE.ws; if (w && w.readyState === 1 && w.bufferedAmount < 1 << 21) try { w.send(buf.slice(0)); } catch (_) {} }
  function ponteLigar() {
    clearTimeout(ponteTimer);
    if (!painelAberto() || PONTE.ws) return;
    let w; try { w = new WebSocket('ws://127.0.0.1:18788/ponte'); } catch (_) { ponteTimer = setTimeout(ponteLigar, 8000); return; }
    w.binaryType = 'arraybuffer'; PONTE.ws = w;
    w.onopen = () => { PONTE.conectada = true; if (L.ativo) { log('taty', '🔌 Ponte Discord conectada', true); fecharLinha(); } };
    w.onmessage = (m) => {
      if (typeof m.data !== 'string') {                          // som da call: entra como se fosse o microfone
        if (!PONTE.naCall || !L.ativo) return;
        const a = new Int16Array(m.data); let e = 0; for (let i = 0; i < a.length; i++) e += a[i] * a[i];
        aoCapturar(m.data, Math.sqrt(e / Math.max(1, a.length)) / 32768); avisarFalantePonte(); return;
      }
      let j; try { j = JSON.parse(m.data); } catch (_) { return; }
      if (j.t === 'call') ponteCall(j);
      else if (j.t === 'falante' && j.nome) { falantePonte = j.nome; avisarFalantePonte(); }
      else if (j.t === 'silenciar') { limparAudio(); toast('Taty silenciada por ' + j.min + ' min (Macro Deck).'); }
      else if (j.t === 'resposta' && !j.ok && j.erro) toast(j.erro);
      else if (j.t === 'live') comandoLive(j.acao, Number(j.n) || 0);
    };
    w.onclose = () => { const tinha = PONTE.naCall; PONTE.ws = null; PONTE.conectada = false; if (tinha) ponteCall({ canal: null }); if (painelAberto()) ponteTimer = setTimeout(ponteLigar, 5000); };
    w.onerror = () => {};
  }
  function ponteDesligar() { clearTimeout(ponteTimer); const w = PONTE.ws; PONTE.ws = null; PONTE.conectada = false; PONTE.naCall = false; try { w && w.close(); } catch (_) {} volume(); }
  function ponteCall(j) {
    const antes = PONTE.naCall, canalAntes = PONTE.canal;
    PONTE.naCall = !!j.canal; PONTE.canal = j.canal || ''; PONTE.pessoas = j.pessoas || [];
    volume();
    if (PONTE.naCall && !antes && L.ativo) { limparAudio(); toast('Taty na call do Discord "' + PONTE.canal + '": agora ela ouve a call e fala por lá.'); log('taty', '🎧 na call do Discord: ' + PONTE.canal, true); fecharLinha(); falanteAvisado = ''; }
    if (!PONTE.naCall && antes && L.ativo) { toast('A Taty saiu da call do Discord: voltou a ouvir o seu microfone.'); log('taty', '🎧 saiu da call do Discord', true); fecharLinha(); callAvisada = ''; }
    // conta pra ela (em silêncio) onde está e com quem
    const chave = PONTE.naCall ? PONTE.canal + '|' + PONTE.pessoas.join(',') : '';
    if (chave && chave !== callAvisada && ws && ws.readyState === 1 && pronto) {
      callAvisada = chave;
      const novo = !antes || canalAntes !== PONTE.canal;
      ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: (novo ? '[DISCORD] Agora você está numa CALL DE VOZ no Discord, no canal "' + PONTE.canal + '". ' : '[DISCORD] Mudou quem está na call. ') +
        'Na call agora: ' + (PONTE.pessoas.join(', ') || 'ninguém ainda') + '. Linhas "[DISCORD] Fulano está falando" só avisam quem começou a falar: use o nome da pessoa de forma natural, não leia o colchete em voz alta e não responda a elas sozinhas. Se não tiver certeza de quem falou, pergunte. — só para você saber, não responda agora.' }] }], turnComplete: false } }));
    }
  }
  function avisarFalantePonte() {
    if (!PONTE.naCall || !falantePonte || falantePonte === falanteAvisado) return;
    if (!ws || ws.readyState !== 1 || !pronto || tocando || Date.now() - falanteEm < 300) return;   // 0,3 s: troca rápida de quem fala não confunde ela
    falanteAvisado = falantePonte; falanteEm = Date.now();
    log('sistema', '🎧 ' + falantePonte + ' está falando', true); fecharLinha();
    ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: '[DISCORD] ' + falantePonte + ' está falando' }] }], turnComplete: false } }));
  }
  function painelAberto() { const a = document.getElementById('app'); return !!(a && !a.hidden); }
  setInterval(() => { if (painelAberto() && !PONTE.ws) ponteLigar(); if (!painelAberto() && PONTE.ws) ponteDesligar(); }, 3000);

  // ---------- botão ----------
  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
  function init() {
    const b = el('btnLive'); if (!b || b.dataset.ok) return; b.dataset.ok = '1';
    b.onclick = () => { pausadaDiscord = false; return L.ativo ? desligar() : ligar(); };
    botao();
  }
  window.addEventListener('beforeunload', () => { if (!L.ativo || !navigator.sendBeacon) return; const b = A.beacon(); navigator.sendBeacon(b.url, new Blob([JSON.stringify({ acao: 'feed', vozpc: '0', senha: b.senha, sala: b.sala })], { type: 'text/plain' })); });
})();
