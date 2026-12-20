# Chord Coach

Learn the chords of any song on your own piano keyboard.

- Upload an **mp3** (you get the chords) or a **MIDI** file (chords + melody).
- Falling notes on an on-screen keyboard (49, 61, 76 or 88 keys) with finger numbers.
- **Full chords** or **Simple chords**, at **0.5x, 0.75x or 1x** speed.
- **Step mode** waits for you to play each chord. **Play along** mutes your part and scores your hits (USB/MIDI keyboard in Chrome or Edge).
- Sidebar explains each chord: its role in the key, how common it is, and famous chord patterns in the song.
- Songs are saved in your browser. Everything runs locally, so it costs nothing.

## Run it

It's a static site with no build step. Open it through any web server, for example:

```
npx http-server .
```

## How it works

- `js/music.js`: chord and key detection (template matching + Viterbi smoothing with bar-aware chord changes), the two difficulty levels, and fingering.
- `js/audio.js`: mp3 decoding, overtone-cleaned chroma and beat tracking in the browser.
- `js/app.js`: the player, keyboard drawing, play-along scoring and saving.

To get a melody from an mp3, convert it to MIDI first at https://basicpitch.spotify.com and upload the `.mid`.
