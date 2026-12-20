BEGIN;
REVOKE ALL ON DATABASE fleetfrog FROM PUBLIC;
REVOKE ALL ON DATABASE postgres, template1 FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE ROLE fleetfrog_hub LOGIN;
CREATE ROLE fleetfrog_runner LOGIN;
GRANT CONNECT ON DATABASE fleetfrog TO fleetfrog_hub, fleetfrog_runner;
GRANT TEMPORARY ON DATABASE fleetfrog TO fleetfrog_hub;
ALTER ROLE fleetfrog_hub IN DATABASE fleetfrog SET search_path = hub, public;
ALTER ROLE fleetfrog_runner IN DATABASE fleetfrog SET search_path = runner, public;
\getenv hub_password HUB_PASSWORD
\getenv runner_password RUNNER_PASSWORD
ALTER ROLE fleetfrog_hub PASSWORD :'hub_password';
ALTER ROLE fleetfrog_runner PASSWORD :'runner_password';
COMMIT;
