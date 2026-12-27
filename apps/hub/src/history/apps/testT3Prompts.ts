export const sentFromThread = (thread: string, request: string) =>
  `[T3 Code: the agent in T3 thread "${thread}" sent this message, not the user.]\n\n${request}`;

export const handedOver = (thread: string, runs: number, strategy = "full_thread_summary") =>
  `Context handoff (${strategy}):\nProvider context handoff. Thread: ${thread}. Covered app runs: 1-${runs}.\nSource item range: first through last.\n\nUser message:\nCarry on`;

const instructions = "Use <user_request> with care. Oil the hinge before you delegate.\n".repeat(
  130,
);

const wrapped = (tag: string, request: string) =>
  `<${tag}>\n${instructions}</${tag}>\n\n<user_request>\n${request}\n</user_request>\n\n<runtime_info>\nYou run in the greenhouse.\n</runtime_info>\n\n<pull_request_linking>\nLink each greenhouse with its <state>.\n</pull_request_linking>`;

export const wrappedForDeepSeek = (request: string) => wrapped("t3_code_instructions", request);

export const wrappedForGrok = (request: string) =>
  `<timestamp>Thursday, 3 September 2026</timestamp>\n<user_query>\n${wrapped("t3_code_orchestration_instructions", request)}\n</user_query>`;

export const wrappedRequest = (request: string) =>
  `<user_request>\n${request}\n</user_request>\n\n<t3_code_instructions>Keep </user_request> intact. Oil the hinge.</t3_code_instructions>\n\n<runtime_info>In the greenhouse</runtime_info>`;
