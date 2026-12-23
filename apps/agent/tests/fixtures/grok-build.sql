pragma journal_mode=wal;

create table agents(agent_id text, name text, workspace_ref text, created_at text, updated_at text);
create table runs(agent_id text, run_id text, turn_number integer, model text, started_at text, finished_at text, usage_json text, result text);

insert into agents values (
    'agent-11111111-1111-4111-8111-111111111111', 'Lemon harvest', '/orchard',
    '2026-06-03T10:00:00.000Z', '2026-06-03T10:01:00.000Z'
);
insert into runs values (
    'agent-11111111-1111-4111-8111-111111111111', 'run-1', 1, 'grok-4.7',
    '2026-06-03T10:00:01.000Z', '2026-06-03T10:01:00.000Z',
    '{"inputTokens":180,"cacheReadTokens":80,"cacheWriteTokens":0,"outputTokens":20,"reasoningTokens":7,"totalTokens":200}', 'There are 17 lemons.'
);
