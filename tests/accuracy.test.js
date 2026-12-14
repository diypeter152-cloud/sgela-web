// Run with: npm test   (or: node --test tests/*.test.js)
import test from "node:test";
import assert from "node:assert/strict";
import { calculate } from "../api/_calc.js";
import { askSkolo, needsStemModel, ACCURACY_RULES } from "../api/_ai.js";
import { splitForWhatsApp } from "../api/whatsapp.js";
import { numbersIn, autoCheck } from "../tools/regress.js";

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test("calculator: the sums the bot got wrong on 10 Dec", () => {
  near(calculate("1.01^240").value, 10.8925536539, 1e-6);                       // Q3 power
  near(calculate("500000*0.01/(1-1.01^-240)").value, 5505.43, 0.01);            // Q3 instalment
  near(calculate("sqrt(8^2+10^2-2*8*10*cos(40))").value, 6.437, 0.001);        // Q15 cosine rule
  near(calculate("9e9*3e-6*5e-6/0.2^2").value, 3.375, 1e-9);                    // Q22 Coulomb
  near(calculate("200/(4*50000/100)").value, 0.1, 1e-12);                       // Q42 gradient 1:10
  near(calculate("15*(1-0.4^3)/(1-0.4)").value, 23.4, 1e-9);                    // Q2
});

test("calculator: syntax and safety", () => {
  near(calculate("2 × 8 × 10").value, 160);
  near(calculate("-2^2").value, -4);
  near(calculate("2^3^2").value, 512);
  near(calculate("log(0.05)").value, -1.30103, 1e-5);
  near(calculate("asin(0.5)").value, 30, 1e-9);
  near(calculate("round(2.3049, 2)").value, 2.3);
  near(calculate("pi*1.5^2*4").value, 28.2743, 1e-4);
  assert.equal(calculate("0.1+0.2").text, "0.3");
  assert.equal(calculate("process.exit()").ok, false);
  assert.equal(calculate("2(3)").ok, false);
  assert.equal(calculate("1/0").ok, false);
  assert.equal(calculate("").ok, false);
  assert.equal(calculate("x".repeat(500)).ok, false);
});

test("routing: calculation questions go to the stronger model", () => {
  const ask = (t) => needsStemModel([{ role: "system", content: "s" }, { role: "user", content: t }]);
  assert.equal(ask("Calculate the monthly instalment on R500 000 at 12% p.a."), true);
  assert.equal(ask("Two charges 3 μC and 5 μC are 0.2 m apart, find the force"), true);
  assert.equal(ask("Give the IUPAC name of CH3-CH(CH3)-CH2-CH2-OH"), true);
  assert.equal(ask("what is 2.5 x 4"), true);
  assert.equal(ask("Explain the theme of Kringe in 'n Bos"), false);
  assert.equal(ask("What does personification mean?"), false);
  assert.equal(ask("Hi, my name is Thabo"), false);
  const photo = [{ role: "user", content: [{ type: "text", text: "help" }, { type: "image_url", image_url: { url: "data:x" } }] }];
  assert.equal(needsStemModel(photo), true);
});

// A fake OpenAI: first asks for a calculation, then answers with the result.
function fakeOpenAI(script) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const step = script[calls.length - 1];
    return { json: async () => step(body) };
  };
  return { fetchImpl, calls };
}

test("tool loop: the model's calculation is done by the calculator", async () => {
  const { fetchImpl, calls } = fakeOpenAI([
    () => ({ choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [
      { id: "c1", type: "function", function: { name: "calculate", arguments: JSON.stringify({ expression: "500000*0.01/(1-1.01^-240)" }) } },
    ] } }] }),
    (body) => {
      const tool = body.messages.find((m) => m.role === "tool");
      return { choices: [{ finish_reason: "stop", message: { content: `Instalment = R${Number(tool.content).toFixed(2)}` } }] };
    },
  ]);
  const r = await askSkolo(
    [{ role: "system", content: "PROMPT" }, { role: "user", content: "Calculate the instalment" }],
    { fetchImpl }
  );
  assert.equal(r.text, "Instalment = R5505.43");
  assert.equal(r.toolCalls, 1);
  assert.equal(r.model, "gpt-6-luna");
  assert.equal(calls[0].temperature, 0.2);
  assert.equal(calls[0].max_completion_tokens, 1200);
  assert.equal(calls[0].max_tokens, undefined);
  assert.equal(calls[0].reasoning_effort, "none");
  assert.ok(calls[0].messages[0].content.startsWith("PROMPT"));
  assert.ok(calls[0].messages[0].content.endsWith(ACCURACY_RULES));
  assert.equal(calls[0].tools[0].function.name, "calculate");
});

