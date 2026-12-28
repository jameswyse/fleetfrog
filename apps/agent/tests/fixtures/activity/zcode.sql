create table session(id text primary key, parent_id text, task_type text, directory text, title text,
  title_source text, version text, time_updated integer, time_deleted integer, time_created integer default 1780480800000);
create table message(id text primary key, session_id text, time_created integer, time_updated integer,
  data text, sequence integer);
create table part(id text primary key, message_id text, session_id text, time_created integer,
  time_updated integer, data text, sequence integer);
create table model_usage(id text primary key, session_id text, assistant_message_id text,
  query_source text, provider_id text, model_id text, started_at integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, variant text, turn_id text, provider_total_tokens integer,
  computed_total_tokens integer not null default 0);
create table turn_usage(session_id text, turn_id text, user_message_id text, status text,
  completed_at integer, error_type text, primary key(session_id,turn_id));
insert into session (id,parent_id,task_type,directory,title,title_source,version,time_updated,time_deleted) values
 ('orchard',null,'interactive','/orchard','Fruit trees','custom','1.0',1780480817000,null),
 ('helper','orchard','subagent_child','/orchard','Inspect','generated','1.0',1780480805000,null),
 ('copy','orchard','fork','/orchard','New session','default','1.0',1780480820000,null),
 ('removed',null,'interactive','/orchard','Discarded','custom','1.0',1780480800000,1780480817000);
insert into message values
 ('ask','orchard',1780480800000,1780480800000,'{"role":"user","time":{"created":1780480800000},"semantics":{"kind":"user_prompt"},"system":"Hidden instructions"}',0),
 ('step','orchard',1780480801000,1780480806000,'{"role":"assistant","time":{"created":1780480801000,"completed":1780480806000},"modelId":"GLM-5.3","providerId":"account:zai-individual-coding-plan","mode":"build","finish":"tool-calls","tokens":{"input":1000,"output":80,"reasoning":50,"cache":{"read":400,"write":100}}}',1),
 ('notice','orchard',1780480806000,1780480806000,'{"role":"user","synthetic":true,"source":"todo_reminder","visibility":"model-only","time":{"created":1780480806000}}',2),
 ('answer','orchard',1780480807000,1780480808000,'{"role":"assistant","time":{"created":1780480807000,"completed":1780480808000},"modelId":"GLM-5.3","providerId":"zai-api","mode":"build","finish":"stop","tokens":{"input":500,"output":40,"reasoning":10,"cache":{"read":300,"write":0}}}',3),
 ('summary','orchard',1780480809000,1780480809000,'{"role":"user","semantics":{"kind":"compact_summary","transcriptVisibility":"hidden"},"summary":{"body":"Hidden summary"},"time":{"created":1780480809000}}',4),
 ('workflow','orchard',1780480810000,1780480810000,'{"role":"user","synthetic":true,"source":"workflow_launch","visibility":"user-visible","time":{"created":1780480810000}}',5),
 ('edit','orchard',1780480811000,1780480813000,'{"role":"assistant","time":{"created":1780480811000,"completed":1780480813000},"modelId":"glm-5.3","providerId":"zai-api","finish":"tool-calls","tokens":{"input":120,"output":30,"reasoning":0,"cache":{"read":0,"write":0}}}',6),
 ('done','orchard',1780480814000,1780480815000,'{"role":"assistant","time":{"created":1780480814000,"completed":1780480815000},"modelId":"glm-5.3","providerId":"zai-api","finish":"stop","tokens":{"input":180,"output":20,"reasoning":0,"cache":{"read":0,"write":0}}}',7),
 ('event','orchard',1780480815100,1780480815100,'{"role":"assistant","time":{"created":1780480815100},"semantics":{"kind":"timeline_event"}}',8),
 ('custom','orchard',1780480816000,1780480816000,'{"role":"user","time":{"created":1780480816000}}',9),
 ('final','orchard',1780480817000,1780480817000,'{"role":"assistant","time":{"created":1780480817000,"completed":1780480817000},"providerId":"other","modelId":"glm-5.3","finish":"stop","tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}}}',null),
 ('child','helper',1780480803000,1780480805000,'{"role":"assistant","time":{"created":1780480803000,"completed":1780480805000},"finish":"stop"}',0),
 ('gone','removed',1780480800000,1780480800000,'{"role":"user","time":{"created":1780480800000}}',0);
