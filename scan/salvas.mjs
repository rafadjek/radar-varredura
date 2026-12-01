import { dormir } from "./chrome.mjs";
import { ErroBloqueio } from "./navegador.mjs";

export const COBERTURA_PARA_ENVIAR = 150;
export const ERROS_PARA_PAUSAR = 6;
const PAUSA_NORMAL = 5000;
const PAUSA_APOS_ERRO = 60000; // o erro agora é visto em segundos: sem esta pausa, o ritmo de acessos subiria nas falhas
const PAUSA_LONGA = 10 * 60000;

// Varre os dois sentidos de cada destino e devolve quantas leituras foram enviadas.
// "Algo deu errado" costuma vir em sequência: o trecho vai para o fim da fila e é lido mais uma vez (no máximo 2
// acessos por trecho, como antes). 6 erros seguidos = pausa de 10 min; mais 6 sem nenhuma leitura no meio = para a
// origem. Captcha (ErroBloqueio) para na hora. O que não foi lido mantém o dado anterior no Worker.
export async function varrerSalvas({ origem, destinos, ler, enviar, log = () => {}, esperar = dormir }) {
  const trechos = destinos.filter((d) => d !== origem).flatMap((destino) => ["ida", "volta"].map((sentido) => ({ destino, sentido })));
  const adiados = [];
  let ok = 0;
  let seguidos = 0;

  // Devolve false quando a origem deve parar (erros demais mesmo depois da pausa).
  async function passada(fila, segunda) {
    for (const [i, trecho] of fila.entries()) {
      const { destino, sentido } = trecho;
      const [de, para] = sentido === "ida" ? [origem, destino] : [destino, origem];
      let erro = false;
      try {
        const r = await ler(de, para, { tentativas: segunda ? 1 : 2, pararNoErro: true });
        erro = r.motivo === "erro_google";
        if (r.cobertura >= COBERTURA_PARA_ENVIAR) { await enviar(destino, sentido, r); ok++; }
        else if (erro && !segunda && r.feitas === 1) { adiados.push(trecho); log(`${de}>${para}: fica para o fim da fila`); }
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

  if ((await passada(trechos, false)) && adiados.length) {
    log(`segunda passada: ${adiados.length} trechos, depois de 10 min`);
    await esperar(PAUSA_LONGA);
    await passada(adiados, true);
  }
  log(`salvas ${origem}: ${ok} leituras enviadas de ${trechos.length}`);
  // Alerta visível na página da execução: sem ele, uma origem pela metade parece normal (verde).
  if (ok < trechos.length * 0.8) console.log(`::warning::${origem}: só ${ok} de ${trechos.length} trechos foram atualizados`);
  return ok;
}