test("tool loop: a bad expression returns an error the model can fix; cut-off is reported", async () => {
  const { fetchImpl, calls } = fakeOpenAI([
    () => ({ choices: [{ message: { tool_calls: [{ id: "a", type: "function", function: { name: "calculate", arguments: '{"expression":"2(3)"}' } }] } }] }),
    () => ({ choices: [{ finish_reason: "length", message: { content: "Step 1 ..." } }] }),
  ]);
  const r = await askSkolo([{ role: "system", content: "P" }, { role: "user", content: "hello" }], { fetchImpl });
  assert.match(calls[1].messages.at(-1).content, /^ERROR: /);
  assert.equal(r.truncated, true);
  assert.equal(r.model, "gpt-6-luna");
});

test("model: no retiring gpt-4o model by default; gpt-4.x gets no reasoning_effort", async () => {
  const { fetchImpl, calls } = fakeOpenAI([() => ({ choices: [{ message: { content: "ok" } }] })]);
  await askSkolo([{ role: "system", content: "P" }, { role: "user", content: "hi" }], { fetchImpl, model: "gpt-4.1" });
  assert.equal(calls[0].reasoning_effort, undefined);
  assert.equal(calls[0].max_completion_tokens, 1200);
});

test("tool loop: stops asking for tools after 6 rounds", async () => {
  const loop = () => ({ choices: [{ message: { tool_calls: [{ id: "x", type: "function", function: { name: "calculate", arguments: '{"expression":"1+1"}' } }] } }] });
  const { fetchImpl, calls } = fakeOpenAI([loop, loop, loop, loop, loop, loop, () => ({ choices: [{ message: { content: "done" } }] })]);
  const r = await askSkolo([{ role: "system", content: "P" }, { role: "user", content: "solve" }], { fetchImpl });
  assert.equal(r.text, "done");
  assert.equal(calls.length, 7);
  assert.equal(calls[6].tools, undefined);
});

test("OpenAI errors are thrown so the bot can send its friendly message", async () => {
  const fetchImpl = async () => ({ json: async () => ({ error: { message: "quota" } }) });
  await assert.rejects(askSkolo([{ role: "system", content: "P" }, { role: "user", content: "hi" }], { fetchImpl }), /quota/);
});

test("WhatsApp: long answers are split under the 4096 limit", () => {
  const para = "Step: " + "x".repeat(900);
  const text = Array(10).fill(para).join("\n\n");
  const parts = splitForWhatsApp(text);
  assert.ok(parts.length >= 3);
  for (const p of parts) assert.ok(p.length <= 3900);
  assert.equal(parts.join("\n\n"), text);
  assert.deepEqual(splitForWhatsApp("short"), ["short"]);
});

test("regression auto-check reads SA number formats", () => {
  assert.deepEqual(numbersIn("R5 505,45 and 10 880 and -22"), [5505.45, 10880, -22]);
  const q3 = { expect: [5505.45], tol: 1 };
  assert.equal(autoCheck(q3, "Instalment ≈ R5 697.84").pass, false);   // the 10 Dec wrong answer
  assert.equal(autoCheck(q3, "Instalment ≈ R5 505,45").pass, true);
  const q22 = { expect: [3.375], tol: 0.01 };
  assert.equal(autoCheck(q22, "F = 3 375 N").pass, false);
  assert.equal(autoCheck({ pattern: "1\\s*:\\s*10\\b" }, "Gradient = 1 : 1 000").pass, false);
  assert.equal(autoCheck({ pattern: "1\\s*:\\s*10\\b" }, "Gradient = 1:10").pass, true);
});
