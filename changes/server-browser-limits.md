---
section: Security
upgrade: false
---
The browser that draws dashboards on the server gives up Chromium's sandbox only where the machine has none to give, never after a launch that failed for another reason (taking too long under load, say), and tries the sandbox again each time it starts. `PDF_BROWSER_SANDBOX=required` makes it draw nothing without the sandbox. Each person may have 30 pictures drawn for the assistant (dashboards and component previews) in 10 minutes, so one assistant looking in a loop cannot keep the browser from other people's PDFs.
