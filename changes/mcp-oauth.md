---
section: Assistant
upgrade: false
---
The MCP endpoint is a remote connector each person signs in to with OAuth: add `PUBLIC_URL/mcp` as a custom connector in Claude (or in any MCP client that speaks OAuth), sign in as usual, choose the team and allow it, with no token to copy; the client acts as that person, with their role. PKCE is required, access tokens last an hour and refresh tokens change at each use; **Security › Connected applications** lists and disconnects them. Personal tokens keep working.
