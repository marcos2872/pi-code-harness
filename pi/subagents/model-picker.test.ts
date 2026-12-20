import assert from "node:assert/strict";
import { test } from "node:test";
import { pickModel } from "./model-picker.ts";

interface Harness {
  promise: Promise<string | undefined>;
  api: { render(width: number): string[]; invalidate(): void; handleInput(data: string): void };
  renderRequests: number;
}

async function createHarness(
  models: string[],
  title?: string,
): Promise<Harness> {
  let resolveDone!: (value: string | undefined) => void;
  const donePromise = new Promise<string | undefined>((resolve) => {
    resolveDone = resolve;
  });
  let api: Harness["api"] | undefined;
  let renderRequests = 0;
  const tui = {
    requestRender() {
      renderRequests += 1;
    },
  };
  const theme = {
    fg(_color: string, text: string) {
      return text;
    },
  };
  let customCalls = 0;
  const ctx = {
    ui: {
      custom(factory: any) {
        customCalls += 1;
        api = factory(tui, theme, {}, resolveDone);
        return donePromise;
      },
    },
  };
  const promise =
    title === undefined ? pickModel(ctx, models) : pickModel(ctx, models, title);
  // A factory é chamada sincronamente dentro de pickModel antes do primeiro await.
  await Promise.resolve();
  assert.equal(customCalls, 1);
  assert.ok(api);
  return {
    promise,
    api: api!,
    get renderRequests() {
      return renderRequests;
    },
  };
}

const KEY = {
  up: "\x1b[A",
  down: "\x1b[B",
  enter: "\r",
  escape: "\x1b",
  backspace: "\x7f",
};

test("pickModel com lista vazia retorna undefined sem abrir UI", async () => {
  let called = false;
  const ctx = {
    ui: {
      custom() {
        called = true;
        return Promise.resolve(undefined);
      },
    },
  };
  assert.equal(await pickModel(ctx, []), undefined);
  assert.equal(called, false);
});

test("pickModel renderiza, navega com limites e escolhe com Enter", async () => {
  const h = await createHarness(["p/a", "p/b", "p/c"]);
  const lines = h.api.render(40);
  const text = lines.join("\n");
  assert.match(text, /Modelo do subagente/);
  assert.match(text, /Filtro: \(digite para filtrar\)/);
  assert.match(text, /> p\/a/);
  assert.match(text, /↑↓ navega/);
  assert.equal(lines[0], "─".repeat(40));
  assert.equal(lines[lines.length - 1], "─".repeat(40));

  // Cache por largura e invalidate
  assert.equal(h.api.render(40), lines);
  const width50 = h.api.render(50);
  assert.notEqual(width50, lines);
  assert.equal(width50[0], "─".repeat(50));
  h.api.invalidate();
  assert.notEqual(h.api.render(50), width50);

  // Navegação
  const beforeRefresh = h.renderRequests;
  h.api.handleInput(KEY.down);
  assert.ok(h.renderRequests > beforeRefresh);
  assert.match(h.api.render(40).join("\n"), /> p\/b/);
  h.api.handleInput(KEY.down);
  assert.match(h.api.render(40).join("\n"), /> p\/c/);
  h.api.handleInput(KEY.down); // trava no último
  assert.match(h.api.render(40).join("\n"), /> p\/c/);
  h.api.handleInput(KEY.up);
  assert.match(h.api.render(40).join("\n"), /> p\/b/);

  h.api.handleInput(KEY.enter);
  assert.equal(await h.promise, "p/b");
});

test("pickModel Esc devolve undefined e respeita título customizado", async () => {
  const h = await createHarness(["p/a"], "Escolha um modelo");
  assert.match(h.api.render(30).join("\n"), /Escolha um modelo/);
  h.api.handleInput(KEY.escape);
  assert.equal(await h.promise, undefined);
});

