---
"@fleetfrog/agent": patch
---

Stop the credential filter hiding ordinary text. It removed whole messages and tool calls that mentioned a phrase such as "basic implementation" or a folder such as `task-manager-backend`. It also catches more credentials, such as keys at the start of a line inside a tool call, `Authorization` headers in JSON, passwords that contain `@` in a URL, and GitLab, npm, Hugging Face and Tailscale tokens.

After the update, each machine reads its sessions again in the background and sends the ones that changed. Sessions whose files are gone stay as they are.
