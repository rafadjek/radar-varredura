import { dormir } from "./chrome.mjs";
import { ErroBloqueio } from "./navegador.mjs";

export const COBERTURA_PARA_ENVIAR = 150;
export const ERROS_PARA_PAUSAR = 6;
const PAUSA_NORMAL = 5000;
const PAUSA_APOS_ERRO = 60000; // o erro agora é visto em segundos: sem esta pausa, o ritmo de acessos subiria nas falhas
const PAUSA_LONGA = 10 * 60000;
export const PASSADAS = 3; // a completa + 2 voltas só com os trechos que o Google recusou

// Rodízio (21/12/2026): desde 17/12 o Google recusa quase tudo (9 de 108 trechos em 21/12). Cada dia lê uma parte dos
// destinos, a mesma nas três origens, porque o Worker monta o SAO com leituras do mesmo dia.
export const PARTES_DO_RODIZIO = 3;
export function destinosDoDia(destinos, data, partes = PARTES_DO_RODIZIO) {
  const dia = Math.floor(data.getTime() / 86400000);
  return destinos.filter((_, i) => i % partes === dia % partes);
}

// Destinos que valem uma rodada nova numa máquina nova: só quando o Google recusou a máquina (menos da metade dos
// trechos lidos; GRU leu 0/36 em 05/12/2026 e 1/36 em 07/12, e a releitura em outra máquina leu 36 e 33). Poucas falhas
// ficam para as voltas da própria rodada. Devolve os destinos com algum sentido sem leitura ([] = não precisa).
export function destinosParaReler({ origem, destinos, enviados }) {
  const alvo = destinos.filter((d) => d !== origem);
  if (!alvo.length || enviados.length >= alvo.length) return [];
  const lidos = new Set(enviados);
  return alvo.filter((d) => !lidos.has(`${d}/ida`) || !lidos.has(`${d}/volta`));
}

// Varre os dois sentidos de cada destino e devolve quantas leituras foram enviadas.
// "Algo deu errado" costuma vir em rajadas: o trecho vai para o fim da fila e ganha até 2 voltas, cada uma depois de
// 10 min (com 1 volta só, em 03/12/2026 GRU ficou em 30/36; a maior parte das recusas passa na volta seguinte).
// Trecho que leu parte e tomou o erro também volta (SSA>GRU com 88 dias em 03/12). 6 erros seguidos = pausa de 10 min;
// mais 6 sem nenhuma leitura no meio = para a origem. Captcha (ErroBloqueio) para na hora. O que não foi lido mantém o
// dado anterior no Worker.
export async function varrerSalvas({ origem, destinos, ler, enviar, log = () => {}, esperar = dormir }) {
  const trechos = destinos.filter((d) => d !== origem).flatMap((destino) => ["ida", "volta"].map((sentido) => ({ destino, sentido })));
  let adiados = [];
  let ok = 0;
  let seguidos = 0;

  // Devolve false quando a origem deve parar (erros demais mesmo depois da pausa).
  async function passada(fila, volta) {
    const ultima = volta === PASSADAS - 1;
    for (const [i, trecho] of fila.entries()) {
      const { destino, sentido } = trecho;
      const [de, para] = sentido === "ida" ? [origem, destino] : [destino, origem];
      let erro = false;
      try {
        const r = await ler(de, para, { tentativas: volta ? 1 : 2, pararNoErro: true });
        erro = r.motivo === "erro_google";
        if (r.cobertura >= COBERTURA_PARA_ENVIAR) { await enviar(destino, sentido, r); ok++; }
        else if (erro && !ultima) { adiados.push(trecho); log(`${de}>${para}: fica para o fim da fila`); }
        else log(`${de}>${para}: cobertura baixa (${r.cobertura}), mantém o dado anterior`);
      } catch (e) {
        if (e instanceof ErroBloqueio) { log(`${de}>${para}: ${e.message}, parando; ${ok} leituras enviadas`); throw e; }
        log(`${origem}/${destino} ${sentido}: ${e.message}`);
      }
      seguidos = erro ? seguidos + 1 : 0;
      if (seguidos >= ERROS_PARA_PAUSAR * 2) {
        log(`${seguidos} erros seguidos do Google mesmo depois da pausa: parando; ${fila.length - i - 1} trechos desta passada nem foram tentados`);
        return false;
      }
      if (i === fila.length - 1) break;
      if (seguidos === ERROS_PARA_PAUSAR) { log(`${seguidos} erros seguidos do Google: pausa de 10 min`); await esperar(PAUSA_LONGA); }
      else await esperar(erro ? PAUSA_APOS_ERRO : PAUSA_NORMAL);
    }
    return true;
  }

  let fila = trechos;
  for (let volta = 0; volta < PASSADAS && fila.length; volta++) {
    if (volta) { log(`volta ${volta}: ${fila.length} trechos, depois de 10 min`); await esperar(PAUSA_LONGA); }
    adiados = [];
    if (!(await passada(fila, volta))) break;
    fila = adiados;
  }
  log(`salvas ${origem}: ${ok} leituras enviadas de ${trechos.length}`);
  // Alerta visível na página da execução: sem ele, uma origem pela metade parece normal (verde).
  if (ok < trechos.length * 0.8) console.log(`::warning::${origem}: só ${ok} de ${trechos.length} trechos foram atualizados`);
  return ok;
}
