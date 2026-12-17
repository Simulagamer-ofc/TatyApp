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
const COLCHAO = TAXA_ENTRADA * 0.12;    // junta 120 ms antes de começar (e depois de um buraco da rede) pra não picotar
const ESPERA_MAX = 0.15;               // ... mas não espera mais que 150 ms (o fim da frase pode ser curtinho)
const COLCHAO_MEIO = TAXA_ENTRADA * 0.22, ESPERA_MEIO = 0.3;   // buraco no meio da frase: junta mais antes de voltar, pra não picotar de novo

class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(CAPACIDADE);
    this.escrita = 0; // total de amostras escritas (contador absoluto)
    this.leitura = 0; // posição de leitura (fracionária, absoluta)
    this.passo = TAXA_ENTRADA / sampleRate;
    this.tocando = false;
    this.esperandoDesde = -1;  // tempo (s) em que chegou áudio com o alto-falante parado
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
      const meio = currentTime - (this.parouEm || -9) < 1.2;   // parou faz pouco: é a mesma frase
      if (temAudio < (meio ? COLCHAO_MEIO : COLCHAO) && currentTime - this.esperandoDesde < (meio ? ESPERA_MEIO : ESPERA_MAX)) { out.fill(0); for (let c = 1; c < outputs[0].length; c++) outputs[0][c].fill(0); return true; }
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
