// Taty no VTube Studio: o Comando Live conecta na API do VTube Studio (ws://127.0.0.1:8001, no mesmo PC)
// e mexe o modelo Live2D — boca pelo volume REAL da voz da Taty, piscar, olhar, respirar, acenos ao ouvir,
// cabeça pensativa, sorriso e atalhos de expressão nos eventos da live. Nada vai pra internet: é tudo local.
'use strict';
(function () {
  const PORTA = 8001, NOME = 'Taty Comando Live', DEV = 'Simulagamer';
  const V = (window.TatyVTS = { ligado: false, conectado: false, ligar, desligar, estado, evento, nivel: null, status: () => statusTxt, atalhos: () => atalhos.map((h) => h.name) });
  let ws = null, autenticado = false, tentativa = 0, reabrir = 0, laco = 0, pedidoN = 0, statusTxt = 'desligado';
  const esperando = new Map();
  let atalhos = [];
  const el = (id) => document.getElementById(id);
  function status(t, cor) { statusTxt = t; const s = el('vtsStatus'); if (s) { s.textContent = 'VTube Studio: ' + t; s.style.color = cor || ''; } }

  // ---------- conexão e autorização (o VTube Studio pergunta uma vez: "Permitir") ----------
  function ligar() {
    V.ligado = true; try { localStorage.setItem('vtsLigado', '1'); } catch (_) {}
    if (ws) return; abrir();
  }
  function desligar(lembrar) {
    V.ligado = false; if (lembrar !== false) { try { localStorage.removeItem('vtsLigado'); } catch (_) {} }
    clearTimeout(reabrir); clearInterval(laco); laco = 0;
    if (ws) { try { ws.close(); } catch (_) {} } ws = null; autenticado = false; V.conectado = false; status('desligado');
  }
  function abrir() {
    status('conectando…');
    try { ws = new WebSocket('ws://127.0.0.1:' + PORTA); } catch (e) { return falhou(); }
    ws.onopen = () => { tentativa = 0; autenticar(); };
    ws.onmessage = (m) => { let j; try { j = JSON.parse(m.data); } catch (_) { return; } const p = esperando.get(j.requestID); if (p) { esperando.delete(j.requestID); p(j); } };
    ws.onclose = () => { ws = null; autenticado = false; V.conectado = false; clearInterval(laco); laco = 0; for (const p of esperando.values()) p({ messageType: 'APIError', data: { message: 'fechou' } }); esperando.clear(); falhou(); };
    ws.onerror = () => {};
  }
  function falhou() {
    if (!V.ligado) return;
    status('não consegui falar com o VTube Studio. Confira: ele está aberto, com "Iniciar API" ligado? Se o Chrome perguntar sobre acessar a rede local / dispositivos, clique em Permitir. Tentando de novo…', '#ffb84d');
    clearTimeout(reabrir); reabrir = setTimeout(() => { if (V.ligado && !ws) abrir(); }, Math.min(20000, 2000 * 2 ** tentativa++));
  }
  function pedir(tipo, data, ms = 8000) {
    return new Promise((ok) => {
      if (!ws || ws.readyState !== 1) return ok({ messageType: 'APIError', data: { message: 'sem conexão' } });
      const id = 'taty' + (++pedidoN);
      const t = setTimeout(() => { esperando.delete(id); ok({ messageType: 'APIError', data: { message: 'sem resposta' } }); }, ms);
      esperando.set(id, (j) => { clearTimeout(t); ok(j); });
      ws.send(JSON.stringify({ apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID: id, messageType: tipo, data: data || {} }));
    });
  }
  async function autenticar() {
    let token = ''; try { token = localStorage.getItem('vtsToken') || ''; } catch (_) {}
    if (token) {
      const r = await pedir('AuthenticationRequest', { pluginName: NOME, pluginDeveloper: DEV, authenticationToken: token });
      if (r.data && r.data.authenticated) return pronto();
      try { localStorage.removeItem('vtsToken'); } catch (_) {}
    }
    status('clique em "Permitir" na janelinha que apareceu no VTube Studio', '#ffb84d');
    const t = await pedir('AuthenticationTokenRequest', { pluginName: NOME, pluginDeveloper: DEV }, 120000);
    if (!t.data || !t.data.authenticationToken) { status('o VTube Studio não permitiu. Clique em Conectar de novo e escolha "Permitir".', '#ff6b6b'); V.ligado = false; try { ws.close(); } catch (_) {} return; }
    try { localStorage.setItem('vtsToken', t.data.authenticationToken); } catch (_) {}
    const r = await pedir('AuthenticationRequest', { pluginName: NOME, pluginDeveloper: DEV, authenticationToken: t.data.authenticationToken });
    if (r.data && r.data.authenticated) pronto(); else status('autorização falhou: ' + ((r.data && r.data.reason) || 'tente de novo'), '#ff6b6b');
  }
  async function pronto() {
    autenticado = true; V.conectado = true;
    const m = await pedir('CurrentModelRequest');
    const nomeModelo = (m.data && m.data.modelLoaded && m.data.modelName) || '';
    await lerAtalhos();
    status('conectado' + (nomeModelo ? ' · modelo: ' + nomeModelo : ' · nenhum modelo carregado') + (atalhos.length ? ' · ' + atalhos.length + ' atalhos' : ''), '#5bd18b');
    clearInterval(laco); laco = setInterval(enviar, 1000 / 30);
    proxModelo = Date.now() + 15000;
  }
  async function lerAtalhos() { const h = await pedir('HotkeysInCurrentModelRequest'); atalhos = (h.data && h.data.availableHotkeys) || []; }
  let proxModelo = 0;

  // ---------- estados vindos da Taty ----------
  let est = 'quieta', pensandoAte = 0, ultimoSom = 0, alegria = 0, susto = 0;
  function estado(d) {
    const t = d && d.tipo; if (!t) return;
    if (t === 'ouvindo') { if (est !== 'falando') est = 'ouvindo'; }
    else if (t === 'pensando') { pensandoAte = Date.now() + Math.max(1500, Math.min(12000, Number(d.ms) || 6000)); }
    else if (t === 'fala') { est = 'falando'; pensandoAte = 0; tom(String(d.texto || '')); }
    else if (t === 'fim' || t === 'interrompida') { est = 'quieta'; }
    else if (t === 'expr') { const e = String(d.expressao || ''); if (/rindo|feliz|piscando/.test(e)) alegria = 1; if (/surpreso/.test(e)) susto = 1; atalhoPara(e); }
  }
  // eventos da live (sub, raid, bits…): sorriso grande, cabeça sobe, e um atalho de expressão do modelo se houver
  function evento(ev) {
    if (!ev) return;
    alegria = 1; susto = .8; molas.pulo.vel += 140;
    atalhoPara(/raid|presente|sub_presente/.test(ev.tipo || '') ? 'surpreso' : 'feliz');
  }
  const PALAVRAS = { feliz: /feliz|happy|smile|sorri|joy|alegr|heart|cora|love|star|estrel|blush|vergonha/i, surpreso: /surpre|surprise|shock|choc|wow|uau|eye.?big/i, bravo: /brav|angry|raiv|mad/i, triste: /trist|sad|cry|chor/i, pensativo: /pens|think|question|duvid/i };
  let ultimoAtalho = 0;
  async function atalhoPara(tipo) {
    if (!autenticado || Date.now() - ultimoAtalho < 4000) return;
    const re = PALAVRAS[tipo === 'rindo' || tipo === 'piscando' ? 'feliz' : tipo]; if (!re) return;
    const h = atalhos.find((x) => re.test(x.name || '') || re.test(x.file || ''));
    if (!h) return;
    ultimoAtalho = Date.now();
    await pedir('HotkeyTriggerRequest', { hotkeyID: h.hotkeyID });
    if (/ToggleExpression/i.test(h.type || '')) setTimeout(() => pedir('HotkeyTriggerRequest', { hotkeyID: h.hotkeyID }), 4500);   // expressão liga/desliga: desliga depois
  }
  let tomVisto = '';
  function tom(t) {
    const fim = t.trim().slice(-3); if (!fim || fim === tomVisto) return; tomVisto = fim;
    if (/\?\s*$/.test(t)) { molas.inclina.alvo = 9; setTimeout(() => { molas.inclina.alvo = 0; }, 1500); }
    else if (/!\s*$/.test(t)) { alegria = Math.max(alegria, .7); molas.aceno.vel -= 60; }
  }

  // ---------- movimento (molas: tudo chega com aceleração e freio) ----------
  function mola(v, rig, am) { return { v, alvo: v, vel: 0, rig, am }; }
  const molas = { aceno: mola(0, 90, 13), inclina: mola(0, 40, 10), pulo: mola(0, 120, 12), olharX: mola(0, 160, 22), olharY: mola(0, 160, 22), ouvir: mola(0, 20, 9), pensar: mola(0, 20, 9) };
  let fase = Math.random() * 100, tAnt = 0, boca = 0, piscaIni = 0, proxPisca = 0, proxOlhar = 0, proxAceno = 0, proxGesto = 0;
  function nivelVoz() { try { return (V.nivel && V.nivel()) || 0; } catch (_) { return 0; } }
  function enviar() {
    if (!autenticado || !ws || ws.bufferedAmount > 64000) return;
    const agora = performance.now(), dt = Math.min(.1, tAnt ? (agora - tAnt) / 1000 : .033); tAnt = agora; fase += dt;
    // voz real: volume do que a Taty está falando
    const n = nivelVoz(); if (n > .015) ultimoSom = Date.now();
    const falandoAgora = Date.now() - ultimoSom < 350;
    const e = falandoAgora ? 'falando' : Date.now() < pensandoAte ? 'pensando' : est === 'falando' ? 'quieta' : est;
    const alvoBoca = Math.max(0, Math.min(1, (n - .012) * 9));
    boca += (alvoBoca - boca) * Math.min(1, dt * (alvoBoca > boca ? 30 : 14));
    molas.ouvir.alvo = e === 'ouvindo' ? 1 : 0; molas.pensar.alvo = e === 'pensando' ? 1 : 0;
    // olhar: pequenos saltos de olhar de vez em quando (como gente)
    if (Date.now() > proxOlhar) { proxOlhar = Date.now() + 1200 + Math.random() * 2800; molas.olharX.alvo = e === 'pensando' ? .5 : (Math.random() - .5) * .6; molas.olharY.alvo = e === 'pensando' ? .55 : (Math.random() - .5) * .3; }
    // ouvindo: "uhum" com a cabeça; falando: ênfase de vez em quando
    if (e === 'ouvindo' && Date.now() > proxAceno) { if (proxAceno) { molas.aceno.alvo = -7; setTimeout(() => { molas.aceno.alvo = 0; }, 220); } proxAceno = Date.now() + 1700 + Math.random() * 2300; } else if (e !== 'ouvindo') proxAceno = Date.now() + 600;
    if (e === 'falando' && boca > .35 && Date.now() > proxGesto) { proxGesto = Date.now() + 900 + Math.random() * 1600; if (Math.random() < .5) { molas.aceno.alvo = -5; setTimeout(() => { molas.aceno.alvo = 0; }, 200); } else molas.inclina.vel += (Math.random() < .5 ? -1 : 1) * 60; }
    for (const k in molas) { const m = molas[k]; m.vel += (m.rig * (m.alvo - m.v) - m.am * m.vel) * dt; m.v += m.vel * dt; }
    // piscar
    if (agora > proxPisca) { piscaIni = agora; proxPisca = agora + (Math.random() < .15 ? 250 : 2200 + Math.random() * 3800); }
    const tp = agora - piscaIni; let pis = tp < 70 ? tp / 70 : tp < 180 ? 1 - (tp - 70) / 110 : 0; pis = pis * pis * (3 - 2 * pis);
    alegria = Math.max(0, alegria - dt * .3); susto = Math.max(0, susto - dt * .8);
    const o = molas.ouvir.v, p = molas.pensar.v;
    const olhoAberto = Math.max(0, Math.min(1, (1 - pis) * (1 - p * .25) + susto * .25));
    const val = [
      ['FaceAngleX', 6 * Math.sin(fase * .23) + 2.5 * Math.sin(fase * .61) + p * 10 + molas.olharX.v * 6],
      ['FaceAngleY', 3 * Math.sin(fase * .31) + molas.aceno.v + boca * 4 * Math.sin(fase * 7) + p * 6 - molas.pulo.v * .05],
      ['FaceAngleZ', 3 * Math.sin(fase * .17) + o * 5 - p * 8 + molas.inclina.v],
      ['BodyAngleX', 3 * Math.sin(fase * .2) + o * 3],
      ['BodyAngleY', 2 * Math.sin(fase * .37) + molas.pulo.v * .04],
      ['BodyAngleZ', 2 * Math.sin(fase * .27)],
      ['MouthOpen', boca + susto * .35],
      ['MouthSmile', Math.min(1, .45 + o * .15 + alegria * .55 - p * .2)],
      ['EyeOpenLeft', olhoAberto], ['EyeOpenRight', olhoAberto],
      ['EyeLeftX', molas.olharX.v], ['EyeRightX', molas.olharX.v], ['EyeLeftY', molas.olharY.v], ['EyeRightY', molas.olharY.v],
      ['Brows', Math.min(1, .5 + susto * .5 + o * .1 - p * .15)],
    ];
    ws.send(JSON.stringify({ apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID: 'mov', messageType: 'InjectParameterDataRequest',
      data: { faceFound: true, mode: 'set', parameterValues: val.map(([id, value]) => ({ id, value: +value.toFixed(4) })) } }));
    if (Date.now() > proxModelo) { proxModelo = Date.now() + 15000; lerAtalhos(); }   // trocou de modelo: relê os atalhos
  }

  try { if (localStorage.getItem('vtsLigado') === '1') setTimeout(ligar, 1500); } catch (_) {}
})();
