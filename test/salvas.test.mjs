import test from "node:test";
import assert from "node:assert/strict";
import { varrerSalvas, destinosDoDia, PARTES_DO_RODIZIO } from "../scan/salvas.mjs";
import { lerCalendario } from "../scan/calendario.mjs";
import { ErroBloqueio } from "../scan/navegador.mjs";

const boa = { cobertura: 330, motivo: null, feitas: 1, dias: {} };
const erro = { cobertura: 0, motivo: "erro_google", feitas: 1, dias: {} };
const destinos = (n) => Array.from({ length: n }, (_, i) => `D${String.fromCharCode(65 + i)}X`);

function rodar(n, responder) {
  const acessos = []; const enviados = []; const pausas = [];
  const r = varrerSalvas({
    origem: "SAO", destinos: destinos(n),
    ler: async (de, para, o) => { acessos.push({ rota: `${de}>${para}`, ...o }); return responder(acessos.length); },
    enviar: async (d, s) => { enviados.push(`${d}/${s}`); },
    esperar: async (ms) => { pausas.push(ms); },
  });
  return { r, acessos, enviados, pausas };
}

test("salvas: tudo bem = uma passada e nenhuma pausa longa", async () => {
  const x = rodar(3, () => boa);
  assert.equal(await x.r, 6);
  assert.equal(x.acessos.length, 6);
  assert.ok(x.pausas.every((p) => p === 5000));
});

test("salvas: trecho com erro do Google volta no fim, com uma tentativa só", async () => {
  const x = rodar(2, (n) => (n === 2 ? erro : boa));
  assert.equal(await x.r, 4);
  assert.deepEqual(x.acessos.map((a) => a.rota), ["SAO>DAX", "DAX>SAO", "SAO>DBX", "DBX>SAO", "DAX>SAO"]);
  assert.equal(x.acessos.at(-1).tentativas, 1);
  assert.ok(x.enviados.includes("DAX/volta"));
  assert.deepEqual(x.pausas, [5000, 60000, 5000, 600000]);
});

test("salvas: máquina toda ruim para em 12 acessos, com uma pausa longa e sem segunda passada", async () => {
  const x = rodar(18, () => erro);
  assert.equal(await x.r, 0);
  assert.equal(x.acessos.length, 12);
  assert.equal(x.pausas.filter((p) => p === 600000).length, 1);
});

test("salvas: uma leitura boa zera a contagem de erros", async () => {
  const x = rodar(10, (n) => (n !== 7 && n < 14 ? erro : boa));
  assert.equal(await x.r, 20);
});

test("salvas: trecho que leu parte e tomou o erro também volta para a fila (SSA>GRU em 03/12)", async () => {
  const x = rodar(1, (n) => (n === 1 ? { ...erro, cobertura: 88, feitas: 2 } : boa));
  assert.equal(await x.r, 2);
  assert.deepEqual(x.acessos.map((a) => a.rota), ["SAO>DAX", "DAX>SAO", "SAO>DAX"]);
});

test("salvas: recusado de novo ganha uma terceira volta; depois dela desiste", async () => {
  const x = rodar(1, (n) => (n <= 3 && n !== 2 ? erro : boa)); // SAO>DAX recusa na 1a e na 2a, passa na 3a
  assert.equal(await x.r, 2);
  assert.deepEqual(x.acessos.map((a) => a.rota), ["SAO>DAX", "DAX>SAO", "SAO>DAX", "SAO>DAX"]);
  assert.equal(x.pausas.filter((p) => p === 600000).length, 2);
  const y = rodar(1, (n) => (n === 2 ? boa : erro)); // recusa sempre: 3 acessos e para
  assert.equal(await y.r, 1);
  assert.equal(y.acessos.length, 4);
});

test("salvas: a contagem de erros continua da primeira para a segunda passada", async () => {
  // 6 leituras: 1 boa, 5 erros. A segunda passada chega ao 6o erro no primeiro acesso, faz uma pausa longa e segue.
  const x = rodar(3, (n) => (n === 1 ? boa : erro));
  assert.equal(await x.r, 1);
  // 2a volta: 6o erro no primeiro acesso (pausa longa), mais 4; 3a volta: 11o e 12o erros e para a origem
  assert.equal(x.acessos.length, 13);
  assert.equal(x.pausas.filter((p) => p === 600000).length, 3); // antes de cada volta e no 6o erro
});

