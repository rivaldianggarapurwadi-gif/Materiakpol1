# Kentung PDLT stickers (temporary)

A temporary variant of the mascot: Kentung in the PDLT outfit (red reflective vest, bald cadet).
The same 27 pose names as `assets/kentung/`, so every place on the site picks the matching pose.
They were cut from the owner's sticker sheet (1536×1024). `<pose>-s.webp` is the original resolution,
and `<pose>.webp` is the same picture enlarged 2× for big spots like the home hero.

The original stickers in `assets/kentung/` are untouched.

## Switching back to the original Kentung

In `index.html`, near the top of `<body>`:

```js
window.KENTUNG_DIR = 'assets/kentung-pdlt/';
```

Change it to `'assets/kentung/'`. Nothing else needs to change.
