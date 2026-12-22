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
    this.parado = false; this.port.onmessage = (e) => { if (e.data === 'parar') this.parado = true; };   // microfone solto: este processador encerra de vez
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
    this.tabela();
  }

  // Tabela do filtro calculada UMA vez (não faz conta de seno/cosseno durante o áudio):
  // FASES posições fracionárias × 2·MEIO pontos, já com ganho 1. Cada amostra de saída = 32 multiplicações.
  tabela() {
    const FASES = 256, N = 2 * MEIO, fc2 = 2 * this.fc, t = new Float32Array(FASES * N);
    for (let f = 0; f < FASES; f++) {
      const frac = f / FASES; let soma = 0;
      for (let j = 0; j < N; j++) {
        const x = (j - MEIO + 1) - frac;                         // distância do ponto até a posição desejada
        const sinc = x === 0 ? fc2 : Math.sin(Math.PI * fc2 * x) / (Math.PI * x);
        const u = (x + MEIO) / (2 * MEIO);
        const jan = u <= 0 || u >= 1 ? 0 : 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
        t[f * N + j] = sinc * jan; soma += sinc * jan;
      }
      for (let j = 0; j < N; j++) t[f * N + j] /= soma || 1;
    }
    this.FASES = FASES; this.N = N; this.tab = t;
  }

  amostra(p) {
    const base = Math.floor(p), f = Math.min(this.FASES - 1, Math.round((p - base) * this.FASES)), N = this.N, o = f * N, h = this.hist, m = this.TAM - 1, t = this.tab;
    let acc = 0, k = base - MEIO + 1;
    for (let j = 0; j < N; j++, k++) acc += t[o + j] * h[k & m];
    return acc;
  }

  process(inputs) {
    if (this.parado) return false;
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
