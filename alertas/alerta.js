// Alerta HUD da live (StreamElements AlertBox). Carregado pelo JS curtinho de cada aba.
/* ===== AJUSTES (pode editar) ===== */
var TIPO = (window.TIPO_ALERTA || 'seguidor');   // vem do JS da aba
var COR = '#ff2a3a';          // cor principal do alerta
var TEXTO = '';               // texto do topo (vazio = padrão, ex.: 'Novo seguidor')
var MOSTRAR_LOGO = true;      // true = mostra a logo SG / false = esconde
var EPICO_VALOR = 50;         // doação / Super Chat épico a partir de (R$)
var EPICO_SUBS = 10;          // subs/membros de presente épico a partir de
var EPICO_RAID = 20;          // raid épica a partir de (pessoas)
var EPICO_MESES = 12;         // resub / membro épico a partir de (meses)
var LER_MENSAGEM = false;     // false = quem lê a mensagem é o Text-to-speech da aba do StreamElements (ligue lá se quiser) / true = o alerta lê também
var ANUNCIAR = (window.ANUNCIAR_ALERTA != null ? !!window.ANUNCIAR_ALERTA : (TIPO === 'sub' || TIPO === 'chuva'));   // voz anunciando em português (sub e chuva de subs: ligado)
var VOZ = 'Vitoria';          // voz do anúncio (Vitoria, Camila ou Ricardo)
/* ================================= */
var ICONES={"seguidor": "<path d=\"M50 82 L18 50 A17 17 0 0 1 50 26 A17 17 0 0 1 82 50 Z\"/>", "inscrito": "<path d=\"M50 12 L61 38 L89 40 L67 58 L74 86 L50 71 L26 86 L33 58 L11 40 L39 38 Z\"/>", "presente": "<rect x=\"16\" y=\"40\" width=\"68\" height=\"44\"/><rect x=\"10\" y=\"28\" width=\"80\" height=\"14\"/><path d=\"M50 28 V84 M50 28 C38 8 22 20 34 28 M50 28 C62 8 78 20 66 28\"/>", "doacao": "<circle cx=\"50\" cy=\"50\" r=\"36\"/><path d=\"M62 36 C58 30 40 30 40 40 C40 52 62 46 62 58 C62 70 42 70 38 62 M50 24 V76\"/>", "bits": "<path d=\"M50 10 L80 42 L50 90 L20 42 Z M20 42 H80 M50 10 L38 42 L50 90 L62 42 Z\"/>", "raid": "<circle cx=\"36\" cy=\"36\" r=\"12\"/><circle cx=\"66\" cy=\"36\" r=\"12\"/><path d=\"M12 80 C12 60 60 60 60 80 M44 66 C52 58 90 58 90 80\"/>", "membro": "<rect x=\"12\" y=\"22\" width=\"76\" height=\"56\" rx=\"10\"/><path d=\"M42 36 L64 50 L42 64 Z\"/>", "bits1": "<path d=\"M50 14 L86 80 H14 Z M50 14 L50 80 M14 80 L50 56 L86 80\"/>", "bits3": "<path d=\"M50 10 L88 38 L74 86 H26 L12 38 Z M50 10 L36 46 L50 86 L64 46 Z M12 38 L36 46 H64 L88 38\"/>", "bits4": "<path d=\"M50 8 L86 29 V71 L50 92 L14 71 V29 Z M50 8 V36 M86 29 L62 43 M86 71 L62 57 M50 92 V64 M14 71 L38 57 M14 29 L38 43 M50 36 L62 43 V57 L50 64 L38 57 V43 Z\"/>", "bits5": "<path d=\"M50 6 L62 36 L94 38 L69 58 L78 90 L50 72 L22 90 L31 58 L6 38 L38 36 Z M50 6 L50 72 M6 38 L69 58 M94 38 L31 58\"/>", "sino": "<path d=\"M28 70 V46 C28 32 38 22 50 22 C62 22 72 32 72 46 V70 L80 78 H20 Z M44 84 C46 90 54 90 56 84 M50 14 V22\"/>", "sticker": "<path d=\"M16 16 H84 V58 L58 84 H16 Z M58 84 V58 H84\"/><circle cx=\"38\" cy=\"40\" r=\"4\"/><circle cx=\"62\" cy=\"40\" r=\"4\"/><path d=\"M36 58 C44 66 56 66 64 58\"/>", "resub": "<path d=\"M50 20 L58 38 L78 40 L63 53 L67 73 L50 63 L33 73 L37 53 L22 40 L42 38 Z\"/><path d=\"M86 50 A36 36 0 1 1 74 23 M74 10 V24 H88\"/>", "superchat": "<path d=\"M14 18 H86 V66 H44 L26 84 V66 H14 Z\"/><path d=\"M58 30 C55 26 44 26 44 33 C44 41 58 37 58 45 C58 53 45 53 42 48 M50 24 V56\"/>"};
var F = {}, fila = [], ocupado = false, RGB = '255,42,58', contador = 1 + Math.floor(Math.random() * 400);
function campo(k, d){ var v = F[k]; return (v === undefined || v === null || v === '') ? d : v; }
function ligado(k){ var v = campo(k, true); return !(v === false || v === 'false'); }
function aplicarCor(forcar){
  var h = String(forcar || campo('cor', '#ff2a3a')).replace('#', ''); if (h.length === 3) h = h.split('').map(function(c){return c+c;}).join('');
  var n = parseInt(h, 16); if (isNaN(n)) return;
  RGB = ((n>>16)&255) + ',' + ((n>>8)&255) + ',' + (n&255);
  document.documentElement.style.setProperty('--cor', '#' + h);
  document.documentElement.style.setProperty('--cor-a', 'rgba(' + RGB + ',.55)');
}
// encaixa o alerta em telas estreitas (vertical)
function encaixar(){ var c = document.getElementById('cena'); var s = Math.min(1, innerWidth * .96 / 1180, innerHeight * .9 / 300); c.style.transform = 'translateX(-50%) scale(' + s + ')'; }
addEventListener('resize', encaixar);
// efeitos na tela: onda de hexágonos + faíscas
var FX = (function(){
  var c = document.getElementById('fx'), x = c.getContext('2d'), W, H, ondas = [], faiscas = [], rodando = false;
  function tam(){ W = c.width = innerWidth; H = c.height = innerHeight; }
  tam(); addEventListener('resize', tam);
  function centro(){ var r = document.querySelector('.radar').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }
  function hex(px, py, r){ x.beginPath(); for (var k = 0; k < 6; k++){ var a = Math.PI / 3 * k + Math.PI / 6; x.lineTo(px + r * Math.cos(a), py + r * Math.sin(a)); } x.closePath(); }
  function quadro(){
    x.clearRect(0, 0, W, H);
    var agora = performance.now(), r = 30, dx = r * 1.732, dy = r * 1.5;
    ondas = ondas.filter(function(o){ return agora - o.t < o.dur; });
    ondas.forEach(function(o){
      var p = (agora - o.t) / o.dur, R = p * o.max, faixa = 110, al = (1 - p) * o.forca;
      x.lineWidth = 2;
      var r0 = Math.max(0, Math.floor((o.y - R - faixa) / dy)), r1 = Math.ceil((o.y + R + faixa) / dy);
      for (var row = r0; row <= r1; row++) for (var col = Math.max(0, Math.floor((o.x - R - faixa) / dx)); col <= Math.ceil((o.x + R + faixa) / dx); col++){
        var px = col * dx + (row % 2 ? dx / 2 : 0), py = row * dy, d = Math.hypot(px - o.x, py - o.y), q = 1 - Math.abs(d - R) / faixa;
        if (q <= 0) continue;
        x.strokeStyle = 'rgba(' + RGB + ',' + (al * q).toFixed(3) + ')'; hex(px, py, r * .9); x.stroke();
        if (q > .85 && ((row * 7 + col * 13) % 5 === 0)){ x.fillStyle = 'rgba(' + RGB + ',' + (al * q * .5).toFixed(3) + ')'; hex(px, py, r * .5); x.fill(); }
      }
    });
    faiscas = faiscas.filter(function(f){ return f.v > 0; });
    faiscas.forEach(function(f){
      f.x += f.vx; f.y += f.vy; f.vx *= .96; f.vy *= .96; f.v -= .018;
      x.strokeStyle = 'rgba(' + RGB + ',' + Math.max(0, f.v).toFixed(3) + ')'; x.lineWidth = 3;
      x.beginPath(); x.moveTo(f.x, f.y); x.lineTo(f.x - f.vx * 3, f.y - f.vy * 3); x.stroke();
    });
    if (ondas.length || faiscas.length) requestAnimationFrame(quadro); else { rodando = false; x.clearRect(0, 0, W, H); }
  }
  return function(epico, forca){
    forca = forca || 1; var cc = centro(), base = performance.now();
    ondas.push({x: cc[0], y: cc[1], t: base, dur: 1500, max: Math.hypot(W, H) * .7, forca: .8});
    for (var w = 1; w < Math.min(forca, 4); w++) ondas.push({x: cc[0], y: cc[1], t: base + 300 * w, dur: 1500, max: Math.hypot(W, H) * (.7 + .1 * w), forca: .6});
    if (epico){ ondas.push({x: cc[0], y: cc[1], t: base + 450, dur: 1800, max: Math.hypot(W, H), forca: 1}); ondas.push({x: cc[0], y: cc[1], t: base + 1000, dur: 1800, max: Math.hypot(W, H), forca: .7}); }
    for (var i = 0; i < (epico ? 70 : 24 + 10 * forca); i++){ var a = Math.random() * Math.PI * 2, v = 6 + Math.random() * (epico ? 16 : 10); faiscas.push({x: cc[0], y: cc[1], vx: Math.cos(a) * v, vy: Math.sin(a) * v, v: 1}); }
    if (!rodando){ rodando = true; requestAnimationFrame(quadro); }
  };
})();
function dinheiro(v, moeda){ try { return new Intl.NumberFormat('pt-BR', {style: 'currency', currency: moeda || 'BRL'}).format(Number(v)); } catch (e) { return 'R$ ' + v; } }
function esc(s){ return String(s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function valorHTML(q, modo, moeda){ return '<span class="valor" data-v="' + q + '" data-m="' + modo + '" data-c="' + (moeda || 'BRL') + '">' + (modo === 'moeda' ? dinheiro(0, moeda) : '0') + '</span>'; }
var TIPOS = {
  seguidor:      {txt:'Novo seguidor',      palavra:'SEGUIDOR',  icone:'seguidor', fonte:'TWITCH'},
  sub:           {txt:'Novo sub',           palavra:'INSCRITO',  icone:'inscrito', fonte:'TWITCH'},
  resub:         {txt:'Renovou o sub',      palavra:'RESUB',     icone:'resub',    fonte:'TWITCH'},
  presente:      {txt:'Ganhou um sub',      palavra:'PRESENTE',  icone:'presente', fonte:'TWITCH'},
  chuva:         {txt:'Chuva de subs',      palavra:'PRESENTES', icone:'presente', fonte:'TWITCH'},
  bits:          {txt:'Bits',               palavra:'BITS',      icone:'bits',     fonte:'TWITCH'},
  raid:          {txt:'Raid chegando',      palavra:'RAID',      icone:'raid',     fonte:'TWITCH'},
  ytinscrito:    {txt:'Novo inscrito',      palavra:'INSCRITO',  icone:'sino',     fonte:'YOUTUBE'},
  membro:        {txt:'Novo membro',        palavra:'MEMBRO',    icone:'membro',   fonte:'YOUTUBE'},
  membropresente:{txt:'Presenteou membros', palavra:'PRESENTE',  icone:'presente', fonte:'YOUTUBE'},
  superchat:     {txt:'Super Chat',         palavra:'SUPERCHAT', icone:'superchat',fonte:'YOUTUBE'},
  sticker:       {txt:'Super Sticker',      palavra:'STICKER',   icone:'sticker',  fonte:'YOUTUBE'},
  doacao:        {txt:'Doação',             palavra:'DOAÇÃO',    icone:'doacao',   fonte:'DOAÇÃO'}
};
function nivelBits(q){
  var lim = [1, Number(campo('bitsN2', 100)), Number(campo('bitsN3', 1000)), Number(campo('bitsN4', 5000)), Number(campo('bitsN5', 10000))], n = 1;
  for (var k = 1; k < 5; k++) if (q >= lim[k]) n = k + 1; return n;
}
var CORES_BITS = {1:'#979797', 2:'#9c3ee8', 3:'#1db2a5', 4:'#0099fe', 5:'#f43021'};
var ICONES_BITS = {1:'bits1', 2:'bits', 3:'bits3', 4:'bits4', 5:'bits5'};
var TXT_BITS = {1:'Bits', 2:'Bits', 3:'Chuva de bits', 4:'Tempestade de bits', 5:'Bits lendários'};
function limparCheer(m){ return String(m || '').replace(/\b[A-Za-z]+\d+\b/g, '').replace(/\s{2,}/g, ' ').trim(); }
function nivel(t){ t = String(t || '').toLowerCase(); return t === '1000' ? 'TIER 1' : t === '2000' ? 'TIER 2' : t === '3000' ? 'TIER 3' : t === 'prime' ? 'PRIME' : (t && isNaN(Number(t)) ? t.toUpperCase() : ''); }
function classificar(listener, ev, plat){
  var yt = plat === 'youtube';
  switch (listener){
    case 'follower-latest': return yt ? 'ytinscrito' : 'seguidor';
    case 'subscriber-latest':
      if (yt) return 'ytinscrito';
      if (ev.bulkGifted) return 'chuva';
      if (ev.isCommunityGift || ev.playedAsCommunityGift) return null;   // já mostrado na chuva
      if (ev.gifted) return 'presente';
      return Number(ev.amount || 1) > 1 ? 'resub' : 'sub';
    case 'sponsor-latest':
    case 'member-latest':
      if (ev.bulkGifted) return 'membropresente';
      if (ev.isCommunityGift || ev.playedAsCommunityGift) return null;
      if (ev.gifted) return 'membropresente';
      return 'membro';
    case 'superchat-latest': return (ev.type === 'sticker' || ev.sticker || ev.isSticker) ? 'sticker' : 'superchat';
    case 'supersticker-latest': case 'sticker-latest': return 'sticker';
    case 'cheer-latest': return 'bits';
    case 'raid-latest': return 'raid';
    case 'tip-latest': return 'doacao';
  }
  return null;
}
function montar(listener, ev, platForcada){
  var plat = platForcada || String(campo('plataforma', 'twitch'));
  var id = classificar(listener, ev, plat); if (!id || !ligado('lig_' + id)) return null;
  var T = TIPOS[id], q = Number(ev.amount || 0), bruta = id === 'bits' ? limparCheer(ev.message) : String(ev.message || ''), msg = (bruta && ligado('mostrarMsg')) ? esc(bruta) : '';
  var nome = ev.name || ev.displayName || ev.username || 'Alguém', tier = nivel(ev.tier), partes = [];
  var eV = Number(campo('epicoValor', 50)), eBits = Number(campo('epicoBits', 5000)), eSubs = Number(campo('epicoSubs', 10)), eRaid = Number(campo('epicoRaid', 20)), eMeses = Number(campo('epicoMeses', 12));
  var al = {id: id, nome: nome, tipo: campo('txt_' + id, T.txt), palavra: T.palavra, icone: T.icone, fonte: T.fonte, epico: false, cor: '', forca: 1, msgBruta: bruta, tierBruto: ev.tier, de: ev.sender || '', valor: q, moeda: ev.currency || ev.userCurrency || 'BRL'};
  switch (id){
    case 'seguidor': case 'ytinscrito': partes.push('Bem-vindo ao canal'); break;
    case 'sub': if (tier) partes.push('<b>' + tier + '</b>'); break;
    case 'resub': partes.push(valorHTML(q, 'num') + ' <b>meses de apoio</b>'); if (tier) partes.push('<b>' + tier + '</b>'); al.epico = q >= eMeses; break;
    case 'presente': if (ev.sender) partes.push('Presente de <b>' + esc(ev.sender) + '</b>'); if (tier) partes.push('<b>' + tier + '</b>'); break;
    case 'chuva': partes.push(valorHTML(q, 'num') + ' <b>subs de presente</b>'); al.epico = q >= eSubs; break;
    case 'bits':
      var nb = nivelBits(q); al.nivel = nb; al.icone = ICONES_BITS[nb]; al.forca = nb;
      al.tipo = campo('txtBits' + nb, TXT_BITS[nb]);
      if (ligado('bitsCores')) al.cor = campo('corBits' + nb, CORES_BITS[nb]);
      al.somNivel = campo('somBits' + nb, '');
      partes.push(valorHTML(q, 'num') + ' <b>bits</b>'); al.epico = nb >= 5 || q >= eBits; break;
    case 'raid': partes.push('chegando com ' + valorHTML(q, 'num') + ' <b>pessoas</b>'); al.epico = q >= eRaid; break;
    case 'membro': if (tier) partes.push('<b>' + tier + '</b>'); if (q > 1) partes.push(valorHTML(q, 'num') + ' <b>meses de membro</b>'); al.epico = q >= eMeses; break;
    case 'membropresente': if (ev.bulkGifted || q > 1){ partes.push(valorHTML(q || 1, 'num') + ' <b>assinaturas de presente</b>'); al.epico = q >= eSubs; } else if (ev.sender) { al.tipo = campo('txt_membropresente', 'Ganhou membro'); partes.push('Presente de <b>' + esc(ev.sender) + '</b>'); } break;
    case 'superchat': case 'sticker': case 'doacao': partes.push(valorHTML(q, 'moeda', ev.currency || ev.userCurrency)); al.epico = q >= eV; break;
  }
  if (msg && id !== 'raid') partes.push(msg);
  al.extra = partes.join(' · ');
  return al;
}
function decodificar(el, texto, dur){
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&@', ini = performance.now();
  (function passo(){
    var p = Math.min(1, (performance.now() - ini) / dur), n = Math.floor(texto.length * p), s = texto.slice(0, n);
    for (var i = n; i < texto.length; i++) s += texto[i] === ' ' ? ' ' : chars[Math.floor(Math.random() * chars.length)];
    el.textContent = s; if (p < 1) requestAnimationFrame(passo);
  })();
}
function contar(){
  document.querySelectorAll('#extra .valor').forEach(function(v){
    var alvo = Number(v.dataset.v), modo = v.dataset.m, moeda = v.dataset.c, ini = performance.now(), dur = 1300;
    (function passo(){
      var p = Math.min(1, (performance.now() - ini) / dur), e = 1 - Math.pow(1 - p, 3), atual = alvo * e;
      v.textContent = modo === 'moeda' ? dinheiro(atual, moeda) : Math.round(atual).toLocaleString('pt-BR');
      if (p < 1) requestAnimationFrame(passo);
    })();
  });
}
function tocar(epico, id, somNivel){
  var url = (epico && campo('somEpico', '')) || (somNivel || '') || campo('som_' + id, '') || campo('som', ''); if (!url) return;
  try { var a = new Audio(url); a.volume = Math.max(0, Math.min(1, Number(campo('volume', 50)) / 100)); a.play().catch(function(){}); } catch (e) {}
}
// leitura da mensagem (TTS)
var falando = false;
function textoTTS(al){
  if (!LER_MENSAGEM || !ligado('ttsLigado') || !al.msgBruta) return '';
  var tipos = {doacao: 'ttsDoacao', bits: 'ttsBits', superchat: 'ttsSuperchat', resub: 'ttsResub', membro: 'ttsMembro', sub: 'ttsResub'};
  if (!tipos[al.id] || !ligado(tipos[al.id])) return '';
  if ((al.id === 'doacao' || al.id === 'superchat') && al.valor < Number(campo('ttsMinValor', 5))) return '';
  if (al.id === 'bits' && al.valor < Number(campo('ttsMinBits', 100))) return '';
  var m = al.msgBruta.replace(/https?:\/\/\S+/gi, '').replace(/(.)\1{4,}/g, '$1$1$1');
  String(campo('ttsBloqueio', '')).split(',').map(function(w){ return w.trim(); }).filter(Boolean).forEach(function(w){
    m = m.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ''); });
  m = m.replace(/\s{2,}/g, ' ').trim().slice(0, Number(campo('ttsMax', 200))); if (!m) return '';
  return campo('ttsFormato', 'nome') === 'nome' ? al.nome + ' disse: ' + m : m;
}
function anuncio(al){
  if (!ANUNCIAR) return '';
  var n = al.nome, q = al.valor, t = String(al.tierBruto || '').toLowerCase();
  var tier = t === 'prime' ? ' com Prime' : t === '2000' ? ' no Nível 2' : t === '3000' ? ' no Nível 3' : t === '1000' ? ' no Nível 1' : '';
  switch (al.id){
    case 'sub': return n + ' se inscreveu' + tier + '.';
    case 'resub': return n + ' se inscreveu' + tier + '. Inscrito há ' + q + ' meses!';
    case 'presente': return al.de ? al.de + ' deu uma inscrição de presente' + tier.replace(' com Prime', '') + ' para ' + n + '.' : n + ' ganhou uma inscrição de presente.';
    case 'chuva': return n + ' está presenteando ' + q + (q == 1 ? ' inscrição' : ' inscrições') + ' para a comunidade!';
  }
  return '';
}
function falar(texto, fim){
  falando = true; var acabou = false;
  function terminar(){ if (acabou) return; acabou = true; falando = false; if (fim) fim(); }
  var vol = Math.max(0, Math.min(1, Number(campo('ttsVolume', 70)) / 100));
  function navegador(){
    try { if (!window.speechSynthesis) return terminar();
      var u = new SpeechSynthesisUtterance(texto); u.lang = 'pt-BR'; u.volume = vol; u.rate = 1.05;
      u.onend = terminar; u.onerror = terminar; speechSynthesis.speak(u);
      setTimeout(terminar, 30000);
    } catch (e) { terminar(); }
  }
  try {
    var a = new Audio('https://api.streamelements.com/kappa/v2/speech?voice=' + encodeURIComponent(campo('ttsVoz', VOZ)) + '&text=' + encodeURIComponent(texto));
    a.volume = vol; a.onended = terminar; a.onerror = navegador;
    a.play().catch(navegador); setTimeout(terminar, 30000);
  } catch (e) { navegador(); }
}
function proximo(){
  if (ocupado || !fila.length) return;
  ocupado = true; encaixar();
  var al = fila.shift(), el = document.getElementById('alerta');
  aplicarCor(al.cor || null);
  var dur = (Math.max(4, Number(campo('duracao', 8))) + (al.epico ? 4 : 0)) * 1000;
  var agora = new Date(), hh = ('0' + agora.getHours()).slice(-2) + ':' + ('0' + agora.getMinutes()).slice(-2);
  contador++;
  document.getElementById('tipo').textContent = al.tipo;
  document.getElementById('palavra').textContent = al.palavra;
  document.getElementById('dados').textContent = al.fonte + ' · #' + ('000' + contador).slice(-4) + ' · ' + hh;
  document.getElementById('extra').innerHTML = al.extra;
  document.getElementById('icone').innerHTML = ICONES[al.icone] || '';
  document.getElementById('logo').style.display = ligado('mostrarLogo') ? '' : 'none';
  var nomeEl = document.getElementById('nome'); nomeEl.textContent = '';
  var b = document.getElementById('barra'); b.style.transition = 'none'; b.style.transform = 'scaleX(1)';
  el.classList.remove('sai', 'on', 'epico'); void el.offsetWidth;
  if (al.epico) el.classList.add('epico');
  el.classList.add('on'); tocar(al.epico, al.id, al.somNivel); FX(al.epico, al.forca);
  var tts = [anuncio(al), textoTTS(al)].filter(Boolean).join(' '); if (tts) setTimeout(function(){ falar(tts); }, 1500);
  setTimeout(function(){ decodificar(nomeEl, String(al.nome).toUpperCase(), 650); }, 620);
  setTimeout(contar, 1150);
  setTimeout(function(){ b.style.transition = 'transform ' + (dur - 1200) + 'ms linear'; b.style.transform = 'scaleX(0)'; }, 900);
  function fechar(){
    if (falando) return setTimeout(fechar, 300);
    el.classList.remove('on'); el.classList.add('sai');
    setTimeout(function(){ el.classList.remove('sai', 'epico'); aplicarCor(); ocupado = false; setTimeout(proximo, 500); }, 700);
  }
  setTimeout(fechar, dur);
}
function receber(listener, ev, plat){ var al = montar(listener, ev || {}, plat); if (al){ fila.push(al); proximo(); } }
window.addEventListener('onWidgetLoad', function(obj){ var fd = (obj.detail && obj.detail.fieldData) || {}; for (var k in F) fd[k] = F[k]; F = fd; aplicarCor(); encaixar(); });   // não apaga os ajustes do topo (antes apagava e ligava a leitura em inglês)
window.addEventListener('onEventReceived', function(obj){ if (window.__alertbox) return; if (obj.detail) receber(obj.detail.listener, obj.detail.event); });   // no AlertBox o alerta já veio pronto: não repete (antes repetia e lia a mensagem em inglês)
aplicarCor(); encaixar();

(function(){
  function d(id){ var e = document.getElementById(id); var v = e ? e.textContent.trim() : ''; return /^\{\{.*\}\}$/.test(v) ? '' : v; }
  var dur = parseFloat(d('d-dur')) || 8;
  F = {cor: COR, duracao: Math.max(4, dur - 0.9), som: d('d-audio'), volume: Math.round((parseFloat(d('d-avol')) || 0.5) * 100),
       ttsLigado: false, mostrarMsg: true, mostrarLogo: MOSTRAR_LOGO, epicoValor: EPICO_VALOR, epicoSubs: EPICO_SUBS, epicoRaid: EPICO_RAID, epicoMeses: EPICO_MESES};
  if (d('d-avol') === '0') F.volume = 0;
  if (TEXTO) F['txt_' + TIPO] = TEXTO;
  aplicarCor(); encaixar();
  var ev = {name: d('d-name') || 'Alguém', amount: Number(d('d-amount')) || 0, tier: d('d-tier'), sender: d('d-sender'),
            currency: d('d-cur') || 'BRL', message: d('d-msg')};
  var mapa = {
    seguidor: ['follower-latest', {}, 'twitch'],
    sub: ['subscriber-latest', {gifted: !!ev.sender}, 'twitch'],
    chuva: ['subscriber-latest', {bulkGifted: true}, 'twitch'],
    bits: ['cheer-latest', {}, 'twitch'],
    raid: ['raid-latest', {}, 'twitch'],
    doacao: ['tip-latest', {}, 'twitch'],
    ytinscrito: ['follower-latest', {}, 'youtube'],
    membro: ['sponsor-latest', {}, 'youtube'],
    membropresente: ['sponsor-latest', {bulkGifted: !ev.sender, gifted: !!ev.sender}, 'youtube'],
    superchat: ['superchat-latest', {}, 'youtube'],
    sticker: ['superchat-latest', {type: 'sticker'}, 'youtube']
  };
  window.__alertbox = true;
  var m = mapa[TIPO] || mapa.seguidor;
  for (var k in m[1]) ev[k] = m[1][k];
  receber(m[0], ev, m[2]);
})();
