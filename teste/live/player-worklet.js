/**
 * AudioWorklet do alto-falante.
 * Recebe PCM 16-bit 24 kHz (o áudio do Gemini), guarda num buffer circular e
 * toca na taxa do navegador com interpolação linear.
 *
 * Mensagens aceitas pela porta:
 *   ArrayBuffer         -> áudio novo para a fila
 *   { type: "clear" }   -> barge-in: joga fora tudo o que ainda não tocou
 * Mensagens enviadas:
 *   { type: "playing" } / { type: "idle" } quando o estado muda
 */
const TAXA_ENTRADA = 24000;
const CAPACIDADE = TAXA_ENTRADA * 120; // 2 minutos de áudio
// Reserva antes de tocar (não picota quando a voz chega no limite da velocidade da fala).
// Se engasgar no meio de uma frase, a reserva cresce sozinha (até +0,35 s); frases sem engasgo vão diminuindo de volta.
const COLCHAO_S = 0.15, ESPERA_S = 0.2;        // começo de frase: junta 150 ms (espera no máximo 200 ms); se engasgar, a reserva cresce sozinha
const COLCHAO_MEIO_S = 0.35, ESPERA_MEIO_S = 0.45;   // buraco no meio da frase: junta mais antes de voltar
const EXTRA_MAX = 0.35;

class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CAPACIDADE);
    this.escrita = 0; // total de amostras escritas (contador absoluto)
    this.leitura = 0; // posição de leitura (fracionária, absoluta)
    this.passo = TAXA_ENTRADA / sampleRate;
    this.tocando = false;
    this.esperandoDesde = -1;  // tempo (s) em que chegou áudio com o alto-falante parado
    this.extra = 0;            // reserva a mais aprendida (s), depois de engasgos
    this.engasgouNaFrase = false;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d instanceof ArrayBuffer) this.empilhar(new Int16Array(d));
      else if (d && d.type === "clear") { this.leitura = this.escrita; this.esperandoDesde = -1; this.parouEm = -9; }
    };
  }

  empilhar(pcm) {
    for (let i = 0; i < pcm.length; i++) {
      this.buf[(this.escrita + i) % CAPACIDADE] = pcm[i] / 0x8000;
    }
    this.escrita += pcm.length;
    // se encher demais, descarta o mais antigo
    if (this.escrita - this.leitura > CAPACIDADE - 1) this.leitura = this.escrita - (CAPACIDADE - 1);
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    let tocou = false;
    const temAudio = this.escrita - this.leitura;
    if (!this.tocando && temAudio > 1) {                    // parado e chegou voz: espera o colchão encher
      if (this.esperandoDesde < 0) this.esperandoDesde = currentTime;
      const meio = currentTime - (this.parouEm || -9) < 1.2;   // parou faz pouco: é a mesma frase (foi engasgo)
      if (meio && this.esperandoDesde === currentTime && !this.engasgouNaFrase) { this.engasgouNaFrase = true; this.extra = Math.min(EXTRA_MAX, this.extra + 0.1); }
      if (!meio && this.esperandoDesde === currentTime) { if (!this.engasgouNaFrase) this.extra = Math.max(0, this.extra - 0.03); this.engasgouNaFrase = false; }
      const colchao = TAXA_ENTRADA * ((meio ? COLCHAO_MEIO_S : COLCHAO_S) + this.extra), espera = (meio ? ESPERA_MEIO_S : ESPERA_S) + this.extra;
      if (temAudio < colchao && currentTime - this.esperandoDesde < espera) { out.fill(0); for (let c = 1; c < outputs[0].length; c++) outputs[0][c].fill(0); return true; }
    }
    this.esperandoDesde = -1;
    for (let i = 0; i < out.length; i++) {
      if (this.leitura + 1 < this.escrita) {
        const base = Math.floor(this.leitura);
        const frac = this.leitura - base;
        const a = this.buf[base % CAPACIDADE];
        const b = this.buf[(base + 1) % CAPACIDADE];
        out[i] = a + (b - a) * frac;
        this.leitura += this.passo;
        tocou = true;
      } else {
        out[i] = 0;
      }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (tocou !== this.tocando) {
      this.tocando = tocou;
      if (!tocou) this.parouEm = currentTime;
      this.port.postMessage({ type: tocou ? "playing" : "idle" });
    }
    return true;
  }
}

registerProcessor("player-processor", PlayerProcessor);
