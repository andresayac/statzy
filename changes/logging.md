---
section: Install
upgrade: false
---
Every request has an id, given back in X-Request-Id and carried by every log line of it; an unexpected error quotes it as its reference. LOG_FORMAT=json writes one JSON object per line (with a line per answered request) and LOG_LEVEL chooses how much. /health/ready also says whether background jobs are behind.
