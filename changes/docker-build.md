---
section: Install
upgrade: false
---
The Docker image builds again (`docker compose up -d` from the source, and the CI image): its build stage ran the core plugin's build, which needs files the image leaves out. The image builds the server and the web app (`pnpm run build:app`) and takes the core plugin as committed.
