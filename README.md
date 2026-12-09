# Daily Tracker

A small installable web app (PWA) for tracking:

- **Water**: quick-add buttons and a daily goal ring
- **Supplements**: a daily checklist grouped by time of day, with a "keep apart" rule (for example bentonite clay, 2 hours from everything else) that warns before you take something too close to it
- **Lifts**: workouts with sets, weight and reps, last-session prefill, a rest timer, PR flags and history
- **Body weight**: daily weigh-ins with a 7-day average
- **Progress**: estimated 1RM trend per lift, a weight trend and a 7-day summary

All data is stored on the phone (localStorage). Settings → Export backup saves a JSON copy.

## Run locally

```
python3 -m http.server 8000
```

Then open http://localhost:8000. No build step and no dependencies.

## Install on Android

Host the folder on any HTTPS static host, open it in Chrome, then choose ⋮ → Add to Home screen / Install app.
