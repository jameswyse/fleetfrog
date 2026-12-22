# Webhook deliveries

How Lilypad sends webhooks, and what happens when an endpoint doesn't answer.

## Sending

Each event becomes one delivery per endpoint. A delivery is sent straight away and waits 10 seconds for a `2xx` reply.

```json
{
  "event": "order.paid",
  "delivery": "dlv_4RkQ",
  "attempt": 1
}
```

## Retrying

A failed delivery is retried for 24 hours from its **first** attempt, then marked as failed. A request already in flight at the limit is allowed to finish.

| Attempt | Wait before it | Time since the first |
| ------- | -------------- | -------------------- |
| 2       | 1 minute       | 1 minute             |
| 3       | 5 minutes      | 6 minutes            |
| 4       | 30 minutes     | 36 minutes           |
| 5       | 2 hours        | 2 hours 36 minutes   |
| 6       | 6 hours        | 8 hours 36 minutes   |
| 7       | 12 hours       | 20 hours 36 minutes  |

## Sending again

A failed delivery keeps its payload for 30 days. **Resend** on the dashboard starts a new delivery with its own 24 hours.

> [!NOTE]
> Resending uses the endpoint's current address, not the one from the first attempt.