test("calendário: cancelado no meio da espera para sem novo acesso", async () => {
  let consultas = 0;
  const p = pagina("Carregando");
  const r = await lerCalendario(p, "GRU", "SSA", { cancelado: () => ++consultas > 3 });
  assert.equal(p.acessos, 1);
  assert.equal(r.cobertura, 0);
});

test("salvas: captcha para na hora", async () => {
  const x = rodar(5, (n) => { if (n === 2) throw new ErroBloqueio("teste"); return boa; });
  await assert.rejects(x.r, ErroBloqueio);
  assert.equal(x.acessos.length, 2);
});

// Página de mentira: roda a função REAL do leitor com `document` e `location` falsos.
function pagina(texto, href = "https://www.google.com/travel/flights") {
  const p = { acessos: 0, navegar: async () => { p.acessos++; } };
  p.avaliar = async (fn, ...args) => new Function("document", "location", `return (${fn})(...${JSON.stringify(args)})`)(
    { body: { innerText: texto }, querySelectorAll: () => [] }, { href });
  return p;
}

test("calendário: 'Algo deu errado' é reconhecido em segundos e devolvido com o motivo", async () => {
  const p = pagina("Resultados da busca Nenhum resultado encontrado. Algo deu errado. Atualizar");
  const inicio = Date.now();
  const r = await lerCalendario(p, "GRU", "SSA", { pararNoErro: true });
  assert.deepEqual([r.motivo, r.feitas, r.cobertura, p.acessos], ["erro_google", 1, 0, 1]);
  assert.ok(Date.now() - inicio < 10000);
});

test("calendário: rota sem voo continua diferente de erro do Google", async () => {
  const r = await lerCalendario(pagina("Não há nenhum voo para sua pesquisa"), "SJK", "GRU", { pararNoErro: true });
  assert.equal(r.motivo, "sem_voos");
});

test("calendário: captcha vira ErroBloqueio no primeiro acesso", async () => {
  const p = pagina("", "https://www.google.com/sorry/index?continue=x");
  await assert.rejects(lerCalendario(p, "GRU", "SSA"), ErroBloqueio);
  assert.equal(p.acessos, 1);
});

test("salvas: máquina recusada (menos da metade lida) pede os destinos sem leitura numa máquina nova", async () => {
  const { destinosParaReler } = await import("../scan/salvas.mjs");
  const destinos = ["GRU", "SSA", "REC", "FOR", "BSB"];
  // 1 de 8 trechos lido: SSA tem só a ida, os outros nada
  assert.deepEqual(destinosParaReler({ origem: "GRU", destinos, enviados: ["SSA/ida"] }), ["SSA", "REC", "FOR", "BSB"]);
  // metade lida = as voltas da própria rodada bastam
  assert.deepEqual(destinosParaReler({ origem: "GRU", destinos, enviados: ["SSA/ida", "SSA/volta", "REC/ida", "REC/volta"] }), []);
  assert.deepEqual(destinosParaReler({ origem: "GRU", destinos: ["GRU"], enviados: [] }), []);
});

test("rodízio: em 3 dias seguidos lê todos os destinos, sem repetir", () => {
  const todos = destinos(18);
  const dias = [0, 1, 2].map((d) => destinosDoDia(todos, new Date(Date.UTC(2026, 11, 31 + d, 7))));
  assert.deepEqual(dias.map((x) => x.length), [6, 6, 6]);
  assert.deepEqual(dias.flat().sort(), [...todos].sort());
  assert.equal(PARTES_DO_RODIZIO, 3);
  // as três origens rodam em horas diferentes do mesmo dia: a parte tem de ser a mesma
  assert.deepEqual(destinosDoDia(todos, new Date(Date.UTC(2026, 11, 31, 14))), dias[0]);
});
