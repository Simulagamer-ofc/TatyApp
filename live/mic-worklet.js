/**
 * AudioWorklet do microfone.
 * Recebe o áudio na taxa nativa do navegador (44.1/48 kHz), converte para
 * PCM 16-bit 16 kHz mono e manda blocos de ~40 ms para a página.
 *
 * A reamostragem usa média por janela (filtro "caixa"), que já serve de
 * anti-aliasing simples para voz.
 */
const TAXA_SAIDA = 16000;
const AMOSTRAS_POR_BLOCO = 640; // 40 ms a 16 kHz

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.razao = sampleRate / TAXA_SAIDA; // ex.: 48000/16000 = 3
    this.soma = 0;
    this.qtd = 0;
    this.pos = 0; // posição na entrada, em amostras de entrada
    this.limite = this.razao; // onde termina a janela da próxima amostra de saída
    this.saida = new Int16Array(AMOSTRAS_POR_BLOCO);
    this.n = 0;
    this.energia = 0;
  }

  process(inputs) {
    const canal = inputs[0] && inputs[0][0];
    if (!canal) return true;
    for (let i = 0; i < canal.length; i++) {
      const s = canal[i];
      this.soma += s;
      this.qtd++;
      this.energia += s * s;
      this.pos++;
      if (this.pos >= this.limite) {
        const media = this.soma / this.qtd;
        const v = Math.max(-1, Math.min(1, media));
        this.saida[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        this.soma = 0;
        this.qtd = 0;
        this.limite += this.razao;
        if (this.n === AMOSTRAS_POR_BLOCO) {
          const rms = Math.sqrt(this.energia / (AMOSTRAS_POR_BLOCO * this.razao));
          const bloco = this.saida.slice(0).buffer;
          this.port.postMessage({ pcm: bloco, rms }, [bloco]);
          this.n = 0;
          this.energia = 0;
        }
      }
    }
    // evita que os números cresçam para sempre
    if (this.pos > 1e7) {
      this.pos -= 1e7;
      this.limite -= 1e7;
    }
    return true;
  }
}

registerProcessor("mic-processor", MicProcessor);
