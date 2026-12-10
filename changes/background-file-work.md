---
section: Data
upgrade: false
---
Importing a file no longer holds up the rest of the server: it is read apart, two at a time while the others wait their turn, and one that takes over two minutes is stopped. **Run now** on an extract, and a new extract's first run, answer at once: the run goes on in the background, the page shows it waiting or running until it ends, and asking again while it does adds no second run. Scheduled extracts start the next run as soon as one ends, so a slow extract holds only its own place instead of the whole round.
