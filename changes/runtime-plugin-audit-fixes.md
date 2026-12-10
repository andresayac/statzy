---
section: Fixes
upgrade: false
---
Removing or updating a plugin from the gallery no longer changes its files under the running server: dashboards keep drawing its components with the version that was loaded until the server starts again, when the change applies. The activity log sent to an organization's receiver no longer skips an entry that was still being written while a later one was sent.
