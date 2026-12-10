---
section: Fixes
upgrade: true
---
`secret-key reseal` now also seals again the addresses of teams' channels (Slack, Teams, webhooks) and the organization's activity-log receiver. Before, they kept the old key and stopped working once `SECRET_KEY_PREVIOUS` was removed: if you replaced the key on an earlier version and still have the old one, put it back in `SECRET_KEY_PREVIOUS` and run `secret-key reseal` again; without it, set those channels and the receiver up again.
