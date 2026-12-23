# Webhook deliveries

How Lilypad sends webhooks, and what happens when an endpoint doesn't answer.

## Sending

Each event becomes one delivery per endpoint. A delivery is sent straight away and waits 10 seconds for a `2xx` reply.

## Retrying

A failed delivery is retried for three days. The wait doubles each time, up to six hours.

## Open questions

- Should a customer be told when an endpoint keeps failing?
- Can a delivery be sent again by hand?
