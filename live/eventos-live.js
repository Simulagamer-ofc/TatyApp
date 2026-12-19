// Eventos da live em tempo real (StreamElements Astro): doações, bits, subs, presentes, raids, follows e resgates.
// Recebe, junta rajadas (chuva de subs, bits seguidos, vários follows), prioriza monetização e entrega:
//   - à Taty ao vivo (ela agradece por voz quando o streamer não está falando);
//   - ao servidor (diário da live + reação da Taty no overlay; o servidor não registra o mesmo evento duas vezes).
// O JWT do StreamElements fica no cofre do Supabase (Secret STREAMELEMENTS_JWT) e só vem pra cá com a senha da Taty.
(() => {
  const URL_WS = 'wss://astro.streamelements.com/';
  const E = (window.TatyEventos = { ligado: false, status: 'desligado', ligar, desligar, simular, ultimo: null, ultimoEm: 0,
    reconectar: () => { tentativa = 0; reconexao = ''; if (E.status === 'erro' || E.status === 'sem_jwt') jwt = ''; const w = ws; ws = null; try { w && w.close(); } catch (_) {} clearTimeout(timerVolta); return ligar(); } });
  let ws = null, jwt = '', tentativa = 0, timerVolta = 0, reconexao = '', ativoDesejado = false;
  const vistos = new Map();          // ids já tratados (o Astro pode repetir na reconexão)
  const juntando = new Map();        // rajadas em formação: chave -> { ev, timer }

  const api = (d) => (window.TatyApp && window.TatyApp.api ? window.TatyApp.api(d) : Promise.reject(new Error('sem app')));
  function estado(s, msg) { E.status = s; const el = document.getElementById('seStatus'); if (el) { el.textContent = msg || s; el.dataset.s = s; } }

  // ---------- conexão ----------
  async function ligar() {
    ativoDesejado = true;
    if (ws && ws.readyState <= 1) return;
    if (!jwt) {
      const j = await api({ acao: 'se_token' }).catch(() => ({ ok: false, erro: 'sem conexão com o servidor' }));
      if (!j || !j.ok) { estado('sem_jwt', 'StreamElements: ' + ((j && j.erro) || 'indisponível')); return; }
      jwt = j.jwt;
    }
    abrir();
  }
  function abrir() {
    clearTimeout(timerVolta);
    estado('conectando', 'StreamElements: conectando…');
    const eu = (ws = new WebSocket(reconexao ? URL_WS + '?reconnect_token=' + encodeURIComponent(reconexao) : URL_WS));
    eu.onopen = () => {
      if (reconexao) return;   // com reconnect_token o servidor restaura a assinatura sozinho
      eu.send(JSON.stringify({ type: 'subscribe', nonce: 'taty-' + Date.now(), data: { topic: 'channel.activities', token: jwt, token_type: 'jwt' } }));
    };
    eu.onmessage = (m) => { if (eu === ws) { let d; try { d = JSON.parse(m.data); } catch (_) { return; } receber(d); } };
    eu.onclose = () => {
      if (eu !== ws) return;
      ws = null; E.ligado = false;
      if (!ativoDesejado) return estado('desligado', 'StreamElements: desligado');
      const espera = Math.min(30000, 1000 * 2 ** Math.min(5, tentativa++));   // 1 s, 2 s, 4 s… até 30 s
      estado('reconectando', 'StreamElements: reconectando em ' + Math.round(espera / 1000) + ' s');
      timerVolta = setTimeout(abrir, espera);
    };
    eu.onerror = () => {};
  }
  function desligar() { ativoDesejado = false; clearTimeout(timerVolta); const w = ws; ws = null; E.ligado = false; try { w && w.close(); } catch (_) {} estado('desligado', 'StreamElements: desligado'); }

  function receber(m) {
    if (m.type === 'response') {
      if (m.error || (m.data && m.data.error)) { estado('erro', 'StreamElements: JWT recusado (copie de novo e atualize o Secret)'); jwt = ''; ativoDesejado = false; try { ws && ws.close(); } catch (_) {} return; }
      tentativa = 0; reconexao = ''; E.ligado = true; estado('ok', 'StreamElements: conectado (eventos ao vivo)'); return;
    }
    if (m.type === 'welcome') { tentativa = 0; if (reconexao) { reconexao = ''; E.ligado = true; estado('ok', 'StreamElements: conectado (eventos ao vivo)'); } return; }
    if (m.type === 'reconnect') { reconexao = (m.data && m.data.reconnect_token) || ''; try { ws && ws.close(); } catch (_) {} return; }
    if (m.type !== 'message' || m.topic !== 'channel.activities' || !m.data) return;
    const id = m.data._id || m.id;
    if (id) { if (vistos.has(id)) return; vistos.set(id, Date.now()); if (vistos.size > 300) vistos.delete(vistos.keys().next().value); }
    const ev = normalizar(m.data);
    if (ev) entrar(ev);
  }

  // ---------- normalização: variáveis prontas para voz, overlay e chat ----------
  const NIVEL = { 1000: 'Nível 1', 2000: 'Nível 2', 3000: 'Nível 3', prime: 'Prime' };
  function normalizar(a) {
    const d = a.data || {}, nome = String(d.displayName || d.username || d.name || 'alguém').slice(0, 40);
    const plat = a.provider === 'youtube' ? 'youtube' : 'twitch';
    const base = { nome, plataforma: plat, mensagem: String(d.message || '').slice(0, 200), em: Date.now() };
    switch (a.type) {
      case 'tip': return { ...base, tipo: 'doacao', valor: Number(d.amount) || 0, moeda: d.currency || 'BRL', prioridade: 1 };
      case 'cheer': return { ...base, tipo: 'bits', valor: Number(d.amount) || 0, prioridade: 1 };
      case 'subscriber': {
        if (d.gifted && (d.isCommunityGift || d.communityGifted)) return null;   // cada sub da chuva: já vem no "communityGiftPurchase"
        const nivel = NIVEL[String(d.tier || '').toLowerCase()] || '';
        if (d.gifted) return { ...base, tipo: 'sub_presente', nome: String(d.sender || nome), para: nome, valor: 1, nivel, prioridade: 1 };
        const meses = Number(d.amount) || 1;
        return { ...base, tipo: 'sub', valor: meses, meses, nivel, prioridade: 1 };
      }
      case 'communityGiftPurchase': return { ...base, tipo: 'sub_presente', valor: Number(d.amount) || 1, chuva: true, nivel: NIVEL[String(d.tier || '').toLowerCase()] || '', prioridade: 1 };
      case 'raid': return { ...base, tipo: 'raid', valor: Number(d.amount) || 0, prioridade: 1 };
      case 'follow': return { ...base, tipo: 'follow', valor: 0, prioridade: 3 };
      case 'redemption': case 'channelPointsRedemption': return { ...base, tipo: 'resgate', valor: Number(d.amount) || 0, recompensa: String(d.redemption || d.itemName || d.title || d.message || '').slice(0, 60), prioridade: 2 };
      case 'sponsor': return { ...base, tipo: 'membro', valor: Number(d.amount) || 1, plataforma: 'youtube', prioridade: 1 };
      case 'superchat': return { ...base, tipo: 'superchat', valor: Number(d.amount) || 0, moeda: d.currency || 'BRL', plataforma: 'youtube', prioridade: 1 };
    }
    return null;
  }

  // ---------- rajadas: junta antes de entregar ----------
  const JANELA = { sub_presente: 4000, bits: 5000, follow: 10000 };
  function entrar(ev) {
    const janela = JANELA[ev.tipo];
    if (!janela) return entregar(ev);
    const chave = ev.tipo === 'follow' ? 'follow' : ev.tipo + ':' + ev.nome.toLowerCase();
    const j = juntando.get(chave);
    if (j) {   // mesma rajada: soma
      if (ev.tipo === 'follow') { j.ev.nomes.push(ev.nome); j.ev.valor = j.ev.nomes.length; }
      else if (ev.tipo === 'sub_presente') { if (ev.chuva) { j.ev.valor = Math.max(j.ev.valor, ev.valor); j.ev.chuva = true; } else if (!j.ev.chuva) j.ev.valor += 1; }
      else j.ev.valor += ev.valor;
      if (ev.mensagem && !j.ev.mensagem) j.ev.mensagem = ev.mensagem;
      return;
    }
    const novo = { ...ev, nomes: [ev.nome] };
    juntando.set(chave, { ev: novo, timer: setTimeout(() => { juntando.delete(chave); entregar(novo); }, janela) });
  }

  function entregar(ev) {
    E.ultimo = ev; E.ultimoEm = Date.now();
    // servidor: diário + overlay (ignora repetido)
    const quem = ev.tipo === 'follow' && ev.nomes && ev.nomes.length > 1 ? ev.nomes[0] : ev.nome;
    api({ acao: 'evento', tipo: ev.tipo, autor: quem, valor: ev.valor || '', texto: ev.recompensa || ev.mensagem || '', p: ev.teste ? 'teste' : ev.plataforma }).catch(() => {});
    // Taty ao vivo: fila com prioridade (fala quando o streamer não estiver falando)
    if (window.TatyLive && window.TatyLive.aoEvento) window.TatyLive.aoEvento(ev);
    const log = document.getElementById('seUltimo');
    if (log) log.textContent = 'Último evento: ' + frase(ev);
  }

  // texto curto com as variáveis (usado no registro e na instrução para a Taty)
  function frase(ev) {
    const v = ev.valor;
    switch (ev.tipo) {
      case 'doacao': return `${ev.nome} doou ${ev.moeda === 'BRL' || !ev.moeda ? 'R$ ' + Number(v).toFixed(2).replace('.', ',') : v + ' ' + ev.moeda}`;
      case 'superchat': return `${ev.nome} mandou um Super Chat de ${v} ${ev.moeda || ''}`.trim();
      case 'bits': return `${ev.nome} mandou ${v} bits`;
      case 'sub': return ev.meses > 1 ? `${ev.nome} renovou o sub${ev.nivel ? ' (' + ev.nivel + ')' : ''}: ${ev.meses} meses` : `${ev.nome} se inscreveu${ev.nivel ? ' (' + ev.nivel + ')' : ''}`;
      case 'sub_presente': return v > 1 || ev.chuva ? `${ev.nome} presenteou ${v} subs para a comunidade` : `${ev.nome} deu um sub de presente para ${ev.para || 'alguém'}`;
      case 'membro': return `${ev.nome} virou membro do canal no YouTube`;
      case 'raid': return `${ev.nome} chegou com uma raid de ${v} pessoas`;
      case 'follow': return ev.nomes && ev.nomes.length > 1 ? `${ev.nomes.length} novos seguidores (${ev.nomes.slice(0, 3).join(', ')}${ev.nomes.length > 3 ? '…' : ''})` : `${ev.nome} seguiu o canal`;
      case 'resgate': return `${ev.nome} resgatou "${ev.recompensa || 'uma recompensa'}" com pontos do canal`;
    }
    return `${ev.nome}: ${ev.tipo}`;
  }
  E.frase = frase;

  // simulação para teste (botão em Ajustes): passa pelo mesmo caminho, sem entrar no diário da live
  function simular(tipo) {
    const ex = {
      doacao: { type: 'tip', data: { username: 'Teste', amount: 10, currency: 'BRL', message: 'Bora, SG!' } },
      bits: { type: 'cheer', data: { username: 'Teste', amount: 100, message: 'cheer100 boa!' } },
      sub: { type: 'subscriber', data: { username: 'Teste', amount: 3, tier: '1000' } },
      presente: { type: 'communityGiftPurchase', data: { username: 'Teste', amount: 5, tier: '1000' } },
      raid: { type: 'raid', data: { username: 'CanalAmigo', amount: 25 } },
      follow: { type: 'follow', data: { username: 'Teste' } },
      resgate: { type: 'redemption', data: { username: 'Teste', redemption: 'Hidratar o streamer' } },
    }[tipo];
    if (!ex) return false;
    const ev = normalizar({ ...ex, provider: 'twitch' });
    ev.teste = true;
    JANELA[ev.tipo] ? entregar({ ...ev, nomes: [ev.nome] }) : entregar(ev);
    return true;
  }
})();