test("pickModel filtra por texto, backspace, ignora não-imprimíveis e lista vazia", async () => {
  const h = await createHarness(["openai/gpt-4", "anthropic/claude", "openai/gpt-3"]);

  let before = h.renderRequests;
  h.api.handleInput(KEY.backspace); // query vazia: no-op
  assert.equal(h.renderRequests, before);
  h.api.handleInput("\x01"); // não imprimível: no-op
  assert.equal(h.renderRequests, before);

  h.api.handleInput("g");
  h.api.handleInput("p");
  h.api.handleInput("t");
  h.api.handleInput("-");
  h.api.handleInput("3");
  const filtered = h.api.render(60).join("\n");
  assert.match(filtered, /Filtro: gpt-3/);
  assert.match(filtered, /openai\/gpt-3/);
  assert.doesNotMatch(filtered, /openai\/gpt-4/);

  // backspace remove o último caractere e reseta o índice
  h.api.handleInput(KEY.down); // com 1 item, continua 0
  h.api.handleInput(KEY.backspace);
  assert.match(h.api.render(60).join("\n"), /Filtro: gpt-/);
  assert.match(h.api.render(60).join("\n"), /openai\/gpt-4/);

  // Sem resultados: mostra mensagem e Enter não resolve
  h.api.handleInput("z");
  h.api.handleInput("z");
  const empty = h.api.render(60).join("\n");
  assert.match(empty, /Nenhum modelo encontrado/);
  h.api.handleInput(KEY.enter);
  // ainda não resolvido -> continua pendente; confirma escolhendo via backspace+escape
  const settled = await Promise.race([
    h.promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
  ]);
  assert.equal(settled, false);

  // Remove os "zz", filtra novamente e escolhe o segundo item
  h.api.handleInput(KEY.backspace);
  h.api.handleInput(KEY.backspace);
  h.api.handleInput(KEY.down);
  h.api.handleInput(KEY.enter);
  assert.equal(await h.promise, "openai/gpt-3");
});

test("pickModel com mais de 12 itens rola a janela e mostra contador", async () => {
  const models = Array.from({ length: 20 }, (_, i) => `p/m${i}`);
  const h = await createHarness(models);
  const initial = h.api.render(80).join("\n");
  assert.match(initial, /> p\/m0/);
  assert.match(initial, /1\/20/);
  for (let i = 0; i < 15; i++) h.api.handleInput(KEY.down);
  const scrolled = h.api.render(80).join("\n");
  assert.match(scrolled, /> p\/m15/);
  assert.match(scrolled, /16\/20/);
  assert.match(scrolled, /p\/m19/);
  assert.doesNotMatch(scrolled, /p\/m7\b/);
  // Enter escolhe o item selecionado após scroll
  h.api.handleInput(KEY.enter);
  assert.equal(await h.promise, "p/m15");
});

test("pickModel usa __piSharedUiLock quando presente", async () => {
  const g = globalThis as any;
  const previous = g.__piSharedUiLock;
  let used = 0;
  let resolveDone!: (value: string | undefined) => void;
  const donePromise = new Promise<string | undefined>((resolve) => {
    resolveDone = resolve;
  });
  let api: Harness["api"] | undefined;
  g.__piSharedUiLock = {
    withLock(fn: () => unknown) {
      used += 1;
      return Promise.resolve(fn());
    },
  };
  try {
    const ctx = {
      ui: {
        custom(factory: any) {
          api = factory(
            { requestRender() {} },
            { fg: (_c: string, t: string) => t },
            {},
            resolveDone,
          );
          return donePromise;
        },
      },
    };
    const promise = pickModel(ctx, ["x/y"]);
    await Promise.resolve();
    assert.equal(used, 1);
    api!.handleInput(KEY.enter);
    assert.equal(await promise, "x/y");
  } finally {
    if (previous === undefined) delete g.__piSharedUiLock;
    else g.__piSharedUiLock = previous;
  }
});
