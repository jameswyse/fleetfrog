---
"@fleetfrog/agent": patch
---

Stop the credential filter hiding ordinary text. It used to remove a whole line, and sometimes the rest of a message or tool call, for a line of code such as `const token = readToken()` or a folder named `task-manager-backend`. It now removes only the credential itself: private keys, known token formats, and values that contain a letter and a digit after a name such as `password=`. It also catches more formats, such as GitLab, npm, Hugging Face and Tailscale tokens.

After the update, each machine reads its sessions again in the background and sends the ones that changed. Sessions whose files are gone stay as they are.
