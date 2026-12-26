import { assert, test } from "ubqtest";

import { readAppCalls } from "./sessionApps.ts";

const messages = (input: string, name = "exec", result = '{"delivery":"started"}') =>
  readAppCalls({ name, input, result }).flatMap((fact) => fact.messages ?? []);

test("T3 tools pass on the literal request, including quotes and newlines", () => {
  const message = 'Check { "pond": "north" }.\nIs it full?';

  for (const [tool, input] of [
    ["delegate_task", { target: { options: { effort: "high" } }, task: message }],
    ["t3_thread_launch", { title: "Pond", message }],
    ["t3_thread_send", { threadId: "shed", message }],
    ["create_threads", { threads: [{ title: "Pond", prompt: message }, { title: "Idle" }] }],
  ] as const) {
    const body = JSON.stringify(input);
    assert.deepEqual(messages(body, "mcp__t3-code__" + tool), [message]);
    assert.deepEqual(messages(`store("reply", await tools.mcp__t3_code__${tool}(${body}))`), [
      message,
    ]);
  }

  assert.deepEqual(
    messages("await t3('create_threads', {threads:[{prompt:'Drain it'}, {prompt:`Fill it`}]})"),
    ["Drain it", "Fill it"],
  );
});

test("quoted examples and computed messages are not requests", () => {
  const send = "tools.mcp__t3_code__t3_thread_send";
  const example = send + "({message:'Drain it'})";

  for (const script of [
    `text("${example}")`,
    `// ${example}`,
    `if(false) ${example}`,
    `while(false) ${example}`,
    `() => ${example}`,
    send + "({ message: 'Drain it' + suffix })",
    send + "({ message: `Drain ${pond}` })",
    send + "({ message: 'Drain it', ...options })",
    send + "({ message: 'Drain it', ['message']: value })",
    send + "({ message: 'Drain it', message: value })",
    `${example}(`,
    "text('delegate_task', {task:'Drain it'})",
  ]) {
    assert.deepEqual(messages(script), []);
  }
});

test("a result can still identify a thread inside a function or fallback", () => {
  const helper = 'await t3("t3_thread_list", {limit: 5})';
  const result = '{"currentThreadId":"orchard"}';

  for (const input of [
    `text((${helper}) ?? {})`,
    `(async () => { text(${helper}) })()`,
    `if ((${helper}).isError) return`,
  ]) {
    assert.equal(readAppCalls({ name: "exec", input, result })[0]?.thread, "t3-code:orchard");
  }

  assert.equal(
    readAppCalls({ name: "mcp__t3-code__t3_thread_list", input: "", result })[0]?.thread,
    "t3-code:orchard",
  );
});

test("steering, queuing and failed calls cannot prove who started a session", () => {
  const name = "mcp__t3-code__t3_thread_send";
  const input = '{"message":"Inspect the pump"}';
  assert.deepEqual(messages('{"message":"Inspect the pump","mode":"steer"}', name), []);

  for (const delivery of ["queued", "steered", "restarted"]) {
    assert.deepEqual(messages(input, name, JSON.stringify({ delivery })), []);
  }

  for (const result of [
    '{"isError":true}',
    "tool call error: denied",
    "<tool_use_error>Denied</tool_use_error>",
  ]) {
    assert.deepEqual(messages('{"task":"Inspect the pump"}', "delegate_task", result), []);
  }

  assert.deepEqual(
    messages(
      'await tools.mcp__t3_code__delegate_task({task:"Inspect the pump"})',
      "exec",
      "Script failed",
    ),
    [],
  );
  assert.deepEqual(
    messages('text((await tools.mcp__t3_code__delegate_task({task:"Inspect the pump"})) ?? {})'),
    ["Inspect the pump"],
  );
});

test("a script cannot lend one send's delivery to another or send after an early return", () => {
  const send = "tools.mcp__t3_code__t3_thread_send";
  const first = `await ${send}({message:"Drain the pond"})`;
  const second = 'await t3("t3_thread_send", {message:"Feed the fish"})';
  const result = '{"delivery":"queued"}\n{"delivery":"started"}';
  assert.deepEqual(messages(`${first}; ${second}`, "exec", result), []);
  assert.deepEqual(messages(`${first}; ${second}`), []);
  assert.deepEqual(messages(`if (true) return; ${first}`), []);
});

test("provider interruptions, rejections and unfinished scripts do not prove a send", () => {
  for (const result of [
    "The user doesn't want to proceed with this tool use. The tool use was rejected.",
    "[Request interrupted by user for tool use]",
    "User rejected tool use",
  ]) {
    assert.deepEqual(messages('{"task":"Drain the pond"}', "delegate_task", result), []);
  }

  for (const result of ["Script running with cell ID 7", "Script terminated"]) {
    assert.deepEqual(
      messages('await t3("delegate_task", {task:"Drain the pond"})', "exec", result),
      [],
    );
  }
});

test("the same T3 role prefix can follow a leading newline on either side", () => {
  const message = "\nAct as the review sub-agent for this task.\n\nDrain the pond";
  assert.deepEqual(messages(JSON.stringify({ message }), "t3_thread_launch"), ["Drain the pond"]);
});

test("a literal bracket call can start a thread, but a label cannot", () => {
  const bracket = 'await tools["mcp__t3_code__t3_thread_send"]({message:"Feed the fish"})';
  const dot = 'await tools.mcp__t3_code__t3_thread_send({message:"Drain the pond"})';
  assert.deepEqual(messages(`${dot}; text(${bracket})`), []);
  assert.deepEqual(messages(`${bracket}; text(${dot})`), []);
  assert.deepEqual(messages(`text("t3_thread_send"); text(${bracket})`), ["Feed the fish"]);
  assert.deepEqual(messages(`text("t3_thread_send"); text(${dot})`), ["Drain the pond"]);
});

test("a caught error may have skipped the send even if the script succeeded", () => {
  const send = 'await tools.mcp__t3_code__delegate_task({task:"Feed the fish"})';
  assert.deepEqual(messages(`try { throw Error(); ${send} } catch (error) { text(error) }`), []);
  assert.deepEqual(messages(`try { throw Error() } catch {} ${send}`), ["Feed the fish"]);
});

test("a cached or printed result cannot name a script's thread", () => {
  for (const input of ['text(load("t3_thread_list"))', 'text("t3_thread_list")']) {
    assert.deepEqual(
      readAppCalls({ name: "exec", input, result: '{"currentThreadId":"garden"}' }),
      [],
    );
  }
});
