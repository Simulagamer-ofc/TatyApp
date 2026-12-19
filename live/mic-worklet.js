/**
 * AudioWorklet do microfone.
 * Recebe o áudio na taxa nativa do navegador (44,1/48 kHz), converte para
 * PCM 16-bit 16 kHz mono e manda blocos de 40 ms para a página.
 *
 * A reamostragem usa um filtro passa-baixa de verdade (sinc com janela Blackman,
 * corte em ~7 kHz) avaliado na posição exata de cada amostra de saída: funciona com
 * qualquer taxa de entrada (inclusive 44,1 kHz, que não é múltiplo de 16 kHz),
 * sem "embolar" a voz nem criar chiado de aliasing — o reconhecimento entende melhor.
 */
const TAXA_SAIDA = 16000;
const AMOSTRAS_POR_BLOCO = 640; // 40 ms a 16 kHz
const MEIO = 16;                // pontos de cada lado do filtro (33 no total)
const CORTE = 7000;             // Hz

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.razao = sampleRate / TAXA_SAIDA;      // ex.: 48000/16000 = 3 ; 44100/16000 = 2,756
    this.fc = CORTE / sampleRate;              // corte normalizado (ciclos por amostra de entrada)
    this.TAM = 8192;                           // histórico circular das amostras de entrada
    this.hist = new Float32Array(this.TAM);
    this.total = 0;                            // quantas amostras de entrada já chegaram
    this.prox = MEIO;                          // posição (em amostras de entrada) da próxima amostra de saída
    this.saida = new Int16Array(AMOSTRAS_POR_BLOCO);
    this.n = 0;
    this.energia = 0;
    this.nEnergia = 0;
  }

  amostra(p) {
    // filtro centrado na posição fracionária p: soma das entradas vizinhas × sinc com janela
    const base = Math.floor(p), fc2 = 2 * this.fc;
    let acc = 0, soma = 0;
    for (let k = base - MEIO + 1; k <= base + MEIO; k++) {
      const x = k - p;                                       // distância (pode ser fracionária)
      const sinc = x === 0 ? fc2 : Math.sin(Math.PI * fc2 * x) / (Math.PI * x);
      const t = (x + MEIO) / (2 * MEIO);                     // 0..1 dentro da janela
      const jan = t <= 0 || t >= 1 ? 0 : 0.42 - 0.5 * Math.cos(2 * Math.PI * t) + 0.08 * Math.cos(4 * Math.PI * t);
      const h = sinc * jan;
      acc += h * this.hist[k & (this.TAM - 1)];
      soma += h;
    }
    return soma ? acc / soma : 0;                            // ganho 1 (normalizado)
  }

  process(inputs) {
    const canal = inputs[0] && inputs[0][0];
    if (!canal) return true;
    for (let i = 0; i < canal.length; i++) {
      const s = canal[i];
      this.hist[this.total & (this.TAM - 1)] = s;
      this.total++;
      this.energia += s * s; this.nEnergia++;
      // dá pra calcular a saída quando já chegaram as amostras "da frente" do filtro
      while (this.prox + MEIO < this.total) {
        const v = Math.max(-1, Math.min(1, this.amostra(this.prox)));
        this.saida[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        this.prox += this.razao;
        if (this.n === AMOSTRAS_POR_BLOCO) {
          const rms = Math.sqrt(this.energia / Math.max(1, this.nEnergia));
          const bloco = this.saida.slice(0).buffer;
          this.port.postMessage({ pcm: bloco, rms }, [bloco]);
          this.n = 0; this.energia = 0; this.nEnergia = 0;
        }
      }
    }
    // evita que os números cresçam para sempre (mantém a mesma posição no histórico circular)
    if (this.total > 1e7) {
      const desloca = Math.floor((this.total - this.TAM) / this.TAM) * this.TAM;
      this.total -= desloca; this.prox -= desloca;
    }
    return true;
  }
}

registerProcessor("mic-processor", MicProcessor);
