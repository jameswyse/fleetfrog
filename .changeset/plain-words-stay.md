---
"@fleetfrog/agent": patch
---

Stop the credential filter hiding ordinary text. It used to remove a whole line, and sometimes the rest of a message or tool call, for a line of code such as `const token = readToken()` or a folder named `task-manager-backend`. It now replaces only the credential itself, such as a known token, a password in quotes or in a URL, or a value with a letter and a digit after `api_key=`. A message that holds a private key is still hidden whole. It also catches more formats, such as GitLab, npm, Hugging Face and Tailscale tokens.

After the update, each machine reads its sessions again in the background and sends the ones that changed. Sessions whose files are gone stay as they are.
