pragma journal_mode=delete;

create table agents(agent_id text, name text, workspace_ref text, created_at text, updated_at text);
create table runs(
    agent_id text, run_id text, turn_number integer, request_id text, status text, error_code text,
    model text, model_params_json text, started_at text, finished_at text, usage_json text, result text
);
create table run_events(run_id text, seq integer, payload_json text, created_at text);

insert into agents values (
    'agent-11111111-1111-4111-8111-111111111111', 'Mango harvest', '/orchard',
    '2026-12-20T10:00:00.000Z', '2026-12-20T10:01:00.000Z'
);
insert into runs values
    ('agent-11111111-1111-4111-8111-111111111111', 'run-1', 1, 'request-1', 'FINISHED', null, 'swift',
     '[{"id":"context","value":"max"},{"id":"reasoning_effort","value":"high"}]',
     '2026-12-20T10:00:01.000Z', '2026-12-20T10:00:30.000Z', null, null),
    ('agent-11111111-1111-4111-8111-111111111111', 'run-2', 2, 'request-2', 'ERROR', 'model_unavailable', 'swift',
     '[{"id":"reasoning_effort","value":"high"}]',
     '2026-12-20T10:00:31.000Z', '2026-12-20T10:00:40.000Z', null, null);
insert into run_events values
    ('run-1', 1, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-1\nfc_1","name":"shell","status":"running","args":{"command":"pick --ripe","timeout":1000}}}', '2026-12-20T10:00:02.000Z'),
    ('run-1', 2, '{"type":"run_stream_event","message":{"type":"assistant","text":"a \"tool_call\" in prose"}}', '2026-12-20T10:00:02.000Z'),
    ('run-1', 3, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-1\nfc_1","name":"shell","status":"completed","args":{"command":"pick --ripe","timeout":1000},"result":{"status":"success","value":{"exitCode":4,"executionTime":10,"signal":""}}}}', '2026-12-20T10:00:03.000Z'),
    ('run-1', 4, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-2","name":"grep","status":"completed","args":{"pattern":"lime","path":"/orchard","outputMode":"content"},"result":{"status":"success","value":{"clientTruncated":true,"ripgrepTruncated":false}}}}', '2026-12-20T10:00:04.000Z'),
    ('run-1', 5, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-3","name":"shell","status":"completed","args":{"command":"pick --ripe"},"result":{"status":"error","error":{"message":"Command timed out"}}}}', '2026-12-20T10:00:05.000Z'),
    ('run-1', 6, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-4","name":"read","status":"completed","args":{"path":"/orchard/labels.txt"},"result":{"status":"success","value":{"linesAdded":2,"linesRemoved":1}}}}', '2026-12-20T10:00:06.000Z'),
    ('run-1', 7, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-5","name":"shell","status":"running","args":{"command":"water"}}}', '2026-12-20T10:00:07.000Z'),
    ('run-2', 1, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-6","name":"shell","status":"running","args":{"command":"water"}}}', '2026-12-20T10:00:32.000Z'),
    ('run-2', 2, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-6","name":"shell","status":"completed","args":{"command":"water"},"result":{"status":"success","value":{"exitCode":2}}}}', '2026-12-20T10:00:33.000Z'),
    ('run-2', 3, '{"type":"run_stream_event","message":{"type":"tool_call","call_id":"call-7","name":"edit","status":"completed","args":{"path":"/orchard/signs.txt"},"result":{"status":"error","error":{"message":"String to replace not found"}}}}', '2026-12-20T10:00:34.000Z');
