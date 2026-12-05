import test from "node:test";
import assert from "node:assert/strict";
import { subirNavegador, subirComRepeticao } from "../scan/navegador.mjs";

const falha = (extra = {}) => Object.assign(new Error("navegador não subiu"), extra);

test("subirComRepeticao: o primeiro navegador não sobe, o segundo sim (porta nova a cada tentativa)", async () => {
  const portas = [];
  const avisos = [];
  const r = await subirComRepeticao({
    bin: "edge",
    subir: async ({ porta }) => { portas.push(porta); if (portas.length === 1) throw falha(); return { wsUrl: "ws://x" }; },
    avisar: (t) => avisos.push(t),
  });
  assert.equal(r.wsUrl, "ws://x");
  assert.equal(portas.length, 2);
  assert.ok(portas.every((p) => p >= 20000 && p < 40000));
  assert.match(avisos[0], /tentando de novo/);
  assert.match(avisos[1], /tentativa 2/);
});

test("subirComRepeticao: desiste depois de 2 tentativas, com o erro do navegador", async () => {
  let vezes = 0;
  await assert.rejects(subirComRepeticao({ bin: "edge", subir: async () => { vezes++; throw falha(); }, avisar: () => {} }), /navegador não subiu/);
  assert.equal(vezes, 2);
});

test("subirComRepeticao: binário inexistente não repete; subida rápida não avisa nada", async () => {
  let vezes = 0;
  await assert.rejects(subirComRepeticao({ bin: "edge", subir: async () => { vezes++; throw falha({ semBinario: true }); }, avisar: () => {} }), /navegador não subiu/);
  assert.equal(vezes, 1);

  const avisos = [];
  await subirComRepeticao({ bin: "edge", porta: 31000, subir: async ({ porta }) => ({ porta }), avisar: (t) => avisos.push(t) });
  assert.deepEqual(avisos, []);
});

test("subirNavegador: binário que não existe falha na hora e marca semBinario", async () => {
  const inicio = Date.now();
  await assert.rejects(
    subirNavegador({ bin: "navegador-que-nao-existe-xyz", porta: 39991, esperaMs: 20000 }),
    (e) => /navegador não subiu: /.test(e.message) && e.semBinario === true,
  );
  assert.ok(Date.now() - inicio < 10000);
});

test("subirNavegador: processo que nunca abre a porta estoura o prazo sem marcar semBinario", async () => {
  // O próprio node, com as opções do navegador, sai sem abrir porta nenhuma.
  await assert.rejects(
    subirNavegador({ bin: process.execPath, porta: 39992, esperaMs: 1500 }),
    (e) => e.message === "navegador não subiu" && e.semBinario === false,
  );
});