insert into part values
 ('p1','ask','orchard',1780480800000,1780480800000,'{"type":"text","text":"Count the trees."}',0),
 ('p2','ask','orchard',1780480800000,1780480800000,'{"type":"file","url":"Hidden attachment"}',1),
 ('p3','step','orchard',1780480803000,1780480805000,'{"type":"tool","tool":"Agent","blockIndex":3,"callID":"agent-call","metadata":{"childSessionId":"helper"},"state":{"status":"completed","input":{"prompt":"Inspect the orchard."},"output":"Two.","time":{"start":1780480803000,"end":1780480805000}}}',0),
 ('p4','step','orchard',1780480801000,1780480801000,'{"type":"reasoning","blockIndex":0,"text":"Hidden reasoning"}',1),
 ('p5','step','orchard',1780480802000,1780480802000,'{"type":"text","blockIndex":1,"text":"Checking.","time":{"end":1780480802000}}',2),
 ('p6','step','orchard',1780480803000,1780480804000,'{"type":"tool","tool":"Bash","blockIndex":2,"callID":"shell-call","state":{"status":"completed","input":{"command":"cat trees"},"output":"No such file","metadata":{"providerIsError":true},"time":{"start":1780480803000,"end":1780480804000}}}',3),
 ('p7','notice','orchard',1780480806000,1780480806000,'{"type":"text","synthetic":true,"text":"Hidden reminder"}',0),
 ('p8','answer','orchard',1780480807000,1780480808000,'{"type":"text","text":"There are two trees."}',0),
 ('p9','summary','orchard',1780480809000,1780480809000,'{"type":"text","synthetic":true,"text":"Hidden wrapper"}',0),
 ('p10','summary','orchard',1780480809000,1780480809000,'{"type":"compaction","trigger":"reactive","auto":false}',1),
 ('p11','workflow','orchard',1780480810000,1780480810000,'{"type":"text","synthetic":true,"text":"Update the list."}',0),
 ('p12','edit','orchard',1780480811000,1780480813000,'{"type":"tool","tool":"Edit","callID":"edit-call","state":{"status":"completed","input":{"file_path":"trees","old_string":"one","new_string":"two"},"output":"Saved","time":{"start":1780480812000,"end":1780480813000},"metadata":{"display":{"kind":"file_diff","filePath":"trees","additions":1,"deletions":1},"readFileState":{"content":"Hidden state"}}}}',0),
 ('p13','done','orchard',1780480814000,1780480815000,'{"type":"text","text":"Saved the count."}',0),
 ('p14','custom','orchard',1780480816000,1780480816000,'{"type":"text","text":"Which model?"}',0),
 ('p15','final','orchard',1780480817000,1780480817000,'{"type":"text","text":"A custom model. password=orchard1234"}',0),
 ('p16','child','helper',1780480803000,1780480805000,'{"type":"text","text":"Two."}',0),
 ('p17','gone','removed',1780480800000,1780480800000,'{"type":"text","text":"Hidden removed session"}',0);
insert into model_usage values
 ('main','orchard','step','main_turn','account:zai-individual-coding-plan','GLM-5.3',1780480801000,1000,80,50,400,100,'high','first',1080,1080),
 ('compact','orchard',null,'compact','zai-api','glm-5.3',1780480808500,200,30,0,0,0,null,null,null,230);
insert into message select 'copy-'||id,'copy',time_created,time_updated,data,sequence from message where session_id='orchard' and sequence<4;
insert into part select 'copy-'||id,'copy-'||message_id,'copy',time_created,time_updated,data,sequence from part where message_id in ('ask','step','notice','answer');
update part set data=json_set(data,'$.callID',id) where session_id='copy' and data ->> 'type'='tool';
